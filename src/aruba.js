// -----------------------------------------------------------------------------
// The REST API of the master Instant AP, as the "Aruba Instant 8.x REST API
// Guide" (HPE, 8.10 and 8.12; not read: its PDF answers 403) is cited for, the
// field names confirmed by PowerArubaIAP (Apache-2.0, nothing copied): HTTPS
// on port 4343, enabled on the AP by the CLI command `allow-rest-api`.
//
//   POST /rest/login      {"user": ..., "passwd": ...}  -> {"Status": "Success", "sid": ...}
//   GET  /rest/show-cmd?iap_ip_addr=<ip>&cmd=<show command>&sid=<sid>
//                         -> {"Status": "Success", "Command output": "<text of the CLI>"}
//   POST /rest/logout     {"sid": ...}   (the guide, as cited; not read: the PDF answers 403)
//   GET  /rest/logout?sid=<sid>          (PowerArubaIAP, Disconnect-ArubaIAP): sent once
//                         when the POST was not taken (404/405/400, "Failed")
//
// READ ONLY: the client sends only the two show commands of SHOW_COMMANDS
// (any other text is refused before a byte leaves); no configuration
// command, no action, no reboot exists here.
//
// TLS: an Instant AP shows a self-signed certificate. The CA check is
// replaced by a pin: every connection is a bare TLS handshake first; the
// certificate seen is compared with the pinned SHA-256 fingerprint BEFORE
// anything is written or read. A mismatch closes the socket: the password
// never reaches another server. Then one HTTP request is written on that
// socket (`createConnection`, no agent, `Connection: close`): one request per
// connection, never a pipeline. There is no pin without the user: the first
// one comes from the fingerprint typed in the configuration or from two
// clicks on "Trust the certificate". `rejectUnauthorized: false` is set on
// these connections only, never for the process.
//
// Secrets: the password travels only in the body of the login; the session
// id travels in the query of the show commands. Neither is logged nor put in
// an error: errors never carry the path, a body nor the text of the AP.
// Redirections are never followed.
// -----------------------------------------------------------------------------

import http from 'node:http';
import tls from 'node:tls';
import { macOf } from './config.js';
import { LIMITS, PATHS, SHOW_COMMANDS, TIMINGS } from './constants.js';

export class ArubaError extends Error {
  /**
   * @param {'nopin'|'pin'|'denied'|'busy'|'unauth'|'forbidden'|'notfound'|'rate'|'server'|'redirect'|'failed'|'network'|'timeout'|'size'|'format'|'aborted'} kind
   *   denied: the AP refused the user name or password at the login (its envelope);
   *   busy: the login was refused for another reason (sessions); failed: a show
   *   command answered "not done" (session expired, command not taken).
   * @param {string} message never a secret, never a path
   * @param {{ status?: number, sent?: boolean, retryAfter?: number, fingerprint?: string }} details
   */
  constructor(kind, message, { status, sent = false, retryAfter, fingerprint } = {}) {
    super(message);
    this.name = 'ArubaError';
    this.kind = kind;
    this.status = status;
    this.sent = sent || status !== undefined;
    this.retryAfter = retryAfter;
    this.fingerprint = fingerprint;
  }
}

const NETWORK = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  ETIMEDOUT: 'connection timed out',
  EPIPE: 'connection closed',
};

const networkError = (err, sent) =>
  err instanceof ArubaError
    ? err
    : new ArubaError('network', NETWORK[err?.code] ?? 'network error', { sent });

