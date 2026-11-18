// Les règles de saisie, vérifiées par les cas partagés du projet existant (contracts/).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { establishmentName, displayName } from '../src/modules/map/display-name.js';
import { normalizeCode, normalizeEmail, normalizeUsername, passwordMissing } from '../src/modules/auth/rules.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

describe('règle du mot de passe', () => {
  for (const testCase of fixture('password-rule-cases.json').cases) {
    it(testCase.name, () => {
      const missing = passwordMissing(testCase.password);
      assert.equal(missing.length === 0, testCase.accepted);
      if (testCase.missing) assert.deepEqual(missing, testCase.missing);
    });
  }
});

describe('règle du pseudo', () => {
  for (const testCase of fixture('username-rule-cases.json').cases) {
    it(testCase.name, () => {
      const stored = normalizeUsername(testCase.input);
      assert.equal(stored !== null, testCase.accepted);
      if (testCase.accepted) assert.equal(stored, testCase.stored);
    });
  }
});

describe('email et code', () => {
  it("met l'email en minuscules et refuse ce qui n'est pas une adresse", () => {
    assert.equal(normalizeEmail('  Lea@Example.ORG '), 'lea@example.org');
    assert.equal(normalizeEmail('lea@example'), null);
    assert.equal(normalizeEmail('lea example@x.fr'), null);
  });
  it('accepte un code copié avec espaces ou tirets', () => {
    assert.equal(normalizeCode('123 456'), '123456');
    assert.equal(normalizeCode('123-456'), '123456');
    assert.equal(normalizeCode('12345'), null);
    assert.equal(normalizeCode('12345a'), null);
  });
});

describe('mise en forme des noms', () => {
  it('passe les capitales en casse française', () => {
    assert.equal(displayName('BOULANGERIE DE LA GARE'), 'Boulangerie de la Gare');
    assert.equal(displayName("L'ATELIER DU COIN"), "L'Atelier du Coin");
  });
  it('garde les sigles et les mots sans voyelle', () => {
    assert.equal(displayName('CHU DIJON BOURGOGNE'), 'CHU Dijon Bourgogne');
    assert.equal(displayName('SNCF GARE'), 'SNCF Gare');
  });
  it('garde tel quel un texte qui a des minuscules', () => {
    assert.equal(displayName('Le Petit Café'), 'Le Petit Café');
  });
  it("prend la raison sociale quand l'enseigne est un code", () => {
    assert.equal(establishmentName('REF 161529', 'MAISON MARTIN'), 'Maison Martin');
  });
});
