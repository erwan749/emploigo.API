// Charge le jeu de données fictif (db/seed/dev.sql). Refusé en production.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'db', 'seed', 'dev.sql');

export async function seedDev(databaseUrl) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(await readFile(file, 'utf8'));
  } finally {
    await client.end();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.env.NODE_ENV === 'production') {
    console.error('Le jeu de données fictif ne se charge pas en production.');
    process.exit(1);
  }
  seedDev(process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL)
    .then(() => console.log('Données fictives chargées.'))
    .catch((error) => {
      console.error(error.message);
      process.exit(1);
    });
}
