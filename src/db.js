import pg from 'pg';
import { config } from './config.js';
import { logger } from './logger.js';

// Les BIGINT (identifiants internes, total d'une recherche) sont lus comme des nombres : ils
// restent très loin de Number.MAX_SAFE_INTEGER.
pg.types.setTypeParser(pg.types.builtins.INT8, (value) => Number.parseInt(value, 10));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: config.databasePoolSize,
  // Une requête bloquée ne doit pas immobiliser l'API.
  statement_timeout: 10_000,
  idleTimeoutMillis: 30_000,
  application_name: 'emploigo-api',
});

pool.on('error', (error) => logger.error({ err: error }, 'Erreur du pool PostgreSQL'));

/** Une requête paramétrée : les valeurs ne sont jamais concaténées au SQL (injection SQL). */
export function query(text, params = [], client = pool) {
  return client.query(text, params);
}

/** Exécute `work(client)` dans une transaction, annulée si une erreur survient. */
export async function transaction(work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
