# Third-party notices

This integration is distributed under the Apache License 2.0 (see `LICENSE`).

## Aruba Instant REST API (protocol documentation)

- Source: the "Aruba Instant 8.x REST API Guide" of Hewlett Packard Enterprise (editions 8.10.0.x and
  8.12.0.0, https://arubanetworking.hpe.com/techdocs/Aruba-Instant-8.x-Books/), and the identical OEM
  "AOS-W Instant REST API Guide"; the Instant CLI reference for the columns of `show aps` and `show clients`.
  Read on 2026-12-02.
- What was used: the routes (`POST /rest/login` with `user` and `passwd`, `GET /rest/show-cmd` with
  `iap_ip_addr`, `cmd` and `sid`, `POST /rest/logout` with `sid`), port 4343, the `allow-rest-api` command,
  the `Status` envelope and the `Command output` field, to write the client and the simulated AP of the
  tests.
- No code is copied or ported from HPE or Aruba, and none of their software is shipped in this image: the
  integration only calls the documented REST API of the user's access point over the network.

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), installed from npm.
