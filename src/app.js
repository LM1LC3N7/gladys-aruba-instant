// -----------------------------------------------------------------------------
// The integration: one Aruba Instant cluster, read through the REST API of
// its master AP (local HTTPS on port 4343, pinned certificate, an account of
// the AP), READ ONLY: the access points online, the Wi-Fi clients, and the
// presence of the MAC addresses the user chose to track.
//
// Each read is one session: login, `show aps` (the main read), `show
// clients` (secondary: its failure leaves the presence unknown, never
// "away"), logout. The logout is sent after every login, even when a show
// failed or the integration stops (bounded); no session is left open by a
// read that finished.
//
// Access: the user name and password of the configuration, in the body of
// the login only. Refused (the AP's own envelope on the login): kept as an
// 8-bit salted mark in /data, never tried again alone (other credentials
// saved, or the Test button, try again). A 401/403 anywhere else, a show not
// done, an answer not understood: never a refusal.
//
// Reads, at the interval (60 s by default), never sooner after the last one,
// even across a restart (/data). A 429 or a 5xx pauses the reads (bounded,
// kept in /data).
//
// Presence: a tracked address in the client list is present (1); not in a
// complete list for longer than the away delay (5 min by default), away
// (0). An incomplete list, a list not read, the first minutes after a start:
// unknown, nothing published.
//
// Clocks: wall time only for /data; monotonic for every decision.
// -----------------------------------------------------------------------------

import { DEVICE_TRANSPORTS, createLogger } from '@gladysassistant/integration-sdk';
import { normalizeConfig, parseAddress, sameConfig, sameSession } from './config.js';
import { CLUSTER_ID, FEATURES, LIMITS, SHOW_COMMANDS, TIMINGS } from './constants.js';
import { buildDevice, idsOf, parseExternalId } from './devices.js';
import { T, word } from './i18n.js';
import { accountMark, emptyMemory, fileStore, newSalt, normalizeMemory } from './store.js';
import { ArubaError, apsOf, clientsOf, createAruba, readFingerprint } from './aruba.js';

const clamp = (n, min, max) => Math.max(min, Math.min(max, n));

/** A 429 or a 5xx: every read waits. */
export const pausing = (err) => err?.kind === 'rate' || err?.kind === 'server';

/** Errors that end a whole read (nothing more is asked of the AP in this cycle). */
const FATAL = ['pin', 'nopin', 'aborted'];

