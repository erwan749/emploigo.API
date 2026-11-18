import jwt from 'jsonwebtoken';
import { ApiError, forbidden, unauthenticated } from '../errors.js';
import { findAccountByPublicId } from '../modules/auth/auth.repository.js';
import { verifyAccessToken } from '../modules/auth/tokens.js';

/**
 * Exige un JWT valide dans l'en-tête « Authorization: Bearer <jeton> ». Le compte est relu en base
 * à chaque requête : un compte supprimé ou dont le mot de passe a changé perd l'accès tout de suite,
 * sans attendre l'expiration du jeton.
 */
export async function authenticate(req, res, next) {
  const header = req.get('authorization') ?? '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) throw unauthenticated();

  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch (error) {
    if (error instanceof jwt.TokenExpiredError) {
      // Code distinct : l'app sait qu'elle doit utiliser son jeton de rafraîchissement.
      throw new ApiError(401, 'TOKEN_EXPIRED', 'Jeton expiré');
    }
    throw unauthenticated('Jeton invalide');
  }

  const account = await findAccountByPublicId(claims.sub);
  if (!account || account.credential_version !== claims.ver) throw unauthenticated('Session révoquée');
  req.account = account;
  next();
}

/** Réserve une route à certains rôles (la carte et le carnet sont pour les jeunes). */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.account?.role)) throw forbidden('Réservé aux jeunes');
    next();
  };
}
