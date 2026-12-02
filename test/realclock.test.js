// -----------------------------------------------------------------------------
// The real clock against the simulated master AP: the period of the reads
// measured (20 times faster, wide margins: a timer is late under load, never
// early), every session logged out, and nothing sent after the shutdown.
// The app is stopped in t.after.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { ArubaApp } from '../src/app.js';
import { registerHandlers } from '../src/handlers.js';
import { memoryStore } from '../src/store.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';
import { PASSWORD, USER, fakeAruba } from './helpers/fakeAruba.js';
import { allCreated, waitFor, within } from './helpers/setup.js';

async function start(t, { speed = 20, config = {} } = {}) {
  const ar = await fakeAruba();
  t.after(() => ar.close());
  const clock = realClock({ speed });
  t.after(() => clock.close());
  const raw = {
    host: ar.address,
    username: USER,
    password: PASSWORD,
    poll_interval: 30,
    ...config,
  };
  const gladys = createFakeGladys({ config: raw, devices: allCreated() });
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const app = new ArubaApp({
    gladys,
    logger,
    store: memoryStore({ pins: { [ar.address]: ar.fingerprint } }),
    now: clock.now,
    mono: clock.monotonic,
    timers: clock.timers,
  });
  registerHandlers(gladys, app, logger);
  t.after(() => app.shutdown());
  return { ar, clock, gladys, app };
}

test('real clock x20: the reads come at the interval (30 s), measured; sessions closed', async (t) => {
  const { ar, clock, gladys, app } = await start(t);
  const spy = spyOn(app, 'readCycle', clock);
  t.after(() => spy.restore());
  await within(gladys.connect(), 'connect');
  const gaps = await measurePeriod(spy, { count: 4, period: 30_000 });
  assert.equal(gaps.length, 3);
  await waitFor(() => ar.logouts === ar.logins, 'every session logged out');
});

test('real clock: shutdown leaves no timer: no request after it', async (t) => {
  const { ar, gladys, app } = await start(t);
  await within(gladys.connect(), 'connect');
  await waitFor(() => app.online, 'online', 6000);
  await app.shutdown();
  const asked = ar.requests.length;
  await new Promise((r) => setTimeout(r, 2500));
  assert.equal(ar.requests.length, asked);
  assert.equal(ar.sessions.size, 0);
});
