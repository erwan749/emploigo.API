// Géocodage des adresses sans coordonnées par l'API de la Géoplateforme (IGN), gratuite et sans
// clé. L'ancienne api-adresse.data.gouv.fr est fermée depuis fin janvier 2026.
// Les adresses partent en un seul fichier CSV (/search/csv) plutôt qu'un appel par adresse :
// c'est ce que l'IGN conseille pour un volume, et cela respecte sa limite de débit.
// Ce géocodage n'a lieu qu'à l'import, côté serveur : l'application Android n'appelle jamais de
// géocodeur.

export const GEOCODING_CSV_URL = 'https://data.geopf.fr/geocodage/search/csv';
/** Seuil de confiance par défaut, à ajuster après un import en lisant le journal des rejets. */
export const DEFAULT_MIN_SCORE = 0.7;
const BATCH_SIZE = 5000;

/** Une cellule CSV, entre guillemets si elle contient un séparateur, un guillemet ou un saut de ligne. */
export function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** Lecture d'un CSV (RFC 4180 : guillemets doublés, sauts de ligne dans une cellule). */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const character = text[i];
    if (quoted) {
      if (character === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += character;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  const [header = [], ...data] = rows.filter((r) => r.length > 1 || r[0] !== '');
  return data.map((values) => Object.fromEntries(header.map((name, index) => [name, values[index] ?? ''])));
}

/**
 * Le résultat d'une ligne renvoyée par le géocodeur : des coordonnées, ou la raison du rejet
 * (NOT_FOUND, LOW_SCORE, OUT_OF_COMMUNE quand le résultat tombe dans une autre commune).
 */
export function readResult(line, minScore) {
  const score = line.result_score === '' ? null : Number(line.result_score);
  const longitude = Number(line.longitude);
  const latitude = Number(line.latitude);
  if (line.result_status !== 'ok' || score === null || !Number.isFinite(longitude) || !Number.isFinite(latitude)
    || line.longitude === '' || line.latitude === '') {
    return { ok: false, reason: 'NOT_FOUND', score, label: line.result_label || null };
  }
  if (line.result_citycode && line.citycode && line.result_citycode !== line.citycode) {
    return { ok: false, reason: 'OUT_OF_COMMUNE', score, label: line.result_label || null };
  }
  if (score < minScore) return { ok: false, reason: 'LOW_SCORE', score, label: line.result_label || null };
  return { ok: true, longitude, latitude, score, label: line.result_label || null };
}

/**
 * Géocode les adresses { id, query, citycode } ; renvoie une Map id → résultat de readResult.
 * `fetchImpl` est remplaçable pour les tests.
 */
export async function geocodeBatch(addresses, { minScore = DEFAULT_MIN_SCORE, fetchImpl = fetch, log = () => {} } = {}) {
  const results = new Map();
  for (let start = 0; start < addresses.length; start += BATCH_SIZE) {
    const batch = addresses.slice(start, start + BATCH_SIZE);
    const csv = ['id,adresse,citycode', ...batch.map((a) => [a.id, a.query, a.citycode].map(csvCell).join(','))].join('\n');
    const form = new FormData();
    form.append('data', new Blob([csv], { type: 'text/csv' }), 'adresses.csv');
    form.append('columns', 'adresse');
    form.append('citycode', 'citycode');
    log(`Géocodage de ${batch.length} adresses (${start + batch.length}/${addresses.length})…`);
    const response = await fetchImpl(GEOCODING_CSV_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(300_000) });
    if (!response.ok) throw new Error(`Géoplateforme : HTTP ${response.status}`);
    for (const line of parseCsv(await response.text())) results.set(line.id, readResult(line, minScore));
  }
  return results;
}
