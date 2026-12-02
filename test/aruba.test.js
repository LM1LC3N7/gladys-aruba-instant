// -----------------------------------------------------------------------------
// The client of the master AP: pinned TLS (nothing, the password neither,
// before the certificate is checked), the login answers, the show commands
// (only two, read only), the size bounds, and the parsers of the CLI tables.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { certs } from './kit/certs.mjs';
import {
  ArubaError,
  apsOf,
  clientsOf,
  createAruba,
  loginOf,
  readFingerprint,
  showOf,
  tableOf,
} from '../src/aruba.js';
import { SHOW_COMMANDS, TIMINGS } from '../src/constants.js';
import {
  PASSWORD,
  USER,
  ap,
  apsText,
  client,
  clientsText,
  fakeAruba,
} from './helpers/fakeAruba.js';

async function server(t, options) {
  const ar = await fakeAruba(options);
  t.after(() => ar.close());
  const make = (o = {}) =>
    createAruba({
      host: '127.0.0.1',
      port: ar.port,
      pin: ar.fingerprint,
      username: USER,
      password: PASSWORD,
      ...o,
    });
  return { ar, make };
}

const rejectsKind = (promise, kind) =>
  assert.rejects(promise, (err) => err instanceof ArubaError && err.kind === kind);

test('a full session: login, the two show commands, logout; the session closed', async (t) => {
  const { ar, make } = await server(t);
  const aruba = make();
  const sid = await aruba.login();
  const aps = apsOf(await aruba.show(sid, SHOW_COMMANDS.APS));
  const clients = clientsOf(await aruba.show(sid, SHOW_COMMANDS.CLIENTS));
  assert.equal(await aruba.logout(sid), true);
  assert.deepEqual(
    aps.aps.map((a) => [a.serial, a.ip, a.master, a.clients]),
    [
      ['cnxx000001', '192.168.1.11', true, 2],
      ['cnxx000002', '192.168.1.12', false, 2],
    ],
  );
  assert.equal(clients.complete, true);
  assert.equal(clients.total, 2);
  assert.deepEqual([...clients.clients.keys()], ['aabbcc000001', 'aabbcc000002']);
  assert.equal(ar.sessions.size, 0);
  const login = ar.requests[0];
  assert.deepEqual(JSON.parse(login.body), { user: USER, passwd: PASSWORD });
  const show = ar.requests[1];
  assert.equal(show.method, 'GET');
  assert.deepEqual(show.query, { iap_ip_addr: '127.0.0.1', cmd: 'show aps', sid });
  assert.match(show.raw, /cmd=show%20aps/);
});

test('read only: any command but the two shows is refused before a byte leaves', async (t) => {
  const { ar, make } = await server(t);
  const aruba = make();
  for (const cmd of ['reboot', 'show running-config', 'show aps; reboot', 'commit apply', '']) {
    await rejectsKind(aruba.show('sid12345678', cmd), 'format');
  }
  assert.equal(ar.requests.length, 0);
  assert.deepEqual(Object.values(SHOW_COMMANDS).sort(), ['show aps', 'show clients']);
});

test('another certificate: the TLS handshake ends it, the password never leaves', async (t) => {
  const { ar, make } = await server(t, { cert: certs.impostor });
  const aruba = make({ pin: certs.device.fingerprint256 });
  await assert.rejects(aruba.login(), (err) => {
    assert.equal(err.kind, 'pin');
    assert.equal(err.fingerprint, certs.impostor.fingerprint256);
    assert.equal(err.sent, false);
    return true;
  });
  assert.equal(ar.requests.length, 0);
  // No pin: nothing at all.
  await rejectsKind(make({ pin: undefined }).login(), 'nopin');
  assert.equal(ar.requests.length, 0);
  assert.equal(await readFingerprint({ host: '127.0.0.1', port: ar.port }), ar.fingerprint);
});

test('the login: refused only by the envelope of the AP; sessions, 401 without it, 404 are not', async () => {
  const ok = (body, status = 200) => ({ status, headers: {}, body: JSON.stringify(body) });
  assert.equal(loginOf(ok({ Status: 'Success', sid: 'abcdEFGH1234' })), 'abcdEFGH1234');
  const kind = (answer) => {
    try {
      loginOf(answer);
    } catch (err) {
      return err.kind;
    }
    return 'none';
  };
  assert.equal(kind(ok({ Status: 'Failed', 'Error message': 'Invalid credentials' })), 'denied');
  assert.equal(kind(ok({ Status: 'Failed', 'Error message': 'x' }, 401)), 'denied');
  assert.equal(kind(ok({ Status: 'Failed' })), 'denied');
  // A 400 (bad JSON) or another status with the envelope: a protocol error, never a refusal.
  assert.equal(kind(ok({ Status: 'Failed', 'Error message': 'Invalid JSON' }, 400)), 'format');
  assert.equal(kind(ok({ Status: 'Failed' }, 422)), 'format');
  assert.equal(kind(ok({ Status: 'Failed', 'Error message': 'x' }, 403)), 'forbidden');
  assert.equal(kind(ok({ Status: 'Failed', 'Error message': 'Maximum sessions reached' })), 'busy');
  assert.equal(kind({ status: 401, headers: {}, body: '<html>proxy</html>' }), 'unauth');
  assert.equal(kind({ status: 403, headers: {}, body: '' }), 'forbidden');
  assert.equal(kind(ok({ Status: 'Failed', 'Error message': 'Invalid API' }, 404)), 'notfound');
  assert.equal(kind({ status: 200, headers: {}, body: '<html>login</html>' }), 'format');
  assert.equal(kind(ok({ Status: 'Success', sid: 'a b' })), 'format');
  assert.equal(kind(ok({ Status: 'Success' })), 'format');
  assert.equal(kind({ status: 302, headers: { location: '/' }, body: '' }), 'redirect');
  assert.equal(kind({ status: 503, headers: {}, body: '' }), 'server');
  const rate = (() => {
    try {
      loginOf({ status: 429, headers: { 'retry-after': '120' }, body: '' });
    } catch (err) {
      return err;
    }
  })();
  assert.equal(rate.kind, 'rate');
  assert.equal(rate.retryAfter, 120_000);
});

