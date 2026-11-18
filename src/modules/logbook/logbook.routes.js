import { Router } from 'express';
import { z } from 'zod';
import { badRequest, notFound } from '../../errors.js';
import { authenticate, requireRole } from '../../middlewares/authenticate.js';
import { validateBody } from '../../middlewares/validate.js';
import { isPublished } from '../map/map.repository.js';
import { SIRET } from '../map/search-criteria.js';
import * as logbook from './logbook.repository.js';

const STATUSES = ['TO_CONTACT', 'APPLIED'];

/** Le SIRET d'une route du carnet : valide et présent sur la carte. */
async function publishedSiret(req) {
  const { siret } = req.params;
  if (!SIRET.test(siret)) throw badRequest('SIRET invalide');
  if (!(await isPublished(siret))) throw notFound('ESTABLISHMENT_NOT_FOUND', 'Établissement absent de la carte');
  return siret;
}

// --- Carnet de démarches ---------------------------------------------------------------------

export const logbookRouter = Router();
logbookRouter.use(authenticate, requireRole('JEUNE'));

/** Le carnet : ?favorite=true pour les favoris, ?status=TO_CONTACT|APPLIED pour une étape. */
logbookRouter.get('/', async (req, res) => {
  const { favorite, status } = req.query;
  if (favorite !== undefined && !['true', 'false'].includes(favorite)) throw badRequest('favorite : true ou false');
  if (status !== undefined && !STATUSES.includes(status)) throw badRequest('status : TO_CONTACT ou APPLIED');
  res.json({ items: await logbook.listEntries(req.account.id, { favorite: favorite === 'true', status }) });
});

logbookRouter.get('/:siret', async (req, res) => {
  res.json(await logbook.findEntry(req.account.id, await publishedSiret(req)));
});

/** Ajouter aux favoris (idempotent : PUT peut être rejoué sans effet de bord). */
logbookRouter.put('/:siret/favorite', async (req, res) => {
  res.json(await logbook.setFavorite(req.account.id, await publishedSiret(req), true));
});

logbookRouter.delete('/:siret/favorite', async (req, res) => {
  res.json(await logbook.setFavorite(req.account.id, await publishedSiret(req), false));
});

/** « Je veux contacter cette entreprise » (TO_CONTACT) ou « J'ai postulé » (APPLIED). */
logbookRouter.put('/:siret/status', validateBody(z.object({ status: z.enum(STATUSES) })), async (req, res) => {
  res.json(await logbook.setStatus(req.account.id, await publishedSiret(req), req.body.status));
});

logbookRouter.delete('/:siret/status', async (req, res) => {
  res.json(await logbook.setStatus(req.account.id, await publishedSiret(req), null));
});

// --- Historique des entreprises consultées ---------------------------------------------------

export const historyRouter = Router();
historyRouter.use(authenticate, requireRole('JEUNE'));

historyRouter.get('/', async (req, res) => {
  const page = Number(req.query.page ?? 0);
  const pageSize = Number(req.query.pageSize ?? 20);
  if (!Number.isInteger(page) || page < 0 || page > 1000) throw badRequest('page : entre 0 et 1000');
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 50) throw badRequest('pageSize : entre 1 et 50');
  res.json(await logbook.listHistory(req.account.id, { page, pageSize }));
});

/** Effacer tout l'historique : le jeune garde la main sur ses données. */
historyRouter.delete('/', async (req, res) => {
  await logbook.clearHistory(req.account.id);
  res.status(204).end();
});

historyRouter.delete('/:siret', async (req, res) => {
  if (!SIRET.test(req.params.siret)) throw badRequest('SIRET invalide');
  await logbook.clearHistory(req.account.id, req.params.siret);
  res.status(204).end();
});
