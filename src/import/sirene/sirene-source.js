// Lecture des établissements SIRENE de Dijon Métropole.
// Source : le jeu « economicref-france-sirene-v3 » d'Opendatasoft, copie mensuelle du stock SIRENE
// de l'INSEE (Licence Ouverte 2.0) qui contient déjà la géolocalisation calculée par l'INSEE
// (champ geolocetablissement). Le filtre par commune est fait par la source : seuls les
// établissements de la métropole sont téléchargés (≈ 9 000 lignes, quelques Mo).
import { readFile } from 'node:fs/promises';
import { METROPOLIS_COMMUNES, SOURCE_FIELDS } from './sirene-mapping.js';

export const SIRENE_EXPORT_URL =
  'https://public.opendatasoft.com/api/explore/v2.1/catalog/datasets/economicref-france-sirene-v3/exports/json';

/**
 * Établissements actifs, employeurs, et diffusibles : un établissement en diffusion partielle
 * (statut « P », personne qui s'est opposée à la diffusion) n'est jamais téléchargé.
 */
export function sireneWhere(communes = METROPOLIS_COMMUNES) {
  return [
    `codecommuneetablissement in (${communes.map((code) => `"${code}"`).join(',')})`,
    'etatadministratifetablissement="Actif"',
    'caractereemployeuretablissement="Oui"',
    'statutdiffusionetablissement="O"',
  ].join(' and ');
}

export async function fetchSirene({ url = SIRENE_EXPORT_URL, fetchImpl = fetch } = {}) {
  const address = new URL(url);
  address.searchParams.set('where', sireneWhere());
  address.searchParams.set('select', SOURCE_FIELDS.join(','));
  const response = await fetchImpl(address, { signal: AbortSignal.timeout(300_000) });
  if (!response.ok) throw new Error(`Source SIRENE : HTTP ${response.status}`);
  const records = await response.json();
  if (!Array.isArray(records)) throw new Error('Source SIRENE : réponse inattendue');
  return records;
}

/** Un export déjà téléchargé (même format JSON), pour rejouer un import sans réseau. */
export async function readSireneFile(file) {
  const records = JSON.parse(await readFile(file, 'utf8'));
  if (!Array.isArray(records)) throw new Error(`${file} : un tableau JSON est attendu`);
  return records;
}
