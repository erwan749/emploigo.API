import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { headcountLabel } from '../src/modules/map/headcount.js';

describe("tranches d'effectif", () => {
  it('traduit les codes INSEE en texte', () => {
    assert.equal(headcountLabel('01'), '1 ou 2 salariés');
    assert.equal(headcountLabel('12'), '20 à 49 salariés');
    assert.equal(headcountLabel('53'), '10 000 salariés et plus');
  });

  it('renvoie null pour une tranche sans salarié, inconnue ou absente', () => {
    for (const code of ['00', 'NN', '99', '', null, undefined]) assert.equal(headcountLabel(code), null);
  });
});
