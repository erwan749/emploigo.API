// Transformation d'un établissement SIRENE (jeu « economicref-france-sirene-v3 » d'Opendatasoft,
// copie du stock INSEE avec la géolocalisation de l'INSEE) en ligne de la table establishments.
// Fonctions pures, sans base ni réseau : elles sont testées seules (test/sirene-mapping.test.js).

/** Les 23 communes de Dijon Métropole, celles de reference.communes. */
export const METROPOLIS_COMMUNES = Object.freeze([
  '21003', '21105', '21106', '21166', '21171', '21192', '21223', '21231', '21263', '21270', '21278',
  '21315', '21355', '21370', '21390', '21452', '21473', '21481', '21485', '21515', '21540', '21605',
  '21617',
]);

/** Les champs lus dans la source : rien de plus (minimisation). */
export const SOURCE_FIELDS = Object.freeze([
  'siret', 'geolocetablissement', 'numerovoieetablissement', 'indicerepetitionetablissement',
  'typevoieetablissement', 'libellevoieetablissement', 'complementadresseetablissement',
  'codepostaletablissement', 'libellecommuneetablissement', 'codecommuneetablissement',
  'enseigne1etablissement', 'denominationusuelleetablissement', 'denominationunitelegale',
  'trancheeffectifsetablissement', 'activiteprincipaleetablissement',
  'nomenclatureactiviteprincipaleetablissement', 'categorieentreprise', 'datecreationunitelegale',
  'economiesocialesolidaireunitelegale', 'categoriejuridiqueunitelegale',
]);

/**
 * Catégories juridiques qui emploient sans recruter de jeunes : syndicats de copropriété (9110,
 * qui emploient un gardien) et sociétés civiles immobilières (6540). Gardées en base mais cachées.
 */
export const EXCLUDED_LEGAL_CATEGORIES = Object.freeze(['9110', '6540']);

const NOMENCLATURES = { NAFRev2: 'NAF_REV2', NAF2025: 'NAF_2025', 'NAF 2025': 'NAF_2025' };

/** Borne basse de la tranche d'effectif → code INSEE (« 6 à 9 salariés » → « 03 »). */
const HEADCOUNT_BY_LOWER_BOUND = new Map([
  [0, '00'], [1, '01'], [3, '02'], [6, '03'], [10, '11'], [20, '12'], [50, '21'], [100, '22'],
  [200, '31'], [250, '32'], [500, '41'], [1000, '42'], [2000, '51'], [5000, '52'], [10000, '53'],
]);

/** Une valeur vide ou masquée (« [ND] » : non diffusible) devient null. */
export function clean(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text === '' || text === '[ND]' ? null : text;
}

export function headcountRange(label) {
  const text = clean(label);
  if (!text) return null;
  const match = /^(\d[\d\s]*)/.exec(text);
  if (!match) return null;
  return HEADCOUNT_BY_LOWER_BOUND.get(Number(match[1].replace(/\s/g, ''))) ?? null;
}

/** « 14 bis Rue DES ECHOPPES » ; le complément (« CENTRE COMMERCIAL… ») seulement s'il n'y a pas de voie. */
export function streetAddress(record) {
  const parts = [
    clean(record.numerovoieetablissement),
    clean(record.indicerepetitionetablissement),
    clean(record.typevoieetablissement),
    clean(record.libellevoieetablissement),
  ].filter(Boolean);
  if (parts.length > 0 && clean(record.libellevoieetablissement)) return parts.join(' ').toUpperCase();
  return clean(record.complementadresseetablissement)?.toUpperCase() ?? null;
}

/** Le type d'employeur, déduit du code NAF (et de la liste des organismes de formation). */
export function companyType(activityCode, isTrainingOrganization = false) {
  if (activityCode === '78.20Z') return 'TEMP_AGENCY';
  if (activityCode === '78.10Z' || activityCode === '78.30Z') return 'RECRUITMENT';
  if (isTrainingOrganization || /^85\.5[39]/.test(activityCode ?? '')) return 'TRAINING';
  if (/^62\.0/.test(activityCode ?? '')) return 'IT_SERVICES';
  return 'COMPANY';
}

function coordinates(geoloc) {
  if (!geoloc) return null;
  const longitude = Number(geoloc.lon);
  const latitude = Number(geoloc.lat);
  if (!Number.isFinite(longitude) || !Number.isFinite(latitude)) return null;
  if (Math.abs(longitude) > 180 || Math.abs(latitude) > 90) return null;
  return { longitude, latitude };
}

/**
 * Une ligne prête à importer, ou un rejet { siret, reason } :
 * - NO_SIGN : ni enseigne ni dénomination. C'est le cas des entrepreneurs individuels : leur nom
 *   est celui d'une personne, il n'est ni copié ni affiché (RGPD, minimisation).
 * - INCOMPLETE : pas d'adresse, ou une activité absente du référentiel NAF.
 * - EXCLUDED_ACTIVITY (posé plus tard) : une activité sans secteur sur la carte.
 *
 * `sectors` : Map « nomenclature|code » → secteur (null quand l'activité n'a pas de secteur).
 */
export function toEstablishment(record, { sectors, trainingSirets = new Set() }) {
  const siret = clean(record.siret);
  if (!siret || !/^[0-9]{14}$/.test(siret)) return { rejected: true, siret, reason: 'INVALID_SIRET' };

  const companyName = clean(record.denominationunitelegale);
  const name = clean(record.enseigne1etablissement) ?? clean(record.denominationusuelleetablissement) ?? companyName;
  if (!name) return { rejected: true, siret, reason: 'NO_SIGN' };

  const address = streetAddress(record);
  const nomenclature = NOMENCLATURES[clean(record.nomenclatureactiviteprincipaleetablissement)] ?? null;
  const activityCode = clean(record.activiteprincipaleetablissement);
  const key = `${nomenclature}|${activityCode}`;
  if (!address || !nomenclature || !activityCode || !sectors.has(key)) {
    return { rejected: true, siret, reason: 'INCOMPLETE' };
  }

  const category = clean(record.categorieentreprise);
  const createdOn = clean(record.datecreationunitelegale);
  const point = coordinates(record.geolocetablissement);
  return {
    rejected: false,
    siret,
    name: name.slice(0, 255),
    companyName: (companyName ?? name).slice(0, 255),
    address: address.slice(0, 500),
    postcode: clean(record.codepostaletablissement),
    communeName: clean(record.libellecommuneetablissement),
    communeCode: clean(record.codecommuneetablissement),
    longitude: point?.longitude ?? null,
    latitude: point?.latitude ?? null,
    geocodingScore: null,
    activityNomenclature: nomenclature,
    activityCode,
    sector: sectors.get(key),
    companyType: companyType(activityCode, trainingSirets.has(siret)),
    headcountRange: headcountRange(record.trancheeffectifsetablissement),
    companyCategory: ['PME', 'ETI', 'GE'].includes(category) ? category : null,
    companyCreatedOn: /^\d{4}-\d{2}-\d{2}$/.test(createdOn ?? '') ? createdOn : null,
    ess: clean(record.economiesocialesolidaireunitelegale) === 'O',
    exclusionReason: sectors.get(key) && !EXCLUDED_LEGAL_CATEGORIES.includes(clean(record.categoriejuridiqueunitelegale))
      ? null
      : 'EXCLUDED_ACTIVITY',
  };
}

/** L'adresse envoyée au géocodeur : voie, code postal, commune. */
export function geocodingQuery(establishment) {
  return [establishment.address, establishment.postcode, establishment.communeName].filter(Boolean).join(' ');
}
