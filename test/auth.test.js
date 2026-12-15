import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { query } from '../src/db.js';
import { PASSWORD, api, bearer, closeDatabase, createYouth, lastCode, resetDatabase, sentMails } from './helpers.js';

const signupBody = (overrides = {}) => ({
  email: 'camille@example.org',
  password: PASSWORD,
  confirmation: PASSWORD,
  acceptedTerms: true,
  ...overrides,
});

before(resetDatabase);
after(closeDatabase);

describe('inscription', () => {
  it("n'enregistre ni compte ni mot de passe en clair avant la validation du code", async () => {
    const res = await api().post('/api/auth/signup').send(signupBody()).expect(202);
    assert.match(res.body.registrationId, /^[0-9a-f-]{36}$/);
    const accounts = await query('SELECT count(*) AS n FROM accounts');
    assert.equal(accounts.rows[0].n, 0);
    const { rows } = await query('SELECT password_hash, code_hash FROM registrations');
    assert.match(rows[0].password_hash, /^\$argon2id\$/);
    assert.doesNotMatch(rows[0].code_hash, new RegExp(lastCode('camille@example.org')));
  });

  it('refuse un code faux, compte les essais, puis valide le bon code', async () => {
    const { body } = await api().post('/api/auth/signup').send(signupBody({ email: 'sam@example.org' })).expect(202);
    const { registrationId } = body;
    const wrong = await api().post('/api/auth/signup/verify').send({ registrationId, code: '000000' });
    // Il y a une chance sur un million que 000000 soit le bon code.
    if (wrong.status === 400) {
      assert.equal(wrong.body.code, 'INVALID_CODE');
      assert.equal(wrong.body.details.remainingAttempts, 4);
    }
    // Pas de compte tant que le code n'est pas vérifié.
    const early = await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'sam', avatar: 'AVATAR_3' }).expect(403);
    assert.equal(early.body.code, 'EMAIL_NOT_VERIFIED');
    const code = lastCode('sam@example.org').replace(/(\d{3})/, '$1 ');
    const verified = await api().post('/api/auth/signup/verify').send({ registrationId, code }).expect(200);
    assert.equal(verified.body.verified, true);
    // Deuxième envoi du même code (double toucher) : toujours un succès.
    await api().post('/api/auth/signup/verify').send({ registrationId, code }).expect(200);
    const ok = await api()
      .post('/api/auth/signup/confirm')
      .send({ registrationId, username: 'sam', avatar: 'AVATAR_3' })
      .expect(201);
    assert.equal(ok.body.tokenType, 'Bearer');
    assert.equal(ok.body.account.username, 'sam');
    assert.equal(ok.body.account.avatar, 'AVATAR_3');
    const claims = jwt.decode(ok.body.accessToken);
    assert.equal(claims.sub, ok.body.account.accountId);
    assert.equal(claims.role, 'JEUNE');
    assert.equal(claims.email, undefined, 'aucune donnée personnelle dans le JWT');
    // L'inscription est consommée.
    await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'sam2', avatar: 'AVATAR_3' }).expect(410);
  });

  it('bloque le code après 5 essais ratés', async () => {
    const { body } = await api().post('/api/auth/signup').send(signupBody({ email: 'max@example.org' })).expect(202);
    const good = lastCode('max@example.org');
    const bad = good === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i += 1) {
      await api().post('/api/auth/signup/verify').send({ registrationId: body.registrationId, code: bad }).expect(400);
    }
    const blocked = await api().post('/api/auth/signup/verify').send({ registrationId: body.registrationId, code: good }).expect(410);
    assert.equal(blocked.body.code, 'CODE_ATTEMPTS_EXCEEDED');
  });

  it("limite le renvoi d'un code à un par minute", async () => {
    const { body } = await api().post('/api/auth/signup').send(signupBody({ email: 'noa@example.org' })).expect(202);
    const res = await api().post('/api/auth/signup/resend').send({ registrationId: body.registrationId }).expect(429);
    assert.equal(res.body.code, 'MAIL_RECENTLY_SENT');
    assert.ok(Number(res.headers['retry-after']) > 0);
  });

  it("ne révèle pas qu'une adresse a déjà un compte", async () => {
    await createYouth('ines');
    sentMails.length = 0;
    const res = await api().post('/api/auth/signup').send(signupBody({ email: 'INES@example.org' })).expect(202);
    assert.ok(res.body.registrationId);
    assert.equal(lastCode('ines@example.org'), null, 'aucun code envoyé');
    assert.match(sentMails.at(-1).text, /tu en as déjà un/);
  });

  it('vérifie le mot de passe et les conditions (écran 06)', async () => {
    const weak = await api()
      .post('/api/auth/signup')
      .send(signupBody({ email: 'x3@example.org', password: 'abcdefghijkl', confirmation: 'abcdefghijkl' }))
      .expect(400);
    assert.equal(weak.body.code, 'WEAK_PASSWORD');
    assert.deepEqual(weak.body.details.missing, ['uppercase', 'digit', 'special']);
    const short = await api()
      .post('/api/auth/signup')
      .send(signupBody({ email: 'x7@example.org', password: 'Ab1!xyzwxyz', confirmation: 'Ab1!xyzwxyz' }))
      .expect(400);
    assert.deepEqual(short.body.details.missing, ['length']);
    await api().post('/api/auth/signup').send(signupBody({ email: 'x4@example.org', confirmation: 'Autre1!xautre' })).expect(400);
    await api().post('/api/auth/signup').send(signupBody({ email: 'x5@example.org', acceptedTerms: false })).expect(400);
  });

  it("vérifie le pseudo et l'avatar (écran 08) sans perdre l'inscription", async () => {
    const { body } = await api().post('/api/auth/signup').send(signupBody({ email: 'lea@example.org' })).expect(202);
    const { registrationId } = body;
    await api().post('/api/auth/signup/verify').send({ registrationId, code: lastCode('lea@example.org') }).expect(200);
    const taken = await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'INES', avatar: 'AVATAR_2' }).expect(409);
    assert.equal(taken.body.code, 'USERNAME_UNAVAILABLE');
    const invalid = await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'léa', avatar: 'AVATAR_2' }).expect(422);
    assert.equal(invalid.body.code, 'INVALID_USERNAME');
    await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'lea', avatar: 'AVATAR_9' }).expect(400);
    // Les 8 avatars de Figma sont acceptés.
    const ok = await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'lea', avatar: 'AVATAR_8' }).expect(201);
    assert.equal(ok.body.account.avatar, 'AVATAR_8');
    const { rows } = await query('SELECT terms_accepted_at FROM accounts WHERE username = $1', ['lea']);
    assert.ok(rows[0].terms_accepted_at, 'date d’acceptation des CGU reprise de l’écran 06');
  });

  it('accepte un pseudo avec un tiret, puis la connexion avec ce pseudo', async () => {
    const { body } = await api().post('/api/auth/signup').send(signupBody({ email: 'jean.marc@example.org' })).expect(202);
    const { registrationId } = body;
    await api().post('/api/auth/signup/verify').send({ registrationId, code: lastCode('jean.marc@example.org') }).expect(200);
    const ok = await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'Jean-Marc', avatar: 'AVATAR_1' }).expect(201);
    assert.equal(ok.body.account.username, 'jean-marc');
    await api().post('/api/auth/login').send({ identifier: 'Jean-Marc', password: PASSWORD }).expect(200);
  });
});

