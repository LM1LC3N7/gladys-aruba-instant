// -----------------------------------------------------------------------------
// The configuration of the manifest `config_schema`, normalized. Nothing here
// talks to the network.
// -----------------------------------------------------------------------------

import { AWAY_DELAY, DEFAULT_PORT, LANGUAGES, LIMITS, POLL_INTERVAL } from './constants.js';

/** Defaults, mirrored by the manifest (checked by test/manifest.test.js). */
export const DEFAULT_CONFIG = {
  host: '',
  certificate_fingerprint: '',
  username: '',
  tracked_macs: '',
  away_delay: AWAY_DELAY.default,
  poll_interval: POLL_INTERVAL.default,
  language: 'fr',
};

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * The address of the master Instant AP from what the user typed:
 * "192.168.1.20", "192.168.1.20:4343" or "https://192.168.1.20:4343/".
 * An IPv4 address only: the API asks for the IP of the AP in each show
 * command (`iap_ip_addr`), and a name would not be one.
 * @returns {{ host: string, port: number, key: string } | { error: string }}
 */
export function parseAddress(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return { error: 'empty' };
  if (CONTROL.test(text) || /\s/.test(text)) return { error: 'invalid' };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return { error: 'invalid' };
  }
  if (url.protocol !== 'https:') return { error: 'scheme' };
  if (url.username || url.password) return { error: 'credentials' };
  if (url.pathname !== '/' || url.search || url.hash) return { error: 'path' };
  const host = url.hostname.toLowerCase();
  const m = IPV4.exec(host);
  if (!m) return { error: 'not-ip' };
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return { error: 'invalid' };
  if (parts[0] === 0 || (parts[0] >= 224 && parts[0] <= 255)) return { error: 'broadcast' };
  // URL() writes "192.168.001.002" as "192.168.1.2": the canonical text is kept.
  const port = url.port ? Number(url.port) : DEFAULT_PORT;
  if (!(port >= 1 && port <= 65535)) return { error: 'invalid' };
  return { host, port, key: `${host}:${port}` };
}

/**
 * A SHA-256 certificate fingerprint as Node shows it (`AB:CD:...`, 32 bytes),
 * from hex with or without colons; '' is none.
 * @returns {{ fingerprint?: string, error?: 'fingerprint' }}
 */
export function parseFingerprint(raw) {
  const text = String(raw ?? '')
    .trim()
    .replace(/^sha-?256[:=\s]*/i, '');
  if (text === '') return {};
  const hex = text.replace(/[:\s]/g, '');
  if (!/^[0-9a-f]{64}$/i.test(hex)) return { error: 'fingerprint' };
  return { fingerprint: hex.toUpperCase().match(/../g).join(':') };
}

/**
 * A MAC address in any usual writing (`aa:bb:cc:dd:ee:ff`, `AA-BB-…`,
 * `aabb.ccdd.eeff`, `aabbccddeeff`) as 12 small hex digits; undefined when it
 * is not one, or is a group address (broadcast, multicast) or all zeros.
 */
export function macOf(raw) {
  if (typeof raw !== 'string') return undefined;
  const text = raw.trim().toLowerCase();
  let hex;
  if (/^[0-9a-f]{2}([:-])[0-9a-f]{2}(\1[0-9a-f]{2}){4}$/.test(text))
    hex = text.replace(/[:-]/g, '');
  else if (/^[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}$/.test(text)) hex = text.replace(/\./g, '');
  else if (/^[0-9a-f]{12}$/.test(text)) hex = text;
  else return undefined;
  if (hex === '000000000000') return undefined;
  if (parseInt(hex.slice(0, 2), 16) & 0x01) return undefined;
  return hex;
}

/** 12 hex digits written `aa:bb:cc:dd:ee:ff`. */
export const macText = (hex) => hex.match(/../g).join(':');

/**
 * The tracked MAC addresses, separated by commas, semicolons, spaces or new
 * lines; duplicates dropped. An entry that is not a MAC address refuses the
 * whole list (its position is said, never its text).
 * @returns {{ macs: string[], error?: string, at?: number }}
 */
export function parseMacs(raw) {
  const text = typeof raw === 'string' ? raw : '';
  if (text.length > 4000) return { macs: [], error: 'too-many-macs' };
  const entries = text.split(/[\s,;]+/).filter(Boolean);
  const macs = [];
  for (const [i, entry] of entries.entries()) {
    const mac = macOf(entry);
    if (!mac) return { macs: [], error: 'bad-mac', at: i + 1 };
    if (!macs.includes(mac)) macs.push(mac);
  }
  if (macs.length > LIMITS.trackedMacs) return { macs: [], error: 'too-many-macs' };
  return { macs };
}

const bounded = (raw, { min, max, default: fallback }) => {
  if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(Math.max(min, Math.min(max, n))) : fallback;
};

/** The account of the AP: both, printable, bounded. A password without a user is refused. */
function accountOf(c) {
  const username = typeof c.username === 'string' ? c.username.trim() : '';
  const password = typeof c.password === 'string' ? c.password : '';
  if (username === '' && password === '') return { error: 'no-account' };
  if (username === '') return { error: 'no-user' };
  if (password === '') return { error: 'no-password' };
  if (CONTROL.test(username) || username.length > LIMITS.userLength) return { error: 'bad-user' };
  if (CONTROL.test(password) || password.length > LIMITS.passwordLength) {
    return { error: 'bad-password' };
  }
  return { username, password };
}

/**
 * @returns {{ host?: string, port?: number, address?: string, username: string,
 *   password: string, fingerprint?: string, error?: string, errorAt?: number,
 *   macs: string[], awayDelay: number, pollInterval: number, language: 'fr'|'en' }}
 */
export function normalizeConfig(raw = {}) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const target = parseAddress(c.host);
  const pin = parseFingerprint(c.certificate_fingerprint);
  const account = accountOf(c);
  const tracked = parseMacs(c.tracked_macs);
  const error = target.error ?? pin.error ?? account.error ?? tracked.error;
  return {
    host: target.host,
    port: target.port,
    address: target.key,
    username: account.error ? '' : account.username,
    password: account.error ? '' : account.password,
    fingerprint: pin.fingerprint,
    error,
    errorAt: error === 'bad-mac' ? tracked.at : undefined,
    macs: tracked.macs,
    awayDelay: bounded(c.away_delay, AWAY_DELAY),
    pollInterval: bounded(c.poll_interval, POLL_INTERVAL),
    language: LANGUAGES.includes(c.language) ? c.language : DEFAULT_CONFIG.language,
  };
}

/** Two configurations that run the same way (a reconnection to Gladys keeps everything). */
export const sameConfig = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** The parts of the configuration that make another session (address, account, pin). */
export const sameSession = (a, b) =>
  a.address === b.address &&
  a.username === b.username &&
  a.password === b.password &&
  a.fingerprint === b.fingerprint &&
  !a.error &&
  !b.error;
