import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { config } from '../../config.js';

/**
 * Jeton d'accès JWT (HS256), de courte durée (15 min par défaut). Il porte :
 * - sub : l'identifiant public du compte ;
 * - role : JEUNE ou ADMIN ;
 * - ver : la version des identifiants, pour révoquer les anciens jetons à chaque changement de
 *   mot de passe.
 * Il ne contient aucune donnée personnelle (pas d'email, pas de pseudo) : un JWT se lit sans clé.
 */
export function signAccessToken(account) {
  return jwt.sign({ role: account.role, ver: account.credential_version }, config.jwt.secret, {
    algorithm: 'HS256',
    subject: account.public_id,
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
    expiresIn: config.jwt.accessTtlSeconds,
  });
}

/** Les revendications d'un jeton valide ; lève une erreur jsonwebtoken sinon. */
export function verifyAccessToken(token) {
  return jwt.verify(token, config.jwt.secret, {
    algorithms: ['HS256'], // jamais « none », ni un autre algorithme imposé par le client
    issuer: config.jwt.issuer,
    audience: config.jwt.audience,
  });
}

/** Un secret aléatoire opaque (jeton de rafraîchissement, lien de réinitialisation). */
export function randomToken() {
  return randomBytes(32).toString('base64url');
}

/** Ce qu'on garde d'un secret en base : son empreinte SHA-256, jamais le secret lui-même. */
export function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Un code à 6 chiffres, tiré par un générateur cryptographique. */
export function randomCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

/**
 * L'empreinte d'un code, liée à son inscription et à la clé du serveur (HMAC) : avec la base
 * seule, on ne peut pas retrouver un code en essayant le million de possibilités.
 */
export function codeHash(registrationId, code) {
  return createHmac('sha256', config.jwt.secret).update(`registration:${registrationId}:${code}`).digest('hex');
}

/** Comparaison en temps constant de deux empreintes hexadécimales. */
export function sameHash(a, b) {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
