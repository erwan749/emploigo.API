// Import des établissements SIRENE de Dijon Métropole dans la table establishments.
//
// 1. lit la source (Opendatasoft, ou un fichier JSON déjà téléchargé) ;
// 2. transforme chaque établissement (sirene-mapping.js) ;
// 3. garde les coordonnées de l'INSEE ; à défaut, réutilise celles déjà en base si l'adresse n'a
//    pas changé ; sinon géocode l'adresse (Géoplateforme, envoi CSV) : chaque adresse n'est donc
//    géocodée qu'une fois ;
// 4. écrit tout dans une transaction, par SIRET : relancer l'import met à jour, sans doublon ;
// 5. note NOT_FOUND les établissements disparus de la source (fermés ou plus employeurs) ;
// 6. écrit le journal des rejets (non géocodés, score trop faible, sans enseigne…).
//
// Les colonnes éditoriales (visible, description, image_file, jobs_url) ne sont jamais réécrites.
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { csvCell, DEFAULT_MIN_SCORE, geocodeBatch } from './geocoding.js';
import { geocodingQuery, toEstablishment } from './sirene-mapping.js';

const CHUNK = 1000;
/** En dessous de cette part des établissements déjà publiés, la source est jugée incomplète. */
const MIN_COMPLETE_SHARE = 0.5;
/** Les SIRET fictifs du jeu de développement ne sont jamais touchés par l'import. */
const FICTIONAL = '999%';

async function loadSectors(client) {
  const { rows } = await client.query('SELECT nomenclature, code, sector_code FROM reference.naf_activities');
  return new Map(rows.map((row) => [`${row.nomenclature}|${row.code}`, row.sector_code]));
}

async function loadTrainingSirets(client) {
  const { rows } = await client.query('SELECT siret FROM training_organizations');
  return new Set(rows.map((row) => row.siret));
}

async function loadKnownPositions(client, sirets) {
  const { rows } = await client.query(
    `SELECT siret, address, longitude, latitude FROM establishments
     WHERE siret = ANY($1::text[]) AND longitude IS NOT NULL`,
    [sirets],
  );
  return new Map(rows.map((row) => [row.siret, row]));
}

const UPSERT = `
  INSERT INTO establishments (siret, name, company_name, address, commune_code, longitude, latitude,
      activity_nomenclature, activity_code, company_type, headcount_range, company_category,
      company_created_on, ess, exclusion_reason, excluded_at, seen_at, visible)
  SELECT r.siret, r.name, r.company_name, r.address, r.commune_code, r.longitude, r.latitude,
         r.activity_nomenclature, r.activity_code, r.company_type, r.headcount_range, r.company_category,
         r.company_created_on, r.ess, r.exclusion_reason,
         CASE WHEN r.exclusion_reason IS NULL THEN NULL ELSE $2::timestamptz END, $2::timestamptz, TRUE
  FROM jsonb_to_recordset($1::jsonb) AS r(siret text, name text, company_name text, address text,
      commune_code text, longitude float8, latitude float8, activity_nomenclature text,
      activity_code text, company_type text, headcount_range text, company_category text,
      company_created_on date, ess boolean, exclusion_reason text)
  ON CONFLICT (siret) DO UPDATE SET
    name = EXCLUDED.name,
    company_name = EXCLUDED.company_name,
    address = EXCLUDED.address,
    commune_code = EXCLUDED.commune_code,
    longitude = EXCLUDED.longitude,
    latitude = EXCLUDED.latitude,
    activity_nomenclature = EXCLUDED.activity_nomenclature,
    activity_code = EXCLUDED.activity_code,
    company_type = EXCLUDED.company_type,
    headcount_range = EXCLUDED.headcount_range,
    company_category = EXCLUDED.company_category,
    company_created_on = EXCLUDED.company_created_on,
    ess = EXCLUDED.ess,
    exclusion_reason = EXCLUDED.exclusion_reason,
    excluded_at = CASE WHEN EXCLUDED.exclusion_reason IS NULL THEN NULL
                       ELSE coalesce(establishments.excluded_at, EXCLUDED.excluded_at) END,
    seen_at = EXCLUDED.seen_at`;

function toRow(e) {
  return {
    siret: e.siret,
    name: e.name,
    company_name: e.companyName,
    address: e.address,
    commune_code: e.communeCode,
    longitude: e.longitude,
    latitude: e.latitude,
    activity_nomenclature: e.activityNomenclature,
    activity_code: e.activityCode,
    company_type: e.companyType,
    headcount_range: e.headcountRange,
    company_category: e.companyCategory,
    company_created_on: e.companyCreatedOn,
    ess: e.ess,
    exclusion_reason: e.exclusionReason,
  };
}

async function writeJournal(file, rejects) {
  await mkdir(path.dirname(file), { recursive: true });
  const header = 'siret,raison,score,adresse_envoyee,resultat_geocodeur';
  const lines = rejects.map((r) => [r.siret, r.reason, r.score ?? '', r.query ?? '', r.label ?? ''].map(csvCell).join(','));
  await writeFile(file, `${[header, ...lines].join('\n')}\n`, 'utf8');
}