/** Retry-After (seconds, decimals accepted) -> ms, or undefined (an HTTP date: the default pause). */
export function retryAfterOf(value) {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim();
  if (/^\d{1,9}(\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000);
  return undefined;
}

export const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

/**
 * A TLS connection whose certificate is the pinned one; nothing is written nor
 * read before the check. Without a pin: refused (nothing sent).
 */
export function connectPinned({ host, port, pin, timeout = TIMINGS.connectTimeout, signal }) {
  return new Promise((resolve, reject) => {
    if (!pin) {
      reject(new ArubaError('nopin', 'certificate not pinned'));
      return;
    }
    let done = false;
    const socket = tls.connect({
      host,
      port,
      // Self-signed: the CA check cannot pass; the pin below replaces it, on
      // this connection only (never for the whole process).
      rejectUnauthorized: false,
    });
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeListener('secureConnect', onSecure);
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        resolve(socket);
      }
    };
    const onAbort = () => finish(new ArubaError('aborted', 'stopped'));
    const onSecure = () => {
      const seen = socket.getPeerCertificate()?.fingerprint256;
      if (seen !== pin) {
        finish(
          new ArubaError('pin', 'the certificate of the AP changed', {
            fingerprint: typeof seen === 'string' && FINGERPRINT.test(seen) ? seen : undefined,
          }),
        );
        return;
      }
      finish();
    };
    const timer = setTimeout(
      () => finish(new ArubaError('timeout', 'no TLS connection within the delay')),
      timeout,
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once('secureConnect', onSecure);
    socket.on('error', (err) => finish(networkError(err, false)));
  });
}

/** The fingerprint of the certificate the AP shows (a bare handshake: nothing is sent). */
export function readFingerprint({ host, port, timeout = TIMINGS.connectTimeout }) {
  return new Promise((resolve, reject) => {
    let done = false;
    const socket = tls.connect({ host, port, rejectUnauthorized: false });
    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const timer = setTimeout(
      () => finish(new ArubaError('timeout', 'no TLS connection within the delay')),
      timeout,
    );
    socket.once('secureConnect', () => {
      const seen = socket.getPeerCertificate()?.fingerprint256;
      if (typeof seen === 'string' && FINGERPRINT.test(seen)) finish(undefined, seen);
      else finish(new ArubaError('format', 'no certificate shown'));
    });
    socket.on('error', (err) => finish(networkError(err, false)));
  });
}

/**
 * One request on a pinned connection; resolves { status, headers, body }.
 * Never follows a redirection; the answer is cut beyond `maxBytes`. Before
 * the first byte only the whole delay (`timeout`) counts (the AP runs the CLI
 * command first, which can take seconds); once the answer has started, no
 * byte for `idleTimeout` cuts it (a frozen read).
 */
