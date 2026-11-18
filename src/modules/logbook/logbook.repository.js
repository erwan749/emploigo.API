// Carnet de démarches (favoris, statut) et historique des fiches consultées.
import { query } from '../../db.js';
import { PUBLISHED, SUMMARY_COLUMNS, TABLES, jobsOf, toSummary } from '../map/map.repository.js';

const EMPTY = { favorite: false, favoritedAt: null, status: null, contactWantedAt: null, appliedAt: null, updatedAt: null };

function toEntry(row) {
  if (!row) return { ...EMPTY };
  return {
    favorite: row.favorite,
    favoritedAt: row.favorited_at,
    status: row.status,
    contactWantedAt: row.contact_wanted_at,
    appliedAt: row.applied_at,
    updatedAt: row.updated_at,
  };
}

export async function findEntry(accountId, siret) {
  const { rows } = await query(
    `SELECT favorite, favorited_at, status, contact_wanted_at, applied_at, updated_at
     FROM logbook_entries WHERE account_id = $1 AND siret = $2`,
    [accountId, siret],
  );
  return toEntry(rows[0]);
}

/**
 * Met à jour une entrée du carnet. Une entrée qui ne dit plus rien (ni favori, ni statut) est
 * supprimée : on ne garde pas de ligne inutile (minimisation des données).
 */
async function upsert(accountId, siret, setSql, insertValues) {
  const { rows } = await query(
    `INSERT INTO logbook_entries (account_id, siret, favorite, favorited_at, status, contact_wanted_at, applied_at)
     VALUES ($1, $2, ${insertValues})
     ON CONFLICT (account_id, siret) DO UPDATE SET ${setSql}, updated_at = now()
     RETURNING favorite, favorited_at, status, contact_wanted_at, applied_at, updated_at`,
    [accountId, siret],
  );
  const entry = rows[0];
  if (!entry.favorite && !entry.status) {
    await query('DELETE FROM logbook_entries WHERE account_id = $1 AND siret = $2', [accountId, siret]);
    return { ...EMPTY };
  }
  return toEntry(entry);
}

export function setFavorite(accountId, siret, favorite) {
  return favorite
    ? upsert(
        accountId,
        siret,
        'favorite = TRUE, favorited_at = COALESCE(logbook_entries.favorited_at, now())',
        'TRUE, now(), NULL, NULL, NULL',
      )
    : upsert(accountId, siret, 'favorite = FALSE, favorited_at = NULL', 'FALSE, NULL, NULL, NULL, NULL');
}

/** « Je veux contacter » puis « J'ai postulé » : chaque étape garde sa date. */
export function setStatus(accountId, siret, status) {
  switch (status) {
    case 'TO_CONTACT':
      return upsert(
        accountId,
        siret,
        `status = 'TO_CONTACT', contact_wanted_at = COALESCE(logbook_entries.contact_wanted_at, now()), applied_at = NULL`,
        `FALSE, NULL, 'TO_CONTACT', now(), NULL`,
      );
    case 'APPLIED':
      return upsert(
        accountId,
        siret,
        `status = 'APPLIED', applied_at = COALESCE(logbook_entries.applied_at, now())`,
        `FALSE, NULL, 'APPLIED', NULL, now()`,
      );
    default:
      return upsert(
        accountId,
        siret,
        'status = NULL, contact_wanted_at = NULL, applied_at = NULL',
        'FALSE, NULL, NULL, NULL, NULL',
      );
  }
}

/** Le carnet, filtré par favori et/ou statut, avec le résumé de chaque établissement publié. */
export async function listEntries(accountId, { favorite, status }) {
  const params = [accountId];
  const filters = [];
  if (favorite) filters.push('AND l.favorite');
  if (status) {
    params.push(status);
    filters.push(`AND l.status = $${params.length}`);
  }
  const { rows } = await query(
    `SELECT ${SUMMARY_COLUMNS}, l.favorite, l.favorited_at, l.status, l.contact_wanted_at, l.applied_at, l.updated_at
     ${TABLES}
     JOIN logbook_entries l ON l.siret = e.siret
     WHERE ${PUBLISHED} AND l.account_id = $1 ${filters.join(' ')}
     ORDER BY l.updated_at DESC, e.siret`,
    params,
  );
  const jobs = await jobsOf(rows);
  return rows.map((row) => ({ establishment: toSummary(row, jobs), ...toEntry(row) }));
}

// --- Historique -------------------------------------------------------------------------------

export async function recordView(accountId, siret) {
  await query(
    `INSERT INTO consultation_history (account_id, siret) VALUES ($1, $2)
     ON CONFLICT (account_id, siret)
     DO UPDATE SET last_viewed_at = now(), views = consultation_history.views + 1`,
    [accountId, siret],
  );
}

export async function listHistory(accountId, { page, pageSize }) {
  const [{ rows: count }, { rows }] = await Promise.all([
    query(
      `SELECT count(*) AS total FROM consultation_history h
       JOIN establishments e ON e.siret = h.siret
       WHERE ${PUBLISHED} AND h.account_id = $1`,
      [accountId],
    ),
    query(
      `SELECT ${SUMMARY_COLUMNS}, h.last_viewed_at, h.views
       ${TABLES}
       JOIN consultation_history h ON h.siret = e.siret
       WHERE ${PUBLISHED} AND h.account_id = $1
       ORDER BY h.last_viewed_at DESC, e.siret
       LIMIT $2 OFFSET $3`,
      [accountId, pageSize, page * pageSize],
    ),
  ]);
  const jobs = await jobsOf(rows);
  return {
    items: rows.map((row) => ({ establishment: toSummary(row, jobs), lastViewedAt: row.last_viewed_at, views: row.views })),
    page,
    pageSize,
    total: count[0].total,
  };
}

export async function clearHistory(accountId, siret) {
  if (siret) await query('DELETE FROM consultation_history WHERE account_id = $1 AND siret = $2', [accountId, siret]);
  else await query('DELETE FROM consultation_history WHERE account_id = $1', [accountId]);
}
