# gladys-aruba-instant

[Gladys Assistant](https://gladysassistant.com) external integration for **Aruba Instant** (HPE) Wi-Fi
access points: the access points online, the number of Wi-Fi clients, and the presence of the MAC
addresses you choose, read through the REST API of the master AP (HTTPS, port 4343), with the certificate
pinned on the user's confirmation. **Read only**: only the `show aps` and `show clients` commands are ever
sent.

Unofficial, not affiliated with HPE nor Aruba. **Never tested with a real device yet.**

- User guide: [English](docs/en.md), [français](docs/fr.md).
- API: "Aruba Instant 8.x REST API Guide" (HPE): `POST /rest/login`, `GET /rest/show-cmd`,
  `POST /rest/logout` (else `GET /rest/logout?sid=`, form to confirm); enable it on the master AP with `allow-rest-api`.
- Safety: one session per read, logged out after each login the AP answered; a refused account is never tried again alone; no
  feature writes to the APs.

## Development

```bash
npm install
gi test    # or: npm test (node --test --test-timeout=60000)
gi ci      # format, lint, tests on Node 24 and 22, Docker build, store validator
```

The tests run against the SDK's fake Gladys and a simulated master AP on 127.0.0.1 (HTTPS with a
self-signed certificate, CLI tables as the Instant CLI prints them), never the network. See `CLAUDE.md` for
the architecture and the rules, `TODO.md` for the decisions and what comes next.

## License

Apache-2.0 (`LICENSE`). Written from the public REST API guide of HPE; no code of HPE or Aruba is here. See
`THIRD_PARTY_NOTICES.md`.

Aruba and its logo are trademarks of Hewlett Packard Enterprise Development LP. This integration is unofficial and is not affiliated with, endorsed or sponsored by Hewlett Packard Enterprise Development LP.
