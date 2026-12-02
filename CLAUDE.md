# CLAUDE.md

Project rules for coding assistants (Claude Code reads this file) and for human
contributors.

## What this is

A Gladys Assistant **external integration**: a Node.js service (Node 22+, ESM,
no build step) that runs in its own sandboxed Docker container and talks to
Gladys through
[`@gladysassistant/integration-sdk`](https://github.com/GladysAssistant/integration-sdk-js),
its only runtime dependency. It reads an Aruba Instant cluster (HPE) through
the REST API of its master AP ("Aruba Instant 8.x REST API Guide"), **read
only**.

## Commands

```bash
npm install
gi test                                   # or npm test (node --test --test-timeout=60000)
node --test test/app.test.js              # one file (through memcap on the dev VM)
npm run lint                              # ESLint
npm run format:check                      # Prettier, as the CI runs it
npm run cover                             # cover.png (800x534), plain Node
memcap node scripts/mutants.mjs "$(mktemp -d)"   # mutants of the guards, one at a time
```

## Architecture

```
index.js                          SDK wiring only (src/handlers.js registers before connect())
src/app.js                        ArubaApp: lifecycle, reads (one session each), presence, config buttons
src/aruba.js                      REST client on a pinned TLS socket, answers, CLI table parsers
src/devices.js                    the Gladys devices (pure)
src/store.js                      /data: pins, refused-account mark, pause, last read
src/config.js                     DEFAULT_CONFIG (mirrors the manifest) + normalization, MAC addresses
src/i18n.js                       texts in English and French
test/helpers/fakeAruba.js         simulated master AP (HTTPS, CLI tables) on 127.0.0.1
test/kit/                         parts of gladys-testkit (clocks, certificates)
scripts/mutants.mjs               mutants of the guards (list and runner)
```

## Safety rules of this integration

- **Read only**: the client sends only `show aps` and `show clients`
  (`SHOW_COMMANDS`); any other command is refused before a byte leaves. No
  feature is writable; `setValue` refuses everything. Never add a
  configuration command, an action nor a reboot.
- **One session per read**: login, the two shows, logout (always after a
  login the AP answered, also when the integration stops; the shutdown waits
  for it, bounded).
- The password goes only to the configured address, in the body of the
  login, on a connection whose certificate is the pinned one, checked before
  the first byte; the session id travels in the query of the shows. Neither
  is ever logged, in /data, a status nor an error (errors never carry the
  path).
- **Refusal**: only the AP's own envelope (`Status` not "Success") on the
  login; a refusal about sessions, a 401/403 without it, anything on a show
  is never one. 8-bit salted mark in /data, lifted by the Test button or other
  credentials.
- **Presence**: never "away" from an incomplete or unread client list; away
  only after the away delay; unknown is never published as 0.
- Clocks: monotonic for every decision; wall time only for /data.

## Rules

- **External ids are forever**: `aruba-cluster:main`, `aruba-ap:<serial>`,
  `aruba-client:<mac 12 hex>`, built with `gladys.externalIds`. The same goes
  for the manifest keys and the feature keys (`src/constants.js` FEATURES).
- **A device published again never loses a feature** (`withCreatedFeatures`).
- **The container rootfs is read-only**: write only under `/data`.
- **Versions belong to the Release workflow**; `test/manifest.test.js` checks
  that package.json, the lock and the manifest agree.
- **Changelog**: every user-visible change under `## [Unreleased]`.
- **User-facing text** is bilingual (English and French), docs in sync with
  the code.
- **Tests never touch the network** beyond 127.0.0.1; every wait is bounded
  (a test fails, it never hangs).
