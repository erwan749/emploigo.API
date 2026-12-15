// Règles de saisie du compte. Elles reprennent celles du projet existant, vérifiées par les mêmes
// cas partagés (contracts/password-rule-cases.json et contracts/username-rule-cases.json).

// Les 8 avatars de l'écran Figma 09 « Choisis ton avatar » (Neo, Max, Sam, Ace, Tao, Lily, Zen, Mika).
export const AVATARS = Object.freeze(['AVATAR_1', 'AVATAR_2', 'AVATAR_3', 'AVATAR_4', 'AVATAR_5', 'AVATAR_6', 'AVATAR_7', 'AVATAR_8']);

const PASSWORD_MIN = 12;
const PASSWORD_MAX = 128;

/**
 * Les critères manquants d'un mot de passe, parmi length, uppercase, lowercase, digit, special.
 * La longueur est comptée en unités UTF-16 (comme String.length). Un caractère spécial est tout
 * caractère qui n'est ni une lettre, ni un chiffre, ni une marque combinante (un accent tapé à part).
 */
export function passwordMissing(password) {
  if (typeof password !== 'string') return ['length', 'uppercase', 'lowercase', 'digit', 'special'];
  let uppercase = false;
  let lowercase = false;
  let digit = false;
  let special = false;
  for (const character of password) {
    if (/\p{Lu}/u.test(character)) uppercase = true;
    else if (/\p{Ll}/u.test(character)) lowercase = true;
    else if (/\p{Nd}/u.test(character)) digit = true;
    else if (/[\p{Lt}\p{Lm}\p{Lo}\p{M}]/u.test(character)) continue;
    else special = true;
  }
  const missing = [];
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) missing.push('length');
  if (!uppercase) missing.push('uppercase');
  if (!lowercase) missing.push('lowercase');
  if (!digit) missing.push('digit');
  if (!special) missing.push('special');
  return missing;
}

// Vérifié AVANT la mise en minuscules : le signe kelvin (K) deviendrait un k ASCII.
const USERNAME = /^(?!.*\.\.)[A-Za-z0-9_.-]{2,32}$/;

/** Le pseudo tel qu'enregistré (2 à 32 lettres sans accent, chiffres, -, _ ou .), ou null s'il est refusé. */
export function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return USERNAME.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** L'email en minuscules, ou null s'il n'a pas la forme d'une adresse. */
export function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 320 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

/** Le code à 6 chiffres sans les espaces et tirets d'un copier-coller, ou null. */
export function normalizeCode(value) {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/[\s-]/g, '');
  return /^[0-9]{6}$/.test(digits) ? digits : null;
}