/**
 * Lance l'import. `records` : établissements bruts de la source.
 * Options : minScore, dryRun (rien n'est écrit en base), force (note NOT_FOUND même si la source
 * paraît incomplète), journalDir, geocode (remplaçable pour les tests), log.
 */
export async function importSirene(databaseUrl, records, {
  minScore = DEFAULT_MIN_SCORE,
  dryRun = false,
  force = false,
  journalDir = 'logs',
  geocode = geocodeBatch,
  log = console.log,
  now = new Date(),
} = {}) {
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const sectors = await loadSectors(client);
    const trainingSirets = await loadTrainingSirets(client);

    const accepted = new Map();
    const rejects = [];
    for (const record of records) {
      const result = toEstablishment(record, { sectors, trainingSirets });
      if (result.rejected) rejects.push({ siret: result.siret, reason: result.reason });
      else accepted.set(result.siret, result); // un SIRET en double dans la source : le dernier gagne
    }
    log(`${records.length} établissements lus, ${accepted.size} retenus, ${rejects.length} écartés.`);

    // Coordonnées : INSEE d'abord, puis celles déjà calculées pour la même adresse, puis le géocodeur.
    const known = await loadKnownPositions(client, [...accepted.keys()]);
    const toGeocode = [];
    let reused = 0;
    for (const e of accepted.values()) {
      if (e.longitude !== null) continue;
      const previous = known.get(e.siret);
      if (previous && previous.address === e.address) {
        e.longitude = previous.longitude;
        e.latitude = previous.latitude;
        reused += 1;
      } else {
        toGeocode.push({ id: e.siret, query: geocodingQuery(e), citycode: e.communeCode });
      }
    }
    const fromInsee = [...accepted.values()].filter((e) => e.longitude !== null).length - reused;
    log(`Coordonnées : ${fromInsee} de l'INSEE, ${reused} déjà en base, ${toGeocode.length} à géocoder.`);

    let geocoded = 0;
    if (toGeocode.length > 0) {
      const results = await geocode(toGeocode, { minScore, log });
      for (const address of toGeocode) {
        const e = accepted.get(address.id);
        const result = results.get(address.id) ?? { ok: false, reason: 'NOT_FOUND', score: null };
        if (result.ok) {
          e.longitude = result.longitude;
          e.latitude = result.latitude;
          geocoded += 1;
        } else {
          // Sans position fiable, l'établissement est gardé mais caché (ni carte ni liste).
          e.exclusionReason = e.exclusionReason ?? 'INCOMPLETE';
          rejects.push({ siret: e.siret, reason: `GEOCODING_${result.reason}`, score: result.score, query: address.query, label: result.label });
        }
      }
      log(`Géocodage : ${geocoded} adresses placées, ${toGeocode.length - geocoded} rejetées (seuil ${minScore}).`);
    }

    const journal = path.join(journalDir, `sirene-import-${now.toISOString().slice(0, 10)}.csv`);
    await writeJournal(journal, rejects);
    log(`Journal des rejets : ${journal} (${rejects.length} lignes).`);

    const rows = [...accepted.values()].map(toRow);
    const summary = {
      read: records.length,
      imported: rows.length,
      published: rows.filter((r) => r.exclusion_reason === null).length,
      rejected: rejects.length,
      geocoded,
      reused,
      notFound: 0,
      journal,
    };
    if (dryRun) {
      log('Essai à blanc : rien n\'est écrit en base.');
      return summary;
    }

    await client.query('BEGIN');
    try {
      for (let start = 0; start < rows.length; start += CHUNK) {
        await client.query(UPSERT, [JSON.stringify(rows.slice(start, start + CHUNK)), now]);
      }
      // Écartés à cette passe mais présents en base (ex. enseigne retirée) : cachés.
      const hidden = rejects.filter((r) => ['NO_SIGN', 'INCOMPLETE'].includes(r.reason)).map((r) => r.siret);
      await client.query(
        `UPDATE establishments SET exclusion_reason = 'INCOMPLETE', excluded_at = coalesce(excluded_at, $2), seen_at = $2
         WHERE siret = ANY($1::text[]) AND siret NOT LIKE '${FICTIONAL}'`,
        [hidden, now],
      );

      const { rows: [{ published }] } = await client.query(
        `SELECT count(*)::int AS published FROM establishments
         WHERE exclusion_reason IS NULL AND siret NOT LIKE '${FICTIONAL}' AND seen_at < $1`,
        [now],
      );
      const complete = force || summary.imported >= MIN_COMPLETE_SHARE * published;
      if (complete) {
        const { rowCount } = await client.query(
          `UPDATE establishments SET exclusion_reason = 'NOT_FOUND', excluded_at = $1
           WHERE seen_at < $1 AND exclusion_reason IS DISTINCT FROM 'NOT_FOUND' AND siret NOT LIKE '${FICTIONAL}'`,
          [now],
        );
        summary.notFound = rowCount;
      } else {
        log(`Source incomplète (${summary.imported} lignes pour ${published} publiées) : aucun établissement noté disparu. --force pour passer outre.`);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
    log(`Base à jour : ${summary.imported} établissements écrits (${summary.published} publiés), ${summary.notFound} notés disparus.`);
    return summary;
  } finally {
    await client.end();
  }
}
