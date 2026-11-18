import argon2 from 'argon2';

// Argon2id, recommandé par l'ANSSI et l'OWASP pour hacher les mots de passe : lent et gourmand en
// mémoire, il rend très coûteuse l'attaque d'une base volée. Les paramètres suivent le minimum
// OWASP (19 Mio, 2 itérations) ; le sel est aléatoire et inclus dans le hachage.
const OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };

export function hashPassword(password) {
  return argon2.hash(password, OPTIONS);
}

// Un hachage calculé une fois, comparé quand l'identifiant n'existe pas : la réponse prend alors
// le même temps, ce qui empêche de deviner par le chronomètre quels comptes existent.
let dummyHash;

export async function verifyPassword(hash, password) {
  if (!hash) {
    dummyHash ??= await argon2.hash('mot-de-passe-factice', OPTIONS);
    await argon2.verify(dummyHash, password).catch(() => false);
    return false;
  }
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

/** Vrai si le hachage a été fait avec d'anciens paramètres et doit être recalculé. */
export function needsRehash(hash) {
  return argon2.needsRehash(hash, OPTIONS);
}
