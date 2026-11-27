// Outils communs aux tests d'intégration : base remise à zéro, application, comptes de test.
import pg from 'pg';
import request from 'supertest';
import { migrate } from '../scripts/migrate.js';
import { seedDev } from '../scripts/seed-dev.js';
import { createApp } from '../src/app.js';
import { pool } from '../src/db.js';
import { sentMails } from '../src/mail/mailer.js';

export const app = createApp();
export const api = () => request(app);
export { sentMails };

export const PASSWORD = 'Ab1!xyzwxyzw';

/** Base de test vide, migrée, avec le jeu de données fictif. */
export async function resetDatabase() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS reference CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await client.end();
  await migrate(process.env.DATABASE_URL, () => {});
  await seedDev(process.env.DATABASE_URL);
  sentMails.length = 0;
}

export async function closeDatabase() {
  await pool.end();
}

/** Le dernier code à 6 chiffres envoyé à cette adresse. */
export function lastCode(email) {
  const mail = sentMails.filter((m) => m.to === email).at(-1);
  return mail?.text.match(/EmploiGo : (\d{6})/)?.[1] ?? null;
}

/** Inscrit et connecte un jeune ; renvoie sa session. */
export async function createYouth(username, email = `${username}@example.org`) {
  const signup = await api()
    .post('/api/auth/signup')
    .send({ email, username, avatar: 'AVATAR_1', password: PASSWORD, confirmation: PASSWORD, acceptedTerms: true })
    .expect(202);
  const confirm = await api()
    .post('/api/auth/signup/confirm')
    .send({ registrationId: signup.body.registrationId, code: lastCode(email) })
    .expect(201);
  return confirm.body;
}

export const bearer = (session) => ({ Authorization: `Bearer ${session.accessToken}` });
