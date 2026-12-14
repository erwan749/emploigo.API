// Lecture et vérification des critères de recherche de la carte (paramètres d'URL et en-têtes).
import { badRequest } from '../../errors.js';

export const SECTORS = Object.freeze([
  'AGRICULTURE', 'FOOD', 'INDUSTRY', 'ENERGY_ENVIRONMENT', 'CONSTRUCTION', 'AUTOMOTIVE', 'RETAIL',
  'TRANSPORT_LOGISTICS', 'HOSPITALITY_TOURISM', 'IT_DIGITAL', 'MEDIA_COMMUNICATION',
  'FINANCE_REAL_ESTATE', 'BUSINESS_SERVICES', 'EDUCATION_TRAINING', 'HEALTH',
  'SOCIAL_PERSONAL_SERVICES', 'BEAUTY_WELLNESS', 'CULTURE_SPORT_LEISURE', 'PUBLIC_SERVICE',
]);
export const COMPANY_TYPES = Object.freeze(['COMPANY', 'TEMP_AGENCY', 'RECRUITMENT', 'TRAINING', 'IT_SERVICES']);
export const SIZES = Object.freeze(['SMALL', 'MEDIUM', 'LARGE']);
export const SORTS = Object.freeze(['RELEVANCE', 'DISTANCE', 'NAME']);

export const MAX_TEXT_LENGTH = 100;
export const MAX_JOB_LENGTH = 255;
export const MAX_SIRETS = 200;
/** Métiers cochés dans les filtres de la carte (US #33). */
export const MAX_JOBS = 20;
/** « Accessible en transports » : un arrêt Divia à 300 m au plus. */
export const TRANSIT_METERS = 300;
const MIN_RADIUS_KM = 1;
const MAX_RADIUS_KM = 6;

export const SIRET = /^[0-9]{14}$/;

