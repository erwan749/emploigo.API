import pino from 'pino';
import { config } from './config.js';

// Journaux JSON sur la sortie standard : Docker les collecte, puis Loki / Grafana (zone SOC).
// Les secrets et la position d'un jeune ne doivent jamais apparaître dans un journal : ces
// champs sont masqués, quel que soit l'endroit où ils sont journalisés.
export const logger = pino({
  level: config.isTest ? 'silent' : config.logLevel,
  base: { service: 'emploigo-api', env: config.env },
  timestamp: pino.stdTimeFunctions.isoTime,
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["search-area"]',
      'req.headers["search-bounds"]',
      'req.headers["place-query"]',
      'password',
      'confirmation',
      'currentPassword',
      'refreshToken',
      'token',
      'code',
    ],
    censor: '[masqué]',
  },
});
