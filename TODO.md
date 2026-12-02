# TODO — Aruba Instant v1

Handoff document: what is done, what was decided, what comes next.

## Status

- [x] **Milestone 1 — core** (2026-12-02): REST client of the master AP on a
      pinned TLS socket (login, `show aps`, `show clients`, logout), read
      only; Discovery of the cluster, the access points and the tracked MAC
      addresses; presence with an away delay; refused-account mark; 429/5xx
      pause; two-click certificate trust; docs en/fr. Tested against the SDK's
      fake Gladys and a simulated AP over HTTPS on 127.0.0.1. **Never tested
      with a real Instant AP.**

## Decisions

- **Version 0.1.0** set by hand in `package.json`, `package-lock.json`, the
  manifest and the `docker_image` tag (`ghcr.io/lm1lc3n7/gladys-aruba-instant:0.1.0`).
- **Reference**: the "Aruba Instant 8.x REST API Guide" of HPE (8.10, 8.12;
  the PDF answers 403 to scripts, the OEM "AOS-W Instant REST API Guide" is
  the same text) and the CLI reference. No code read nor copied; notice in
  `THIRD_PARTY_NOTICES.md`. The field names `Status`, `sid`, `Command output`
  are the ones of the guide (also read by the Apache-2.0 PowerShell module
  PowerArubaIAP, only to confirm the field names, nothing taken).
- **Read only** (brief lot 26): `SHOW_COMMANDS` holds the only two commands;
  the client refuses any other text before sending; every feature is
  `read_only`; `setValue` refuses. No boolean option exists in the manifest.
- **Category** `network` (presence, LAN equipment; §3 of the catalog
  categories). No `keywords` (rule). World-wide (no `countries`).
- **Address**: IPv4 only (the API asks for `iap_ip_addr` in each show; the
  configured address is sent there). Port 4343 by default.
- **One session per read**, logged out each time (proposition: "session
  fermée par /rest/logout"); the logout is not tied to the stop signal so a
  read cut by a stop still closes its session; the shutdown waits for it
  (3 s at most). A login cut before its answer cannot be logged out (no sid):
  the AP's idle timeout closes it (said in the docs).
- **Refusal** = the AP's envelope with `Status` not "Success" on the login
  (any HTTP status but 404/5xx). An error text that speaks of sessions is
  "busy", not a refusal (hypothesis: the text of a full session table; to
  check on a real AP). 401/403 without the envelope, show errors: never a
  refusal. 8-bit salted mark (fiche: 4-8 bits for a human password).
- **Show "Failed"** (session expired, command not taken): the read fails and
  is tried again (new login next time).
- **CLI tables**: columns cut at the dashes under the header (the CLI pads
  every column); the table is found by its column names (`Name`, `IP
Address`, `Mode` for `show aps`; `MAC Address` for `show clients`); a row
  that runs over a column start is skipped and makes the list incomplete.
  `Number of Clients :N` after the table is compared with the rows read.
  **To confirm on a real AP**: the exact column names of 8.x (`Serial #`,
  `Clients`, `Access Point`), the master marker `*` after the IP.
- **Identity**: AP = `Serial #` in small letters (stable, unique); an AP
  without a readable one is counted, without a device (no fallback on the
  name, which the user can change). Client = MAC address, 12 hex digits.
- **Presence**: present when listed; away only after the away delay (5 min
  by default, 0 to 60) without being seen in complete lists; unknown before a
  full delay after the start, and for an incomplete or unread list. Category
  `presence-sensor`/`binary` (as gladys-livebox).
- **Feature categories**: counts `unknown`/`unknown` (no core category);
  AP online `unknown`/`binary` read only.
- **Privacy**: only the tracked MAC addresses become devices; the other
  clients are counted in memory only; nothing about clients in /data.
- **The client list is secondary**: its failure leaves presence unknown and
  never stops the AP values (fiche: secondary endpoint).
- **CI**: `timeout-minutes` added to the jobs of `.github/workflows/ci.yml`
  (from the neighbour gladys-xen-orchestra).

## Next

- Test with a real Instant AP (8.10 or later): the login error texts, the
  exact columns of `show aps` / `show clients`, the session limit, a VC IP
  given as `iap_ip_addr`.
- Maybe: signal and access point of each tracked client; the uplink of the
  APs (`show aps` columns), per-SSID client counts.