/** Une liste passée en paramètres répétés (?sector=A&sector=B) ou séparés par des virgules (?sector=A,B). */
function list(value) {
  if (value === undefined) return [];
  return [value]
    .flat()
    .flatMap((item) => String(item).split(','))
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * Les métiers : paramètre job répété (?job=A&job=B). Pas de séparation par virgules, car un
 * libellé ROME peut en contenir une.
 */
function jobList(value) {
  const jobs = [...new Set([value ?? []].flat().map((item) => String(item).trim()).filter(Boolean))];
  if (jobs.length > MAX_JOBS) throw badRequest(`${MAX_JOBS} métiers au plus`);
  if (jobs.some((job) => job.length > MAX_JOB_LENGTH)) throw badRequest(`job : ${MAX_JOB_LENGTH} caractères au plus`);
  return jobs;
}

function enumList(value, allowed, name) {
  const values = [...new Set(list(value))];
  const unknown = values.filter((item) => !allowed.includes(item));
  if (unknown.length > 0) throw badRequest(`Valeur inconnue pour ${name} : ${unknown.join(', ')}`);
  return values;
}

function single(value, name) {
  if (Array.isArray(value)) throw badRequest(`${name} ne peut être donné qu'une fois`);
  return value;
}

function text(value, name, max) {
  const typed = single(value, name);
  if (typed === undefined) return '';
  const trimmed = String(typed).trim();
  if (trimmed.length > max) throw badRequest(`${name} : ${max} caractères au plus`);
  return trimmed;
}

function boolean(value, name) {
  const typed = single(value, name);
  if (typed === undefined || typed === '') return false;
  if (typed === 'true') return true;
  if (typed === 'false') return false;
  throw badRequest(`${name} : true ou false`);
}

function integer(value, name, { min, max, fallback }) {
  const typed = single(value, name);
  if (typed === undefined || typed === '') return fallback;
  if (!/^[0-9]+$/.test(String(typed))) throw badRequest(`${name} doit être un entier`);
  const number = Number(typed);
  if (number < min || number > max) throw badRequest(`${name} : entre ${min} et ${max}`);
  return number;
}

const AREA = /^(-?\d{1,3}(?:\.\d{1,10})?),(-?\d{1,2}(?:\.\d{1,10})?),(\d)$/;

/**
 * Le cercle de recherche « longitude,latitude,rayon en km », lu dans l'en-tête Search-Area.
 * La position passe dans un en-tête et jamais dans l'URL, car les URL sont gardées par les
 * proxys et les journaux ; elle n'est ni enregistrée ni journalisée (RGPD : géolocalisation
 * volontaire, jamais conservée).
 */
export function parseSearchArea(header) {
  if (header === undefined) return null;
  const match = AREA.exec(String(header).trim());
  if (!match) throw badRequest('Zone de recherche illisible');
  const longitude = Number(match[1]);
  const latitude = Number(match[2]);
  const radiusKm = Number(match[3]);
  if (Math.abs(longitude) > 180 || Math.abs(latitude) > 90 || radiusKm < MIN_RADIUS_KM || radiusKm > MAX_RADIUS_KM) {
    throw badRequest('Zone de recherche hors limites');
  }
  return { longitude, latitude, radiusMeters: radiusKm * 1000 };
}

/** Les critères communs à la liste et aux points. */
export function parseCriteria(req, { withSirets = false } = {}) {
  const q = req.query;
  const sirets = withSirets ? [...new Set(list(q.siret))] : [];
  if (sirets.length > MAX_SIRETS) throw badRequest(`${MAX_SIRETS} SIRET au plus`);
  if (sirets.some((siret) => !SIRET.test(siret))) throw badRequest('SIRET invalide');
  return {
    text: text(q.q, 'q', MAX_TEXT_LENGTH),
    jobs: jobList(q.job),
    sectors: enumList(q.sector, SECTORS, 'sector'),
    companyTypes: enumList(q.companyType, COMPANY_TYPES, 'companyType'),
    sizes: enumList(q.size, SIZES, 'size'),
    nearTransit: boolean(q.transit, 'transit'),
    area: parseSearchArea(req.get('search-area')),
    bounds: parseSearchBounds(req.get('search-bounds')),
    sirets,
  };
}

export function parsePaging(req, criteria) {
  const sort = single(req.query.sort, 'sort') ?? 'RELEVANCE';
  if (!SORTS.includes(sort)) throw badRequest('sort : RELEVANCE, DISTANCE ou NAME');
  if (sort === 'DISTANCE' && !criteria.area && !criteria.bounds) {
    throw badRequest('Le tri par distance demande l’en-tête Search-Area ou Search-Bounds');
  }
  return {
    sort,
    page: integer(req.query.page, 'page', { min: 0, max: 1000, fallback: 0 }),
    pageSize: integer(req.query.pageSize, 'pageSize', { min: 1, max: 50, fallback: 20 }),
  };
}

/** Un texte tapé dans « Quoi ? » ou « Où ? » : avec moins de 2 lettres, il trouve trop pour suggérer. */
export function isLongEnough(typed) {
  return [...typed].filter((character) => /\p{L}/u.test(character)).length >= 2;
}

const BOUNDS = /^(-?\d{1,3}(?:\.\d{1,10})?),(-?\d{1,2}(?:\.\d{1,10})?),(-?\d{1,3}(?:\.\d{1,10})?),(-?\d{1,2}(?:\.\d{1,10})?)$/;

/**
 * La zone visible de la carte « minLng,minLat,maxLng,maxLat », lue dans l'en-tête Search-Bounds.
 * Comme Search-Area, elle passe dans un en-tête et jamais dans l'URL, et elle n'est ni
 * enregistrée ni journalisée : la zone regardée révèle où se trouve le jeune.
 */
export function parseSearchBounds(header) {
  if (header === undefined) return null;
  const match = BOUNDS.exec(String(header).trim());
  if (!match) throw badRequest('Zone visible illisible');
  const [minLng, minLat, maxLng, maxLat] = match.slice(1).map(Number);
  const outOfRange = [minLng, maxLng].some((v) => Math.abs(v) > 180) || [minLat, maxLat].some((v) => Math.abs(v) > 90);
  if (outOfRange || minLng >= maxLng || minLat >= maxLat) throw badRequest('Zone visible hors limites');
  return { minLng, minLat, maxLng, maxLat };
}

export { text as readText };
