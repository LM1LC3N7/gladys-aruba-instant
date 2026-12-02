// -----------------------------------------------------------------------------
// The texts users read (status, action results, feature names), in English
// and French. A text never quotes a password, a session id, nor anything
// typed by the user that was refused.
// -----------------------------------------------------------------------------

import { FEATURES as F, LIMITS } from './constants.js';

/** The text of a message in a language. */
export const word = (text, language) =>
  typeof text === 'string' ? text : (text?.[language] ?? text?.en ?? '');

const both = (en, fr) => ({ en, fr });
const MAX_STATUS = 900;

const KIND_NAMES = {
  cluster: both('Aruba Instant cluster', 'Cluster Aruba Instant'),
  ap: both('Access point', "Point d'accès"),
  client: both('Wi-Fi client', 'Client Wi-Fi'),
};

export const kindName = (kind, language = 'fr') =>
  word(KIND_NAMES[kind] ?? both(kind, kind), language);

const NAMES = {
  cluster: {
    [F.APS_ONLINE]: both('Access points online', "Points d'accès en ligne"),
    [F.CLIENTS]: both('Wi-Fi clients', 'Clients Wi-Fi'),
  },
  ap: {
    [F.AP_ONLINE]: both('Online', 'En ligne'),
    [F.AP_CLIENTS]: both('Wi-Fi clients', 'Clients Wi-Fi'),
  },
  client: {
    [F.PRESENCE]: both('Present on the Wi-Fi', 'Présent sur le Wi-Fi'),
  },
};

/** The name of a feature. */
export function featureName(kind, key, language = 'fr') {
  const name = NAMES[kind]?.[key];
  return name ? word(name, language) : key;
}

const CONFIG_ERRORS = {
  empty: both(
    'Type the IP address of the master Instant AP, a user name and password of the AP, save, then click "Trust the certificate" twice.',
    "Saisissez l'adresse IP de l'AP Instant maître, un identifiant et un mot de passe de l'AP, enregistrez, puis cliquez deux fois sur « Faire confiance au certificat ».",
  ),
  invalid: both('The address of the AP is not valid.', "L'adresse de l'AP n'est pas valide."),
  'not-ip': both(
    'Type the IPv4 address of the master AP (or of the virtual controller), not a name: the API asks for it.',
    "Saisissez l'adresse IPv4 de l'AP maître (ou du contrôleur virtuel), pas un nom : l'API la demande.",
  ),
  scheme: both(
    'The integration talks to the AP in HTTPS only: type its address alone.',
    "L'intégration parle à l'AP en HTTPS seulement : saisissez son adresse seule.",
  ),
  credentials: both(
    'No user name nor password in the address: use the fields below it.',
    "Pas d'identifiant ni de mot de passe dans l'adresse : utilisez les champs prévus.",
  ),
  path: both('Type the address alone, without a path.', "Saisissez l'adresse seule, sans chemin."),
  broadcast: both(
    'This address is not one of an AP (broadcast, multicast or 0.0.0.0).',
    "Cette adresse n'est pas celle d'un AP (diffusion, multicast ou 0.0.0.0).",
  ),
  fingerprint: both(
    'The certificate fingerprint is not a SHA-256 one (64 hexadecimal digits).',
    "L'empreinte du certificat n'est pas une SHA-256 (64 caractères hexadécimaux).",
  ),
  'no-account': both(
    'Type the user name and password of an administrator of the AP.',
    "Saisissez l'identifiant et le mot de passe d'un administrateur de l'AP.",
  ),
  'no-user': both(
    'A password without a user name: type the user name too.',
    "Un mot de passe sans identifiant : saisissez aussi l'identifiant.",
  ),
  'no-password': both('Type the password of the AP.', "Saisissez le mot de passe de l'AP."),
  'bad-user': both(
    `The user name is not valid (no control character, ${LIMITS.userLength} characters at most).`,
    `L'identifiant n'est pas valide (aucun caractère de contrôle, ${LIMITS.userLength} caractères au plus).`,
  ),
  'bad-password': both(
    `The password is not valid (no control character, ${LIMITS.passwordLength} characters at most).`,
    `Le mot de passe n'est pas valide (aucun caractère de contrôle, ${LIMITS.passwordLength} caractères au plus).`,
  ),
  'too-many-macs': both(
    `Too many MAC addresses to track (${LIMITS.trackedMacs} at most).`,
    `Trop d'adresses MAC à suivre (${LIMITS.trackedMacs} au plus).`,
  ),
};

