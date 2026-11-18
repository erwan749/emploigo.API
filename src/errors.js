import { logger } from './logger.js';

/**
 * Une erreur prévue, renvoyée au client sous la forme { code, message } : le code est stable
 * (l'app Android s'en sert), le message est lisible par un humain.
 */
export class ApiError extends Error {
  constructor(status, code, message, { retryAfter, details } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.details = details;
  }
}

export const badRequest = (message = 'Entrée invalide', details) =>
  new ApiError(400, 'INVALID_INPUT', message, { details });
export const unauthenticated = (message = 'Authentification nécessaire') =>
  new ApiError(401, 'UNAUTHENTICATED', message);
export const forbidden = (message = 'Accès refusé') => new ApiError(403, 'FORBIDDEN', message);
export const notFound = (code = 'NOT_FOUND', message = 'Ressource introuvable') =>
  new ApiError(404, code, message);

export function notFoundHandler(req, res) {
  res.status(404).json({ code: 'NOT_FOUND', message: 'Route inconnue' });
}

// Express 5 transmet aussi les erreurs des fonctions async : pas besoin de try/catch partout.
// eslint-disable-next-line no-unused-vars
export function errorHandler(error, req, res, next) {
  if (error instanceof ApiError) {
    if (error.retryAfter) res.set('Retry-After', String(error.retryAfter));
    const body = { code: error.code, message: error.message };
    if (error.details) body.details = error.details;
    return res.status(error.status).json(body);
  }
  // Corps JSON illisible ou trop gros (express.json).
  if (error.type === 'entity.parse.failed') {
    return res.status(400).json({ code: 'INVALID_INPUT', message: 'JSON illisible' });
  }
  if (error.type === 'entity.too.large') {
    return res.status(413).json({ code: 'INVALID_INPUT', message: 'Corps de requête trop gros' });
  }
  // Base de données injoignable : 503, le client peut réessayer.
  if (['ECONNREFUSED', 'ENOTFOUND', '57P01', '57P03', '08006', '08001'].includes(error.code)) {
    logger.error({ err: error }, 'Base de données indisponible');
    return res.status(503).json({ code: 'UNAVAILABLE', message: 'Service temporairement indisponible' });
  }
  // Le détail d'une erreur inattendue reste dans les journaux, jamais dans la réponse.
  (req.log ?? logger).error({ err: error }, 'Erreur inattendue');
  return res.status(500).json({ code: 'INTERNAL_ERROR', message: 'Erreur interne' });
}
