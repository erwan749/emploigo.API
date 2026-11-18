import { createApp } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';
import { logger } from './logger.js';
import { purgeExpired } from './modules/auth/auth.repository.js';

const app = createApp();
const server = app.listen(config.port, () => {
  logger.info({ port: config.port }, 'API EmploiGo démarrée');
});

// Purge régulière des inscriptions, jetons et liens expirés (durée de conservation limitée).
async function purge() {
  try {
    const removed = await purgeExpired();
    logger.info({ removed }, 'Purge des données temporaires');
  } catch (error) {
    logger.error({ err: error }, 'Purge impossible');
  }
}
const purgeTimer =
  config.purgeIntervalMinutes > 0 ? setInterval(purge, config.purgeIntervalMinutes * 60_000).unref() : null;

// Arrêt propre (docker stop envoie SIGTERM) : on finit les requêtes en cours, puis on ferme la base.
function shutdown(signal) {
  logger.info({ signal }, 'Arrêt demandé');
  if (purgeTimer) clearInterval(purgeTimer);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
