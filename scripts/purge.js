// Purge manuelle (ou par une tâche planifiée) des données temporaires expirées.
import { pool } from '../src/db.js';
import { purgeExpired } from '../src/modules/auth/auth.repository.js';

try {
  console.log(await purgeExpired());
} finally {
  await pool.end();
}
