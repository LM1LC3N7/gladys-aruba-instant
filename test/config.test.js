// -----------------------------------------------------------------------------
// The configuration: address (IPv4 only), fingerprint, account, tracked MAC
// addresses, bounds.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  macOf,
  normalizeConfig,
  parseAddress,
  parseFingerprint,
  parseMacs,
  sameSession,
} from '../src/config.js';

const account = { username: 'admin', password: 'pw' };

test('addresses: an IPv4 address, HTTPS only, port 4343 by default, no path nor credentials', () => {
  assert.deepEqual(parseAddress('192.168.1.2'), {
    host: '192.168.1.2',
    port: 4343,
    key: '192.168.1.2:4343',
  });
  assert.equal(parseAddress('https://192.168.1.2:8443/').key, '192.168.1.2:8443');
  for (const [raw, error] of [
    ['', 'empty'],
    ['http://192.168.1.2', 'scheme'],
    ['https://u:p@192.168.1.2', 'credentials'],
    ['192.168.1.2/rest', 'path'],
    ['192.168.1.2?x=1', 'path'],
    ['instant.lan', 'not-ip'],
    ['[fe80::1]', 'not-ip'],
    ['255.255.255.255', 'broadcast'],
    ['224.0.0.1', 'broadcast'],
    ['0.0.0.0', 'broadcast'],
    ['192.168.1.2\r\nx', 'invalid'],
    ['192.168.1.2:0', 'invalid'],
  ]) {
    assert.equal(parseAddress(raw).error, error, raw);
  }
});

test('fingerprints: 64 hex digits, with or without colons, upper case', () => {
  const hex = 'ab'.repeat(32);
  assert.equal(parseFingerprint(hex).fingerprint, 'AB:'.repeat(31) + 'AB');
  assert.equal(parseFingerprint(`SHA256: ${hex}`).fingerprint, 'AB:'.repeat(31) + 'AB');
  assert.deepEqual(parseFingerprint(''), {});
  assert.equal(parseFingerprint('abc').error, 'fingerprint');
});

test('MAC addresses: usual writings, never a group address nor zeros', () => {
  for (const raw of ['aa:bb:cc:dd:ee:ff', 'AA-BB-CC-DD-EE-FF', 'aabb.ccdd.eeff', 'AABBCCDDEEFF']) {
    assert.equal(macOf(raw), 'aabbccddeeff', raw);
  }
  for (const raw of [
    'ff:ff:ff:ff:ff:ff',
    '01:00:5e:00:00:01',
    '00:00:00:00:00:00',
    'aa:bb:cc:dd:ee',
    'aa:bb-cc:dd:ee:ff',
    'gg:bb:cc:dd:ee:ff',
    '',
  ]) {
    assert.equal(macOf(raw), undefined, raw);
  }
  assert.deepEqual(parseMacs('aa:bb:cc:dd:ee:ff, AA-BB-CC-DD-EE-FF;02:00:00:00:00:01\n').macs, [
    'aabbccddeeff',
    '020000000001',
  ]);
  const bad = parseMacs('aa:bb:cc:dd:ee:ff, secret-typo');
  assert.deepEqual([bad.error, bad.at, bad.macs], ['bad-mac', 2, []]);
  const many = Array.from(
    { length: 33 },
    (_, i) => `02:00:00:00:00:${i.toString(16).padStart(2, '0')}`,
  );
  assert.equal(parseMacs(many.join(',')).error, 'too-many-macs');
  assert.deepEqual(parseMacs(undefined).macs, []);
});

test('the account: both needed, a password without a user refused, no control character', () => {
  const base = { host: '192.168.1.2' };
  assert.equal(normalizeConfig(base).error, 'no-account');
  assert.equal(normalizeConfig({ ...base, password: 'pw' }).error, 'no-user');
  assert.equal(normalizeConfig({ ...base, username: 'admin' }).error, 'no-password');
  assert.equal(normalizeConfig({ ...base, username: 'ad\nmin', password: 'pw' }).error, 'bad-user');
  assert.equal(
    normalizeConfig({ ...base, username: 'a', password: 'p\u0000w' }).error,
    'bad-password',
  );
  assert.equal(
    normalizeConfig({ ...base, username: 'a', password: 'x'.repeat(129) }).error,
    'bad-password',
  );
  const ok = normalizeConfig({ ...base, ...account });
  assert.equal(ok.error, undefined);
  assert.equal(ok.username, 'admin');
  assert.equal(normalizeConfig({ ...base, username: 'ad\nmin', password: 'pw' }).password, '');
});

test('a bad MAC entry: an error that says its position, never its text', () => {
  const c = normalizeConfig({
    host: '192.168.1.2',
    ...account,
    tracked_macs: 'aa:bb:cc:dd:ee:ff,oops',
  });
  assert.equal(c.error, 'bad-mac');
  assert.equal(c.errorAt, 2);
});

test('bounds and defaults: interval 30..3600, away delay 0..60 min, language', () => {
  const c = normalizeConfig({ host: '192.168.1.2', ...account });
  assert.deepEqual([c.pollInterval, c.awayDelay, c.language], [60, 5, 'fr']);
  const d = normalizeConfig({
    host: '192.168.1.2',
    ...account,
    poll_interval: 5,
    away_delay: 1000,
    language: 'de',
  });
  assert.deepEqual([d.pollInterval, d.awayDelay, d.language], [30, 60, 'fr']);
  assert.equal(normalizeConfig({ host: '192.168.1.2', ...account, away_delay: '' }).awayDelay, 5);
  assert.equal(normalizeConfig({ host: '192.168.1.2', ...account, away_delay: 0 }).awayDelay, 0);
});

test('a session is the address, the account and the pin; options are not', () => {
  const a = normalizeConfig({ host: '192.168.1.2', ...account });
  assert.ok(sameSession(a, normalizeConfig({ host: '192.168.1.2', ...account, away_delay: 9 })));
  assert.ok(!sameSession(a, normalizeConfig({ host: '192.168.1.2', ...account, password: 'x' })));
  assert.ok(!sameSession(a, normalizeConfig({ host: '192.168.1.3', ...account })));
});
