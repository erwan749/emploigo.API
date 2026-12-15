import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { query } from '../src/db.js';
import { purgeExpired } from '../src/modules/auth/auth.repository.js';
import { PASSWORD, api, bearer, closeDatabase, createYouth, resetDatabase } from './helpers.js';

const BAKERY = '99900000100011';
const GARAGE = '99900000600016';
const HIDDEN = '99900001000010';

let youth;
before(async () => {
  await resetDatabase();
  youth = await createYouth('zoe');
});
after(closeDatabase);

const as = (session) => ({
  get: (url) => api().get(url).set(bearer(session)),
  put: (url, body) => api().put(url).set(bearer(session)).send(body),
  del: (url, body) => api().delete(url).set(bearer(session)).send(body),
});

describe('carnet de démarches', () => {
  it('ajoute et retire un favori', async () => {
    const me = as(youth);
    const added = await me.put(`/api/logbook/${BAKERY}/favorite`).expect(200);
    assert.equal(added.body.favorite, true);
    assert.ok(added.body.favoritedAt);
    // Rejouer le PUT ne change pas la date (idempotent).
    const again = await me.put(`/api/logbook/${BAKERY}/favorite`).expect(200);
    assert.equal(again.body.favoritedAt, added.body.favoritedAt);
    const list = await me.get('/api/logbook?favorite=true').expect(200);
    assert.equal(list.body.items[0].establishment.name, 'Boulangerie de la Gare');
    const removed = await me.del(`/api/logbook/${BAKERY}/favorite`).expect(200);
    assert.equal(removed.body.favorite, false);
    const { rows } = await query('SELECT count(*) AS n FROM logbook_entries');
    assert.equal(rows[0].n, 0, 'une entrée vide est supprimée');
  });

  it('suit « je veux contacter » puis « j’ai postulé »', async () => {
    const me = as(youth);
    const toContact = await me.put(`/api/logbook/${GARAGE}/status`, { status: 'TO_CONTACT' }).expect(200);
    assert.equal(toContact.body.status, 'TO_CONTACT');
    const applied = await me.put(`/api/logbook/${GARAGE}/status`, { status: 'APPLIED' }).expect(200);
    assert.equal(applied.body.status, 'APPLIED');
    assert.equal(applied.body.contactWantedAt, toContact.body.contactWantedAt, 'la date de l’étape précédente est gardée');
    assert.ok(applied.body.appliedAt);

    const filtered = await me.get('/api/logbook?status=APPLIED').expect(200);
    assert.deepEqual(filtered.body.items.map((i) => i.establishment.siret), [GARAGE]);
    assert.equal((await me.get('/api/logbook?status=TO_CONTACT').expect(200)).body.items.length, 0);

    const detail = await me.get(`/api/establishments/${GARAGE}`).expect(200);
    assert.equal(detail.body.logbook.status, 'APPLIED');

    await me.put(`/api/logbook/${GARAGE}/status`, { status: 'PEUT_ETRE' }).expect(400);
    await me.get('/api/logbook?status=PEUT_ETRE').expect(400);
  });

  it("refuse un établissement absent de la carte", async () => {
    const res = await as(youth).put(`/api/logbook/${HIDDEN}/favorite`).expect(404);
    assert.equal(res.body.code, 'ESTABLISHMENT_NOT_FOUND');
    await as(youth).put('/api/logbook/123/favorite').expect(400);
  });

  it("ne montre à un jeune que son propre carnet", async () => {
    const other = await createYouth('yanis');
    const list = await as(other).get('/api/logbook').expect(200);
    assert.equal(list.body.items.length, 0);
  });
});

describe('historique', () => {
  it('note chaque fiche consultée, la plus récente en tête', async () => {
    const me = as(youth);
    await me.del('/api/history').expect(204);
    await me.get(`/api/establishments/${BAKERY}`).expect(200);
    await me.get(`/api/establishments/${GARAGE}`).expect(200);
    await me.get(`/api/establishments/${BAKERY}`).expect(200);
    const history = await me.get('/api/history').expect(200);
    assert.deepEqual(history.body.items.map((i) => i.establishment.siret), [BAKERY, GARAGE]);
    assert.equal(history.body.items[0].views, 2);
    assert.equal(history.body.total, 2);
  });

  it("efface une entrée ou tout l'historique", async () => {
    const me = as(youth);
    await me.del(`/api/history/${GARAGE}`).expect(204);
    assert.equal((await me.get('/api/history').expect(200)).body.total, 1);
    await me.del('/api/history').expect(204);
    assert.equal((await me.get('/api/history').expect(200)).body.total, 0);
    await me.get('/api/history?pageSize=0').expect(400);
  });
});

describe('RGPD', () => {
  it('exporte toutes les données du compte', async () => {
    const me = as(youth);
    await me.put(`/api/logbook/${BAKERY}/favorite`).expect(200);
    await me.get(`/api/establishments/${BAKERY}`).expect(200);
    const res = await me.get('/api/me/export').expect(200);
    assert.match(res.headers['content-disposition'], /attachment/);
    assert.equal(res.body.account.username, 'zoe');
    // Le favori de la boulangerie et la candidature au garage du test précédent.
    assert.deepEqual(res.body.logbook.map((entry) => entry.siret).sort(), [BAKERY, GARAGE]);
    assert.equal(res.body.history.length, 1);
    assert.equal(res.body.account.password_hash, undefined);
  });

  it('supprime le compte et tout ce qui s’y rattache, 10 jours après la demande', async () => {
    const me = as(youth);
    const wrong = await me.del('/api/me', { password: 'Faux1!faux' }).expect(401);
    assert.equal(wrong.body.code, 'INVALID_CREDENTIALS');
    await me.del('/api/me', { password: PASSWORD }).expect(202);
    await me.get('/api/me').expect(401);
    // On simule les 10 jours écoulés, puis la purge planifiée passe.
    await query(
      "UPDATE accounts SET deletion_requested_at = now() - interval '10 days', erasure_scheduled_at = now() - interval '1 second' WHERE username = 'zoe'",
    );
    await api().post('/api/auth/login').send({ identifier: 'zoe', password: PASSWORD }).expect(401);
    await purgeExpired();
    const { rows } = await query(
      `SELECT (SELECT count(*) FROM accounts WHERE username = 'zoe') AS accounts,
              (SELECT count(*) FROM logbook_entries l JOIN accounts a ON a.id = l.account_id WHERE a.username = 'zoe') AS logbook,
              (SELECT count(*) FROM consultation_history) AS history`,
    );
    assert.deepEqual(rows[0], { accounts: 0, logbook: 0, history: 0 });
  });

  it('ne conserve aucune position', async () => {
    const other = await createYouth('pos');
    await api().get('/api/establishments?sort=DISTANCE').set(bearer(other)).set('Search-Area', '5.0340,47.3228,2').expect(200);
    const { rows } = await query(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('accounts', 'registrations', 'refresh_tokens', 'password_resets', 'logbook_entries', 'consultation_history')
         AND (column_name LIKE '%lat%' OR column_name LIKE '%lon%' OR column_name LIKE '%location%' OR column_name LIKE '%position%')`,
    );
    assert.deepEqual(rows, []);
  });
});
