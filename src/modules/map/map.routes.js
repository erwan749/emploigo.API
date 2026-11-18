import { Router } from 'express';
import { badRequest, notFound } from '../../errors.js';
import { authenticate, requireRole } from '../../middlewares/authenticate.js';
import { findEntry, recordView } from '../logbook/logbook.repository.js';
import * as map from './map.repository.js';
import { MAX_TEXT_LENGTH, SIRET, isLongEnough, parseCriteria, parsePaging, readText } from './search-criteria.js';

// La carte des entreprises : réservée aux jeunes connectés. La garde est posée route par route
// (et non sur tout /api) pour qu'une route inconnue réponde bien 404.
export const mapRouter = Router();
const guard = [authenticate, requireRole('JEUNE')];

/** Liste paginée ; filtres combinables par secteur, métier, type, taille, transports, zone. */
mapRouter.get('/establishments', guard, async (req, res) => {
  const criteria = parseCriteria(req, { withSirets: true });
  res.json(await map.searchEstablishments(criteria, parsePaging(req, criteria)));
});

/** Les points de la carte, avec les mêmes filtres que la liste. */
mapRouter.get('/establishments/points', guard, async (req, res) => {
  res.json({ items: await map.findPoints(parseCriteria(req)) });
});

/** « Quoi ? » : des métiers groupés par secteur, puis des établissements dont le nom ressemble au texte. */
mapRouter.get('/establishments/suggestions', guard, async (req, res) => {
  const text = readText(req.query.q, 'q', MAX_TEXT_LENGTH);
  if (!isLongEnough(text)) return res.json({ jobs: [], establishments: [] });
  const [jobs, establishments] = await Promise.all([map.findPublishedJobs(text, 8), map.findNamed(text, 5)]);
  const bySector = new Map();
  for (const job of jobs) {
    if (!bySector.has(job.sector_code)) bySector.set(job.sector_code, []);
    bySector.get(job.sector_code).push(job.label);
  }
  res.json({
    jobs: [...bySector].map(([sector, labels]) => ({ sector, jobs: labels })),
    establishments,
  });
});

/** La fiche entreprise ; la consultation est notée dans l'historique du jeune. */
mapRouter.get('/establishments/:siret', guard, async (req, res) => {
  const { siret } = req.params;
  if (!SIRET.test(siret)) throw badRequest('SIRET invalide');
  const detail = await map.findDetail(siret);
  if (!detail) throw notFound('ESTABLISHMENT_NOT_FOUND', 'Établissement absent de la carte');
  await recordView(req.account.id, siret);
  res.json({ ...detail, logbook: await findEntry(req.account.id, siret) });
});

const MAX_WORDS = 8;
const NUMBERED = /^(\d{1,5})(?:\s*(bis|ter|quater|[a-z])(?=\s))?\s+(.+)$/;

/**
 * « Où ? » : communes, puis adresses, puis arrêts Divia. Le texte arrive dans l'en-tête
 * Place-Query (encodé comme un composant d'URL) pour qu'une adresse ne finisse pas dans les
 * journaux d'accès.
 */
mapRouter.get('/places/suggestions', guard, async (req, res) => {
  const header = req.get('place-query');
  if (header === undefined) throw badRequest('En-tête Place-Query requis');
  let typed;
  try {
    typed = decodeURIComponent(header).trim().toLowerCase();
  } catch {
    throw badRequest('Place-Query illisible');
  }
  if (typed.length > MAX_TEXT_LENGTH) throw badRequest(`Place-Query : ${MAX_TEXT_LENGTH} caractères au plus`);

  const numbered = NUMBERED.exec(typed);
  const number = numbered ? Number(numbered[1]) : null;
  const suffix = numbered?.[2] ?? null;
  const rest = numbered ? numbered[3] : typed;
  if (!isLongEnough(rest)) return res.json({ items: [] });
  const words = rest.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, MAX_WORDS);
  if (words.length === 0) return res.json({ items: [] });

  const [communes, streets, stops] = await Promise.all([
    map.findCommunes(words, 3),
    map.findStreets(words, 5),
    map.findStops(words, 5),
  ]);
  const items = communes.map((c) => ({
    kind: 'COMMUNE', label: c.name, detail: null, mode: null, longitude: c.longitude, latitude: c.latitude,
  }));

  let addresses = [];
  if (number !== null && streets.length > 0) {
    const numbers = await map.findNumbers(streets.map((s) => s.id), number, suffix);
    for (const street of streets) {
      addresses.push(
        ...numbers
          .filter((n) => n.street_id === street.id)
          .slice(0, 2)
          .map((n) => ({
            kind: 'STREET', label: `${n.label} ${street.name}`, detail: street.commune, mode: null,
            longitude: n.longitude, latitude: n.latitude,
          })),
      );
    }
    addresses = addresses.slice(0, 5);
  }
  if (addresses.length === 0) {
    addresses = streets.map((s) => ({
      kind: 'STREET', label: s.name, detail: s.commune, mode: null, longitude: s.longitude, latitude: s.latitude,
    }));
  }
  items.push(...addresses);
  items.push(
    ...stops.map((s) => ({
      kind: 'STOP', label: s.name, detail: s.lines.slice(0, 4).join(', '), mode: s.mode,
      longitude: s.longitude, latitude: s.latitude,
    })),
  );
  res.json({ items });
});

/** Arrêts Divia et dates des données ouvertes (mention de la source, Licence Ouverte 2.0). */
mapRouter.get('/datasets', guard, async (req, res) => {
  res.json(await map.readDatasets());
});
