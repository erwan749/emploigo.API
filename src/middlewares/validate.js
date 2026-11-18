import { badRequest } from '../errors.js';

/**
 * Valide le corps JSON avec un schéma zod et remplace req.body par la valeur nettoyée.
 * Les champs inconnus sont ignorés (le schéma ne garde que ce qu'il déclare).
 */
export function validateBody(schema) {
  return (req, res, next) => {
    const result = schema.safeParse(req.body ?? {});
    if (!result.success) throw badRequest('Entrée invalide', describe(result.error));
    req.body = result.data;
    next();
  };
}

/** Les champs en erreur, sans jamais renvoyer la valeur reçue (elle peut être un mot de passe). */
function describe(error) {
  return error.issues.map((issue) => ({
    field: issue.path.join('.') || null,
    message: issue.message,
  }));
}
