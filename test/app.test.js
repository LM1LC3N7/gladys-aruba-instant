// -----------------------------------------------------------------------------
// The integration end to end: the SDK's fake Gladys, the simulated master AP
// over HTTPS on 127.0.0.1, virtual timers (they fire only on `advance`).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { certs } from './kit/certs.mjs';
import { memoryStore } from '../src/store.js';
import { FEATURES as F, TIMINGS } from '../src/constants.js';
import { PASSWORD, ap, client } from './helpers/fakeAruba.js';
import {
  MAC1,
  MAC3,
  created,
  idle,
  nextRead,
  online,
  pause,
  setup,
  stateOf,
  statusText,
  until,
  waitFor,
  within,
} from './helpers/setup.js';

const MIN = 60_000;

/** Every request the integration sent is one of the three routes of the guide, read only. */
const onlyReadRoutes = (ar) => {
  for (const r of ar.requests) {
    const ok =
      (r.method === 'POST' && (r.path === '/rest/login' || r.path === '/rest/logout')) ||
      (r.method === 'GET' && r.path === '/rest/logout') ||
      (r.method === 'GET' &&
        r.path === '/rest/show-cmd' &&
        ['show aps', 'show clients'].includes(r.query.cmd));
    assert.ok(ok, `${r.method} ${r.raw}`);
  }
};

test('a read: Discovery, states, a session closed by a logout; only show commands', async (t) => {
  const ctx = await online(t);
  const { ar, gladys } = ctx;
  const ids = gladys.fake.discoveredDevices.map((d) => d.external_id).sort();
  assert.deepEqual(ids, [
    'ext:test-integration:aruba-ap:cnxx000001',
    'ext:test-integration:aruba-ap:cnxx000002',
    'ext:test-integration:aruba-client:aabbcc000001',
    'ext:test-integration:aruba-client:aabbcc000003',
    'ext:test-integration:aruba-cluster:main',
  ]);
  assert.equal(stateOf(ctx, 'cluster', 'main', F.APS_ONLINE), 2);
  assert.equal(stateOf(ctx, 'cluster', 'main', F.CLIENTS), 2);
  assert.equal(stateOf(ctx, 'ap', 'cnxx000001', F.AP_ONLINE), 1);
  assert.equal(stateOf(ctx, 'ap', 'cnxx000002', F.AP_CLIENTS), 2);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), undefined, 'unknown before the delay');
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.match(statusText(ctx), /2 access point\(s\) online, 2 Wi-Fi client\(s\); 1\/2 tracked/);
  assert.equal(ar.logins, 1);
  assert.equal(ar.logouts, 1);
  assert.equal(ar.sessions.size, 0);
  onlyReadRoutes(ar);
  // The other clients are not kept: only the tracked ones.
  assert.ok(!JSON.stringify(gladys.fake.discoveredDevices).includes('aabbcc000002'));
});

test('the reads come at the interval, never sooner (Scan, Test, config saved again)', async (t) => {
  const ctx = await online(t);
  const { ar, gladys, app, clock } = ctx;
  await clock.advance(30_000);
  await gladys.fake.scanRequest();
  await app.scan();
  assert.match((await app.testConnection()).en, /next one in/);
  await app.configUpdated({ ...ctx.raw });
  await pause(50);
  assert.equal(ar.logins, 1);
  await nextRead(ctx, 30_000);
  assert.equal(ar.logins, 2);
  onlyReadRoutes(ar);
});

test('presence: away only after the away delay without being seen, in complete lists', async (t) => {
  const ctx = await online(t);
  const { ar } = ctx;
  // MAC3 never seen: unknown until the delay (5 min) has passed since the first list.
  for (let i = 0; i < 4; i += 1) await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), undefined);
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), 0);
  // MAC1 leaves: still present within the delay, then away.
  ar.clients = ar.clients.filter((c) => c.mac !== 'aa:bb:cc:00:00:01');
  for (let i = 0; i < 4; i += 1) {
    await nextRead(ctx);
    assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1, `read ${i + 1}`);
  }
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 0);
  // Back: present at the next read.
  ar.clients.push(client('aa:bb:cc:00:00:01'));
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
});

test('presence with a delay of 0: away at the first complete list without it', async (t) => {
  const ctx = await online(t, { config: { away_delay: 0 } });
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), 0);
  assert.equal(stateOf(ctx, 'client', MAC1, F.PRESENCE), 1);
});