test('a show: "Success" with the output of the command asked, never another one', () => {
  const answer = (body, status = 200) => ({ status, headers: {}, body: JSON.stringify(body) });
  assert.equal(showOf(answer({ Status: 'Success', 'Command output': 'x' }), 'show aps'), 'x');
  const kind = (a) => {
    try {
      showOf(a, 'show aps');
    } catch (err) {
      return err.kind;
    }
    return 'none';
  };
  assert.equal(kind(answer({ Status: 'Failed', 'Error message': 'Invalid session id' })), 'failed');
  assert.equal(
    kind(answer({ Status: 'Success', 'CLI Command': 'show clients', 'Command output': 'x' })),
    'format',
  );
  assert.equal(kind(answer({ Status: 'Success' })), 'format');
  assert.equal(kind({ status: 401, headers: {}, body: '' }), 'unauth');
  assert.equal(kind({ status: 200, headers: {}, body: '[]' }), 'format');
});

test('a session that expired is "failed", never a refusal of the account', async (t) => {
  const { make } = await server(t);
  await rejectsKind(make().show('sidNotKnown123', SHOW_COMMANDS.APS), 'failed');
});

test('an answer too large is cut before it is read whole; a silent AP times out', async (t) => {
  const { ar, make } = await server(t);
  const big = 'x'.repeat(3 * 1024 * 1024);
  ar.outputFor = (cmd) => (cmd === 'show clients' ? big : undefined);
  const aruba = make();
  const sid = await aruba.login();
  await rejectsKind(aruba.show(sid, SHOW_COMMANDS.CLIENTS), 'size');
  ar.replyFor = () => 'silent';
  await rejectsKind(
    aruba.show(sid, SHOW_COMMANDS.APS, { timeout: 600, idleTimeout: 300 }),
    'timeout',
  );
});

test('a slow command: only the whole delay before the first byte; a stall mid-body is cut', async (t) => {
  const { ar, make } = await server(t);
  const aruba = make();
  const sid = await aruba.login();
  // The AP takes longer than the idle delay to run the command: still read.
  ar.latencyMs = (r) => (r.path === '/rest/show-cmd' ? TIMINGS.idleTimeout + 500 : 0);
  assert.equal(apsOf(await aruba.show(sid, SHOW_COMMANDS.APS)).aps.length, 2);
  // An answer that stops in the middle of its body: cut after the idle delay, not the whole one.
  ar.latencyMs = 0;
  ar.replyFor = (r) => (r.path === '/rest/show-cmd' ? 'stall' : undefined);
  const started = performance.now();
  await rejectsKind(aruba.show(sid, SHOW_COMMANDS.APS), 'timeout');
  assert.ok(performance.now() - started < TIMINGS.idleTimeout + 1000);
});

test('logout: POST {"sid"}; an AP that takes only GET ?sid= gets it once; a 5xx nothing more', async (t) => {
  const { ar, make } = await server(t);
  const aruba = make();
  assert.equal(await aruba.logout(await aruba.login()), true);
  assert.equal(ar.count('/rest/logout'), 1);
  assert.equal(ar.sessions.size, 0);
  ar.logoutMethod = 'GET';
  const sid = await aruba.login();
  assert.equal(await aruba.logout(sid), true);
  assert.equal(ar.sessions.size, 0);
  const tries = ar.requests.filter((r) => r.path === '/rest/logout').slice(1);
  assert.deepEqual(
    tries.map((r) => [r.method, r.query.sid ?? JSON.parse(r.body).sid]),
    [
      ['POST', sid],
      ['GET', sid],
    ],
  );
  ar.replyFor = (r) => (r.path === '/rest/logout' ? { status: 503, body: '' } : undefined);
  const before = ar.count('/rest/logout');
  await rejectsKind(aruba.logout(await aruba.login()), 'server');
  assert.equal(ar.count('/rest/logout'), before + 1);
});

