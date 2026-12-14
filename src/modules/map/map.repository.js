// Requêtes SQL de la carte (PostGIS pour les distances, pg_trgm pour la recherche tolérante aux
// fautes). Port de PublishedEstablishmentQuery / JpaPublishedEstablishmentRepository.
import { query } from '../../db.js';
import { establishmentName, displayName } from './display-name.js';
import { TRANSIT_METERS } from './search-criteria.js';
import { headcountLabel } from './headcount.js';

export const TABLES = `
  FROM establishments e
  JOIN reference.naf_activities a ON a.nomenclature = e.activity_nomenclature AND a.code = e.activity_code
  JOIN reference.communes c ON c.code = e.commune_code`;

/** Les établissements que la carte montre : visibles, et retenus par l'import. */
export const PUBLISHED = 'e.visible AND e.exclusion_reason IS NULL';

const JOBS_OF_A_SUMMARY = 4;
const JOBS_OF_A_DETAIL = 12;
const MAX_POINTS = 20_000;
const BY_NAME = 'e.name_search, e.siret';

/** Les paramètres d'une requête : chaque valeur devient $1, $2…, jamais du texte collé au SQL. */
class Params {
  values = [];
  #named = new Map();
  add(value) {
    this.values.push(value);
    return `$${this.values.length}`;
  }
  /** Un paramètre nommé, réutilisé tel quel s'il revient (le texte cherché sert plusieurs fois). */
  named(name, value) {
    if (!this.#named.has(name)) this.#named.set(name, this.add(value));
    return this.#named.get(name);
  }
}

/** Les colonnes où le texte est cherché et leur poids dans la pertinence : le nom compte le plus. */
const SEARCHED = [
  ['e.name_search', 1],
  ['e.company_search', 0.9],
  ['a.label_search', 0.8],
];
const NAMED = SEARCHED.slice(0, 2);

/** Le texte trouvé dans une des colonnes, en partie de mot ou avec une faute de frappe. */
function textMatches(columns, t) {
  const conditions = columns
    .map(([column]) => `${column} LIKE '%' || search_text(${t}) || '%' OR search_text(${t}) <% ${column}`)
    .join('\n    OR ');
  return `AND search_text(${t}) <> ''\nAND (${conditions})`;
}

function relevance(columns, t) {
  return `greatest(${columns.map(([column, weight]) => `${weight} * word_similarity(search_text(${t}), ${column})`).join(', ')})`;
}

function distance(params, area) {
  const lon = params.named('longitude', area.longitude);
  const lat = params.named('latitude', area.latitude);
  return `ST_Distance(e.location, ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)::geography)`;
}

/**
 * Le point d'où se mesure le tri par distance : le lieu de Search-Area, sinon le centre de la zone
 * visible (Search-Bounds). La liste de la carte montre ainsi d'abord ce qui est au milieu de l'écran.
 */
function sortOrigin(criteria) {
  if (criteria.area) return criteria.area;
  const { minLng, minLat, maxLng, maxLat } = criteria.bounds;
  return { longitude: (minLng + maxLng) / 2, latitude: (minLat + maxLat) / 2 };
}

/** Les clauses WHERE des critères donnés ; un critère vide ne filtre rien. */
function whereClauses(criteria, params) {
  const where = [`WHERE ${PUBLISHED}`];
  if (criteria.text) where.push(textMatches(SEARCHED, params.named('text', criteria.text)));
  // Un établissement qui exerce au moins un des métiers choisis.
  if (criteria.jobs.length) {
    where.push(`AND EXISTS (
      SELECT 1 FROM reference.jobs j
      JOIN reference.job_activities ja ON ja.rome_code = j.rome_code
      WHERE j.label = ANY(${params.add(criteria.jobs)}::text[])
        AND ja.nomenclature = e.activity_nomenclature AND ja.activity_code = e.activity_code)`);
  }
  if (criteria.sectors.length) where.push(`AND a.sector_code = ANY(${params.add(criteria.sectors)}::text[])`);
  if (criteria.companyTypes.length) where.push(`AND e.company_type = ANY(${params.add(criteria.companyTypes)}::text[])`);
  if (criteria.sizes.length) where.push(`AND e.size = ANY(${params.add(criteria.sizes)}::text[])`);
  if (criteria.nearTransit) {
    where.push(`AND EXISTS (SELECT 1 FROM transit_stops s WHERE ST_DWithin(s.location, e.location, ${params.add(TRANSIT_METERS)}))`);
  }
  if (criteria.area) {
    const lon = params.named('longitude', criteria.area.longitude);
    const lat = params.named('latitude', criteria.area.latitude);
    where.push(`AND ST_DWithin(e.location, ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)::geography, ${params.add(criteria.area.radiusMeters)})`);
  }
   if (criteria.bounds) {
    const { minLng, minLat, maxLng, maxLat } = criteria.bounds;
    where.push(`AND e.location && ST_MakeEnvelope(${params.add(minLng)}, ${params.add(minLat)}, ${params.add(maxLng)}, ${params.add(maxLat)}, 4326)::geography`);
  }
  if (criteria.sirets.length) where.push(`AND e.siret = ANY(${params.add(criteria.sirets)}::text[])`);
  return where.join('\n');
}

export function imageUrl(imageFile) {
  return imageFile ? `/api/establishment-images/${imageFile}` : null;
}

/** Colonnes d'un résumé d'établissement, communes à la liste, au carnet et à l'historique. */
export const SUMMARY_COLUMNS = `e.siret, e.name, e.company_name, a.sector_code, c.name AS commune,
  e.longitude, e.latitude, e.description, e.image_file, e.activity_nomenclature, e.activity_code`;

export function toSummary(row, jobs) {
  return {
    siret: row.siret,
    name: establishmentName(row.name, row.company_name),
    sector: row.sector_code,
    commune: row.commune,
    longitude: row.longitude,
    latitude: row.latitude,
    description: row.description,
    imageUrl: imageUrl(row.image_file),
    jobs: jobs.get(`${row.activity_nomenclature}|${row.activity_code}`) ?? [],
    distanceMeters: row.distance_meters ?? null,
  };
}

/** Les premiers métiers (par libellé) de chaque activité, en une seule requête. */
export async function jobsOf(rows, perActivity = JOBS_OF_A_SUMMARY) {
  const jobs = new Map();
  if (rows.length === 0) return jobs;
  const wanted = new Set(rows.map((row) => `${row.activity_nomenclature}|${row.activity_code}`));
  const { rows: found } = await query(
    `SELECT nomenclature, activity_code, label FROM (
       SELECT ja.nomenclature, ja.activity_code, j.label,
              row_number() OVER (PARTITION BY ja.nomenclature, ja.activity_code ORDER BY j.label) AS rank
       FROM reference.job_activities ja
       JOIN reference.jobs j ON j.rome_code = ja.rome_code
       WHERE ja.nomenclature = ANY($1::text[]) AND ja.activity_code = ANY($2::text[])
     ) ranked
     WHERE rank <= $3
     ORDER BY label`,
    [[...new Set(rows.map((row) => row.activity_nomenclature))], [...new Set(rows.map((row) => row.activity_code))], perActivity],
  );
  for (const row of found) {
    const key = `${row.nomenclature}|${row.activity_code}`;
    if (!wanted.has(key)) continue;
    if (!jobs.has(key)) jobs.set(key, []);
    jobs.get(key).push(row.label);
  }
  return jobs;
}

export async function searchEstablishments(criteria, { sort, page, pageSize }) {
  const params = new Params();
  const where = whereClauses(criteria, params);
  const countParams = params.values.slice();
  const order = {
    RELEVANCE: criteria.text ? `${relevance(SEARCHED, params.named('text', criteria.text))} DESC, ${BY_NAME}` : BY_NAME,
    DISTANCE: criteria.area || criteria.bounds ? `${distance(params, sortOrigin(criteria))}, e.siret` : BY_NAME,
    NAME: BY_NAME,
  }[sort];
  const distanceColumn = criteria.area ? `round(${distance(params, criteria.area)})::int` : 'NULL::int';
  const limit = params.add(pageSize);
  const offset = params.add(page * pageSize);

  const [{ rows: countRows }, { rows }] = await Promise.all([
    query(`SELECT count(*) AS total ${TABLES}\n${where}`, countParams),
    query(
      `SELECT ${SUMMARY_COLUMNS}, ${distanceColumn} AS distance_meters
       ${TABLES}
       ${where}
       ORDER BY ${order}
       LIMIT ${limit} OFFSET ${offset}`,
      params.values,
    ),
  ]);
  const jobs = await jobsOf(rows);
  return { items: rows.map((row) => toSummary(row, jobs)), page, pageSize, total: countRows[0].total };
}

export async function findPoints(criteria) {
  const params = new Params();
  const where = whereClauses(criteria, params);
  const { rows } = await query(
    `SELECT e.siret, e.longitude, e.latitude, a.sector_code AS sector
     ${TABLES}
     ${where}
     AND e.location IS NOT NULL
     ORDER BY e.siret
     LIMIT ${params.add(MAX_POINTS)}`,
    params.values,
  );
  return rows;
}

export async function findDetail(siret) {
  const { rows } = await query(
    `SELECT e.siret, e.name, e.company_name, a.sector_code, a.label AS activity, e.address,
            c.name AS commune, e.longitude, e.latitude, e.description, e.jobs_url,
            e.headcount_range, e.company_category,
            EXTRACT(YEAR FROM e.company_created_on)::int AS creation_year, e.ess, e.image_file,
            e.activity_nomenclature, e.activity_code,
            stop.name AS stop_name, stop.mode AS stop_mode, round(stop.distance)::int AS stop_distance
     ${TABLES}
     LEFT JOIN LATERAL (
       SELECT s.name, s.mode, ST_Distance(s.location, e.location) AS distance
       FROM transit_stops s
       WHERE e.location IS NOT NULL
       ORDER BY s.location <-> e.location, s.id
       LIMIT 1
     ) stop ON TRUE
     WHERE ${PUBLISHED} AND e.siret = $1`,
    [siret],
  );
  const row = rows[0];
  if (!row) return null;
  const jobs = await jobsOf([row], JOBS_OF_A_DETAIL);
  return {
    siret: row.siret,
    name: establishmentName(row.name, row.company_name),
    companyName: displayName(row.company_name),
    sector: row.sector_code,
    activity: row.activity,
    address: displayName(row.address),
    commune: row.commune,
    longitude: row.longitude,
    latitude: row.latitude,
    description: row.description,
    imageUrl: imageUrl(row.image_file),
    jobsUrl: row.jobs_url,
    jobs: jobs.get(`${row.activity_nomenclature}|${row.activity_code}`) ?? [],
    headcountRange: row.headcount_range,
    headcount: headcountLabel(row.headcount_range),
    companyCategory: row.company_category,
    companyCreationYear: row.creation_year,
    ess: row.ess,
    nearestStop: row.stop_name
      ? { name: row.stop_name, mode: row.stop_mode, distanceMeters: row.stop_distance }
      : null,
    // Note EmploiGo (écran 13) : ses critères sont encore en cours de définition, aucune donnée
    // n'existe. Toujours null pour l'instant ; l'app cache le bloc tant qu'il n'y a pas de note.
    rating: null,
  };
}

export async function isPublished(siret) {
  const { rowCount } = await query(`SELECT 1 FROM establishments e WHERE ${PUBLISHED} AND e.siret = $1`, [siret]);
  return rowCount > 0;
}

/** Les établissements dont le nom ressemble au texte, pour « Quoi ? ». */
export async function findNamed(text, limit) {
  const params = new Params();
  const t = params.named('text', text);
  const { rows } = await query(
    `SELECT e.siret, e.name, e.company_name, a.sector_code
     ${TABLES}
     WHERE ${PUBLISHED}
     ${textMatches(NAMED, t)}
     ORDER BY ${relevance(NAMED, t)} DESC, ${BY_NAME}
     LIMIT ${params.add(limit)}`,
    params.values,
  );
  return rows.map((row) => ({ siret: row.siret, name: establishmentName(row.name, row.company_name), sector: row.sector_code }));
}

/** Les métiers qui ressemblent au texte et s'exercent dans au moins un établissement publié, chacun sous son secteur principal. */
export async function findPublishedJobs(text, limit) {
  const { rows } = await query(
    `WITH matched AS (
       SELECT j.rome_code, j.label,
              j.label_search LIKE search_text($1) || '%' AS starts,
              word_similarity(search_text($1), j.label_search) AS score
       FROM reference.jobs j
       WHERE search_text($1) <> ''
         AND (j.label_search LIKE '%' || search_text($1) || '%' OR search_text($1) <% j.label_search)
     ),
     published AS (
       SELECT e.activity_nomenclature, e.activity_code, a.sector_code, count(*) AS establishments
       ${TABLES}
       WHERE ${PUBLISHED}
       GROUP BY e.activity_nomenclature, e.activity_code, a.sector_code
     ),
     sectors AS (
       SELECT DISTINCT ON (m.label) m.label, m.starts, m.score, p.sector_code,
              sum(sum(p.establishments)) OVER (PARTITION BY m.label) AS establishments
       FROM matched m
       JOIN reference.job_activities ja ON ja.rome_code = m.rome_code
       JOIN published p ON p.activity_nomenclature = ja.nomenclature AND p.activity_code = ja.activity_code
       GROUP BY m.label, m.starts, m.score, p.sector_code
       ORDER BY m.label, sum(p.establishments) DESC, p.sector_code
     )
     SELECT label, sector_code FROM sectors
     ORDER BY starts DESC, establishments DESC, score DESC, label
     LIMIT $2`,
    [text, limit],
  );
  return rows;
}

// --- Lieux de « Où ? » ------------------------------------------------------------------------

/** Les conditions « chaque mot tapé est dans la colonne » ; un mot sans lettre ni chiffre ne trouve rien. */
function everyWord(column, words, params) {
  return words
    .map((word) => {
      const w = params.add(word);
      return `search_text(${w}) <> '' AND ${column} LIKE '%' || search_text(${w}) || '%'`;
    })
    .join(' AND ');
}

/** 0 quand le nom commence par le premier mot, 1 quand un de ses mots commence par lui, 2 sinon. */
function rank(column, firstWord) {
  return `CASE WHEN ${column} LIKE search_text(${firstWord}) || '%' THEN 0
               WHEN ${column} LIKE '% ' || search_text(${firstWord}) || '%' THEN 1
               ELSE 2 END`;
}

export async function findCommunes(words, limit) {
  const params = new Params();
  const condition = everyWord('search_text(c.name)', words, params);
  const { rows } = await query(
    `SELECT c.name, c.longitude, c.latitude FROM reference.communes c
     WHERE ${condition}
     ORDER BY ${rank('search_text(c.name)', '$1')}, c.name
     LIMIT ${params.add(limit)}`,
    params.values,
  );
  return rows;
}

export async function findStreets(words, limit) {
  const params = new Params();
  const condition = everyWord("search_text(s.name || ' ' || c.name)", words, params);
  const { rows } = await query(
    `SELECT s.id, s.name, c.name AS commune, s.longitude, s.latitude
     FROM address_streets s
     JOIN reference.communes c ON c.code = s.commune_code
     WHERE search_text(s.name) LIKE '%' || search_text($1) || '%'
       AND ${condition}
     ORDER BY ${rank('search_text(s.name)', '$1')}, s.name, c.name
     LIMIT ${params.add(limit)}`,
    params.values,
  );
  return rows;
}

export async function findNumbers(streetIds, number, suffix) {
  if (streetIds.length === 0) return [];
  const params = [streetIds, number];
  let labelFilter = '';
  if (suffix) {
    params.push(`${number} ${suffix}`);
    labelFilter = 'AND n.label = $3';
  }
  const { rows } = await query(
    `SELECT n.street_id, n.label, n.longitude, n.latitude
     FROM address_numbers n
     WHERE n.street_id = ANY($1::int[]) AND n.number = $2 ${labelFilter}
     ORDER BY n.street_id, n.label`,
    params,
  );
  return rows;
}

/** Les arrêts Divia ; un arrêt de tram passe avant un arrêt de bus de même rang. */
export async function findStops(words, limit) {
  const params = new Params();
  const condition = everyWord('search_text(s.name)', words, params);
  const { rows } = await query(
    `WITH found AS (
       SELECT s.id, ${rank('search_text(s.name)', '$1')} AS rank, s.mode = 'TRAM' AS tram
       FROM transit_stops s
       WHERE ${condition}
       ORDER BY rank, tram DESC, s.name, s.id
       LIMIT ${params.add(limit)}
     )
     SELECT s.id, s.name, s.mode, s.longitude, s.latitude,
            array_agg(l.name ORDER BY l.mode DESC, l.name) AS lines
     FROM found
     JOIN transit_stops s ON s.id = found.id
     JOIN transit_stop_lines sl ON sl.stop_id = s.id
     JOIN transit_lines l ON l.name = sl.line_name
     GROUP BY s.id, found.rank, found.tram
     ORDER BY found.rank, found.tram DESC, s.name, s.id`,
    params.values,
  );
  return rows;
}

export async function readDatasets() {
  const [{ rows: publications }, { rows: stops }] = await Promise.all([
    query('SELECT dataset, published_at FROM dataset_publications'),
    query('SELECT name, mode, longitude, latitude FROM transit_stops ORDER BY name, id'),
  ]);
  const published = Object.fromEntries(publications.map((row) => [row.dataset, row.published_at]));
  return {
    stops,
    transitPublishedAt: published.TRANSIT_STOPS ?? null,
    addressesPublishedAt: published.ADDRESSES ?? null,
  };
}