test('an incomplete client list never says away; a list not read leaves presence unknown', async (t) => {
  const ctx = await online(t, { config: { away_delay: 0 } });
  const { ar, gladys } = ctx;
  ar.clients = ar.clients.filter((c) => c.mac !== 'aa:bb:cc:00:00:01');
  const published = () =>
    gladys.fake.states.filter((s) => s.device_feature_external_id.includes(MAC1));
  const before = published().length;
  // The CLI counts 3 clients, 1 row read: incomplete.
  const { clientsText } = await import('./helpers/fakeAruba.js');
  ar.outputFor = (cmd) =>
    cmd === 'show clients' ? clientsText(ar.clients, { count: 3 }) : undefined;
  await nextRead(ctx);
  assert.equal(published().length, before, 'nothing published for MAC1');
  assert.match(statusText(ctx), /could not be read/);
  // The client list refused (a show not done): the APs are still read, presence unknown.
  ar.outputFor = undefined;
  ar.replyFor = (r) =>
    r.query.cmd === 'show clients' ? { status: 200, body: { Status: 'Failed' } } : undefined;
  await nextRead(ctx);
  assert.equal(published().length, before);
  assert.equal(stateOf(ctx, 'cluster', 'main', F.APS_ONLINE), 2);
  assert.equal(gladys.fake.connectionStatus.connected, true);
  assert.match(statusText(ctx), /client list was not read/);
  assert.equal(ar.sessions.size, 0, 'logged out');
});

test('an AP missing from a complete list is offline; its clients unknown; badge degraded', async (t) => {
  const ctx = await online(t);
  const { ar, gladys } = ctx;
  ar.aps = [ap(1)];
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'ap', 'cnxx000002', F.AP_ONLINE), 0);
  assert.equal(stateOf(ctx, 'cluster', 'main', F.APS_ONLINE), 1);
  const badge = [...gladys.fake.transports]
    .reverse()
    .find((b) => b.device_external_id.endsWith('cnxx000002'));
  assert.equal(badge?.degraded, true);
});

test('an AP missing from an incomplete list (a row not read) is not said offline', async (t) => {
  const ctx = await online(t);
  const { ar, gladys } = ctx;
  const { apsText } = await import('./helpers/fakeAruba.js');
  const lines = apsText([ap(1), ap(2)]).split('\n');
  // The row of the second AP runs over its columns: not read, the list incomplete.
  lines[5] = `xx${lines[5]}`;
  ar.outputFor = (cmd) => (cmd === 'show aps' ? lines.join('\n') : undefined);
  const id = 'ext:test-integration:aruba-ap:cnxx000002:online';
  const before = gladys.fake.states.filter((s) => s.device_feature_external_id === id).length;
  await nextRead(ctx);
  const after = gladys.fake.states.filter((s) => s.device_feature_external_id === id);
  assert.equal(after.length, before);
  assert.equal(stateOf(ctx, 'ap', 'cnxx000002', F.AP_ONLINE), 1);
  // The count of online APs from that list would undercount: not published.
  assert.equal(stateOf(ctx, 'cluster', 'main', F.APS_ONLINE), 2);
});

test('presence: the delay of a never-seen address counts from the first COMPLETE list', async (t) => {
  const { clientsText } = await import('./helpers/fakeAruba.js');
  let first = true;
  const ctx = await online(t, {
    server: {
      // The first list: the CLI counts 3, 2 rows read (incomplete).
      outputFor: (cmd) =>
        cmd === 'show clients' && first
          ? clientsText([client('aa:bb:cc:00:00:01'), client('aa:bb:cc:00:00:02')], { count: 3 })
          : undefined,
    },
  });
  first = false;
  // Complete lists from the next read (1 min) on: MAC3 unknown until 5 min after it.
  for (let i = 0; i < 5; i += 1) await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), undefined);
  await nextRead(ctx);
  assert.equal(stateOf(ctx, 'client', MAC3, F.PRESENCE), 0);
});