test('errors never carry the password, the session id nor the path', async (t) => {
  const { ar, make } = await server(t);
  const aruba = make();
  const sid = await aruba.login();
  const texts = [];
  for (const reply of [
    { status: 500, body: `error ${PASSWORD} ${sid}` },
    { status: 200, body: { Status: 'Failed', 'Error message': `bad ${sid}` } },
    { status: 418, body: `teapot ${sid}` },
  ]) {
    ar.replyFor = () => reply;
    await aruba.show(sid, SHOW_COMMANDS.APS).catch((err) => texts.push(err.message));
  }
  ar.replyFor = () => 'drop';
  await aruba.show(sid, SHOW_COMMANDS.APS).catch((err) => texts.push(err.message));
  assert.equal(texts.length, 4);
  for (const text of texts) {
    assert.ok(!text.includes(PASSWORD) && !text.includes(sid) && !text.includes('/rest'), text);
  }
});

// --- The CLI tables ------------------------------------------------------------------

test('tables: columns cut at their dashes, values with spaces kept, rows up to the summary', () => {
  const text = clientsText([
    client('aa:bb:cc:00:00:01', { name: "Anna's iPhone 15" }),
    client('aa:bb:cc:00:00:02', { name: '--', ap: 'ap-2' }),
  ]);
  const list = clientsOf(text);
  assert.equal(list.complete, true);
  assert.equal(list.clients.get('aabbcc000001').name, "Anna's iPhone 15");
  assert.equal(list.clients.get('aabbcc000002').name, undefined);
  assert.equal(list.clients.get('aabbcc000002').ap, 'ap-2');
});

test('an empty client list is a list (0 clients), a text without the table is not', () => {
  const empty = clientsOf(clientsText([]));
  assert.equal(empty.total, 0);
  assert.equal(empty.complete, true);
  assert.throws(() => clientsOf('% Invalid input detected'), /table not found/);
  assert.throws(() => apsOf(clientsText([])), /table not found/);
  assert.throws(() => tableOf(undefined, ['Name'], 10), /no command output/);
});

test('a row not aligned, a bad MAC or a count that differs: the list is incomplete', () => {
  const good = clientsText([client('aa:bb:cc:00:00:01')]);
  const lines = good.split('\n');
  // A value that runs over the next column.
  const shifted = [...lines.slice(0, 4), `xx${lines[4]}`, ...lines.slice(5)].join('\n');
  assert.equal(clientsOf(shifted).complete, false);
  assert.equal(clientsOf(shifted).total, 1, 'the count of the CLI stays');
  assert.equal(clientsOf(good.replace('aa:bb:cc:00:00:01', 'ff:ff:ff:ff:ff:ff')).complete, false);
  assert.equal(clientsOf(good.replace(':1\n', ':2\n')).complete, false);
  // Without the summary, nothing tells the list is whole: incomplete, total unknown.
  const bare = good.split('\nNumber of Clients')[0];
  assert.equal(clientsOf(bare).complete, false);
  assert.equal(clientsOf(bare).total, undefined);
  // The summary after a blank line is still found.
  assert.equal(clientsOf(good.replace('\nNumber', '\n\nNumber')).complete, true);
});

test('a client name with " :" is a row, never the end of the table', () => {
  const macs = Array.from({ length: 30 }, (_, i) => `aa:bb:cc:00:01:${String(i).padStart(2, '0')}`);
  const list = clientsOf(
    clientsText(macs.map((m, i) => client(m, i === 3 ? { name: 'Bob : tel' } : {}))),
  );
  assert.equal(list.clients.size, 30);
  assert.equal(list.total, 30);
  assert.equal(list.complete, true);
  assert.equal(list.clients.get('aabbcc000103').name, 'Bob : tel');
  const aps = apsOf(apsText([ap(1), ap(2, { name: 'hall : up' }), ap(3)]));
  assert.equal(aps.aps.length, 3);
  assert.equal(aps.aps[1].name, 'hall : up');
});

test('more rows than the limit: overflow, incomplete, the extra left out; linear on a large text', () => {
  const many = Array.from({ length: 4200 }, (_, i) =>
    client(
      `02:00:00:00:${String(Math.floor(i / 256)).padStart(2, '0')}:${(i % 256).toString(16).padStart(2, '0')}`,
    ),
  );
  const started = performance.now();
  const list = clientsOf(clientsText(many));
  assert.ok(performance.now() - started < 2000);
  assert.equal(list.overflow, true);
  assert.equal(list.complete, false);
  assert.equal(list.clients.size, 4096);
});

test('APs: the serial is the identity (small letters); a row without one is counted', () => {
  const text = apsText([ap(1), ap(2, { serial: '--' }), ap(3, { clients: 'x' })]);
  const read = apsOf(text);
  assert.equal(read.unnamed, 1);
  assert.deepEqual(
    read.aps.map((a) => a.serial),
    ['cnxx000001', undefined, 'cnxx000003'],
  );
  assert.equal(read.aps[2].clients, undefined, 'a count that is not a number is unknown, not 0');
  assert.equal(read.complete, true);
});

test('names: control and direction characters removed, bounded', () => {
  const text = apsText([ap(1, { name: 'ap‮-evil' })]);
  assert.equal(apsOf(text).aps[0].name, 'ap-evil');
});
