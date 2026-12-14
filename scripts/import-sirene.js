// Importe les établissements SIRENE de Dijon Métropole et géocode ceux qui n'ont pas de position.
//
//   npm run import:sirene                      télécharge la source puis importe
//   npm run import:sirene -- --dry-run         tout sauf l'écriture en base
//   npm run import:sirene -- --file=dump.json  importe un export déjà téléchargé
//   npm run import:sirene -- --save=dump.json  garde une copie de l'export téléchargé
//   npm run import:sirene -- --min-score=0.8   seuil du géocodage (0,7 par défaut, ou SIRENE_MIN_SCORE)
//   npm run import:sirene -- --force           note les disparus même si la source paraît incomplète
//
// Relançable à volonté : les établissements sont écrits par SIRET, sans doublon.
import { writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { DEFAULT_MIN_SCORE } from '../src/import/sirene/geocoding.js';
import { importSirene } from '../src/import/sirene/import-sirene.js';
import { fetchSirene, readSireneFile } from '../src/import/sirene/sirene-source.js';

const { values } = parseArgs({
  options: {
    'dry-run': { type: 'boolean', default: false },
    force: { type: 'boolean', default: false },
    file: { type: 'string' },
    save: { type: 'string' },
    'min-score': { type: 'string' },
  },
});

const url = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL (ou MIGRATION_DATABASE_URL) est requis');
  process.exit(1);
}
const minScore = Number(values['min-score'] ?? process.env.SIRENE_MIN_SCORE ?? DEFAULT_MIN_SCORE);
if (!(minScore >= 0 && minScore <= 1)) {
  console.error('--min-score : un nombre entre 0 et 1');
  process.exit(1);
}

try {
  let records;
  if (values.file) {
    records = await readSireneFile(values.file);
    console.log(`Source : ${values.file}`);
  } else {
    console.log('Téléchargement des établissements SIRENE de Dijon Métropole…');
    records = await fetchSirene();
    if (values.save) await writeFile(values.save, JSON.stringify(records), 'utf8');
  }
  await importSirene(url, records, { minScore, dryRun: values['dry-run'], force: values.force });
} catch (error) {
  console.error(`Import interrompu : ${error.message}`);
  process.exit(1);
}
