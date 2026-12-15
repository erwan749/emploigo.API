import { Router } from 'express';
import { z } from 'zod';
import { query } from '../../db.js';
import { authenticate } from '../../middlewares/authenticate.js';
import { codeLimiter } from '../../middlewares/rate-limit.js';
import { validateBody } from '../../middlewares/validate.js';
import { changeOwnPassword, publicAccount, requestAccountDeletion } from '../auth/auth.service.js';
import { AVATARS } from '../auth/rules.js';

// Le compte du jeune connecté : profil, avatar, mot de passe, export et suppression (RGPD).
export const accountRouter = Router();
accountRouter.use(authenticate);

const password = z.string().min(1).max(128);

accountRouter.get('/', (req, res) => {
  res.json(publicAccount(req.account));
});

accountRouter.patch('/', validateBody(z.object({ avatar: z.enum(AVATARS) })), async (req, res) => {
  const { rows } = await query(
    `UPDATE accounts SET avatar = $2 WHERE id = $1
     RETURNING public_id, email, username, avatar, role, created_at`,
    [req.account.id, req.body.avatar],
  );
  res.json(publicAccount(rows[0]));
});

accountRouter.put(
  '/password',
  codeLimiter,
  validateBody(z.object({ currentPassword: password, password, confirmation: password })),
  async (req, res) => {
    res.json(await changeOwnPassword(req.account.id, req.body));
  },
);

/** Droit d'accès et à la portabilité (RGPD, articles 15 et 20) : toutes les données du compte. */
accountRouter.get('/export', async (req, res) => {
  const id = req.account.id;
  const [logbook, history] = await Promise.all([
    query(
      `SELECT siret, favorite, favorited_at, status, contact_wanted_at, applied_at, updated_at
       FROM logbook_entries WHERE account_id = $1 ORDER BY updated_at DESC`,
      [id],
    ),
    query(
      `SELECT siret, first_viewed_at, last_viewed_at, views
       FROM consultation_history WHERE account_id = $1 ORDER BY last_viewed_at DESC`,
      [id],
    ),
  ]);
  res.set('Content-Disposition', 'attachment; filename="emploigo-mes-donnees.json"');
  res.json({
    exportedAt: new Date().toISOString(),
    account: { ...publicAccount(req.account), lastLoginAt: req.account.last_login_at },
    logbook: logbook.rows,
    history: history.rows,
    note: 'EmploiGo ne conserve jamais ta position.',
  });
});

/**
 * Droit à l'effacement (RGPD, article 17) : le compte et tout ce qui s'y rattache (carnet,
 * historique, jetons) sont supprimés immédiatement, par les clés étrangères ON DELETE CASCADE.
 * Le mot de passe est redemandé : un téléphone prêté ne doit pas suffire à supprimer un compte.
 * Un compte créé par Google, sans mot de passe, se confirme par une nouvelle connexion Google.
 */
const deletion = z.object({ password: password.optional(), idToken: z.string().min(1).max(4096).optional() });

// Demande de suppression : le compte est effacé 10 jours plus tard, sauf si le jeune se reconnecte.
accountRouter.delete('/', codeLimiter, validateBody(deletion), async (req, res) => {
  const result = await requestAccountDeletion(req.account, req.body);
  req.log?.info('Suppression du compte demandée par le jeune');
  res.status(202).json(result);
});
