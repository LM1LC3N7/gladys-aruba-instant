// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys and the simulated Instant AP
// (test/helpers/fakeAruba.js), with the exact wiring of the container
// (src/handlers.js). The app's timers are virtual (the kit's testClock: they
// fire only on `advance`), the network is real (127.0.0.1): every wait on the
// network is bounded in real time, so a test fails, it never hangs.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ArubaApp } from '../../src/app.js';
import { KINDS } from '../../src/devices.js';
import { registerHandlers } from '../../src/handlers.js';
import { memoryStore } from '../../src/store.js';
import { testClock } from '../kit/clock.mjs';
import { PASSWORD, USER, fakeAruba } from './fakeAruba.js';

/** Real-time wait for a condition, bounded: throws (never hangs) after `timeout` ms. */
export async function waitFor(fn, what = 'the condition', timeout = 4000) {
  const end = performance.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A promise bounded in real time: rejects (never hangs) after `timeout` ms. */
export function within(promise, what = 'the promise', timeout = 6000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} never settled`)), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

export const pause = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Bounded in real time: runs the due virtual timers (advancing `step` ms each
 * turn) until `fn()` is true; throws (never hangs) after `timeout` real ms.
 */
export async function until(ctx, fn, what = 'the condition', { step = 0, timeout = 4000 } = {}) {
  const end = performance.now() + timeout;
  for (;;) {
    await ctx.clock.advance(step);
    const value = await fn();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** The loop is idle: no read in flight, the next one scheduled, no logout in flight. */
export const idle = (ctx, what = 'the loop idle') =>
  waitFor(
    () => !ctx.app.reading && ctx.app.readTimer !== undefined && ctx.app.logouts.size === 0,
    what,
  );

const PREFIX = 'ext:test-integration';

export const MAC1 = 'aabbcc000001';
export const MAC2 = 'aabbcc000002';
export const MAC3 = 'aabbcc000003';

/** A created device (as a user would create it from the Discovery). */
export function created(kind, id) {
  const ext = `${PREFIX}:${KINDS[kind].type}:${id}`;
  return {
    external_id: ext,
    name: `${kind} ${id}`,
    features: KINDS[kind].features.map(([key]) => ({ external_id: `${ext}:${key}`, name: key })),
  };
}

/** The devices of the default simulated cluster, all created. */
export const allCreated = () => [
  created('cluster', 'main'),
  created('ap', 'cnxx000001'),
  created('ap', 'cnxx000002'),
  created('client', MAC1),
  created('client', MAC3),
];

export async function setup(
  t,
  {
    server = {},
    config = {},
    memory,
    store,
    pinned = true,
    connect = true,
    devices = allCreated(),
    getConfig,
    request,
    clock = testClock(),
  } = {},
) {
  // A server given (`server.close`): the same AP for a second app (a restart).
  const ar = typeof server.close === 'function' ? server : await fakeAruba(server);
  if (ar !== server) t.after(() => ar.close());
  const kept =
    store ??
    memoryStore(
      memory === undefined ? (pinned ? { pins: { [ar.address]: ar.fingerprint } } : null) : memory,
    );
  const raw = {
    host: ar.address,
    username: USER,
    password: PASSWORD,
    tracked_macs: 'aa:bb:cc:00:00:01, AA-BB-CC-00-00-03',
    language: 'en',
    ...config,
  };
  const gladys = createFakeGladys({ config: raw, devices });
  if (getConfig) gladys.getConfig = getConfig;
  const logs = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((l) => [
      l,
      (...a) => logs.push(`${l}: ${a.map((x) => (x instanceof Error ? x.message : x)).join(' ')}`),
    ]),
  );
  const app = new ArubaApp({
    gladys,
    logger,
    store: kept,
    now: clock.now,
    mono: clock.monotonic,
    timers: clock.timers,
    request,
  });
  registerHandlers(gladys, app, logger);
  t.after(() => app.shutdown());
  const ctx = { ar, gladys, app, clock, store: kept, logs, raw };
  if (connect) await within(gladys.connect(), 'connect');
  return ctx;
}

/** Starts the app and waits for the first full read. */
export async function online(t, options = {}) {
  const ctx = await setup(t, options);
  await until(ctx, () => ctx.app.online, 'online');
  await idle(ctx);
  return ctx;
}

/** The last state published for a feature. */
export const stateOf = (ctx, kind, id, key) =>
  ctx.gladys.fake.lastState(`${PREFIX}:${KINDS[kind].type}:${id}:${key}`);

/** The text of the last connection status, in English. */
export const statusText = (ctx) => {
  const s = ctx.gladys.fake.connectionStatus;
  const m = s?.message;
  return typeof m === 'string' ? m : (m?.en ?? '');
};

/** Moves the virtual clock to the next read and waits for it to finish. */
export async function nextRead(ctx, ms = ctx.app.readInterval()) {
  const before = ctx.ar.count('POST /rest/login');
  await ctx.clock.advance(ms);
  await waitFor(() => ctx.ar.count('POST /rest/login') > before, 'the next login');
  await idle(ctx);
}
