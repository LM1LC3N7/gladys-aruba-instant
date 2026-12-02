// Mutation checks of the guards: each mutant breaks one guard in a copy of the
// repository and must make a test fail (never hang: the whole process group is
// killed at the deadline). One at a time. Usage, from the repository:
//   memcap node scripts/mutants.mjs "$(mktemp -d)" [name filter]
// The directory given is the agent's own; it is emptied of each copy after use.
// node_modules is copied (never linked) into each copy.

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const REPO = resolve(new URL('..', import.meta.url).pathname);
const A = 'test/app.test.js';
const R = 'test/aruba.test.js';
const G = 'test/config.test.js';
const C = 'test/realclock.test.js';
const ALL = [A, R, G, C, 'test/manifest.test.js', 'test/encoding.test.js'];
const APP = 'src/app.js';
const ARUBA = 'src/aruba.js';
const CONFIG = 'src/config.js';

/** [name, file, from (found exactly once), to, test files]. */
export const MUTANTS = [
  ['read only: two shows only', ARUBA, 'if (!ALLOWED.has(cmd)) throw', 'if (false) throw', [R]],
  ['pin checked at the handshake', ARUBA, 'if (seen !== pin) {', 'if (false) {', [R, A]],
  [
    'answer size while streaming',
    ARUBA,
    '        if (size > maxBytes) {',
    '        if (false) {',
    [R],
  ],
  [
    'a login refused for sessions is busy',
    ARUBA,
    'if (/session/i.test(errorTextOf(env))) {',
    'if (false) {',
    [R, A],
  ],
  [
    'a 401 without the envelope is no refusal',
    ARUBA,
    "if (env && env.Status !== 'Success' && (status",
    "if ((status === 401 || (env && env.Status !== 'Success')) && (status",
    [R, A],
  ],
  ['the count of the CLI checked', ARUBA, 'counted === table.rows.length;', 'true;', [R, A]],
  ['rows not aligned skipped', ARUBA, '      if (!aligned) {', '      if (false) {', [R]],
  [
    'echo of the command checked',
    ARUBA,
    "if (typeof env[key] === 'string' && env[key].trim().toLowerCase() !== cmd) {",
    'if (false) {',
    [R],
  ],
  [
    'refusal kept at restart',
    APP,
    'return accountMark(r.salt, c.username, c.password) === r.mark;',
    'return false;',
    [A],
  ],
  [
    'no read while refused',
    APP,
    "if (this.blocked && !test) return 'account';",
    "if (false) return 'account';",
    [A],
  ],
  [
    'refusal only on denied',
    APP,
    "if (err?.kind === 'denied') {",
    "if (err?.kind === 'denied' || err?.kind === 'unauth' || err?.kind === 'busy') {",
    [A],
  ],
  [
    'refusal erased at success',
    APP,
    'if (this.blocked || this.memory.refused) this.clearRefusal();',
    '',
    [A],
  ],
  [
    'Test tries a refused account once',
    APP,
    'await this.tick(this.generation, { test: true });',
    'await this.tick(this.generation, { test: false });',
    [A],
  ],
  ['logout after every login', APP, '      this.logout(client, sid);', '', [A, C]],
  [
    'logout not on the stop signal',
    APP,
    '.logout(sid, { signal: undefined, timeout: TIMINGS.logoutTimeout })',
    '.logout(sid, { timeout: TIMINGS.logoutTimeout })',
    [A],
  ],
  ['incomplete list: unknown', APP, '    if (!list.complete) return undefined;', '', [A]],
  [
    'away delay',
    APP,
    'if (seen !== undefined) return now - seen < delay ? 1 : 0;',
    'if (seen !== undefined) return 0;',
    [A],
  ],
  [
    'never seen: unknown for a delay',
    APP,
    'return now - this.firstClientsAt >= delay ? 0 : undefined;',
    'return 0;',
    [A],
  ],
  [
    'AP offline only from a complete list',
    APP,
    '      } else if (complete) {',
    '      } else {',
    [A],
  ],
  [
    'the client list is secondary',
    APP,
    '        if (FATAL.includes(err?.kind)) throw err;\n        // The client list',
    '        throw err;\n        // The client list',
    [A],
  ],
  [
    'pause holds the reads',
    APP,
    '    if (this.paused()) {\n      await this.showStatus();\n      this.scheduleRead',
    '    if (false) {\n      await this.showStatus();\n      this.scheduleRead',
    [A],
  ],
  ['pause kept across a restart', APP, '    if (left > 0) {', '    if (false) {', [A]],
  [
    'interval kept across a restart',
    APP,
    'this.lastReadMono = Math.max(this.lastReadMono, mono - ago);',
    '',
    [A],
  ],
  ['never sooner than the interval', APP, 'if (early > 0 && !test) {', 'if (false) {', [A, C]],
  [
    'created later: only recent values',
    APP,
    'if (this.online && this.mono() - this.readAt <= this.readInterval()) await this.publishStates();',
    'await this.publishStates();',
    [A],
  ],
  [
    'a table ends only on a blank or known summary line',
    ARUBA,
    "if (line.trim() === '' || SUMMARY_LINE.test(line)) break;",
    "if (line.trim() === '' || /^[A-Za-z][A-Za-z0-9 #()/.-]*?\\s+:/.test(line)) break;",
    [R],
  ],
  [
    'the summary looked for on every line left',
    ARUBA,
    'after: lines.slice(j) };',
    'after: lines.slice(j, j + 1) };',
    [R],
  ],
  ['no summary: incomplete', ARUBA, 'counted !== undefined &&', 'counted === undefined ||', [R, A]],
  [
    'no idle cut before the first byte',
    ARUBA,
    '    sent = true;\n    req.end(body);',
    '    sent = true;\n    armIdle();\n    req.end(body);',
    [R],
  ],
  [
    'refusal only on HTTP 200/401',
    ARUBA,
    '(status === 200 || status === 401)',
    'status >= 200 && status < 500 && status !== 404',
    [R],
  ],
  [
    'logout by GET when the POST is not taken',
    ARUBA,
    'if (taken(posted)) return true;',
    'return taken(posted);',
    [R, A],
  ],
  ['trust: the fingerprint shown at the first click', APP, '      pending.fp !== fp ||\n', '', [A]],
  [
    'a pin typed makes another session',
    CONFIG,
    '  a.fingerprint === b.fingerprint &&\n',
    '',
    [A, G],
  ],
  [
    'APs online only from a complete list',
    APP,
    'complete ? aps.length : undefined',
    'aps.length',
    [A],
  ],
  [
    'away delay from the first complete list',
    APP,
    'this.firstClientsAt === undefined && clients.complete',
    'this.firstClientsAt === undefined',
    [A],
  ],
];

