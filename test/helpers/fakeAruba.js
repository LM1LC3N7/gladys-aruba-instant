// -----------------------------------------------------------------------------
// A simulated master Instant AP (REST API of the "Aruba Instant 8.x REST API
// Guide": POST /rest/login, GET /rest/show-cmd, POST /rest/logout) over real
// HTTPS on 127.0.0.1, with the kit's self-signed device certificate. The
// show outputs are the text tables of the Instant CLI (`show aps`, `show
// clients`), padded column by column as the CLI does.
//
// Every request is recorded (method, path, query, body); answers can be
// replaced per request (`replyFor`), delayed (`latencyMs`) or held
// (`silent`), or cut in the middle of the body (`stall`). Sessions are
// counted (open, closed by logout). `logoutMethod`: 'POST' (the guide's form,
// `{"sid"}` in the body) or 'GET' (`?sid=` in the query, the PowerArubaIAP
// form); the other form gets the 404 of an unknown route.
// -----------------------------------------------------------------------------

import { createServer } from 'node:https';
import { certs } from '../kit/certs.mjs';

export const USER = 'admin';
export const PASSWORD = 'S3cret-Pa55word!for-tests';

/** A CLI table: header, dashes under each name, padded rows (as the Instant CLI prints them). */
export function cliTable(title, columns, rows) {
  const widths = columns.map((c, i) => Math.max(c.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) =>
    cells
      .map((c, i) => String(c).padEnd(widths[i]))
      .join('  ')
      .trimEnd();
  return [
    title,
    '-'.repeat(title.length),
    line(columns),
    line(columns.map((c) => '-'.repeat(c.length))),
    ...rows.map(line),
  ].join('\n');
}

const AP_COLUMNS = [
  'Name',
  'IP Address',
  'Mode',
  'Spectrum',
  'Clients',
  'Type',
  'IPv6 Address',
  'Mesh Role',
  'Zone',
  'Serial #',
  'Channel',
  'Power (dB)',
  'Utilization (%)',
];

export const ap = (n, extra = {}) => ({
  name: `ap-${n}`,
  ip: `192.168.1.${10 + n}`,
  master: n === 1,
  clients: 2,
  serial: `CNXX00000${n}`,
  ...extra,
});

export function apsText(aps) {
  return cliTable(
    `${aps.length} Access Points`,
    AP_COLUMNS,
    aps.map((a) => [
      a.name,
      `${a.ip}${a.master ? '*' : ''}`,
      'access',
      'disable',
      a.clients,
      '315',
      '--',
      'Portal',
      '-',
      a.serial,
      '36E/6',
      '18:15',
      '3(1)',
    ]),
  );
}

const CLIENT_COLUMNS = [
  'Name',
  'IP Address',
  'MAC Address',
  'OS',
  'ESSID',
  'Access Point',
  'Channel',
  'Type',
  'Role',
  'IPv6 Address',
  'Signal',
  'Speed (mbps)',
];

export const client = (mac, extra = {}) => ({
  name: `phone-${mac.slice(-2)}`,
  ip: '192.168.1.100',
  mac,
  ap: 'ap-1',
  ...extra,
});

export function clientsText(clients, { count = clients.length } = {}) {
  const table = cliTable(
    'Client List',
    CLIENT_COLUMNS,
    clients.map((c) => [
      c.name,
      c.ip,
      c.mac,
      'iOS',
      'Home',
      c.ap,
      '36E',
      'AX',
      'Home',
      '--',
      '42(good)',
      '573(good)',
    ]),
  );
  return `${table}\nNumber of Clients   :${count}\nInfo timestamp      :1234\n`;
}

export async function fakeAruba({ cert = certs.device, ...options } = {}) {
  const sockets = new Set();
  const ar = {
    user: USER,
    password: PASSWORD,
    aps: [ap(1), ap(2)],
    clients: [client('aa:bb:cc:00:00:01'), client('aa:bb:cc:00:00:02', { ap: 'ap-2' })],
    /** Overrides the text of a command: (cmd) => string | undefined */
    outputFor: undefined,
    sessions: new Set(),
    logins: 0,
    logouts: 0,
    sidSeq: 0,
    latencyMs: 0,
    logoutMethod: 'POST',
    /** (request) => { status, body, headers } | 'silent' | 'drop' | 'stall' | undefined */
    replyFor: undefined,
    requests: [],
    fingerprint: cert.fingerprint256,
    ...options,
    count(match) {
      return this.requests.filter((r) => `${r.method} ${r.path}`.includes(match)).length;
    },
    shows(cmd) {
      return this.requests.filter((r) => r.path === '/rest/show-cmd' && r.query.cmd === cmd).length;
    },
  };

  const route = (r) => {
    if (r.method === 'POST' && r.path === '/rest/login') {
      let body;
      try {
        body = JSON.parse(r.body);
      } catch {
        return { status: 400, body: { Status: 'Failed', 'Error message': 'Invalid JSON' } };
      }
      if (body.user !== ar.user || body.passwd !== ar.password) {
        return { status: 200, body: { Status: 'Failed', 'Error message': 'Invalid credentials' } };
      }
      ar.logins += 1;
      ar.sidSeq += 1;
      const sid = `sid${ar.sidSeq}AbCdEfGhIjKlMnOp`;
      ar.sessions.add(sid);
      return { status: 200, body: { Status: 'Success', sid } };
    }
    if (r.method === ar.logoutMethod && r.path === '/rest/logout') {
      let sid = r.query.sid;
      if (r.method === 'POST') {
        try {
          sid = JSON.parse(r.body).sid;
        } catch {
          sid = undefined;
        }
      }
      if (!ar.sessions.delete(sid)) {
        return { status: 200, body: { Status: 'Failed', 'Error message': 'Invalid sid' } };
      }
      ar.logouts += 1;
      return { status: 200, body: { Status: 'Success' } };
    }
    if (r.method === 'GET' && r.path === '/rest/show-cmd') {
      const { sid, cmd, iap_ip_addr: ip } = r.query;
      if (!ar.sessions.has(sid)) {
        return { status: 200, body: { Status: 'Failed', 'Error message': 'Invalid session id' } };
      }
      if (!ip) return { status: 200, body: { Status: 'Failed', 'Error message': 'No IAP IP' } };
      const own = ar.outputFor?.(cmd);
      let text = own;
      if (text === undefined && cmd === 'show aps') text = apsText(ar.aps);
      if (text === undefined && cmd === 'show clients') text = clientsText(ar.clients);
      if (text === undefined) {
        return { status: 200, body: { Status: 'Failed', 'Error message': 'Invalid command' } };
      }
      return {
        status: 200,
        body: {
          Status: 'Success',
          'Status-code': 0,
          'CLI Command': cmd,
          'IAP IP Address': ip,
          'Command output': text,
        },
      };
    }
    return { status: 404, body: { Status: 'Failed', 'Error message': 'Invalid API' } };
  };

  const server = createServer({ key: cert.key, cert: cert.cert }, async (req, res) => {
    res.on('error', () => {});
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const url = new URL(req.url, 'https://127.0.0.1');
    const r = {
      at: performance.now(),
      method: req.method,
      path: url.pathname,
      raw: req.url,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    };
    ar.requests.push(r);
    const latency = typeof ar.latencyMs === 'function' ? ar.latencyMs(r) : ar.latencyMs;
    if (latency > 0) await new Promise((resolve) => setTimeout(resolve, latency));
    if (res.destroyed) return;
    const answer = ar.replyFor?.(r) ?? route(r);
    if (answer === 'silent') return;
    if (answer === 'drop') {
      req.socket.destroy();
      return;
    }
    if (answer === 'stall') {
      // Headers and the start of the body, then nothing more (held open).
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100000' });
      res.write('{"Status": "Success", "Command output": "');
      return;
    }
    const text = typeof answer.body === 'string';
    const payload = text ? answer.body : JSON.stringify(answer.body);
    res.writeHead(answer.status, {
      'content-type': text ? 'text/html' : 'application/json',
      ...(answer.headers ?? {}),
    });
    res.end(payload);
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  server.on('tlsClientError', () => {});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  ar.port = server.address().port;
  ar.address = `127.0.0.1:${ar.port}`;
  ar.close = async () => {
    for (const s of sockets) s.destroy();
    await new Promise((resolve) => server.close(() => resolve()));
  };
  return ar;
}
