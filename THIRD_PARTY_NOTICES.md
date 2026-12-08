# Third-party notices

This integration is distributed under the Apache License 2.0 (see `LICENSE`).

## Aruba Instant REST API (protocol documentation)

- Wanted source: the "Aruba Instant 8.x REST API Guide" of Hewlett Packard Enterprise (editions 8.10.0.x
  and 8.12.0.0, https://arubanetworking.hpe.com/techdocs/Aruba-Instant-8.x-Books/). **Not read**: the PDF
  answers 403 to scripts and no OEM copy was read. The routes below are the ones the guide is cited for;
  what is not confirmed is listed in `TODO.md` ("Next").
- What was read, on 2026-12-02: PowerArubaIAP (Apache-2.0, https://github.com/PowerAruba/PowerArubaIAP),
  a PowerShell module that calls the same API (`Connection.ps1`, `show-cmd.ps1`, `RestMethod.ps1`). It
  served to confirm the field names `Status`, `sid`, `Command output`, `CLI Command`, `IAP IP Address`, the
  `sid` and `iap_ip_addr` query parameters, and the `GET rest/logout` form of the logout. Its code is not
  copied nor ported (no PowerShell is taken); it is named here as a courtesy.
- Used: the routes (`POST /rest/login` with `user` and `passwd`, `GET /rest/show-cmd` with `iap_ip_addr`,
  `cmd` and `sid`, `POST /rest/logout` with `sid`, else `GET /rest/logout?sid=`), port 4343, the
  `allow-rest-api` command, the `Status` envelope and the `Command output` field, to write the client and
  the simulated AP of the tests.
- No code is copied or ported from HPE, Aruba or PowerArubaIAP, and none of their software is shipped in
  this image: the integration only calls the REST API of the user's access point over the network.

## Runtime dependency

- `@gladysassistant/integration-sdk` (Apache-2.0), installed from npm.

Aruba and its logo are trademarks of Hewlett Packard Enterprise Development LP. This integration is unofficial and is not affiliated with, endorsed or sponsored by Hewlett Packard Enterprise Development LP.
