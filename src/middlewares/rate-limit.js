import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import { config } from '../config.js';

// Limites de débit contre la force brute et l'envoi massif d'emails. Le magasin par défaut est en
// mémoire : il suffit pour une instance ; avec plusieurs conteneurs, brancher un magasin partagé
// (Redis) pour que la limite soit commune.
function limiter({ windowMinutes, limit, key }) {
  return rateLimit({
    windowMs: windowMinutes * 60_000,
    limit: config.isTest ? 1000 : limit,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    keyGenerator: key,
    handler: (req, res, next, options) => {
      res.status(429).json({
        code: 'RATE_LIMITED',
        message: 'Trop de tentatives, réessayez plus tard',
      });
    },
  });
}

/** Connexion : par adresse IP et par identifiant tapé, pour freiner la force brute. */
export const loginLimiter = limiter({
  windowMinutes: 15,
  limit: 10,
  key: (req) => `${ipKey(req)}|${String(req.body?.identifier ?? '').trim().toLowerCase()}`,
});

/** Envois d'emails (inscription, renvoi de code, mot de passe oublié). */
export const mailLimiter = limiter({ windowMinutes: 15, limit: 5, key: ipKey });

/** Essais de code et de lien. */
export const codeLimiter = limiter({ windowMinutes: 15, limit: 20, key: ipKey });

/** Toute l'API, en garde-fou. */
export const globalLimiter = limiter({ windowMinutes: 1, limit: 300, key: ipKey });

// ipKeyGenerator regroupe les adresses IPv6 par sous-réseau /56 : sinon un client pourrait
// changer d'adresse à chaque requête pour échapper à la limite.
function ipKey(req) {
  return ipKeyGenerator(req.ip ?? '0.0.0.0');
}