/** Equivalent mutants, with the reason (no test can tell them apart). */
export const EQUIVALENT = [
  [
    'pin(): the typed fingerprint first',
    APP,
    'if (address === this.config.address && this.config.fingerprint) return this.config.fingerprint;',
    'adoptConfigPin() writes the typed fingerprint into the pins at every start, /data loaded or not, so the pins hold the same value (the change of a typed pin is tested: mutant "a pin typed makes another session")',
  ],
  [
    'refusal dropped when the account changes',
    APP,
    'if (accountChanged && this.memory.refused) {',
    'refusalKept() compares the mark with the new account (a collision is 1 in 256), and the first login taken erases the mark (mutant "refusal erased at success")',
  ],
  [
    'later() bounded',
    APP,
    'clamp(ms, 0, TIMINGS.rateLimitMax)',
    'every caller passes a bounded delay: pauses at most 6 h, the other timings are fixed constants',
  ],
  [
    'declared content-length',
    ARUBA,
    'if (Number.isFinite(declared) && declared > maxBytes) {',
    'the streaming count cuts the same answer a few kilobytes later',
  ],
];

function run(dir, tests, ms) {
  return new Promise((done) => {
    const { NODE_TEST_CONTEXT: _drop, ...env } = process.env;
    const child = spawn(process.execPath, ['--test', '--test-timeout=60000', ...tests], {
      cwd: dir,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
      done({ code: 'TIMEOUT', out });
    }, ms);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

async function main() {
  const base = process.argv[2];
  const filter = process.argv[3];
  if (!base) throw new Error('give your own temporary directory (mktemp -d)');
  const modules = join(base, 'node_modules');
  cpSync(join(REPO, 'node_modules'), modules, { recursive: true });
  // The unmodified suite first: a red baseline makes every mutant look killed.
  {
    const dir = mkdtempSync(join(base, 'baseline-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const { code } = await run(dir, ALL, 300_000);
      if (code !== 0) {
        console.log('baseline FAILED');
        rmSync(modules, { recursive: true, force: true });
        process.exitCode = 1;
        return;
      }
      console.log('baseline ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  let survived = 0;
  for (const [name, file, from, to, tests] of MUTANTS) {
    if (filter && !name.includes(filter)) continue;
    const dir = mkdtempSync(join(base, 'm-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const path = join(dir, file);
      const text = readFileSync(path, 'utf8');
      const n = text.split(from).length - 1;
      if (n !== 1) {
        console.log(`??       ${name}: ${n} matches`);
        survived += 1;
        continue;
      }
      writeFileSync(path, text.replace(from, to));
      const { code } = await run(dir, tests, 150_000);
      const killed = code !== 0 && code !== 'TIMEOUT';
      if (!killed) survived += 1;
      console.log(`${killed ? 'killed  ' : code === 'TIMEOUT' ? 'HANGS   ' : 'SURVIVED'} ${name}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  rmSync(modules, { recursive: true, force: true });
  for (const [name, , , why] of EQUIVALENT) console.log(`equiv.   ${name}: ${why}`);
  process.exitCode = survived > 0 ? 1 : 0;
}

if (process.argv[1] === new URL(import.meta.url).pathname) await main();
