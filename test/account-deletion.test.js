// Suppression du compte en deux temps (US 31, tâches AB#73 et AB#74) : demande, annulation par
// reconnexion, effacement par la purge 10 jours plus tard, et aucun état partiel en cas d'erreur.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { query } from '../src/db.js';
import { purgeExpired } from '../src/modules/auth/auth.repository.js';
import { PASSWORD, api, bearer, closeDatabase, createYouth, resetDatabase, sentMails } from './helpers.js';

before(resetDatabase);
after(closeDatabase);

const DAY = 24 * 60 * 60 * 1000;
const requestDeletion = (session, password = PASSWORD) =>
  api().delete('/api/me').set(bearer(session)).send({ password });
const login = (identifier) => api().post('/api/auth/login').send({ identifier, password: PASSWORD });
const lastMail = (to) => sentMails.filter((mail) => mail.to === to).at(-1);
const deletionState = async (username) =>
  (
    await query(
      'SELECT deletion_requested_at, erasure_scheduled_at, credential_version FROM accounts WHERE username = $1',
      [username],
    )
  ).rows[0];

describe('suppression du compte', () => {
  it('enregistre la demande, ferme toutes les sessions et annonce la date par email', async () => {
    const youth = await createYouth('nael');
    const before = Date.now();
    const res = await requestDeletion(youth).expect(202);

    const erasure = new Date(res.body.erasureScheduledAt);
    assert.ok(Math.abs(erasure.getTime() - (before + 10 * DAY)) < 60_000, 'effacement prévu dans 10 jours');

    // Le JWT et le jeton de rafraîchissement ne servent plus.
    await api().get('/api/me').set(bearer(youth)).expect(401);
    await api().post('/api/auth/refresh').send({ refreshToken: youth.refreshToken }).expect(401);

    // Le compte existe encore pendant les 10 jours.
    const state = await deletionState('nael');
    assert.ok(state.deletion_requested_at);
    assert.equal(state.erasure_scheduled_at.toISOString(), erasure.toISOString());

    const mail = lastMail('nael@example.org');
    assert.equal(mail.subject, 'Suppression de ton compte EmploiGo');
    const longDate = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'long', timeZone: 'Europe/Paris' }).format(erasure);
    assert.match(mail.text, new RegExp(`supprimés définitivement le ${longDate}`));
    assert.doesNotMatch(mail.text, new RegExp(PASSWORD.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  });

  it('refuse la demande sans le bon mot de passe et laisse le compte intact', async () => {
    const youth = await createYouth('oscar');
    const res = await requestDeletion(youth, 'Faux1!faux').expect(401);
    assert.equal(res.body.code, 'INVALID_CREDENTIALS');
    await requestDeletion(youth, '').expect(400);
    const state = await deletionState('oscar');
    assert.equal(state.deletion_requested_at, null);
    assert.equal(state.erasure_scheduled_at, null);
    await api().get('/api/me').set(bearer(youth)).expect(200);
  });

  it('annule la demande quand le jeune se reconnecte avant la date', async () => {
    const youth = await createYouth('paz');
    await api().put('/api/logbook/99900000100011/favorite').set(bearer(youth)).expect(200);
    await requestDeletion(youth).expect(202);

    const session = await login('paz').expect(200);
    await api().get('/api/me').set(bearer(session.body)).expect(200);

    const state = await deletionState('paz');
    assert.equal(state.deletion_requested_at, null);
    assert.equal(state.erasure_scheduled_at, null);
    assert.equal(lastMail('paz@example.org').subject, 'Suppression de ton compte EmploiGo annulée');

    // La purge ne touche pas un compte dont la demande est annulée.
    await purgeExpired();
    const { rows } = await query(
      `SELECT count(*)::int AS n FROM logbook_entries l JOIN accounts a ON a.id = l.account_id WHERE a.username = 'paz'`,
    );
    assert.equal(rows[0].n, 1, 'le carnet est conservé');
  });

  it('efface le compte et ses données à la date prévue, et pas avant', async () => {
    const youth = await createYouth('quinn');
    await api().put('/api/logbook/99900000100011/favorite').set(bearer(youth)).expect(200);
    await requestDeletion(youth).expect(202);

    // Avant la date : la purge laisse le compte.
    assert.equal((await purgeExpired()).erasedAccounts, 0);
    assert.ok(await deletionState('quinn'));

    // On simule les 10 jours écoulés.
    await query(
      "UPDATE accounts SET deletion_requested_at = now() - interval '10 days', erasure_scheduled_at = now() - interval '1 second' WHERE username = 'quinn'",
    );
    // Après la date, se reconnecter n'annule plus rien : le compte est perdu.
    const refused = await login('quinn').expect(401);
    assert.equal(refused.body.code, 'INVALID_CREDENTIALS');

    assert.equal((await purgeExpired()).erasedAccounts, 1);
    const { rows } = await query(
      `SELECT (SELECT count(*)::int FROM accounts WHERE username = 'quinn') AS accounts,
              (SELECT count(*)::int FROM logbook_entries l
                 LEFT JOIN accounts a ON a.id = l.account_id WHERE a.id IS NULL) AS orphans`,
    );
    assert.deepEqual(rows[0], { accounts: 0, orphans: 0 });
  });

  it("ne laisse aucun état partiel si l'enregistrement de la demande échoue", async () => {
    const youth = await createYouth('rio');
    const before = await deletionState('rio');
    // Panne simulée : la révocation des sessions échoue, après la mise à jour du compte.
    await query(`
      CREATE FUNCTION fail_revocation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'panne simulée'; END $$;
      CREATE TRIGGER fail_revocation BEFORE UPDATE ON refresh_tokens
        FOR EACH ROW EXECUTE FUNCTION fail_revocation();`);
    try {
      await requestDeletion(youth).expect(500);
    } finally {
      await query('DROP TRIGGER fail_revocation ON refresh_tokens; DROP FUNCTION fail_revocation();');
    }

    const after = await deletionState('rio');
    assert.equal(after.deletion_requested_at, null);
    assert.equal(after.erasure_scheduled_at, null);
    assert.equal(after.credential_version, before.credential_version);
    await api().get('/api/me').set(bearer(youth)).expect(200);
  });
});
