// Tests sans base ni réseau de l'import SIRENE (transformation et géocodage).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { geocodeBatch, parseCsv, readResult } from '../src/import/sirene/geocoding.js';
import { sireneWhere } from '../src/import/sirene/sirene-source.js';
import { companyType, headcountRange, streetAddress, toEstablishment } from '../src/import/sirene/sirene-mapping.js';

const sectors = new Map([
  ['NAF_REV2|47.59A', 'RETAIL'],
  ['NAF_REV2|78.20Z', 'BUSINESS_SERVICES'],
  ['NAF_REV2|97.00Z', null],
]);

const record = (overrides = {}) => ({
  siret: '32305708300806',
  geolocetablissement: { lon: 5.098015, lat: 47.310967 },
  numerovoieetablissement: 14,
  indicerepetitionetablissement: null,
  typevoieetablissement: 'Rue',
  libellevoieetablissement: 'DES ECHOPPES',
  complementadresseetablissement: null,
  codepostaletablissement: '21800',
  libellecommuneetablissement: 'QUETIGNY',
  codecommuneetablissement: '21515',
  enseigne1etablissement: "SOCOO'C",
  denominationusuelleetablissement: null,
  denominationunitelegale: 'FOURNIER RETAIL',
  trancheeffectifsetablissement: '6 à 9 salariés',
  activiteprincipaleetablissement: '47.59A',
  nomenclatureactiviteprincipaleetablissement: 'NAFRev2',
  categorieentreprise: 'ETI',
  datecreationunitelegale: '1981-09-02',
  economiesocialesolidaireunitelegale: 'N',
  ...overrides,
});

describe('import SIRENE : transformation', () => {
  it('garde nom, adresse, secteur et coordonnées de l’INSEE', () => {
    const e = toEstablishment(record(), { sectors });
    assert.equal(e.rejected, false);
    assert.equal(e.name, "SOCOO'C");
    assert.equal(e.companyName, 'FOURNIER RETAIL');
    assert.equal(e.address, '14 RUE DES ECHOPPES');
    assert.equal(e.sector, 'RETAIL');
    assert.equal(e.headcountRange, '03');
    assert.deepEqual([e.longitude, e.latitude], [5.098015, 47.310967]);
    assert.equal(e.exclusionReason, null);
  });

  it('écarte un entrepreneur individuel sans enseigne (son nom est celui d’une personne)', () => {
    const e = toEstablishment(record({ enseigne1etablissement: '[ND]', denominationunitelegale: null }), { sectors });
    assert.deepEqual([e.rejected, e.reason], [true, 'NO_SIGN']);
  });

  it('écarte une activité inconnue et cache une activité sans secteur', () => {
    assert.equal(toEstablishment(record({ activiteprincipaleetablissement: '01.11Z' }), { sectors }).reason, 'INCOMPLETE');
    assert.equal(toEstablishment(record({ activiteprincipaleetablissement: '97.00Z' }), { sectors }).exclusionReason, 'EXCLUDED_ACTIVITY');
  });

  it('cache les syndicats de copropriété et les SCI', () => {
    assert.equal(toEstablishment(record({ categoriejuridiqueunitelegale: '9110' }), { sectors }).exclusionReason, 'EXCLUDED_ACTIVITY');
    assert.equal(toEstablishment(record({ categoriejuridiqueunitelegale: '5710' }), { sectors }).exclusionReason, null);
  });

  it('laisse sans coordonnées un établissement non géolocalisé (il sera géocodé)', () => {
    const e = toEstablishment(record({ geolocetablissement: null }), { sectors });
    assert.equal(e.longitude, null);
  });

  it('utilise le complément quand il n’y a pas de voie', () => {
    assert.equal(streetAddress({ complementadresseetablissement: 'Centre commercial' }), 'CENTRE COMMERCIAL');
    assert.equal(streetAddress({}), null);
  });

  it('lit les tranches d’effectif et le type d’employeur', () => {
    assert.equal(headcountRange('1 000 à 1 999 salariés'), '42');
    assert.equal(headcountRange('10 000 salariés et plus'), '53');
    assert.equal(headcountRange('Etablissement non employeur'), null);
    assert.equal(companyType('78.20Z'), 'TEMP_AGENCY');
    assert.equal(companyType('62.01Z'), 'IT_SERVICES');
    assert.equal(companyType('47.59A', true), 'TRAINING');
  });

  it('ne télécharge que les établissements actifs, employeurs et diffusibles', () => {
    const where = sireneWhere(['21231']);
    assert.match(where, /"21231"/);
    assert.match(where, /statutdiffusionetablissement="O"/);
    assert.match(where, /caractereemployeuretablissement="Oui"/);
  });
});

describe('import SIRENE : géocodage', () => {
  const line = (overrides) => ({
    id: '1', citycode: '21231', longitude: '5.03', latitude: '47.32', result_score: '0.95',
    result_status: 'ok', result_citycode: '21231', result_label: '8 Rue de la Liberté 21000 Dijon', ...overrides,
  });

  it('lit un CSV avec guillemets et virgules', () => {
    const rows = parseCsv('id,adresse\n1,"8, rue ""A"""\r\n2,b\n');
    assert.deepEqual(rows, [{ id: '1', adresse: '8, rue "A"' }, { id: '2', adresse: 'b' }]);
  });

  it('garde un résultat sûr, rejette score faible, introuvable ou autre commune', () => {
    assert.equal(readResult(line(), 0.7).ok, true);
    assert.equal(readResult(line({ result_score: '0.5' }), 0.7).reason, 'LOW_SCORE');
    assert.equal(readResult(line({ result_status: 'not-found', longitude: '', latitude: '', result_score: '' }), 0.7).reason, 'NOT_FOUND');
    assert.equal(readResult(line({ result_citycode: '21166' }), 0.7).reason, 'OUT_OF_COMMUNE');
  });

  it('envoie toutes les adresses en un seul fichier CSV', async () => {
    let calls = 0;
    const fetchImpl = async (url, { body }) => {
      calls += 1;
      assert.match(String(url), /geocodage\/search\/csv$/);
      assert.ok(body instanceof FormData);
      return new Response('id,adresse,citycode,longitude,latitude,result_score,result_status,result_citycode\n'
        + 'A,x,21231,5.03,47.32,0.9,ok,21231\nB,y,21231,,,,not-found,\n');
    };
    const results = await geocodeBatch([{ id: 'A', query: 'x', citycode: '21231' }, { id: 'B', query: 'y', citycode: '21231' }], { fetchImpl });
    assert.equal(calls, 1);
    assert.equal(results.get('A').ok, true);
    assert.equal(results.get('B').ok, false);
  });
});
