import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { config } from './config.js';
import { pool } from './db.js';
import { errorHandler, notFoundHandler } from './errors.js';
import { logger } from './logger.js';
import { globalLimiter } from './middlewares/rate-limit.js';
import { accountRouter } from './modules/account/account.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { AVATARS } from './modules/auth/rules.js';
import { historyRouter, logbookRouter } from './modules/logbook/logbook.routes.js';
import { mapRouter } from './modules/map/map.routes.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const openapi = YAML.parse(readFileSync(path.join(root, 'openapi', 'openapi.yaml'), 'utf8'));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('query parser', 'simple');

  // Journal de chaque requête (méthode, chemin, statut, durée), en JSON pour Loki. Les URL ne
  // contiennent jamais de position ni de secret ; les en-têtes sensibles sont masqués (logger.js).
  app.use(
    pinoHttp({
      logger,
      customLogLevel: (req, res, error) => (error || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info'),
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: req.url, ip: req.remoteAddress }),
        res: (res) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  app.use(helmet());
  // L'app Android n'est pas soumise à CORS ; seules les origines web listées sont acceptées.
  app.use(cors({ origin: config.corsOrigins, exposedHeaders: ['Retry-After', 'RateLimit', 'RateLimit-Policy'] }));
  app.use(express.json({ limit: '20kb' }));
  app.use('/api', globalLimiter);

  // Santé : l'API et sa base répondent (sonde Docker / Azure).
  app.get('/api/ping', async (req, res) => {
    try {
      await pool.query('SELECT 1');
      res.json({ status: 'ok' });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  // Documentation OpenAPI : le contrat (JSON) et une interface Swagger pour l'essayer.
  app.get('/api/openapi.json', (req, res) => res.json(openapi));
  app.use(
    '/api/docs',
    // L'interface Swagger a besoin de scripts en ligne : CSP assouplie sur ces seules pages.
    helmet({ contentSecurityPolicy: { directives: { 'script-src': ["'self'", "'unsafe-inline'"] } } }),
    swaggerUi.serve,
    swaggerUi.setup(openapi, { customSiteTitle: 'API EmploiGo' }),
  );

  app.get('/api/avatars', (req, res) => res.json({ items: AVATARS }));
  app.use('/api/auth', authRouter);
  app.use('/api/me', accountRouter);
  app.use('/api/logbook', logbookRouter);
  app.use('/api/history', historyRouter);
  app.use('/api', mapRouter);

  // Photos des établissements, servies depuis un dossier du serveur ; une photo change de nom quand
  // elle est remplacée, le téléphone peut donc la garder un jour.
  app.use(
    '/api/establishment-images',
    express.static(path.resolve(config.establishmentImagesDir), { maxAge: '1d', index: false, dotfiles: 'deny', fallthrough: true }),
  );

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
