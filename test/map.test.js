import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { query } from '../src/db.js';
import { api, bearer, closeDatabase, createYouth, resetDatabase } from './helpers.js';

let youth;
const DARCY = '5.0340,47.3228,1';
const DARCY_ZONE = '5.0250,47.3200,5.0450,47.3280';

before(async () => {
  await resetDatabase();
  youth = await createYouth('explo');
});
after(closeDatabase);

const get = (url, headers = {}) => api().get(url).set(bearer(youth)).set(headers);

describe('accès à la carte', () => {
  it('exige une connexion', async () => {
    await api().get('/api/establishments').expect(401);
    await api().get('/api/establishments/points').expect(401);
  });

  it('est réservée aux jeunes', async () => {
    const admin = await createYouth('conseillere');
    await query("UPDATE accounts SET role = 'ADMIN' WHERE username = 'conseillere'");
    // Le rôle est dans le JWT : une nouvelle connexion le reflète.
    const login = await api().post('/api/auth/login').send({ identifier: 'conseillere', password: 'Ab1!xyzw2026' }).expect(200);
    assert.ok(admin);
    const res = await api().get('/api/establishments').set(bearer(login.body)).expect(403);
    assert.equal(res.body.code, 'FORBIDDEN');
  });
});

describe('recherche', () => {
  it("liste les établissements publiés seulement, triés par nom", async () => {
    const res = await get('/api/establishments?pageSize=50').expect(200);
    assert.equal(res.body.total, 10, "l'établissement masqué n'apparaît pas");
    const names = res.body.items.map((item) => item.name);
    assert.ok(!names.includes('Entreprise Masquee'));
    assert.equal(res.body.items[0].distanceMeters, null);
  });

  it('trouve un texte malgré une faute de frappe et sans accent', async () => {
    const res = await get('/api/establishments?q=bolangerie').expect(200);
    assert.equal(res.body.items[0].siret, '99900000100011');
    assert.equal(res.body.items[0].name, 'Boulangerie de la Gare');
    assert.ok(res.body.items[0].jobs.includes('Boulanger / Boulangère'));
  });

  it('combine les filtres par secteur et par métier', async () => {
    const sectors = await get('/api/establishments?sector=FOOD&sector=HEALTH').expect(200);
    assert.deepEqual(sectors.body.items.map((i) => i.sector).sort(), ['FOOD', 'HEALTH']);
    const commas = await get('/api/establishments?sector=FOOD,HEALTH').expect(200);
    assert.equal(commas.body.total, 2);
    const job = await get(`/api/establishments?job=${encodeURIComponent('Boulanger / Boulangère')}`).expect(200);
    assert.deepEqual(job.body.items.map((i) => i.siret), ['99900000100011']);
    const several = await get(
      `/api/establishments?job=${encodeURIComponent('Boulanger / Boulangère')}&job=${encodeURIComponent('Métier inconnu')}`,
    ).expect(200);
    assert.deepEqual(several.body.items.map((i) => i.siret), ['99900000100011']);
    const tooMany = Array.from({ length: 21 }, (_, i) => 'job=M' + i).join('&');
    await get('/api/establishments?' + tooMany).expect(400);
    const both = await get(`/api/establishments?sector=HEALTH&job=${encodeURIComponent('Boulanger / Boulangère')}`).expect(200);
    assert.equal(both.body.total, 0);
    const types = await get('/api/establishments?companyType=TEMP_AGENCY').expect(200);
    assert.equal(types.body.items[0].name, 'Interim Bourgogne');
  });

  it('cherche autour d’un lieu donné dans l’en-tête Search-Area et trie par distance', async () => {
    const res = await get('/api/establishments?sort=DISTANCE', { 'Search-Area': DARCY }).expect(200);
    assert.ok(res.body.total > 0 && res.body.total < 10);
    const distances = res.body.items.map((i) => i.distanceMeters);
    assert.deepEqual(distances, [...distances].sort((a, b) => a - b));
    assert.ok(distances.every((d) => d <= 1000));
  });

  it('trie la zone visible par distance à son centre (liste de la carte)', async () => {
    const res = await get('/api/establishments?sort=DISTANCE&pageSize=50', { 'Search-Bounds': DARCY_ZONE }).expect(200);
    assert.ok(res.body.items.length > 1);
    const [lng, lat] = [5.035, 47.324];
    const d2 = (i) => ((i.longitude - lng) * Math.cos((lat * Math.PI) / 180)) ** 2 + (i.latitude - lat) ** 2;
    const order = res.body.items.map(d2);
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
    assert.ok(res.body.items.every((i) => i.distanceMeters === null));
  });

  it('filtre les établissements proches d’un arrêt Divia', async () => {
    const res = await get('/api/establishments?transit=true&pageSize=50').expect(200);
    assert.ok(res.body.items.every((i) => i.latitude !== null));
    assert.ok(!res.body.items.some((i) => i.siret === '99900000400014'), "l'hypermarché est loin des arrêts");
  });

  it('ne place que les établissements de la zone visible (Search-Bounds)', async () => {
    const all = await get('/api/establishments/points').expect(200);
    const zone = await get('/api/establishments/points', { 'Search-Bounds': DARCY_ZONE }).expect(200);
    assert.ok(zone.body.items.length > 0 && zone.body.items.length < all.body.items.length);
    assert.ok(zone.body.items.every((p) => p.longitude >= 5.025 && p.longitude <= 5.045 && p.latitude >= 47.32 && p.latitude <= 47.328));
  });

  it('renvoie une liste vide, sans erreur, quand la zone visible est vide', async () => {
    const res = await get('/api/establishments/points', { 'Search-Bounds': '2.00,45.00,2.10,45.10' }).expect(200);
    assert.deepEqual(res.body.items, []);
  });

  it('combine la zone visible avec les autres filtres', async () => {
    const res = await get('/api/establishments/points?sector=FOOD', { 'Search-Bounds': DARCY_ZONE }).expect(200);
    assert.ok(res.body.items.every((p) => p.sector === 'FOOD'));
  });

  it('refuse des critères invalides', async () => {
    await get('/api/establishments?sector=INCONNU').expect(400);
    await get('/api/establishments?sort=DISTANCE').expect(400);
    await get('/api/establishments?pageSize=500').expect(400);
    await get('/api/establishments', { 'Search-Area': '5.03,47.32,9' }).expect(400);
    await get('/api/establishments', { 'Search-Area': 'nimporte' }).expect(400);
    await get(`/api/establishments?q=${'a'.repeat(101)}`).expect(400);
    await get('/api/establishments/points', { 'Search-Bounds': 'nimporte' }).expect(400);
    await get('/api/establishments/points', { 'Search-Bounds': '5.05,47.33,5.02,47.32' }).expect(400); // min > max
    await get('/api/establishments/points', { 'Search-Bounds': '5.02,47.32,200,47.33' }).expect(400); // hors limites
  });

  it('place sur la carte les seuls établissements localisés', async () => {
    const res = await get('/api/establishments/points').expect(200);
    assert.equal(res.body.items.length, 9);
    assert.ok(!res.body.items.some((p) => p.siret === '99900001100011'));
  });

  it('suggère des métiers et des établissements', async () => {
    const res = await get('/api/establishments/suggestions?q=coiff').expect(200);
    assert.ok(res.body.jobs.some((group) => group.sector === 'BEAUTY_WELLNESS'));
    assert.equal(res.body.establishments[0].name, "L'Atelier Coiffure");
    const short = await get('/api/establishments/suggestions?q=c').expect(200);
    assert.deepEqual(short.body, { jobs: [], establishments: [] });
  });
});