const FAILURES = {
  nopin: both('certificate not pinned yet', 'certificat pas encore épinglé'),
  pin: both('certificate of the AP changed', "certificat de l'AP changé"),
  denied: both('user name or password refused', 'identifiant ou mot de passe refusé'),
  busy: both(
    'login not taken (too many sessions open on the AP?)',
    "connexion non prise (trop de sessions ouvertes sur l'AP ?)",
  ),
  unauth: both('not taken (HTTP 401)', 'non pris (HTTP 401)'),
  forbidden: both('not allowed (HTTP 403)', 'non autorisé (HTTP 403)'),
  rate: both('too many requests, paused', 'trop de requêtes, pause'),
  notfound: both(
    'REST API not found (allow-rest-api enabled on the master AP?)',
    "API REST introuvable (allow-rest-api activé sur l'AP maître ?)",
  ),
  server: both('error of the AP', "erreur de l'AP"),
  redirect: both('redirected (not the REST API?)', "redirigé (pas l'API REST ?)"),
  failed: both(
    'show command not done (session expired?)',
    'commande show non faite (session expirée ?)',
  ),
  network: both('AP unreachable', 'AP injoignable'),
  timeout: both('no answer in time', 'pas de réponse à temps'),
  size: both('answer too large', 'réponse trop grande'),
  format: both(
    'answer not understood (not an Instant AP?)',
    'réponse non comprise (pas un AP Instant ?)',
  ),
  aborted: both('stopped', 'arrêté'),
};

const failureWord = (err) => FAILURES[err?.kind] ?? both('error', 'erreur');

