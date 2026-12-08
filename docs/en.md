# Aruba Instant

Gladys reads your **Aruba Instant** (HPE) Wi-Fi cluster through the REST API of its master access point:
the access points online, the number of Wi-Fi clients, and the presence of the phones or devices whose MAC
address you list.

Unofficial integration, not affiliated with HPE nor Aruba. **Never tested with a real device**: written from
the "Aruba Instant 8.x REST API Guide" of HPE and tested against a simulated AP. Feedback welcome.

## Read only

The integration only sends two **show** commands to the master AP: `show aps` and `show clients`. It never
sends a configuration command, an action nor a reboot: the client refuses any other command before a byte
leaves, and no feature of Gladys can write to the APs (a value sent by a scene is refused).

## Before you start

1. On the master Instant AP (or the virtual controller), enable the REST API, in the CLI:
   `configure terminal`, `allow-rest-api`, `exit`, `commit apply`.
2. An **administrator account** of the AP (the REST API takes no other). A dedicated one is best.
3. The **IPv4 address** of the master AP or of the virtual controller (the API needs an IP address in each
   show command, not a name). The API answers on HTTPS port 4343.

## Configuration

- **IP address of the master AP**: e.g. `192.168.1.2` (add `:port` if it is not 4343).
- **Certificate fingerprint** (optional): an Instant AP shows a self-signed certificate. Leave empty, save,
  then click **Trust the certificate** twice: the first click shows the SHA-256 fingerprint seen (nothing
  else is sent), compare it with the one your browser shows on `https://<ip>:4343`, then click again within
  2 minutes. Or type the fingerprint yourself. Nothing, the password neither, is ever sent to another
  certificate; if the AP shows another one later, everything stops and the status shows the new
  fingerprint.
- **User name** and **password** of the AP: the password is kept by Gladys in its database, never shown
  again, sent only to the master AP in the login, once its certificate is checked.
- **MAC addresses to track**: separated by commas, 32 at most, e.g. `aa:bb:cc:dd:ee:ff`. A phone often uses
  a private (random) address per Wi-Fi network: copy the one its Wi-Fi settings show for this network.
- **Away after** (minutes, 5 by default): a tracked address missing from the client list is said away only
  after this delay (a sleeping phone leaves the Wi-Fi for a while).
- **Refresh** (seconds, 60 by default, 30 to 3600).

## Devices (Discovery)

| Device                | Id                                  | Features                                    |
| --------------------- | ----------------------------------- | ------------------------------------------- |
| Aruba Instant cluster | `aruba-cluster:main`                | access points online, Wi-Fi clients         |
| Access point          | `aruba-ap:<serial number>`          | online (1/0), its Wi-Fi clients             |
| Wi-Fi client          | `aruba-client:<MAC, 12 hex digits>` | present on the Wi-Fi (presence sensor, 1/0) |

The ids are fixed: the serial number of the AP (`Serial #` of `show aps`, in small letters) and the MAC
address. An AP whose serial number cannot be read is counted, without a device. Only the tracked addresses
become devices; the other clients are only counted, and nothing about them is kept.

## How it reads

Each read is one session: a login (`POST /rest/login`), `show aps`, `show clients`, then a logout
(`POST /rest/logout` with the session id in the body, then, only if the AP does not take it, one
`GET /rest/logout?sid=…`), sent after every login the AP answered, even when a show failed or the integration
stops meanwhile (a login cut before its answer leaves a session the AP closes at its own idle timeout).

- An AP missing from a complete `show aps` list is **offline** (0); its client count is then unknown.
- A tracked address in the client list is **present** (1). Missing from complete lists for longer than the
  away delay: **away** (0). After a start, an address never seen stays unknown until a full delay has
  passed since the first complete list.
- A client list not read, or incomplete (a row that cannot be read, more than 4096 clients, a count that
  differs from the rows or is missing): the presence stays **unknown**, nothing is published; the count of
  online APs from an incomplete `show aps` is not published either.
- A value is never published as 0 when it is unknown.

## Errors

- **User name or password refused** (the AP says so at the login): the integration stops trying, so as not
  to lock the account, until you save other credentials or click **Test the connection**. A refused
  account is kept in `/data` only as an 8-bit salted mark (it can never tell the password), erased at the
  next success. A 401/403 on a show, a session expired or a login refused for too many sessions is not a
  refusal.
- **429 or 5xx**: the reads pause (1 min to 6 h, the `Retry-After` of the AP when given), also across a
  restart.
- Other failures: tried again, spaced (from 30 s, doubling up to 30 min, never sooner than the refresh).
- **REST API not found**: check `allow-rest-api` on the master AP.

## Limits

- One cluster per integration; the master AP is read (it answers for the whole cluster).
- The client list of `show clients` is the CLI text inside the JSON answer: the integration reads its
  columns by their names (`MAC Address`, `Name`, `Access Point`), from the line of dashes under them.
- Never tested with a real Instant AP: the shapes of the answers follow the guide as cited by other clients
  and the CLI reference. The form of the logout is not confirmed: the POST form comes from the guide as
  cited, the GET form from the PowerArubaIAP module; both are tried, the GET only when the POST is not
  taken. If neither closes the session, the AP closes it at its own idle timeout, and a login may be
  refused for too many sessions until then.

Aruba and its logo are trademarks of Hewlett Packard Enterprise Development LP. This integration is unofficial and is not affiliated with, endorsed or sponsored by Hewlett Packard Enterprise Development LP.