test('user name or password refused: kept (8-bit mark), never tried alone, lifted by new ones', async (t) => {
  const ctx = await setup(t, { config: { password: 'wrong-password' } });
  const { ar, app, gladys, store, clock } = ctx;
  await until(ctx, () => app.blocked, 'blocked');
  assert.match(statusText(ctx), /refused the user name or password/);
  assert.equal(gladys.fake.connectionStatus.connected, false);
  const r = store.data.refused;
  assert.ok(r && r.mark >= 0 && r.mark < 256 && /^[0-9a-f]{16}$/.test(r.salt));
  assert.ok(!JSON.stringify(store.data).includes('wrong-password'));
  for (let i = 0; i < 5; i += 1) await clock.advance(TIMINGS.retryMax);
  await pause(50);
  assert.equal(ar.count('/rest/login'), 1);
  // Saved again unchanged (Gladys restarted): still nothing.
  await app.configUpdated({ ...ctx.raw });
  await clock.advance(TIMINGS.retryMax);
  await pause(50);
  assert.equal(ar.count('/rest/login'), 1);
  // Other credentials saved: tried at once, the mark erased on success.
  await app.configUpdated({ ...ctx.raw, password: PASSWORD });
  await until(ctx, () => app.online, 'online');
  await idle(ctx);
  assert.equal(store.data.refused, null);
});

test('a refusal survives a restart; the Test button tries once and lifts it on success', async (t) => {
  const first = await setup(t, { config: { password: 'wrong-password' } });
  await until(first, () => first.app.blocked, 'blocked');
  await first.app.shutdown();
  const again = await setup(t, {
    server: first.ar,
    store: first.store,
    config: { password: 'wrong-password' },
  });
  await again.clock.advance(TIMINGS.retryMax);
  await pause(50);
  assert.equal(first.ar.count('/rest/login'), 1, 'never tried alone after the restart');
  assert.match(statusText(again), /refused the user name or password/);
  // The Test button tries once: still refused.
  assert.match((await again.app.testConnection()).en, /refused the user name or password/);
  assert.equal(first.ar.count('/rest/login'), 2);
  // The password changed on the AP to this one: Test succeeds and lifts the refusal.
  first.ar.password = 'wrong-password';
  await again.clock.advance(TIMINGS.testSpacing + 1);
  assert.match((await again.app.testConnection()).en, /Connected/);
  assert.equal(again.app.blocked, false);
  assert.equal(again.store.data.refused, null);
  await idle(again);
  assert.equal(first.ar.sessions.size, 0);
});

test('a 401/403 on a show, a session expired, a busy login: never a refusal', async (t) => {
  const ctx = await online(t);
  const { ar, app } = ctx;
  for (const reply of [
    (r) => (r.path === '/rest/show-cmd' ? { status: 401, body: '' } : undefined),
    (r) => (r.path === '/rest/show-cmd' ? { status: 403, body: '' } : undefined),
    (r) => (r.path === '/rest/show-cmd' ? { status: 200, body: { Status: 'Failed' } } : undefined),
    (r) =>
      r.path === '/rest/login'
        ? { status: 200, body: { Status: 'Failed', 'Error message': 'Max sessions reached' } }
        : undefined,
    (r) => (r.path === '/rest/login' ? { status: 401, body: '<html>proxy</html>' } : undefined),
  ]) {
    ar.replyFor = reply;
    const before = ar.count('/rest/login');
    await ctx.clock.advance(TIMINGS.retryMax);
    await waitFor(() => ar.count('/rest/login') > before, 'a login');
    await idle(ctx);
    assert.equal(app.blocked, false);
    assert.equal(ctx.store.data.refused ?? null, null);
  }
  assert.equal(ar.sessions.size, 0, 'every session logged out');
});

test('429 / 5xx: a pause kept in /data, nothing sent meanwhile, even after a restart', async (t) => {
  const ctx = await online(t);
  const { ar, app, store, clock } = ctx;
  ar.replyFor = (r) =>
    r.path === '/rest/login'
      ? { status: 429, body: '', headers: { 'retry-after': '600' } }
      : undefined;
  await nextRead(ctx);
  assert.ok(app.paused());
  assert.ok(store.data.pausedUntil > clock.now() + 9 * MIN);
  assert.match(statusText(ctx), /asked to wait/);
  const count = ar.requests.length;
  await clock.advance(5 * MIN);
  // A Scan after the interval: still paused, nothing sent.
  await app.scan();
  await pause(50);
  assert.equal(ar.requests.length, count);
  // A restart within the pause (same AP, same /data): still nothing.
  await app.shutdown();
  const again = await setup(t, { server: ar, store, clock });
  await again.clock.advance(4 * MIN);
  await pause(50);
  assert.equal(ar.requests.length, count);
  ar.replyFor = undefined;
  await again.clock.advance(2 * MIN);
  await waitFor(() => ar.requests.length > count, 'read after the pause');
});