export async function pinnedRequest({
  host,
  port,
  pin,
  method,
  path,
  json,
  timeout = TIMINGS.readTimeout,
  idleTimeout = TIMINGS.idleTimeout,
  maxBytes = LIMITS.smallBytes,
  signal,
}) {
  const started = performance.now();
  const socket = await connectPinned({
    host,
    port,
    pin,
    timeout: Math.min(timeout, TIMINGS.connectTimeout),
    signal,
  });
  const left = Math.max(1, timeout - (performance.now() - started));
  return new Promise((resolve, reject) => {
    let settled = false;
    let sent = false;
    let idle;
    let req;
    const settle = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(idle);
      signal?.removeEventListener('abort', onAbort);
      req?.destroy();
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const onAbort = () => settle(new ArubaError('aborted', 'stopped', { sent }));
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(
        () => settle(new ArubaError('timeout', 'the AP stopped answering', { sent })),
        idleTimeout,
      );
    };
    const headers = { Accept: 'application/json', Connection: 'close' };
    let body;
    if (json !== undefined) {
      body = JSON.stringify(json);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const timer = setTimeout(
      () => settle(new ArubaError('timeout', 'no answer within the delay', { sent })),
      left,
    );
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      // No agent: the verified socket is the connection (never `agent: false`).
      req = http.request({ host, port, method, path, headers, createConnection: () => socket });
    } catch {
      settle(new ArubaError('format', 'request not built'));
      return;
    }
    req.on('response', (res) => {
      armIdle();
      const declared = Number(res.headers['content-length']);
      if (Number.isFinite(declared) && declared > maxBytes) {
        settle(new ArubaError('size', 'answer too large', { status: res.statusCode }));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          settle(new ArubaError('size', 'answer too large', { status: res.statusCode }));
          return;
        }
        chunks.push(chunk);
        armIdle();
      });
      res.on('end', () =>
        settle(undefined, {
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res.on('error', (err) => settle(networkError(err, true)));
    });
    req.on('error', (err) => settle(networkError(err, sent)));
    sent = true;
    req.end(body);
  });
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The `Status` envelope of the AP (`{"Status": "Success" | "Failed", ...}`), or undefined. */
const envelopeOf = (json) => (isObject(json) && typeof json.Status === 'string' ? json : undefined);

/** The error text of an envelope (several spellings in the guides), for a decision only: never shown. */
const errorTextOf = (env) => {
  for (const key of ['Error message', 'Error Message', 'error message', 'message', 'Message']) {
    if (typeof env?.[key] === 'string') return env[key];
  }
  return '';
};

/**
 * The JSON of an answer, or the ArubaError of its HTTP status. A 401/403 is
 * never judged here (the caller knows the route).
 */
export function parseAnswer({ status, headers = {}, body }) {
  let json;
  try {
    json = body ? JSON.parse(body) : undefined;
  } catch {
    json = undefined;
  }
  const at = { status };
  if (status >= 300 && status < 400)
    throw new ArubaError('redirect', `redirected (HTTP ${status})`, at);
  if (status === 429) {
    throw new ArubaError('rate', 'too many requests (HTTP 429)', {
      ...at,
      retryAfter: retryAfterOf(headers['retry-after']),
    });
  }
  if (status >= 500) throw new ArubaError('server', `HTTP ${status}`, at);
  return json;
}

const SID = /^[A-Za-z0-9+/=_.-]{8,256}$/;

/**
 * The login answer: a session id, or why not. The account is refused only
 * when the AP says so in its own envelope (`Status` not "Success") on the
 * login route; a 401/403 without it (a proxy, another server) is not a
 * refusal. A refusal that speaks of sessions (too many open) is not one
 * either.
 */
export function loginOf(answer) {
  const json = parseAnswer(answer);
  const env = envelopeOf(json);
  const { status } = answer;
  // HTTP 200 or 401 with the envelope: the AP's own answer to the account. A
  // 400 (bad JSON) or another status with it is a protocol error, not a refusal.
  if (env && env.Status !== 'Success' && (status === 200 || status === 401)) {
    if (/session/i.test(errorTextOf(env))) {
      throw new ArubaError('busy', 'login not taken (sessions)', { status });
    }
    throw new ArubaError('denied', 'user name or password refused', { status });
  }
  if (status === 401) throw new ArubaError('unauth', 'not taken (HTTP 401)', { status });
  if (status === 403) throw new ArubaError('forbidden', 'not allowed (HTTP 403)', { status });
  if (status === 404) throw new ArubaError('notfound', 'not found (HTTP 404)', { status });
  if (status < 200 || status >= 300) throw new ArubaError('format', `HTTP ${status}`, { status });
  if (!env || env.Status !== 'Success' || typeof env.sid !== 'string' || !SID.test(env.sid)) {
    throw new ArubaError('format', 'not an answer of an Instant AP', { status });
  }
  return env.sid;
}

/**
 * The text of a show command, or why not. Not "Success": `failed` (the
 * session expired, the command was not taken), never a refusal of the
 * account. When the AP echoes the command, it must be the one asked.
 */
export function showOf(answer, cmd) {
  const json = parseAnswer(answer);
  const { status } = answer;
  const env = envelopeOf(json);
  if (status === 401) throw new ArubaError('unauth', 'not taken (HTTP 401)', { status });
  if (status === 403) throw new ArubaError('forbidden', 'not allowed (HTTP 403)', { status });
  if (status === 404) throw new ArubaError('notfound', 'not found (HTTP 404)', { status });
  if (!env) throw new ArubaError('format', 'not an answer of an Instant AP', { status });
  if (env.Status !== 'Success') throw new ArubaError('failed', 'command not done', { status });
  if (status < 200 || status >= 300) throw new ArubaError('format', `HTTP ${status}`, { status });
  for (const key of ['CLI Command', 'Command']) {
    if (typeof env[key] === 'string' && env[key].trim().toLowerCase() !== cmd) {
      throw new ArubaError('format', 'not the answer of the command asked', { status });
    }
  }
  const text = env['Command output'] ?? env['Command Output'];
  if (typeof text !== 'string') throw new ArubaError('format', 'no command output', { status });
  return text;
}

// --- The text tables of the CLI ---------------------------------------------------------

/**
 * A table of the CLI: a header line, a line of dashes under each column
 * name, then one line per row, up to a blank line or a known summary line
 * (`Number of Clients   :3`, `Info timestamp :...`): never on another
 * "text :" line, which can be a name typed by a user ("Bob : tel"). The columns start where their dashes start
 * (the CLI pads every column): a value is the text between its start and the
 * next column's. A row whose text runs over a column start is not aligned:
 * counted in `skipped`, never read wrong.
 * @param {string} text
 * @param {string[]} required column names that make the table the one looked for
 * @returns {{ rows: Record<string,string>[], skipped: number, overflow: boolean, after: string[] }}
 */
const SUMMARY_LINE = /^(Number of Clients|Info timestamp)\s*:/;

export function tableOf(text, required, max) {
  if (typeof text !== 'string') throw new ArubaError('format', 'no command output');
  const lines = text.split('\n', LIMITS.lines).map((l) => l.replace(/\r$/, ''));
  for (let i = 0; i + 1 < lines.length; i += 1) {
    const header = lines[i];
    const dashes = lines[i + 1];
    if (header.length > LIMITS.lineLength || dashes.length > LIMITS.lineLength) continue;
    if (!/^[ -]*-[ -]*$/.test(dashes)) continue;
    const starts = [];
    for (const m of dashes.matchAll(/-+/g)) starts.push(m.index);
    const names = starts.map((s, k) => header.slice(s, starts[k + 1]).trim());
    if (!required.every((r) => names.includes(r))) continue;
    // Each name starts at its dashes (a space before it).
    if (starts.some((s) => s > 0 && header[s - 1] !== ' ')) continue;
    const rows = [];
    let skipped = 0;
    let overflow = false;
    let j = i + 2;
    for (; j < lines.length; j += 1) {
      const line = lines[j];
      if (line.trim() === '' || SUMMARY_LINE.test(line)) break;
      if (line.length > LIMITS.lineLength) {
        skipped += 1;
        continue;
      }
      const aligned = starts.every((s) => s === 0 || line.length <= s || line[s - 1] === ' ');
      if (!aligned) {
        skipped += 1;
        continue;
      }
      if (rows.length >= max) {
        overflow = true;
        continue;
      }
      rows.push(
        Object.fromEntries(names.map((n, k) => [n, line.slice(starts[k], starts[k + 1]).trim()])),
      );
    }
    // Every line left (bounded by LIMITS.lines): the summary can come after a blank line.
    return { rows, skipped, overflow, after: lines.slice(j) };
  }
  throw new ArubaError('format', 'table not found in the command output');
}

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
/** A name shown in Gladys: printable, no direction override, at most 64 characters; "--" is none. */
export function cleanName(v) {
  if (typeof v !== 'string') return undefined;
  const text = v
    .replace(BIDI, '')
    .replace(/[\p{Cc}\p{Cs}\p{Co}\p{Cn}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '' || text === '--' || text === '-') return undefined;
  return [...text].slice(0, LIMITS.nameLength).join('').trim();
}

const SERIAL = /^[A-Za-z0-9]{4,20}$/;
const COUNT = /^\d{1,5}$/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * The access points of `show aps` (run on the master: every AP of the
 * cluster). Identity: the serial number (`Serial #`), small letters; an AP
 * without a readable one is counted, never given a device.
 */
export function apsOf(text) {
  const table = tableOf(text, ['Name', 'IP Address', 'Mode'], LIMITS.aps);
  const aps = [];
  let unnamed = 0;
  for (const row of table.rows) {
    const serial = SERIAL.test(row['Serial #'] ?? '') ? row['Serial #'].toLowerCase() : undefined;
    const rawIp = row['IP Address'] ?? '';
    const ip = rawIp.replace(/\*$/, '');
    const ap = {
      serial,
      name: cleanName(row.Name),
      ip: IPV4.test(ip) ? ip : undefined,
      master: rawIp.endsWith('*'),
      clients: COUNT.test(row.Clients ?? '') ? Number(row.Clients) : undefined,
    };
    if (!serial) unnamed += 1;
    aps.push(ap);
  }
  return {
    aps,
    unnamed,
    complete: table.skipped === 0 && !table.overflow,
    overflow: table.overflow,
  };
}

/**
 * The clients of `show clients` (run on the master: every client of the
 * cluster), by MAC address. `complete` is false when a row could not be
 * read, when there are more than the limit, when the count the CLI gives
 * after the table is missing or differs from the rows read: then a tracked client not
 * seen is unknown, never "away".
 */
export function clientsOf(text) {
  const table = tableOf(text, ['MAC Address'], LIMITS.clients);
  const clients = new Map();
  let bad = 0;
  for (const row of table.rows) {
    const mac = macOf(row['MAC Address']);
    if (!mac) {
      bad += 1;
      continue;
    }
    clients.set(mac, { mac, name: cleanName(row.Name), ap: cleanName(row['Access Point']) });
  }
  const summary = table.after
    .map((l) => /^Number of Clients\s*:\s*(\d{1,6})\s*$/.exec(l))
    .find(Boolean);
  const counted = summary ? Number(summary[1]) : undefined;
  const complete =
    table.skipped === 0 &&
    bad === 0 &&
    !table.overflow &&
    counted !== undefined &&
    counted === table.rows.length;
  return {
    clients,
    total: counted,
    complete,
    overflow: table.overflow,
  };
}

// --- The client ----------------------------------------------------------------------

const ALLOWED = new Set(Object.values(SHOW_COMMANDS));

/**
 * A client of one master AP: its address, pin and account are frozen for the
 * client's life (a configuration saved meanwhile never sends its password
 * through an older client, nor an older password to another address).
 */
export function createAruba({ host, port, pin, username, password, request, signal }) {
  const send = request ?? pinnedRequest;
  return {
    host,
    port,
    pin,
    username,
    password,
    /** A new session: its id. */
    async login(o = {}) {
      const answer = await send({
        host,
        port,
        pin,
        method: 'POST',
        path: PATHS.login,
        json: { user: username, passwd: password },
        maxBytes: LIMITS.smallBytes,
        signal,
        ...o,
      });
      return loginOf(answer);
    },
    /** The text of one of the two show commands; anything else is refused, nothing sent. */
    async show(sid, cmd, o = {}) {
      if (!ALLOWED.has(cmd)) throw new ArubaError('format', 'command not allowed (read only)');
      const query = new URLSearchParams({ iap_ip_addr: host, cmd, sid })
        .toString()
        .replace(/\+/g, '%20');
      const answer = await send({
        host,
        port,
        pin,
        method: 'GET',
        path: `${PATHS.show}?${query}`,
        maxBytes: LIMITS.showBytes,
        signal,
        ...o,
      });
      return showOf(answer, cmd);
    },
    /**
     * Closes the session: `POST /rest/logout {"sid"}` (the guide, as cited);
     * when the AP does not take it (404/405/400, an envelope not "Success"),
     * one `GET /rest/logout?sid=` (the form PowerArubaIAP sends). A 3xx, 429
     * or 5xx, a timeout or a network error: nothing more. True when taken.
     */
    async logout(sid, o = {}) {
      const common = {
        host,
        port,
        pin,
        maxBytes: LIMITS.smallBytes,
        timeout: TIMINGS.logoutTimeout,
        signal,
        ...o,
      };
      const taken = (answer) => {
        const env = envelopeOf(parseAnswer(answer));
        return answer.status >= 200 && answer.status < 300 && (!env || env.Status === 'Success');
      };
      const posted = await send({ ...common, method: 'POST', path: PATHS.logout, json: { sid } });
      if (taken(posted)) return true;
      const query = new URLSearchParams({ sid }).toString();
      return taken(await send({ ...common, method: 'GET', path: `${PATHS.logout}?${query}` }));
    },
  };
}
