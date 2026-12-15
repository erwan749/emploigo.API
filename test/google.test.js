// « Continuer avec Google » : les jetons sont signés par une clé locale qui remplace celles de Google.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from 'jose';
import { query } from '../src/db.js';
import { useGoogleKeysForTests } from '../src/modules/auth/google.js';
import { PASSWORD, api, bearer, closeDatabase, createYouth, resetDatabase, sentMails } from './helpers.js';

const AUDIENCE = 'test-client.apps.googleusercontent.com';
let privateKey;
let otherKey;

/** Un idToken comme ceux de Google ; overrides change les champs ou les options. */
async function googleToken({ sub = 'google-sub-1', email = 'alex@gmail.com', emailVerified = true, audience = AUDIENCE, issuer = 'https://accounts.google.com', expiresIn = '1h', key } = {}) {
  return new SignJWT({ email, email_verified: emailVerified })
    .setProtectedHeader({ alg: 'RS256', kid: 'test' })
    .setSubject(sub)
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(key ?? privateKey);
}

before(async () => {
  await resetDatabase();
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
  useGoogleKeysForTests(createLocalJWKSet({ keys: [jwk] }));
});
after(closeDatabase);

describe('connexion Google', () => {
  it('refuse un jeton mal signé, d’une autre audience, d’un autre émetteur ou expiré', async () => {
    for (const idToken of [
      await googleToken({ key: otherKey }),
      await googleToken({ audience: 'autre-app.apps.googleusercontent.com' }),
      await googleToken({ issuer: 'https://pirate.example' }),
      await googleToken({ expiresIn: '-1m' }),
      'pas-un-jeton',
    ]) {
      const res = await api().post('/api/auth/google').send({ idToken }).expect(401);
      assert.equal(res.body.code, 'INVALID_GOOGLE_TOKEN');
    }
  });

  it('refuse une adresse Google non vérifiée', async () => {
    const res = await api().post('/api/auth/google').send({ idToken: await googleToken({ emailVerified: false }) }).expect(401);
    assert.equal(res.body.code, 'GOOGLE_EMAIL_NOT_VERIFIED');
  });

  it('première fois : demande le profil (écran 08) puis crée le compte sans mot de passe', async () => {
    const first = await api().post('/api/auth/google').send({ idToken: await googleToken() }).expect(202);
    assert.equal(first.body.profileRequired, true);
    const { registrationId } = first.body;
    // Pas de code à renvoyer : l'adresse est déjà vérifiée par Google.
    await api().post('/api/auth/signup/resend').send({ registrationId }).expect(409);
    // Les CGU sont obligatoires sur l'écran 08 pour une inscription Google.
    await api().post('/api/auth/signup/confirm').send({ registrationId, username: 'alex', avatar: 'AVATAR_4' }).expect(400);
    const created = await api()
      .post('/api/auth/signup/confirm')
      .send({ registrationId, username: 'alex', avatar: 'AVATAR_4', acceptedTerms: true })
      .expect(201);
    assert.equal(created.body.account.email, 'alex@gmail.com');
    const { rows } = await query('SELECT password_hash, google_sub, terms_accepted_at FROM accounts WHERE username = $1', ['alex']);
    assert.equal(rows[0].password_hash, null);
    assert.equal(rows[0].google_sub, 'google-sub-1');
    assert.ok(rows[0].terms_accepted_at);
    // Aucun mot de passe ne permet de se connecter à ce compte.
    await api().post('/api/auth/login').send({ identifier: 'alex', password: PASSWORD }).expect(401);
  });

  it('fois suivantes : connexion directe', async () => {
    const res = await api().post('/api/auth/google').send({ idToken: await googleToken() }).expect(200);
    assert.equal(res.body.tokenType, 'Bearer');
    assert.equal(res.body.account.username, 'alex');
  });

  it('même adresse qu’un compte EmploiGo : lie le compte, prévient par e-mail, garde le mot de passe', async () => {
    await createYouth('jules', 'jules@gmail.com');
    sentMails.length = 0;
    const res = await api()
      .post('/api/auth/google')
      .send({ idToken: await googleToken({ sub: 'google-sub-2', email: 'Jules@Gmail.com' }) })
      .expect(200);
    assert.equal(res.body.account.username, 'jules');
    assert.match(sentMails.at(-1).subject, /lié à Google/);
    await api().post('/api/auth/login').send({ identifier: 'jules', password: PASSWORD }).expect(200);
    // Un autre compte Google avec la même adresse ne remplace pas le lien.
    const other = await api()
      .post('/api/auth/google')
      .send({ idToken: await googleToken({ sub: 'google-sub-3', email: 'jules@gmail.com' }) })
      .expect(409);
    assert.equal(other.body.code, 'GOOGLE_ACCOUNT_MISMATCH');
  });

  it('demande la suppression d’un compte Google en redemandant Google, pas un mot de passe', async () => {
    const session = (await api().post('/api/auth/google').send({ idToken: await googleToken() }).expect(200)).body;
    await api().delete('/api/me').set(bearer(session)).send({ password: 'nimporte' }).expect(401);
    await api().delete('/api/me').set(bearer(session)).send({ idToken: await googleToken({ sub: 'google-sub-2', email: 'x@gmail.com' }) }).expect(401);
    const res = await api().delete('/api/me').set(bearer(session)).send({ idToken: await googleToken() }).expect(202);
    assert.ok(res.body.erasureScheduledAt, 'date d’effacement renvoyée');
    await api().get('/api/me').set(bearer(session)).expect(401);

    // Se reconnecter avec Google pendant les 10 jours annule la demande.
    const again = (await api().post('/api/auth/google').send({ idToken: await googleToken() }).expect(200)).body;
    await api().get('/api/me').set(bearer(again)).expect(200);
    const { rows } = await query('SELECT erasure_scheduled_at FROM accounts WHERE google_sub = $1', ['google-sub-1']);
    assert.equal(rows[0].erasure_scheduled_at, null);
  });
});