test('a restart reads no sooner than the interval after the last read (/data)', async (t) => {
  const first = await online(t, { config: { poll_interval: 600 } });
  await first.app.shutdown();
  const again = await setup(t, {
    server: first.ar,
    store: first.store,
    config: { poll_interval: 600 },
  });
  await again.clock.advance(5 * MIN);
  await pause(50);
  assert.equal(first.ar.logins, 1);
  await again.clock.advance(6 * MIN);
  await waitFor(() => first.ar.logins === 2, 'the read after the interval');
});

test('getConfig() failing in connected: tried again, spaced, the status saying so; then applied', async (t) => {
  const ctx = await online(t);
  const { app } = ctx;
  let fail = 2;
  const getConfig = async () => {
    if (fail > 0) {
      fail -= 1;
      throw new Error('Gladys busy');
    }
    return { ...ctx.raw, poll_interval: 120 };
  };
  await app.connectedWith(getConfig);
  assert.match(statusText(ctx), /did not give the configuration: tried again in 5 s/);
  await until(ctx, () => app.config.pollInterval === 120, 'config applied', { step: 5000 });
  assert.equal(fail, 0);
  await until(ctx, () => /Connected/.test(statusText(ctx)), 'status back', { step: 1000 });
});

test('/data unreadable: not empty, no pin learnt, read again; nothing sent without a pin', async (t) => {
  const store = memoryStore(null);
  store.failLoad = true;
  const ctx = await setup(t, { store });
  await pause(50);
  assert.equal(ctx.ar.requests.length, 0);
  assert.match(statusText(ctx), /not pinned yet/);
  assert.match(statusText(ctx), /\/data is unreadable/);
  // Two clicks of Trust: /data cannot keep it, said, nothing pinned.
  await ctx.app.trustCertificate();
  assert.match((await ctx.app.trustCertificate()).en, /could not keep it/);
  assert.equal(ctx.store.data, null);
  // /data readable again, with a pin: the session starts.
  store.failLoad = false;
  store.data = { pins: { [ctx.ar.address]: ctx.ar.fingerprint } };
  await until(ctx, () => ctx.app.online, 'online', { step: TIMINGS.dataRetry });
});

test('certificate: two clicks pin it; another one stops everything, its fingerprint shown', async (t) => {
  const ctx = await setup(t, { pinned: false });
  const { ar, app } = ctx;
  assert.equal(ar.requests.length, 0);
  const first = await app.trustCertificate();
  assert.match(first.en, new RegExp(ar.fingerprint));
  assert.equal(ar.requests.length, 0);
  assert.match((await app.trustCertificate()).en, /pinned/);
  await until(ctx, () => app.online, 'online');
  await idle(ctx);
  // An AP that shows another certificate than the one typed: nothing sent, the password neither.
  const other = await setup(t, {
    server: { cert: certs.impostor },
    pinned: false,
    config: { certificate_fingerprint: certs.device.fingerprint256 },
  });
  await until(other, () => /certificate of the AP changed/.test(statusText(other)), 'pin status');
  assert.match(statusText(other), new RegExp(certs.impostor.fingerprint256));
  assert.equal(other.ar.requests.length, 0);
});

test('trust: a second click on ANOTHER certificate than the one shown pins nothing, shows it', async (t) => {
  const ctx = await setup(t, { pinned: false });
  const { app } = ctx;
  const seen = [certs.device.fingerprint256, certs.impostor.fingerprint256];
  app.readFingerprint = async () => seen.shift() ?? certs.impostor.fingerprint256;
  assert.match((await app.trustCertificate()).en, new RegExp(certs.device.fingerprint256));
  // The AP shows another certificate at the second click: shown again, never pinned.
  const second = (await app.trustCertificate()).en;
  assert.match(second, new RegExp(certs.impostor.fingerprint256));
  assert.doesNotMatch(second, /pinned/);
  assert.equal(ctx.store.data?.pins?.[ctx.ar.address], undefined);
  assert.equal(app.memory.pins[ctx.ar.address], undefined);
  // Confirmed by a second click on the same one: then pinned.
  assert.match((await app.trustCertificate()).en, /pinned/);
});