describe('fiche entreprise', () => {
  it("donne la fiche avec l'arrêt le plus proche et l'état du carnet", async () => {
    const res = await get('/api/establishments/99900000300013').expect(200);
    assert.equal(res.body.name, 'Code et Cafe');
    assert.equal(res.body.sector, 'IT_DIGITAL');
    assert.equal(res.body.address, '20 Boulevard de la Tremouille');
    assert.equal(res.body.nearestStop.name, 'République');
    assert.equal(res.body.logbook.favorite, false);
    assert.equal(res.body.headcount, '20 à 49 salariés');
    assert.equal(res.body.rating, null);
  });

  it('renvoie null, jamais une chaîne vide, pour une information absente', async () => {
    const res = await get('/api/establishments/99900000200012').expect(200);
    assert.equal(res.body.description, null);
    assert.equal(res.body.jobsUrl, null);
    assert.equal(res.body.imageUrl, null);
  });

  it('répond 404 pour un établissement masqué ou inconnu, 400 pour un SIRET invalide', async () => {
    const hidden = await get('/api/establishments/99900001000010').expect(404);
    assert.equal(hidden.body.code, 'ESTABLISHMENT_NOT_FOUND');
    await get('/api/establishments/12345678900000').expect(404);
    await get('/api/establishments/abc').expect(400);
  });
});

describe('lieux et données ouvertes', () => {
  it('suggère communes, adresses numérotées et arrêts', async () => {
    const commune = await get('/api/places/suggestions', { 'Place-Query': 'chen' }).expect(200);
    assert.equal(commune.body.items[0].label, 'Chenôve');
    const address = await get('/api/places/suggestions', { 'Place-Query': encodeURIComponent('6 bis avenue foch') }).expect(200);
    assert.deepEqual(address.body.items.map((i) => i.label), ['6 bis Avenue Foch']);
    const stop = await get('/api/places/suggestions', { 'Place-Query': 'republique' }).expect(200);
    assert.equal(stop.body.items[0].kind, 'STOP');
    assert.equal(stop.body.items[0].detail, 'T1');
    await get('/api/places/suggestions').expect(400);
    await get('/api/places/suggestions', { 'Place-Query': '%E0%A4%A' }).expect(400);
  });

  it('donne les arrêts et les dates de publication', async () => {
    const res = await get('/api/datasets').expect(200);
    assert.equal(res.body.stops.length, 4);
    assert.equal(res.body.transitPublishedAt, '2026-09-30T00:00:00.000Z');
  });
});