export class ArubaApp {
  constructor({
    gladys,
    logger = createLogger({ name: 'aruba-instant' }),
    store = fileStore(),
    now = Date.now,
    mono = () => performance.now(),
    timers = globalThis,
    fingerprint = readFingerprint,
    request,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.now = now;
    this.mono = mono;
    this.timers = timers;
    this.readFingerprint = fingerprint;
    this.request = request;
    this.raw = {};
    this.config = normalizeConfig();
    this.memory = emptyMemory();
    /** 'unloaded' | 'loaded' | 'unreadable' */
    this.memoryState = 'unloaded';
    this.generation = 0;
    this.started = false;
    this.closed = false;
    this.connectSeq = 0;
    this.configFailures = 0;
    this.configTimer = undefined;
    this.memoryTimer = undefined;
    // Session of the loop (reset at each start).
    this.abort = new AbortController();
    this.online = false;
    this.lastError = undefined;
    this.failures = 0;
    this.reading = false;
    this.readTimer = undefined;
    this.lastReadMono = -Infinity;
    this.blocked = false;
    this.pauseEnd = -Infinity;
    this.pinError = undefined;
    /** Logouts in flight (awaited, bounded, by the shutdown). */
    this.logouts = new Set();
    // What was read.
    this.aps = { aps: [], unnamed: 0, complete: true, overflow: false };
    this.clients = undefined;
    this.clientsError = undefined;
    this.readAt = -Infinity;
    /** mac -> monotonic time it was last seen; and when the first client list was read. */
    this.lastSeen = new Map();
    this.firstClientsAt = undefined;
    /** Names seen for the tracked addresses (Discovery only). */
    this.clientNames = new Map();
    /** Serial -> name of the APs read in this run (Discovery). */
    this.knownAps = new Map();
    // Gladys side.
    this.created = new Set();
    this.discoveredKey = undefined;
    this.transports = new Map();
    this.lastStatus = undefined;
    this.published = new Map();
    this.stateWindow = [];
    this.stateCursor = 0;
    // Buttons of the configuration screen.
    this.lastTest = undefined;
    this.pendingTrust = undefined;
    this.lastAttemptSaved = -Infinity;
  }

  /** A timer of the app: never armed for an endless or a negative delay. */
  later(ms, fn) {
    const delay = Number.isFinite(ms) ? clamp(ms, 0, TIMINGS.rateLimitMax) : TIMINGS.retryMax;
    return this.timers.setTimeout(fn, delay);
  }

  // --- /data ---------------------------------------------------------------------

  /** A promise bounded in time: a slow /data never holds what waits on it. */
  bounded(promise, ms) {
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => reject(new Error('timed out')), ms);
      Promise.resolve(promise).then(
        (v) => {
          this.timers.clearTimeout(timer);
          resolve(v);
        },
        (e) => {
          this.timers.clearTimeout(timer);
          reject(e);
        },
      );
    });
  }

  /** One read of /data at a time (a slow one is waited for by the next try). */
  readStore() {
    if (!this.loading) {
      this.loading = Promise.resolve()
        .then(() => this.store.load())
        .finally(() => {
          this.loading = undefined;
        });
    }
    return this.loading;
  }

  async loadMemory() {
    if (this.memoryState !== 'unloaded') return;
    try {
      const raw = await this.bounded(this.readStore(), TIMINGS.dataWait);
      this.memory = normalizeMemory(raw, this.now());
      this.memoryState = 'loaded';
    } catch (err) {
      // Unreadable is not empty: nothing learnt is written over it; read again
      // every 10 s (one read at a time), the start goes on meanwhile.
      this.memoryState = 'unreadable';
      this.logger.warn(
        `Aruba Instant: /data unreadable (${err?.message ?? 'error'}): read again in 10 s`,
      );
      this.armMemoryRetry();
    }
    this.memoryTimes();
  }

  /** The pause and the last read kept in /data, applied to the clocks of this run. */
  memoryTimes() {
    const now = this.now();
    const mono = this.mono();
    const left = (this.memory.pausedUntil ?? 0) - now;
    if (left > 0) {
      this.pauseEnd = Math.max(this.pauseEnd, mono + Math.min(left, TIMINGS.rateLimitMax));
    }
    // Written at most once a minute: it may have been up to a minute later than kept.
    if (this.memory.lastReadAt !== null) {
      const ago = Math.max(0, now - this.memory.lastReadAt - TIMINGS.attemptWriteEvery);
      this.lastReadMono = Math.max(this.lastReadMono, mono - ago);
    }
  }

  armMemoryRetry() {
    if (this.memoryTimer !== undefined || this.closed) return;
    this.memoryTimer = this.later(TIMINGS.dataRetry, async () => {
      this.memoryTimer = undefined;
      if (this.memoryState !== 'unreadable' || this.closed) return;
      let raw;
      try {
        raw = await this.bounded(this.readStore(), TIMINGS.dataWait);
      } catch {
        this.armMemoryRetry();
        return;
      }
      if (this.memoryState !== 'unreadable' || this.closed) return;
      this.adoptLateMemory(raw);
    });
  }

  /** /data read at last: what this run decided meanwhile wins; the session starts again with it. */
  adoptLateMemory(raw) {
    const late = normalizeMemory(raw, this.now());
    const mine = this.memory;
    late.pins = { ...late.pins, ...mine.pins };
    if (mine.refused) late.refused = mine.refused;
    late.pausedUntil = Math.max(late.pausedUntil ?? 0, mine.pausedUntil ?? 0) || null;
    late.lastReadAt = Math.max(late.lastReadAt ?? 0, mine.lastReadAt ?? 0) || null;
    this.memory = late;
    this.memoryState = 'loaded';
    this.memoryTimes();
    this.logger.info('Aruba Instant: /data read');
    this.saveSoon().catch(() => {});
    if (this.started && !this.closed) this.background(this.start(this.raw));
  }

  /** Writes /data in the background. */
  saveSoon() {
    if (this.memoryState !== 'loaded') return Promise.reject(new Error('/data unreadable'));
    const write = Promise.resolve(this.store.save(this.memory));
    write.catch((err) => this.logger.warn(`Aruba Instant: writing /data failed (${err?.message})`));
    return write;
  }

  /** Writes /data and waits for it, bounded: for what must be kept before going on. */
  async saveNow(ms = TIMINGS.dataWait) {
    if (this.memoryState !== 'loaded') throw new Error('/data unreadable');
    await this.bounded(this.store.save(this.memory), ms);
  }

  // --- Lifecycle -----------------------------------------------------------------

  /**
   * Connected to Gladys (the first time and after every reconnection): the
   * configuration is read; when that fails, it is tried again, spaced (5 s,
   * 15 s, 30 s, then every minute), without end, the status saying so.
   */
  async connectedWith(getConfig) {
    const seq = ++this.connectSeq;
    this.timers.clearTimeout(this.configTimer);
    this.configTimer = undefined;
    let raw;
    try {
      raw = await getConfig();
    } catch (err) {
      if (seq !== this.connectSeq || this.closed) return;
      const wait =
        TIMINGS.configRetry[Math.min(this.configFailures, TIMINGS.configRetry.length - 1)];
      this.configFailures += 1;
      this.logger.warn(
        `Aruba Instant: reading the configuration failed (${err?.message ?? 'error'}); next try in ${Math.round(wait / 1000)} s`,
      );
      this.lastStatus = undefined;
      await this.setStatus(false, T.configUnread(Math.round(wait / 1000)));
      if (seq !== this.connectSeq || this.closed) return;
      this.configTimer = this.later(wait, () => {
        this.configTimer = undefined;
        this.connectedWith(getConfig).catch(() => this.logger.error('Aruba Instant: start failed'));
      });
      return;
    }
    if (seq !== this.connectSeq || this.closed) return;
    this.configFailures = 0;
    if (!this.started) {
      this.started = true;
      await this.start(raw);
      return;
    }
    await this.applyConfig(raw);
  }

  async configUpdated(raw = {}) {
    if (!this.started) {
      this.started = true;
      await this.start(raw);
      return;
    }
    await this.applyConfig(raw);
  }

  /** The same configuration keeps the session; options only keep it too; another one starts again. */
  async applyConfig(raw) {
    const next = normalizeConfig(raw);
    if (sameConfig(next, this.config)) {
      this.raw = { ...(raw ?? {}) };
      // Gladys may have restarted: what it keeps in memory only is sent again
      // (status, Discovery, badges), never an old value as a new one.
      this.lastStatus = undefined;
      this.discoveredKey = undefined;
      this.transports.clear();
      this.published.clear();
      this.refreshCreated();
      await this.publishDiscovery();
      await this.showStatus();
      await this.publishTransports();
      return;
    }
    if (sameSession(next, this.config)) {
      // Options only (tracked addresses, delays, language): the session goes on.
      this.raw = { ...(raw ?? {}) };
      this.config = next;
      this.discoveredKey = undefined;
      for (const mac of this.lastSeen.keys())
        if (!next.macs.includes(mac)) this.lastSeen.delete(mac);
      await this.publishDiscovery();
      if (this.online && !this.reading) {
        const interval = this.readInterval();
        this.scheduleRead(
          this.generation,
          clamp(this.lastReadMono + interval - this.mono(), 0, interval),
        );
      }
      await this.showStatus();
      return;
    }
    this.logger.info('Aruba Instant: configuration changed, starting again');
    await this.start(raw);
  }

  /**
   * A new session. The first read is `tick`'s to time: never sooner than the
   * interval after the last read (this run, or /data after a restart), nor
   * during a pause; another address or account reads at once.
   */
  async start(raw = {}) {
    this.stop();
    const generation = this.generation;
    this.raw = { ...(raw ?? {}) };
    const previous = this.config;
    this.config = normalizeConfig(raw);
    await this.loadMemory();
    if (!this.current(generation)) return;
    const c = this.config;
    const accountChanged =
      previous.address !== undefined &&
      (previous.address !== c.address ||
        previous.username !== c.username ||
        previous.password !== c.password);
    if (accountChanged) this.lastReadMono = -Infinity;
    // Other credentials saved while running: the refusal kept was the old ones'.
    if (accountChanged && this.memory.refused) {
      this.memory.refused = null;
      this.saveSoon().catch(() => {});
    }
    if (previous.address !== c.address) {
      this.aps = { aps: [], unnamed: 0, complete: true, overflow: false };
      this.clients = undefined;
      this.lastSeen.clear();
      this.firstClientsAt = undefined;
      this.knownAps.clear();
      this.clientNames.clear();
    }
    this.abort = new AbortController();
    this.online = false;
    this.lastError = undefined;
    this.failures = 0;
    this.pinError = undefined;
    this.lastStatus = undefined;
    this.discoveredKey = undefined;
    this.transports.clear();
    this.refreshCreated();
    this.adoptConfigPin();
    this.blocked = this.refusalKept();
    if (c.error) {
      await this.showStatus();
      return;
    }
    await this.publishDiscovery();
    await this.showStatus();
    if (!this.current(generation)) return;
    this.scheduleRead(generation, 0);
  }

  /** The reads and the timers of this run end (a session open is logged out, bounded). */
  stop({ shutdown = false } = {}) {
    this.generation += 1;
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    this.abort.abort();
    this.online = false;
    this.reading = false;
    if (shutdown) {
      this.closed = true;
      this.timers.clearTimeout(this.configTimer);
      this.timers.clearTimeout(this.memoryTimer);
      this.memoryTimer = undefined;
      this.configTimer = undefined;
    }
  }

  /** The container stops: reads end, open sessions are logged out, /data keeps the last state. */
  async shutdown() {
    this.stop({ shutdown: true });
    // A read cut by the stop logs its session out from its own `finally`.
    await new Promise((r) => setImmediate(r));
    if (this.logouts.size > 0) {
      await this.bounded(Promise.allSettled([...this.logouts]), TIMINGS.shutdownWait).catch(
        () => {},
      );
    }
    if (this.memoryState === 'loaded') await this.saveNow().catch(() => {});
  }

  current(generation) {
    return generation === this.generation && !this.closed;
  }

  pauseLeft() {
    return Math.max(0, this.pauseEnd - this.mono());
  }

  paused() {
    return this.pauseLeft() > 0;
  }

  // --- Pin, account, refusal -------------------------------------------------------

  /** The pin of the configuration's address: the field typed by the user, else /data. */
  pin(address = this.config.address) {
    if (address === this.config.address && this.config.fingerprint) return this.config.fingerprint;
    return this.memory.pins[address];
  }

  /** A fingerprint typed in the configuration is kept in /data (it is the pin from then on). */
  adoptConfigPin() {
    const { address, fingerprint } = this.config;
    if (!address || !fingerprint || this.memory.pins[address] === fingerprint) return;
    this.memory.pins[address] = fingerprint;
    this.saveSoon().catch(() => {});
  }

  refusalKept() {
    const r = this.memory.refused;
    const c = this.config;
    if (!r || r.address !== c.address || c.error) return false;
    return accountMark(r.salt, c.username, c.password) === r.mark;
  }

  /** The account was refused at the login (the AP's envelope): kept, never tried alone. */
  refuseAccount(client) {
    const c = this.config;
    if (
      client.username !== c.username ||
      client.password !== c.password ||
      `${client.host}:${client.port}` !== c.address
    ) {
      return;
    }
    if (this.blocked) return;
    this.blocked = true;
    this.logger.warn(
      'Aruba Instant: the user name or password was refused; waiting for other ones or the Test button',
    );
    const salt = newSalt();
    this.memory.refused = {
      address: c.address,
      salt,
      mark: accountMark(salt, c.username, c.password),
    };
    this.saveSoon().catch(() => {});
  }

  /** A login taken: a refusal kept is erased. */
  clearRefusal() {
    this.blocked = false;
    if (this.memory.refused) {
      this.memory.refused = null;
      this.saveSoon().catch(() => {});
    }
  }

  /**
   * A client of one master AP: its address, pin and account are those of the
   * configuration when it is built, for its whole life.
   */
  newClient(signal, c = this.config) {
    return createAruba({
      host: c.host,
      port: c.port,
      pin: this.pin(c.address),
      username: c.username,
      password: c.password,
      request: this.request,
      signal,
    });
  }

  // --- Reading -------------------------------------------------------------------

  readInterval() {
    return this.config.pollInterval * 1000;
  }

  scheduleRead(generation, ms) {
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = this.later(ms, () => {
      this.readTimer = undefined;
      if (this.current(generation)) {
        this.tick(generation).catch((err) =>
          this.logger.error(`Aruba Instant loop: ${err?.message}`),
        );
      }
    });
  }

  /** Records the time of a read before it leaves (in /data at most once a minute). */
  noteAttempt() {
    const now = this.mono();
    this.lastReadMono = now;
    if (this.memoryState !== 'loaded') return;
    if (now - this.lastAttemptSaved < TIMINGS.attemptWriteEvery) return;
    this.lastAttemptSaved = now;
    this.memory.lastReadAt = this.now();
    this.saveSoon().catch(() => {});
  }

  /** Why no read can leave now (nothing sent), or undefined. */
  readBlocker({ test = false } = {}) {
    if (this.config.error) return 'config';
    if (!this.pin()) return 'nopin';
    if (this.blocked && !test) return 'account';
    return undefined;
  }

  /**
   * One read of the loop (or of the Test button, `test`: a refused account is
   * tried once). Resolves { ok, aps } or { err }.
   */
  async tick(generation, { test = false } = {}) {
    if (!this.current(generation) || this.reading) return { busy: true };
    if (this.readBlocker({ test })) {
      this.online = false;
      await this.showStatus();
      await this.publishTransports();
      return { blocked: true };
    }
    if (this.paused()) {
      await this.showStatus();
      this.scheduleRead(generation, this.pauseLeft());
      return { paused: true };
    }
    // Never sooner than the interval after the last read, whoever made it.
    const early = this.lastReadMono + this.readInterval() - this.mono();
    if (early > 0 && !test) {
      this.scheduleRead(generation, early);
      return { early: true };
    }
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    this.reading = true;
    const client = this.newClient(this.abort.signal);
    const previousRead = this.lastReadMono;
    this.noteAttempt();
    let read;
    try {
      read = await this.readCycle(client, generation);
    } catch (err) {
      // A certificate refused at the handshake: nothing reached the AP, so it
      // does not count as a read.
      if (err?.kind === 'pin' || err?.kind === 'nopin') this.lastReadMono = previousRead;
      if (this.current(generation)) await this.fail(generation, err, client);
      return { err };
    } finally {
      if (this.current(generation)) this.reading = false;
    }
    if (!this.current(generation)) return { err: new ArubaError('aborted', 'stopped') };
    // A login taken: a refusal kept (this account, or one before it) is erased.
    if (this.blocked || this.memory.refused) this.clearRefusal();
    await this.takeRead(read);
    this.scheduleRead(generation, this.readInterval());
    return { ok: true, aps: read.aps.aps.length };
  }

  /** Login, the two show commands, logout (always, after a login). */
  async readCycle(client, generation) {
    const sid = await client.login();
    try {
      const aps = apsOf(await client.show(sid, SHOW_COMMANDS.APS));
      if (!this.current(generation)) throw new ArubaError('aborted', 'stopped');
      let clients;
      let clientsError;
      try {
        clients = clientsOf(await client.show(sid, SHOW_COMMANDS.CLIENTS));
      } catch (err) {
        if (FATAL.includes(err?.kind)) throw err;
        // The client list is secondary: its failure leaves the presence unknown.
        if (pausing(err)) this.pause(err);
        clientsError = err;
        this.logger.debug?.(`Aruba Instant: client list not read (${err?.message})`);
      }
      return { aps, clients, clientsError };
    } finally {
      this.logout(client, sid);
    }
  }

  /** Closes a session, bounded, never on the stop signal (a stopped read still logs out). */
  logout(client, sid) {
    const done = client
      .logout(sid, { signal: undefined, timeout: TIMINGS.logoutTimeout })
      .catch((err) => this.logger.debug?.(`Aruba Instant: logout not taken (${err?.message})`))
      .finally(() => this.logouts.delete(done));
    this.logouts.add(done);
    return done;
  }

  retryDelay(err) {
    if (pausing(err)) {
      return clamp(
        err.retryAfter ?? TIMINGS.rateLimitMin,
        TIMINGS.rateLimitMin,
        TIMINGS.rateLimitMax,
      );
    }
    const backoff = Math.min(
      TIMINGS.retryMax,
      TIMINGS.retryMin * 2 ** Math.max(0, this.failures - 1),
    );
    return Math.max(backoff, this.readInterval());
  }

  /** A 429 or a 5xx: every read waits (bounded, kept in /data). */
  pause(err) {
    const delay = this.retryDelay(err);
    this.pauseEnd = Math.max(this.pauseEnd, this.mono() + delay);
    this.memory.pausedUntil = this.now() + delay;
    this.saveSoon().catch(() => {});
    return delay;
  }

  async fail(generation, err, client) {
    this.online = false;
    this.lastError = err;
    if (err?.kind === 'denied') {
      this.refuseAccount(client);
      if (this.readBlocker()) {
        await this.showStatus();
        await this.publishTransports();
        return;
      }
    }
    if (err?.kind === 'pin' || err?.kind === 'nopin') this.pinError = err;
    this.failures += 1;
    const delay = pausing(err) ? this.pause(err) : this.retryDelay(err);
    if (err instanceof ArubaError) {
      this.logger.warn(
        `Aruba Instant: ${err.message} (next read in ${Math.round(delay / 1000)} s)`,
      );
    } else {
      this.logger.error('Aruba Instant: unexpected failure', err);
    }
    await this.showStatus();
    await this.publishTransports();
    if (this.current(generation)) this.scheduleRead(generation, delay);
  }

  /** A read done: online, presence times, Discovery, states, status. */
  async takeRead({ aps, clients, clientsError }) {
    const wasOnline = this.online;
    const now = this.mono();
    this.aps = aps;
    this.clients = clients;
    this.clientsError = clientsError;
    this.readAt = now;
    this.online = true;
    this.failures = 0;
    this.lastError = undefined;
    this.pinError = undefined;
    for (const ap of aps.aps) if (ap.serial) this.knownAps.set(ap.serial, ap.name);
    if (clients) {
      // The away delay of a never-seen address counts from the first COMPLETE list.
      if (this.firstClientsAt === undefined && clients.complete) this.firstClientsAt = now;
      for (const mac of this.config.macs) {
        const seen = clients.clients.get(mac);
        if (!seen) continue;
        this.lastSeen.set(mac, now);
        if (seen.name) this.clientNames.set(mac, seen.name);
      }
    }
    if (!wasOnline) this.logger.info('Aruba Instant: connected');
    await this.publishDiscovery();
    await this.publishStates();
    await this.showStatus();
    await this.publishTransports();
  }

  // --- Discovery, states, badges, status ------------------------------------------

  devices() {
    const language = this.config.language;
    const out = [buildDevice(this.gladys, 'cluster', { id: CLUSTER_ID }, { language })];
    for (const [serial, name] of this.knownAps) {
      out.push(buildDevice(this.gladys, 'ap', { id: serial, name }, { language }));
    }
    for (const mac of this.config.macs) {
      out.push(
        buildDevice(
          this.gladys,
          'client',
          { id: mac, name: this.clientNames.get(mac) },
          { language },
        ),
      );
    }
    return out;
  }

  async publishDiscovery() {
    if (this.config.error || this.closed) return;
    if (!this.online && this.knownAps.size === 0) return;
    const devices = this.devices();
    const key = JSON.stringify(devices);
    if (key === this.discoveredKey) return;
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.discoveredKey = key;
    } catch (err) {
      this.logger.warn(`Aruba Instant: publishing the Discovery failed (${err?.message})`);
    }
  }

  /**
   * The presence of a tracked address now: 1 seen in this read, or within the
   * away delay; 0 not seen for longer in a complete list; undefined otherwise.
   */
  presenceOf(mac) {
    const list = this.clients;
    if (!list) return undefined;
    if (list.clients.has(mac)) return 1;
    if (!list.complete) return undefined;
    const delay = this.config.awayDelay * 60_000;
    const seen = this.lastSeen.get(mac);
    const now = this.readAt;
    if (seen !== undefined) return now - seen < delay ? 1 : 0;
    // Never seen since the start: away only once a full delay of lists missed it.
    return now - this.firstClientsAt >= delay ? 0 : undefined;
  }

  /** The values of this read for the created features; never a stale value as new. */
  collectStates() {
    const states = [];
    const add = (id, value) => {
      if (value === undefined || !Number.isFinite(value) || !this.created.has(id)) return;
      states.push({ device_feature_external_id: id, state: value });
    };
    const { aps, complete } = this.aps;
    const cluster = idsOf(this.gladys, 'cluster', CLUSTER_ID);
    // An incomplete list (a row not read, too many APs) undercounts: unknown.
    add(cluster.feature(FEATURES.APS_ONLINE), complete ? aps.length : undefined);
    if (this.clients) add(cluster.feature(FEATURES.CLIENTS), this.clients.total);
    const read = new Map(aps.filter((a) => a.serial).map((a) => [a.serial, a]));
    for (const serial of new Set([...this.knownAps.keys(), ...this.createdIds('ap')])) {
      const ids = idsOf(this.gladys, 'ap', serial);
      const ap = read.get(serial);
      if (ap) {
        add(ids.feature(FEATURES.AP_ONLINE), 1);
        add(ids.feature(FEATURES.AP_CLIENTS), ap.clients);
      } else if (complete) {
        // Not in a complete list of the cluster: offline. Its clients: unknown.
        add(ids.feature(FEATURES.AP_ONLINE), 0);
      }
    }
    for (const mac of this.config.macs) {
      add(idsOf(this.gladys, 'client', mac).feature(FEATURES.PRESENCE), this.presenceOf(mac));
    }
    return states;
  }

  /** The ids of the created devices of a kind. */
  createdIds(kind) {
    const out = [];
    for (const device of this.gladys.devices ?? []) {
      const parsed = parseExternalId(this.gladys, device?.external_id);
      if (parsed?.kind === kind && parsed.feature === null) out.push(parsed.id);
    }
    return out;
  }

  /**
   * Only what changed (or an unchanged value older than 30 min), within 240
   * states a minute; what does not fit goes at the next read, in turn.
   */
  async publishStates() {
    if (this.config.error || this.closed) return;
    const now = this.mono();
    const all = this.collectStates().filter((s) => {
      const last = this.published.get(s.device_feature_external_id);
      return !last || last.value !== s.state || now - last.at >= TIMINGS.stateHeartbeat;
    });
    if (all.length === 0) return;
    this.stateWindow = this.stateWindow.filter((t) => now - t < 60_000);
    const room = LIMITS.statesPerMinute - this.stateWindow.length;
    if (room <= 0) return;
    const start = this.stateCursor % all.length;
    const states = [...all.slice(start), ...all.slice(0, start)].slice(0, room);
    this.stateCursor = start + states.length;
    try {
      await this.gladys.publishChangedStates(states, { heartbeat: TIMINGS.stateHeartbeat });
      for (const s of states) {
        this.stateWindow.push(now);
        this.published.set(s.device_feature_external_id, { value: s.state, at: now });
      }
    } catch (err) {
      this.logger.warn(`Aruba Instant: sending the states failed (${err?.message})`);
    }
  }

  /** The badge of each created device: unreachable while the AP is not read. */
  async publishTransports() {
    if (this.config.error || this.closed) return;
    const out = [];
    const serials = new Set(this.aps.aps.map((a) => a.serial).filter(Boolean));
    for (const device of this.gladys.devices ?? []) {
      const parsed = parseExternalId(this.gladys, device?.external_id);
      if (!parsed || parsed.feature !== null) continue;
      let badge = { transport: DEVICE_TRANSPORTS.LOCAL };
      if (!this.online) badge = { transport: DEVICE_TRANSPORTS.UNREACHABLE };
      else if (parsed.kind === 'ap' && !serials.has(parsed.id)) {
        badge = { transport: DEVICE_TRANSPORTS.LOCAL, degraded: true, message: T.badge.missing };
      }
      const key = JSON.stringify(badge);
      if (this.transports.get(device.external_id) === key) continue;
      this.transports.set(device.external_id, key);
      out.push({ external_id: device.external_id, ...badge });
    }
    if (out.length === 0) return;
    await this.gladys
      .publishTransports(out)
      .catch((err) => this.logger.warn(`Aruba Instant: badges failed (${err?.message})`));
  }

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message ?? null]);
    if (key === this.lastStatus) return;
    this.lastStatus = key;
    await this.gladys
      .setConnectionStatus(connected, message)
      .catch((err) =>
        this.logger.warn(`Aruba Instant: setConnectionStatus failed (${err?.message})`),
      );
  }

  /** The status from what is known now (one text, bounded). */
  statusText() {
    const c = this.config;
    const parts = [];
    let connected = false;
    if (c.error) parts.push(T.configError(c.error, c.errorAt));
    else if (this.pinError?.kind === 'pin') parts.push(T.pinChanged(this.pinError.fingerprint));
    else if (!this.pin()) parts.push(T.noPin);
    else if (this.blocked) parts.push(T.accountRefused);
    else if (this.paused()) parts.push(T.paused(Math.ceil(this.pauseLeft() / 60_000)));
    else if (this.online) {
      connected = true;
      const macs = c.macs;
      parts.push(
        T.connected({
          aps: this.aps.aps.length,
          clients: this.clients?.total ?? '?',
          tracked: macs.length,
          present: macs.filter((m) => this.presenceOf(m) === 1).length,
          interval: c.pollInterval,
        }),
      );
      if (!this.clients) parts.push(T.clientsUnread(this.clientsError));
      else if (!this.clients.complete) parts.push(T.incomplete);
      if (this.aps.unnamed > 0) parts.push(T.unnamed(this.aps.unnamed));
      if (this.aps.overflow || this.clients?.overflow) parts.push(T.overflow);
    } else if (this.lastError) parts.push(T.failure(this.lastError));
    else parts.push(T.connecting);
    if (this.memoryState === 'unreadable') parts.push(T.dataUnreadable);
    return { connected, message: T.join(parts) };
  }

  async showStatus() {
    if (this.closed) return;
    const { connected, message } = this.statusText();
    await this.setStatus(connected, message);
  }

  /** A promise not awaited: its failure is logged. */
  background(promise) {
    promise?.catch?.((err) => this.logger.warn(`Aruba Instant: ${err?.message}`));
  }

  // --- Devices created by the user -------------------------------------------------

  refreshCreated() {
    this.created = new Set(
      (this.gladys.devices ?? []).flatMap((d) => (d.features ?? []).map((f) => f.external_id)),
    );
  }

  /**
   * A device created (or updated): the SDK forgot its values, so they are sent
   * again, from the last read only if it is recent (never an old value as new).
   */
  async deviceCreated(device) {
    this.refreshCreated();
    for (const f of device?.features ?? []) {
      this.created.add(f.external_id);
      this.published.delete(f.external_id);
    }
    if (device?.external_id) this.transports.delete(device.external_id);
    if (this.online && this.mono() - this.readAt <= this.readInterval()) await this.publishStates();
    await this.publishTransports();
  }

  async deviceDeleted(device) {
    this.refreshCreated();
    if (device?.external_id) this.transports.delete(device.external_id);
  }

  /** The Scan button: the Discovery again; never a read sooner than the interval after the last one. */
  async scan() {
    this.discoveredKey = undefined;
    await this.publishDiscovery();
    if (this.reading || this.mono() - this.lastReadMono < this.readInterval()) return;
    await this.tick(this.generation);
  }

  /** Every feature is read only: nothing is ever sent to the APs. */
  async setValue() {
    throw new Error(word(T.readOnly, this.config.language));
  }

  // --- Buttons of the configuration screen ------------------------------------------

  async testConnection() {
    await this.loadMemory();
    const now = this.mono();
    if (this.lastTest && now - this.lastTest.at < TIMINGS.testSpacing) return this.lastTest.result;
    const result = await this.runTest();
    this.lastTest = { at: this.mono(), result };
    return result;
  }

  async runTest() {
    const c = this.config;
    if (c.error) return T.configError(c.error, c.errorAt);
    const pin = this.pin();
    try {
      if (!pin) {
        const fp = await this.readFingerprint({ host: c.host, port: c.port });
        return T.test.noPin(fp);
      }
    } catch (err) {
      return T.failure(err);
    }
    if (this.paused()) {
      const { message } = this.statusText();
      return T.test.paused(message, Math.ceil(this.pauseLeft() / 1000));
    }
    if (this.reading) return T.test.reading;
    const wait = this.lastReadMono + this.readInterval() - this.mono();
    if (wait > 0 && !this.blocked) {
      const { message } = this.statusText();
      return T.test.waiting(message, Math.ceil(wait / 1000));
    }
    const result = await this.tick(this.generation, { test: true });
    if (result.ok) return T.test.ok(result.aps);
    if (result.err?.kind === 'denied') return T.accountRefused;
    if (result.err) return T.failure(result.err);
    return this.statusText().message;
  }

  /**
   * "Trust the certificate", in two clicks: the first shows the fingerprint
   * seen (nothing else is sent), the second (within 2 min, the same one seen
   * again) pins it. The first pin and a changed certificate alike.
   */
  async trustCertificate() {
    await this.loadMemory();
    const c = this.config;
    const target = parseAddress(this.raw.host);
    if (target.error) return T.configError(target.error);
    let fp;
    try {
      fp = await this.readFingerprint({ host: target.host, port: target.port });
    } catch (err) {
      return T.failure(err);
    }
    const current = this.pin(target.key);
    if (fp === current) return T.trust.same(fp);
    if (c.fingerprint && target.key === c.address) return T.trust.typed(fp);
    const pending = this.pendingTrust;
    if (
      !pending ||
      pending.address !== target.key ||
      pending.fp !== fp ||
      this.mono() - pending.at > TIMINGS.trustWindow
    ) {
      this.pendingTrust = { address: target.key, fp, at: this.mono() };
      return T.trust.confirm(fp, current === undefined, target.key);
    }
    this.pendingTrust = undefined;
    if (this.memoryState !== 'loaded') return T.pinNotKept(fp);
    const before = this.memory.pins[target.key];
    this.memory.pins[target.key] = fp;
    try {
      await this.saveNow();
    } catch {
      if (before === undefined) delete this.memory.pins[target.key];
      else this.memory.pins[target.key] = before;
      return T.pinNotKept(fp);
    }
    this.logger.info('Aruba Instant: certificate trusted (two clicks)');
    this.lastReadMono = -Infinity;
    this.background(this.start(this.raw));
    return T.trust.done(fp);
  }
}
