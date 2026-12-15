// Accès à la base pour les comptes et l'authentification. Toutes les requêtes sont paramétrées.
import { query } from '../../db.js';

const ACCOUNT_COLUMNS = `id, public_id, email, username, avatar, password_hash, google_sub, role,
  credential_version, created_at, last_login_at, erasure_scheduled_at`;

export async function findAccountByEmail(email, client) {
  const { rows } = await query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE email = $1`, [email], client);
  return rows[0] ?? null;
}

export async function findAccountByUsername(username, client) {
  const { rows } = await query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE username = $1`, [username], client);
  return rows[0] ?? null;
}

export async function findAccountByPublicId(publicId, client) {
  const { rows } = await query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE public_id = $1`, [publicId], client);
  return rows[0] ?? null;
}

export async function findAccountById(id, client) {
  const { rows } = await query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE id = $1`, [id], client);
  return rows[0] ?? null;
}

export async function usernameTaken(username, client) {
  const { rowCount } = await query('SELECT 1 FROM accounts WHERE username = $1', [username], client);
  return rowCount > 0;
}

export async function findAccountByGoogleSub(googleSub, client) {
  const { rows } = await query(`SELECT ${ACCOUNT_COLUMNS} FROM accounts WHERE google_sub = $1`, [googleSub], client);
  return rows[0] ?? null;
}

/** Lie un compte existant à Google (même adresse, vérifiée par Google). */
export async function linkGoogle(client, accountId, googleSub) {
  const { rows } = await query(
    `UPDATE accounts SET google_sub = $2, last_login_at = now() WHERE id = $1 RETURNING ${ACCOUNT_COLUMNS}`,
    [accountId, googleSub],
    client,
  );
  return rows[0];
}

export async function insertAccount(client, { email, username, avatar, passwordHash, googleSub, termsAcceptedAt }) {
  const { rows } = await query(
    `INSERT INTO accounts (email, username, avatar, password_hash, google_sub, terms_accepted_at, last_login_at)
     VALUES ($1, $2, $3, $4, $5, COALESCE($6, now()), now())
     RETURNING ${ACCOUNT_COLUMNS}`,
    [email, username, avatar, passwordHash ?? null, googleSub ?? null, termsAcceptedAt ?? null],
    client,
  );
  return rows[0];
}

export async function touchLogin(accountId, newHash) {
  await query(
    'UPDATE accounts SET last_login_at = now(), password_hash = COALESCE($2, password_hash) WHERE id = $1',
    [accountId, newHash ?? null],
  );
}

/** Nouveau mot de passe : la version augmente, tous les JWT et jetons de rafraîchissement tombent. */
export async function changePassword(client, accountId, passwordHash) {
  const { rows } = await query(
    `UPDATE accounts SET password_hash = $2, credential_version = credential_version + 1,
      password_failed_attempts = 0, password_locked_until = NULL
     WHERE id = $1 RETURNING ${ACCOUNT_COLUMNS}`,
    [accountId, passwordHash],
    client,
  );
  await query('UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL', [accountId], client);
  return rows[0];
}

// --- Suppression du compte en deux temps ----------------------------------------------------------

/**
 * Demande de suppression : l'effacement est prévu dans `days` jours. La version augmente et les
 * jetons de rafraîchissement sont révoqués : toutes les sessions tombent tout de suite.
 */
export async function requestAccountDeletion(client, accountId, days) {
  const { rows } = await query(
    `UPDATE accounts SET deletion_requested_at = now(),
      erasure_scheduled_at = now() + make_interval(days => $2),
      credential_version = credential_version + 1
    WHERE id = $1 RETURNING erasure_scheduled_at`,
    [accountId, days],
    client,
  );
  await query(
    'UPDATE refresh_tokens SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL',
    [accountId],
    client,
  );
  return rows[0].erasure_scheduled_at;
}

/** Annule une demande de suppression en cours. Renvoie true si une demande a été annulée. */
export async function cancelAccountDeletion(accountId) {
  const { rowCount } = await query(
    `UPDATE accounts SET deletion_requested_at = NULL, erasure_scheduled_at = NULL
     WHERE id = $1 AND erasure_scheduled_at > now()`,
    [accountId],
  );
  return rowCount > 0;
}

// --- Blocage du changement de mot de passe -------------------------------------------------------

/** Le blocage en cours (fin et secondes restantes), ou null si le compte n'est pas bloqué. */
export async function passwordLock(accountId) {
  const { rows } = await query(
    `SELECT password_locked_until AS until,
       ceil(extract(epoch FROM (password_locked_until - now())))::int AS seconds
     FROM accounts WHERE id = $1 AND password_locked_until > now()`,
    [accountId],
  );
  return rows[0] ?? null;
}

/**
 * Note un échec sur le mot de passe actuel. Au bout de maxFailures échecs, le compte est bloqué
 * pendant lockMinutes. Un échec après la fin d'un blocage repart de 1.
 * Une seule requête UPDATE : deux échecs simultanés ne peuvent pas se perdre.
 */
export async function recordPasswordFailure(accountId, maxFailures, lockMinutes) {
  const { rows } = await query(
    `UPDATE accounts SET
       password_failed_attempts = CASE
         WHEN password_locked_until <= now() THEN 1
         ELSE password_failed_attempts + 1 END,
       password_locked_until = CASE
         WHEN password_locked_until <= now() THEN NULL
         WHEN password_failed_attempts + 1 >= $2 THEN now() + make_interval(mins => $3)
         ELSE password_locked_until END
     WHERE id = $1
     RETURNING password_failed_attempts AS attempts, password_locked_until AS until,
       ceil(extract(epoch FROM (password_locked_until - now())))::int AS seconds`,
    [accountId, maxFailures, lockMinutes],
  );
  return rows[0];
}