describe('connexion et jetons', () => {
  let youth;
  before(async () => {
    youth = await createYouth('jordan');
  });

  it('connecte par pseudo (sans casse) ou par email', async () => {
    await api().post('/api/auth/login').send({ identifier: 'JORDAN', password: PASSWORD }).expect(200);
    const res = await api().post('/api/auth/login').send({ identifier: 'Jordan@Example.org', password: PASSWORD }).expect(200);
    assert.equal(res.body.account.username, 'jordan');
  });

  it('donne le même refus pour un mauvais mot de passe et un compte inconnu', async () => {
    const wrong = await api().post('/api/auth/login').send({ identifier: 'jordan', password: 'Mauvais1!' }).expect(401);
    const unknown = await api().post('/api/auth/login').send({ identifier: 'personne', password: PASSWORD }).expect(401);
    assert.deepEqual(wrong.body, unknown.body);
  });

  it('protège les routes par JWT', async () => {
    await api().get('/api/me').expect(401);
    await api().get('/api/me').set('Authorization', 'Bearer pas-un-jwt').expect(401);
    const forged = jwt.sign({ role: 'JEUNE', ver: 0 }, 'une-autre-cle-de-signature-de-32-caracteres', {
      subject: youth.account.accountId, issuer: 'emploigo-api', audience: 'emploigo-app',
    });
    await api().get('/api/me').set('Authorization', `Bearer ${forged}`).expect(401);
    const unsigned = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: youth.account.accountId })).toString('base64url')}.`;
    await api().get('/api/me').set('Authorization', `Bearer ${unsigned}`).expect(401);
    const me = await api().get('/api/me').set(bearer(youth)).expect(200);
    assert.equal(me.body.username, 'jordan');
    assert.equal(me.body.password_hash, undefined);
  });

  it('signale un jeton expiré par un code distinct', async () => {
    const expired = jwt.sign({ role: 'JEUNE', ver: 0, exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_SECRET, {
      subject: youth.account.accountId, issuer: 'emploigo-api', audience: 'emploigo-app',
    });
    const res = await api().get('/api/me').set('Authorization', `Bearer ${expired}`).expect(401);
    assert.equal(res.body.code, 'TOKEN_EXPIRED');
  });

  it('fait tourner le jeton de rafraîchissement et détecte sa réutilisation', async () => {
    const login = await api().post('/api/auth/login').send({ identifier: 'jordan', password: PASSWORD }).expect(200);
    const first = login.body.refreshToken;
    const second = (await api().post('/api/auth/refresh').send({ refreshToken: first }).expect(200)).body.refreshToken;
    assert.notEqual(first, second);
    // Réutiliser l'ancien jeton : vol probable, toute la famille tombe.
    const reuse = await api().post('/api/auth/refresh').send({ refreshToken: first }).expect(401);
    assert.equal(reuse.body.code, 'INVALID_REFRESH_TOKEN');
    await api().post('/api/auth/refresh').send({ refreshToken: second }).expect(401);
  });

  it('déconnecte un appareil', async () => {
    const login = await api().post('/api/auth/login').send({ identifier: 'jordan', password: PASSWORD }).expect(200);
    await api().post('/api/auth/logout').send({ refreshToken: login.body.refreshToken }).expect(204);
    await api().post('/api/auth/refresh').send({ refreshToken: login.body.refreshToken }).expect(401);
  });
});

describe('mot de passe oublié', () => {
  it('réinitialise par lien unique et ferme toutes les sessions', async () => {
    const youth = await createYouth('lou');
    sentMails.length = 0;
    await api().post('/api/auth/password/forgot').send({ email: 'lou@example.org' }).expect(202);
    await api().post('/api/auth/password/forgot').send({ email: 'inconnu@example.org' }).expect(202);
    assert.equal(sentMails.length, 1, "seule l'adresse inscrite reçoit un email");
    const token = sentMails[0].text.match(/token=([A-Za-z0-9_-]+)/)[1];

    const newPassword = 'Nouveau2?mdp';
    await api().post('/api/auth/password/reset').send({ token, password: newPassword, confirmation: newPassword }).expect(200);
    const reused = await api().post('/api/auth/password/reset').send({ token, password: newPassword, confirmation: newPassword }).expect(410);
    assert.equal(reused.body.code, 'USED_LINK');
    await api().post('/api/auth/password/reset').send({ token: 'faux', password: newPassword, confirmation: newPassword }).expect(400);

    // L'ancien JWT et l'ancien jeton de rafraîchissement ne valent plus rien.
    await api().get('/api/me').set(bearer(youth)).expect(401);
    await api().post('/api/auth/refresh').send({ refreshToken: youth.refreshToken }).expect(401);
    await api().post('/api/auth/login').send({ identifier: 'lou', password: PASSWORD }).expect(401);
    await api().post('/api/auth/login').send({ identifier: 'lou', password: newPassword }).expect(200);
  });
});

describe('compte', () => {
  it("change d'avatar et de mot de passe", async () => {
    const youth = await createYouth('eden');
    const updated = await api().patch('/api/me').set(bearer(youth)).send({ avatar: 'AVATAR_2' }).expect(200);
    assert.equal(updated.body.avatar, 'AVATAR_2');
    await api()
      .put('/api/me/password')
      .set(bearer(youth))
      .send({ currentPassword: 'Faux1!faux', password: 'Change3!mdp2', confirmation: 'Change3!mdp2' })
      .expect(401);
    const session = await api()
      .put('/api/me/password')
      .set(bearer(youth))
      .send({ currentPassword: PASSWORD, password: 'Change3!mdp2', confirmation: 'Change3!mdp2' })
      .expect(200);
    await api().get('/api/me').set(bearer(youth)).expect(401);
    await api().get('/api/me').set(bearer(session.body)).expect(200);
  });

  it("refuse un nouveau mot de passe identique à l'ancien", async () => {
    const youth = await createYouth('iris');
    const res = await api()
      .put('/api/me/password')
      .set(bearer(youth))
      .send({ currentPassword: PASSWORD, password: PASSWORD, confirmation: PASSWORD })
      .expect(400);
    assert.equal(res.body.code, 'SAME_PASSWORD');
    // Rien n'a changé : l'ancienne session est toujours valable.
    await api().get('/api/me').set(bearer(youth)).expect(200);
  });

  const changeAttempt = (youth, currentPassword) =>
    api()
      .put('/api/me/password')
      .set(bearer(youth))
      .send({ currentPassword, password: 'Nouveau4!mdp', confirmation: 'Nouveau4!mdp' });

  it('bloque la modification du mot de passe 15 minutes après 3 échecs', async () => {
    const youth = await createYouth('lena');
    const first = await changeAttempt(youth, 'Faux1!faux').expect(401);
    assert.equal(first.body.details.remainingAttempts, 2);
    const second = await changeAttempt(youth, 'Faux1!faux').expect(401);
    assert.equal(second.body.details.remainingAttempts, 1);

    const third = await changeAttempt(youth, 'Faux1!faux').expect(429);
    assert.equal(third.body.code, 'PASSWORD_LOCKED');
    assert.ok(Number(third.headers['retry-after']) > 14 * 60, 'environ 15 minutes à attendre');

    // Pendant le blocage, même le bon mot de passe est refusé.
    const locked = await changeAttempt(youth, PASSWORD).expect(429);
    assert.equal(locked.body.code, 'PASSWORD_LOCKED');
  });

  it('débloque après 15 minutes et remet le compteur à zéro après un succès', async () => {
    const youth = await createYouth('milo');
    for (let i = 0; i < 3; i++) await changeAttempt(youth, 'Faux1!faux');

    // On simule la fin du blocage : sa date de fin passe dans le passé.
    await query("UPDATE accounts SET password_locked_until = now() - interval '1 second' WHERE username = 'milo'");

    const retry = await changeAttempt(youth, 'Faux1!faux').expect(401);
    assert.equal(retry.body.details.remainingAttempts, 2, 'le compteur repart de zéro après le blocage');

    await changeAttempt(youth, PASSWORD).expect(200);
    const { rows } = await query(
      "SELECT password_failed_attempts, password_locked_until FROM accounts WHERE username = 'milo'",
    );
    assert.equal(rows[0].password_failed_attempts, 0);
    assert.equal(rows[0].password_locked_until, null);
  });
});
