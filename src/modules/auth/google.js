// Vérification du jeton d'identité (idToken) envoyé par l'app après « Continuer avec Google ».
// L'app ne transmet que ce jeton signé par Google ; l'API vérifie elle-même :
//   - la signature, avec les clés publiques de Google (téléchargées puis gardées en cache) ;
//   - l'émetteur (accounts.google.com) ;
//   - l'audience : l'identifiant du client OAuth « Web » du projet (GOOGLE_CLIENT_IDS) ;
//   - la date d'expiration ;
//   - email_verified : Google certifie que l'adresse appartient à l'utilisateur.
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { config } from '../../config.js';
import { ApiError } from '../../errors.js';

const GOOGLE_CERTS_URL = new URL('https://www.googleapis.com/oauth2/v3/certs');
const GOOGLE_ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];

let keys = null;

/** Tests seulement : remplace les clés de Google par un jeu de clés local. */
export function useGoogleKeysForTests(localKeys) {
  if (!config.isTest) throw new Error('Réservé aux tests');
  keys = localKeys;
}

function googleKeys() {
  keys ??= createRemoteJWKSet(GOOGLE_CERTS_URL);
  return keys;
}

const refused = () => new ApiError(401, 'INVALID_GOOGLE_TOKEN', 'Connexion Google refusée : réessaie');

/** Les informations utiles du jeton : { sub, email } (e-mail en minuscules), ou une erreur 401. */
export async function verifyGoogleIdToken(idToken) {
  if (config.google.clientIds.length === 0) {
    throw new ApiError(503, 'GOOGLE_NOT_CONFIGURED', 'La connexion Google n’est pas encore disponible');
  }
  let payload;
  try {
    ({ payload } = await jwtVerify(idToken, googleKeys(), {
      issuer: GOOGLE_ISSUERS,
      audience: config.google.clientIds,
      algorithms: ['RS256'],
    }));
  } catch {
    throw refused();
  }
  if (typeof payload.sub !== 'string' || typeof payload.email !== 'string') throw refused();
  if (payload.email_verified !== true) {
    throw new ApiError(401, 'GOOGLE_EMAIL_NOT_VERIFIED', 'Ton adresse Google n’est pas vérifiée');
  }
  return { sub: payload.sub, email: payload.email.trim().toLowerCase() };
}