test('a wrong fingerprint typed, then the right one: read at once, kept, connected', async (t) => {
  const ctx = await setup(t, {
    pinned: false,
    config: { certificate_fingerprint: certs.impostor.fingerprint256 },
  });
  const { ar, app } = ctx;
  await until(ctx, () => /certificate of the AP changed/.test(statusText(ctx)), 'pin status');
  assert.equal(ar.requests.length, 0);
  await app.configUpdated({ ...ctx.raw, certificate_fingerprint: certs.device.fingerprint256 });
  await until(ctx, () => app.online, 'online at once');
  await idle(ctx);
  assert.equal(app.memory.pins[ar.address], certs.device.fingerprint256);
  assert.match(statusText(ctx), /access point\(s\) online/);
  assert.equal(ctx.gladys.fake.connectionStatus.connected, true);
});

test('logout: an AP that takes only GET ?sid= closes every session', async (t) => {
  const ctx = await online(t, { server: { logoutMethod: 'GET' } });
  await nextRead(ctx);
  assert.equal(ctx.ar.logins, 2);
  assert.equal(ctx.ar.logouts, 2);
  assert.equal(ctx.ar.sessions.size, 0);
  onlyReadRoutes(ctx.ar);
});

test('secrets: the password and session ids never in logs, statuses nor /data', async (t) => {
  const ctx = await online(t);
  const { ar } = ctx;
  ar.replyFor = (r) =>
    r.query.cmd === 'show aps' ? { status: 500, body: `oops ${r.query.sid}` } : undefined;
  await nextRead(ctx);
  ar.replyFor = undefined;
  const sids = ar.requests.map((r) => r.query.sid).filter(Boolean);
  assert.ok(sids.length > 0);
  const seen = [
    ...ctx.logs,
    JSON.stringify(ctx.gladys.fake.connectionStatuses),
    JSON.stringify(ctx.store.data),
    JSON.stringify(ctx.gladys.fake.discoveredDevices),
  ].join('\n');
  for (const secret of [PASSWORD, ...sids]) assert.ok(!seen.includes(secret), secret);
});

test('read only: a value sent by Gladys is refused, nothing reaches the AP', async (t) => {
  const ctx = await online(t);
  const device = created('ap', 'cnxx000001');
  const before = ctx.ar.requests.length;
  const ack = await ctx.gladys.fake.setValue(
    device,
    { external_id: `${device.external_id}:online` },
    0,
  );
  assert.equal(ack.success, false);
  assert.equal(ctx.ar.requests.length, before);
});

test('logout: after a failed show, and when the integration stops during a read', async (t) => {
  const ctx = await online(t);
  const { ar, app } = ctx;
  ar.replyFor = (r) => (r.query.cmd === 'show aps' ? { status: 200, body: 'not json' } : undefined);
  await nextRead(ctx);
  assert.equal(ar.sessions.size, 0);
  ar.replyFor = (r) => (r.query.cmd === 'show aps' ? 'silent' : undefined);
  const before = ar.count('/rest/logout');
  await ctx.clock.advance(TIMINGS.retryMax);
  await waitFor(() => ar.shows('show aps') >= 3, 'the held show');
  await within(app.shutdown(), 'shutdown');
  assert.equal(ar.count('/rest/logout'), before + 1);
  assert.equal(ar.sessions.size, 0);
});

test('a device created later gets the last values only when the read is recent', async (t) => {
  const ctx = await online(t, { devices: [] });
  const { app, gladys, clock } = ctx;
  const device = created('ap', 'cnxx000001');
  gladys.devices.push(device);
  await app.deviceCreated(device);
  assert.equal(stateOf(ctx, 'ap', 'cnxx000001', F.AP_ONLINE), 1);
  const late = created('cluster', 'main');
  gladys.devices.push(late);
  app.timers.clearTimeout(app.readTimer);
  await clock.advance(2 * app.readInterval());
  await app.deviceCreated(late);
  assert.equal(stateOf(ctx, 'cluster', 'main', F.APS_ONLINE), undefined);
});

test('a bad MAC in the list: the status says its position, never its text', async (t) => {
  const ctx = await setup(t, { config: { tracked_macs: 'aa:bb:cc:dd:ee:ff, my-secret-thing' } });
  await waitFor(() => /Entry 2/.test(statusText(ctx)), 'status');
  assert.ok(!JSON.stringify(ctx.gladys.fake.connectionStatuses).includes('my-secret-thing'));
  assert.equal(ctx.ar.requests.length, 0);
});