// --- Inscriptions -------------------------------------------------------------------------------

export async function insertRegistration(client, registration) {
  const { rows } = await query(
    `INSERT INTO registrations (id, email, password_hash, code_hash, code_expires_at, expires_at, terms_accepted_at)
     VALUES ($1, $2, $3, $4, now() + interval '15 minutes', now() + interval '24 hours', now())
     RETURNING id, code_expires_at, expires_at`,
    [registration.id, registration.email, registration.passwordHash, registration.codeHash],
    client,
  );
  return rows[0];
}

export async function lockRegistration(client, id) {
  const { rows } = await query(
    `SELECT *, code_expires_at < now() AS code_expired, expires_at < now() AS expired,
       extract(epoch FROM (code_sent_at + interval '60 seconds' - now()))::int AS resend_wait
     FROM registrations WHERE id = $1 FOR UPDATE`,
    [id],
    client,
  );
  return rows[0] ?? null;
}

export async function recordCodeFailure(client, id) {
  const { rows } = await query(
    `UPDATE registrations SET failed_attempts = failed_attempts + 1, total_failures = total_failures + 1
     WHERE id = $1 RETURNING failed_attempts, total_failures`,
    [id],
    client,
  );
  return rows[0];
}

export async function replaceCode(client, id, newCodeHash) {
  const { rows } = await query(
    `UPDATE registrations SET code_hash = $2, failed_attempts = 0, code_sent_at = now(),
       code_expires_at = now() + interval '15 minutes'
     WHERE id = $1 RETURNING code_expires_at`,
    [id, newCodeHash],
    client,
  );
  return rows[0];
}

/**
 * Première connexion Google : inscription déjà vérifiée (Google a confirmé l'adresse), sans mot de
 * passe ni code utilisable. Il reste à choisir pseudo et avatar et à accepter les CGU (écran 08).
 */
export async function insertGoogleRegistration(client, { id, email, googleSub, codeHash }) {
  const { rows } = await query(
    `INSERT INTO registrations (id, email, google_sub, code_hash, code_expires_at, expires_at, verified_at)
     VALUES ($1, $2, $3, $4, now(), now() + interval '24 hours', now())
     RETURNING id, expires_at`,
    [id, email, googleSub, codeHash],
    client,
  );
  return rows[0];
}

/** Le code est bon : l'adresse est vérifiée, le compte peut être créé (écran 08). */
export async function markRegistrationVerified(client, id) {
  await query('UPDATE registrations SET verified_at = now() WHERE id = $1', [id], client);
}

export async function deleteRegistration(client, id) {
  await query('DELETE FROM registrations WHERE id = $1', [id], client);
}

// --- Jetons de rafraîchissement ---------------------------------------------------------------

export async function insertRefreshToken(client, { accountId, familyId, tokenHash, credentialVersion, ttlDays }) {
  await query(
    `INSERT INTO refresh_tokens (account_id, family_id, token_hash, credential_version, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
    [accountId, familyId, tokenHash, credentialVersion, ttlDays],
    client,
  );
}

export async function lockRefreshToken(client, tokenHash) {
  const { rows } = await query(
    `SELECT t.*, t.expires_at < now() AS expired
     FROM refresh_tokens t WHERE t.token_hash = $1 FOR UPDATE`,
    [tokenHash],
    client,
  );
  return rows[0] ?? null;
}

export async function markReplaced(client, id) {
  await query('UPDATE refresh_tokens SET replaced_at = now() WHERE id = $1', [id], client);
}

export async function revokeFamily(client, familyId) {
  await query('UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [familyId], client);
}

// --- Mot de passe oublié ------------------------------------------------------------------------

export async function recentResetExists(accountId) {
  const { rowCount } = await query(
    `SELECT 1 FROM password_resets
     WHERE account_id = $1 AND used_at IS NULL AND created_at > now() - interval '60 seconds'`,
    [accountId],
  );
  return rowCount > 0;
}

/** Un seul lien valable à la fois : les précédents sont supprimés. */
export async function replaceReset(client, accountId, tokenHash) {
  await query('DELETE FROM password_resets WHERE account_id = $1 AND used_at IS NULL', [accountId], client);
  await query(
    `INSERT INTO password_resets (account_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '30 minutes')`,
    [accountId, tokenHash],
    client,
  );
}

export async function lockReset(client, tokenHash) {
  const { rows } = await query(
    `SELECT *, expires_at < now() AS expired FROM password_resets WHERE token_hash = $1 FOR UPDATE`,
    [tokenHash],
    client,
  );
  return rows[0] ?? null;
}

export async function markResetUsed(client, id) {
  await query('UPDATE password_resets SET used_at = now() WHERE id = $1', [id], client);
}

// --- Purge des données temporaires (RGPD : durée de conservation limitée) ------------------------

export async function purgeExpired() {
  const registrations = await query('DELETE FROM registrations WHERE expires_at < now()');
  const tokens = await query(
    `DELETE FROM refresh_tokens
     WHERE expires_at < now() OR revoked_at < now() - interval '7 days' OR replaced_at < now() - interval '7 days'`,
  );
  const resets = await query(
    "DELETE FROM password_resets WHERE expires_at < now() - interval '1 day' OR used_at IS NOT NULL",
  );
  // Effacement définitif des comptes dont la date est passée : le carnet, l'historique et les
  // jetons partent avec eux (clés étrangères ON DELETE CASCADE).
  const accounts = await query('DELETE FROM accounts WHERE erasure_scheduled_at <= now()');
  return {
    registrations: registrations.rowCount,
    refreshTokens: tokens.rowCount,
    passwordResets: resets.rowCount,
    erasedAccounts: accounts.rowCount,
  };
}
