import { Router } from 'express';
import { z } from 'zod';
import { codeLimiter, loginLimiter, mailLimiter } from '../../middlewares/rate-limit.js';
import { validateBody } from '../../middlewares/validate.js';
import { AVATARS } from './rules.js';
import * as auth from './auth.service.js';

// Les schémas vérifient la forme (types, longueurs) ; les règles métier (pseudo, robustesse du
// mot de passe) sont dans le service, pour renvoyer des codes d'erreur précis.
const password = z.string().min(1).max(128);
const registrationId = z.uuid();

const schemas = {
  signup: z.object({
    email: z.string().max(320),
    password,
    confirmation: password,
    acceptedTerms: z.literal(true, { error: 'Les conditions d’utilisation doivent être acceptées' }),
  }),
  verify: z.object({ registrationId, code: z.string().max(32) }),
  confirm: z.object({
    registrationId,
    username: z.string().max(64),
    avatar: z.enum(AVATARS),
    // Obligatoire seulement pour une inscription Google (les CGU n'ont pas été vues à l'écran 06).
    acceptedTerms: z.boolean().optional(),
  }),
  google: z.object({ idToken: z.string().min(1).max(4096) }),
  resend: z.object({ registrationId }),
  login: z.object({ identifier: z.string().min(1).max(320), password }),
  refresh: z.object({ refreshToken: z.string().min(1).max(128) }),
  forgot: z.object({ email: z.string().max(320) }),
  reset: z.object({ token: z.string().min(1).max(128), password, confirmation: password }),
};

export const authRouter = Router();

authRouter.post('/signup', mailLimiter, validateBody(schemas.signup), async (req, res) => {
  res.status(202).json(await auth.signup(req.body));
});

authRouter.post('/signup/resend', mailLimiter, validateBody(schemas.resend), async (req, res) => {
  res.status(202).json(await auth.resendCode(req.body));
});

authRouter.post('/signup/verify', codeLimiter, validateBody(schemas.verify), async (req, res) => {
  res.json(await auth.verifyCode(req.body));
});

authRouter.post('/signup/confirm', codeLimiter, validateBody(schemas.confirm), async (req, res) => {
  res.status(201).json(await auth.confirmSignup(req.body));
});

authRouter.post('/google', loginLimiter, validateBody(schemas.google), async (req, res) => {
  const { status, body } = await auth.googleSignIn(req.body);
  res.status(status).json(body);
});

authRouter.post('/login', loginLimiter, validateBody(schemas.login), async (req, res) => {
  res.json(await auth.login(req.body));
});

authRouter.post('/refresh', codeLimiter, validateBody(schemas.refresh), async (req, res) => {
  res.json(await auth.refresh(req.body));
});

authRouter.post('/logout', validateBody(schemas.refresh), async (req, res) => {
  await auth.logout(req.body);
  res.status(204).end();
});

authRouter.post('/password/forgot', mailLimiter, validateBody(schemas.forgot), async (req, res) => {
  await auth.requestPasswordReset(req.body);
  res.status(202).json({ message: 'Si un compte existe pour cette adresse, un email vient de partir.' });
});

authRouter.post('/password/reset', codeLimiter, validateBody(schemas.reset), async (req, res) => {
  res.json(await auth.resetPassword(req.body));
});