export const T = {
  join(parts) {
    const out = {};
    for (const lang of ['en', 'fr']) {
      out[lang] = parts
        .map((p) => word(p, lang))
        .filter(Boolean)
        .join(' ')
        .slice(0, MAX_STATUS);
    }
    return out;
  },
  configUnread: (s) =>
    both(
      `Gladys did not give the configuration: tried again in ${s} s.`,
      `Gladys n'a pas donné la configuration : nouvel essai dans ${s} s.`,
    ),
  configError: (code, at) => {
    if (code === 'bad-mac') {
      return both(
        `Entry ${at ?? '?'} of the MAC addresses to track is not a MAC address of a device (6 bytes, not broadcast nor multicast).`,
        `L'entrée ${at ?? '?'} des adresses MAC à suivre n'est pas l'adresse MAC d'un appareil (6 octets, ni diffusion ni multicast).`,
      );
    }
    return CONFIG_ERRORS[code] ?? CONFIG_ERRORS.invalid;
  },
  noPin: both(
    'The certificate of the AP is not pinned yet: nothing is sent. Click "Trust the certificate" twice (or type its fingerprint).',
    "Le certificat de l'AP n'est pas encore épinglé : rien n'est envoyé. Cliquez deux fois sur « Faire confiance au certificat » (ou saisissez son empreinte).",
  ),
  pinChanged: (fp) =>
    both(
      `The certificate of the AP changed: nothing is sent, the password neither (seen: ${fp ?? '?'}). If the certificate of the AP was renewed, click "Trust the certificate" twice or type this fingerprint.`,
      `Le certificat de l'AP a changé : rien n'est envoyé, le mot de passe non plus (vu : ${fp ?? '?'}). Si le certificat de l'AP a été renouvelé, cliquez deux fois sur « Faire confiance au certificat » ou saisissez cette empreinte.`,
    ),
  pinNotKept: (fp) =>
    both(
      `Certificate seen (${fp}) but /data could not keep it: type this fingerprint in the configuration.`,
      `Certificat vu (${fp}) mais /data n'a pas pu le garder : saisissez cette empreinte dans la configuration.`,
    ),
  accountRefused: both(
    'The AP refused the user name or password: nothing is tried again until you save other ones or click Test.',
    "L'AP a refusé l'identifiant ou le mot de passe : rien n'est réessayé avant que vous en enregistriez d'autres ou cliquiez sur Tester.",
  ),
  paused: (min) =>
    both(
      `The AP asked to wait (429 or 5xx): reads paused for about ${min} min.`,
      `L'AP a demandé d'attendre (429 ou 5xx) : lectures en pause pour environ ${min} min.`,
    ),
  connecting: both('Connecting to the Instant AP...', "Connexion à l'AP Instant..."),
  connected: ({ aps, clients, tracked, present, interval }) =>
    both(
      `Connected: ${aps} access point(s) online, ${clients} Wi-Fi client(s); ${present}/${tracked} tracked address(es) present; read every ${interval} s.`,
      `Connecté : ${aps} point(s) d'accès en ligne, ${clients} client(s) Wi-Fi ; ${present}/${tracked} adresse(s) suivie(s) présente(s) ; lecture toutes les ${interval} s.`,
    ),
  incomplete: both(
    'Some rows of the client list could not be read: a tracked address not seen stays unknown (not away).',
    "Des lignes de la liste des clients n'ont pas pu être lues : une adresse suivie non vue reste inconnue (pas absente).",
  ),
  clientsUnread: (err) => {
    const what = failureWord(err);
    return both(
      `The client list was not read (${what.en}): presence unknown this time.`,
      `La liste des clients n'a pas été lue (${what.fr}) : présence inconnue cette fois.`,
    );
  },
  unnamed: (n) =>
    both(
      `${n} access point(s) without a readable serial number: counted, without a device.`,
      `${n} point(s) d'accès sans numéro de série lisible : comptés, sans appareil.`,
    ),
  overflow: both(
    `More objects than the integration reads (${LIMITS.aps} access points, ${LIMITS.clients} clients): the others are left out.`,
    `Plus d'objets que l'intégration n'en lit (${LIMITS.aps} points d'accès, ${LIMITS.clients} clients) : les autres sont laissés de côté.`,
  ),
  failure: (err) => {
    if (err?.kind === 'pin') return T.pinChanged(err.fingerprint);
    const what = failureWord(err);
    return both(`Aruba Instant: ${what.en}.`, `Aruba Instant : ${what.fr}.`);
  },
  dataUnreadable: both(
    '/data is unreadable: read again every 10 s; meanwhile nothing is learnt nor kept (pin).',
    "/data est illisible : relu toutes les 10 s ; en attendant, rien n'est appris ni gardé (épingle).",
  ),
  readOnly: both(
    'This integration is read only: nothing is sent to the access points.',
    "Cette intégration est en lecture seule : rien n'est envoyé aux points d'accès.",
  ),
  badge: {
    missing: both('Not in the last read of the AP', "Absent de la dernière lecture de l'AP"),
  },
  test: {
    ok: (aps) =>
      both(
        `Connected: the master AP answered, ${aps} access point(s) online.`,
        `Connecté : l'AP maître a répondu, ${aps} point(s) d'accès en ligne.`,
      ),
    noPin: (fp) =>
      both(
        `The AP answers, but its certificate is not pinned: nothing else was sent. Fingerprint seen: ${fp}. Compare it with your browser, then click "Trust the certificate" twice.`,
        `L'AP répond, mais son certificat n'est pas épinglé : rien d'autre n'a été envoyé. Empreinte vue : ${fp}. Comparez-la avec votre navigateur, puis cliquez deux fois sur « Faire confiance au certificat ».`,
      ),
    paused: (status, s) =>
      both(`${word(status, 'en')} (${s} s left)`, `${word(status, 'fr')} (encore ${s} s)`),
    waiting: (status, s) =>
      both(
        `${word(status, 'en')} Last read less than the refresh ago: the next one in ${s} s.`,
        `${word(status, 'fr')} Dernière lecture il y a moins que le rafraîchissement : la prochaine dans ${s} s.`,
      ),
    reading: both(
      'A read is running: try again in a few seconds.',
      'Une lecture est en cours : réessayez dans quelques secondes.',
    ),
  },
  trust: {
    same: (fp) =>
      both(
        `This certificate is already the pinned one (${fp}).`,
        `Ce certificat est déjà celui épinglé (${fp}).`,
      ),
    typed: (fp) =>
      both(
        `A fingerprint is typed in the configuration: it decides (seen now: ${fp}). Empty the field to use this button.`,
        `Une empreinte est saisie dans la configuration : elle décide (vue maintenant : ${fp}). Videz le champ pour utiliser ce bouton.`,
      ),
    confirm: (fp, first, address) =>
      both(
        `${first ? 'Certificate' : 'NEW certificate'} of ${address}: ${fp}. Compare it with the one your browser shows, then click again within 2 minutes to pin it. Nothing else was sent.`,
        `${first ? 'Certificat' : 'NOUVEAU certificat'} de ${address} : ${fp}. Comparez-le avec celui affiché par votre navigateur, puis cliquez de nouveau dans les 2 minutes pour l'épingler. Rien d'autre n'a été envoyé.`,
      ),
    done: (fp) =>
      both(
        `Certificate pinned (${fp}): the integration connects now.`,
        `Certificat épinglé (${fp}) : l'intégration se connecte maintenant.`,
      ),
  },
};
