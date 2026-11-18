// Mise en forme des noms et adresses des registres de l'État, écrits en capitales :
// « BOULANGERIE DE LA GARE » devient « Boulangerie de la Gare ». Port de DisplayName.java.

const WORD = /\p{L}+/gu;
const LONG_NUMBER = /\d{4,}/;
const VOWEL = /[aeiouyàâäéèêëîïôöùûüÿœæ]/;
const SMALL_WORDS = new Set([
  'a', 'à', 'au', 'aux', 'chez', 'd', 'de', 'des', 'du', 'en', 'et', 'l', 'la', 'le', 'les', 'lès',
  'par', 'pour', 'sous', 'sur', 'un', 'une',
]);
// Sigles courants qui contiennent une voyelle ; un mot sans voyelle reste de toute façon en capitales.
const ACRONYMS = new Set([
  'ADAPEI', 'ADMR', 'AFPA', 'APAJH', 'CAF', 'CCAS', 'CFA', 'CHU', 'CIAS', 'CNRS', 'CPAM', 'CROUS',
  'EARL', 'EDF', 'EHPAD', 'ESAT', 'ESN', 'EURL', 'GAEC', 'GIE', 'IME', 'INRAE', 'INSERM', 'ITEP',
  'IUT', 'MJC', 'MSA', 'OGEC', 'ONF', 'PEP', 'SAMU', 'SARL', 'SAS', 'SASU', 'SCI', 'SCOP', 'SDIS',
  'SELARL', 'SELAS', 'SESSAD', 'UDAF', 'UFR', 'URSSAF', 'VYV',
]);

/** Un texte en capitales mis en casse française ; un texte qui a déjà des minuscules est gardé tel quel. */
export function displayName(text) {
  if (text == null) return text;
  if (/\p{Ll}/u.test(text)) return text;
  let shown = '';
  let end = 0;
  for (const match of text.matchAll(WORD)) {
    const before = text.slice(end, match.index);
    shown += before;
    const original = match[0];
    const word = original.toLocaleLowerCase('fr');
    const first = end === 0 && before.trim() === '';
    const elided = before.endsWith("'") || before.endsWith('’');
    if (ACRONYMS.has(original) || (!VOWEL.test(word) && word.length > 1)) shown += original;
    else if (!first && !elided && SMALL_WORDS.has(word)) shown += word;
    else shown += word.charAt(0).toLocaleUpperCase('fr') + word.slice(1);
    end = match.index + original.length;
  }
  return shown + text.slice(end);
}

/** Le nom d'un établissement : son enseigne, ou la raison sociale quand l'enseigne est un code (« REF 161529 »). */
export function establishmentName(name, companyName) {
  const letters = [...name].filter((character) => /\p{L}/u.test(character)).length;
  const isCode = LONG_NUMBER.test(name) && letters < 4;
  return displayName(isCode ? companyName : name);
}
