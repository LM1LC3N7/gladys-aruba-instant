// -----------------------------------------------------------------------------
// Constants of the Aruba Instant integration: API paths, show commands,
// timings, limits, keys. The API is the REST API of the master Instant AP
// ("Aruba Instant 8.x REST API Guide", HPE): HTTPS on port 4343,
// `POST /rest/login`, `GET /rest/show-cmd`, `POST /rest/logout`.
// -----------------------------------------------------------------------------

export const DEFAULT_PORT = 4343;

/** The device types in the external ids: `ext:<selector>:<type>:<id>` (forever). */
export const DEVICE_TYPES = {
  CLUSTER: 'aruba-cluster',
  AP: 'aruba-ap',
  CLIENT: 'aruba-client',
};

/** The one cluster of a configuration (the master AP and its members). */
export const CLUSTER_ID = 'main';

export const PATHS = {
  login: '/rest/login',
  logout: '/rest/logout',
  /** GET, the session id and the IP of the AP in the query (guide, "show-cmd"). */
  show: '/rest/show-cmd',
};

/**
 * The ONLY commands this integration ever sends: two `show` commands, read
 * only. The client refuses any other text (never a configuration command,
 * never a reboot).
 */
export const SHOW_COMMANDS = Object.freeze({
  APS: 'show aps',
  CLIENTS: 'show clients',
});

/** Refresh interval (seconds). */
export const POLL_INTERVAL = { min: 30, max: 3600, default: 60 };

/** A tracked client not seen for this long is away (minutes). */
export const AWAY_DELAY = { min: 0, max: 60, default: 5 };

export const LANGUAGES = ['fr', 'en'];

export const FEATURES = {
  // Cluster
  APS_ONLINE: 'aps_online',
  CLIENTS: 'clients',
  // Access point
  AP_ONLINE: 'online',
  AP_CLIENTS: 'clients',
  // Tracked client
  PRESENCE: 'presence',
};

export const ACTIONS = {
  TEST: 'test_connection',
  TRUST: 'trust_certificate',
};

export const TIMINGS = {
  /** TLS handshake. */
  connectTimeout: 3000,
  /** A whole request. */
  readTimeout: 10_000,
  /** No byte for this long during an answer: the request is cut (a frozen read). */
  idleTimeout: 2000,
  /** The logout of a session, after the reads or when the integration stops. */
  logoutTimeout: 2000,
  /** 429 / 5xx: pause bounds. */
  rateLimitMin: 60_000,
  rateLimitMax: 6 * 3_600_000,
  /** Other failures: back-off bounds. */
  retryMin: 30_000,
  retryMax: 30 * 60_000,
  /** /data: one read at a time, each bounded; unreadable: read again every 10 s. */
  dataWait: 2000,
  dataRetry: 10_000,
  /** The time of the last read written to /data at most this often. */
  attemptWriteEvery: 60_000,
  /** getConfig() failing: tried again after these delays, then every minute. */
  configRetry: [5000, 15_000, 30_000, 60_000],
  /** Test button: its last result given again within this delay. */
  testSpacing: 10_000,
  /** The second click of "Trust the certificate" must come within this. */
  trustWindow: 120_000,
  /** An unchanged state sent again this often (it stays recently dated in Gladys). */
  stateHeartbeat: 30 * 60_000,
  /** The shutdown waits this long at most for the logout of a session in flight. */
  shutdownWait: 3000,
};

export const LIMITS = {
  /** A login or logout answer. */
  smallBytes: 16 * 1024,
  /** A show answer (the text of the CLI in JSON): cut before it is read whole beyond this. */
  showBytes: 2 * 1024 * 1024,
  /** Lines of a show output looked at, and the length of each one. */
  lines: 20_000,
  lineLength: 4000,
  /** Access points and clients kept from one read (more: "too many", the extra left out). */
  aps: 128,
  clients: 4096,
  /** MAC addresses the user can track. */
  trackedMacs: 32,
  /** States sent to Gladys per minute (the host API takes 300). */
  statesPerMinute: 240,
  /** Names shown. */
  nameLength: 64,
  /** User name and password lengths. */
  userLength: 64,
  passwordLength: 128,
};
