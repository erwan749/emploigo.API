// Règles métier de l'authentification : inscription avec validation de l'email, connexion,
// rafraîchissement des jetons, déconnexion, mot de passe oublié.
import { randomUUID } from "node:crypto";
import { config } from "../../config.js";
import { transaction } from "../../db.js";
import { ApiError, badRequest } from "../../errors.js";
import { logger } from "../../logger.js";
import { sendMail, sendMailQuietly, templates } from "../../mail/mailer.js";
import * as repo from "./auth.repository.js";
import { hashPassword, needsRehash, verifyPassword } from "./passwords.js";
import {
  normalizeCode,
  normalizeEmail,
  normalizeUsername,
  passwordMissing,
} from "./rules.js";
import {
  codeHash,
  randomCode,
  randomToken,
  sameHash,
  sha256,
  signAccessToken,
} from "./tokens.js";

const MAX_ATTEMPTS_PER_CODE = 5;
const MAX_TOTAL_FAILURES = 15;

// --- Vérifications communes ------------------------------------------------------------------

function checkNewPassword(password, confirmation) {
  if (password !== confirmation)
    throw badRequest("La confirmation ne correspond pas au mot de passe");
  const missing = passwordMissing(password);
  if (missing.length > 0) {
    throw new ApiError(
      400,
      "WEAK_PASSWORD",
      "Mot de passe trop faible : 12 à 128 caractères, avec majuscule, minuscule, chiffre et caractère spécial",
      {
        details: { missing },
      },
    );
  }
}

function checkUsername(value) {
  const username = normalizeUsername(value);
  if (!username) {
    throw new ApiError(
      422,
      "INVALID_USERNAME",
      "Pseudo : 2 à 32 lettres sans accent, chiffres, _ ou ., sans deux points de suite",
    );
  }
  return username;
}

function checkEmail(value) {
  const email = normalizeEmail(value);
  if (!email) throw badRequest("Adresse email invalide");
  return email;
}

const usernameUnavailable = () =>
  new ApiError(409, "USERNAME_UNAVAILABLE", "Ce pseudo est déjà pris");

/** Le compte tel que le client le voit : jamais l'identifiant interne ni le hachage. */
export function publicAccount(account) {
  return {
    accountId: account.public_id,
    email: account.email,
    username: account.username,
    avatar: account.avatar,
    role: account.role,
    createdAt: account.created_at,
  };
}

/** Ouvre une session : un JWT d'accès et un jeton de rafraîchissement d'une nouvelle famille. */
async function openSession(client, account, familyId = randomUUID()) {
  const refreshToken = randomToken();
  await repo.insertRefreshToken(client, {
    accountId: account.id,
    familyId,
    tokenHash: sha256(refreshToken),
    credentialVersion: account.credential_version,
    ttlDays: config.refreshTtlDays,
  });
  return {
    tokenType: "Bearer",
    accessToken: signAccessToken(account),
    expiresIn: config.jwt.accessTtlSeconds,
    refreshToken,
    account: publicAccount(account),
  };
}

// --- Inscription ------------------------------------------------------------------------------

/**
 * Demande d'inscription. La réponse est la même que l'email ait déjà un compte ou non : on ne
 * révèle pas quelles adresses sont inscrites. Le titulaire d'un compte existant reçoit un email
 * qui l'en informe, et l'inscription créée ne peut jamais aboutir (son code n'est envoyé à personne).
 */
export async function signup({
  email: rawEmail,
  username: rawUsername,
  avatar,
  password,
  confirmation,
}) {
  const email = checkEmail(rawEmail);
  const username = checkUsername(rawUsername);
  checkNewPassword(password, confirmation);
  if (await repo.usernameTaken(username)) throw usernameUnavailable();

  const existing = await repo.findAccountByEmail(email);
  const id = randomUUID();
  const code = randomCode();
  const passwordHash = await hashPassword(password);
  const registration = await transaction((client) =>
    repo.insertRegistration(client, {
      id,
      email,
      username,
      avatar,
      passwordHash,
      // Compte existant : l'empreinte d'un code que personne ne connaît.
      codeHash: codeHash(id, existing ? randomToken() : code),
    }),
  );
  await deliver(
    id,
    email,
    existing
      ? templates.accountAlreadyExists()
      : templates.registrationCode(code),
  );
  return {
    registrationId: registration.id,
    codeExpiresAt: registration.code_expires_at,
  };
}

/** L'email part avant de répondre : s'il ne part pas, l'inscription est retirée et l'erreur est 503. */
async function deliver(registrationId, email, template) {
  try {
    await sendMail({ to: email, ...template });
  } catch (error) {
    logger.error({ err: error }, "Email d'inscription non envoyé");
    await transaction((client) =>
      repo.deleteRegistration(client, registrationId),
    );
    throw new ApiError(
      503,
      "UNAVAILABLE",
      "L'email n'a pas pu être envoyé, réessaie plus tard",
    );
  }
}

const noPendingRegistration = () =>
  new ApiError(
    410,
    "NO_PENDING_REGISTRATION",
    "Aucune inscription en cours : recommence ton inscription",
  );

export async function resendCode({ registrationId }) {
  const code = randomCode();
  const result = await transaction(async (client) => {
    const registration = await repo.lockRegistration(client, registrationId);
    if (!registration || registration.expired) throw noPendingRegistration();
    if (registration.resend_wait > 0) {
      throw new ApiError(
        429,
        "MAIL_RECENTLY_SENT",
        "Un code vient d’être envoyé, patiente un peu",
        {
          retryAfter: registration.resend_wait,
        },
      );
    }
    const existing = await repo.findAccountByEmail(registration.email, client);
    const updated = await repo.replaceCode(
      client,
      registration.id,
      codeHash(registration.id, existing ? randomToken() : code),
    );
    return {
      email: registration.email,
      existing,
      codeExpiresAt: updated.code_expires_at,
    };
  });
  await sendMail({
    to: result.email,
    ...(result.existing
      ? templates.accountAlreadyExists()
      : templates.registrationCode(code)),
  }).catch((error) => {
    logger.error({ err: error }, "Code non renvoyé");
    throw new ApiError(
      503,
      "UNAVAILABLE",
      "L'email n'a pas pu être envoyé, réessaie plus tard",
    );
  });
  return { registrationId, codeExpiresAt: result.codeExpiresAt };
}

/**
 * Validation de l'email par le code : crée le compte et ouvre la session. Un pseudo pris entre-temps
 * donne 409 ; le client peut alors renvoyer le même code avec un autre pseudo.
 */
export async function confirmSignup({
  registrationId,
  code: rawCode,
  username: newUsername,
}) {
  const outcome = await transaction(async (client) => {
    const registration = await repo.lockRegistration(client, registrationId);
    if (!registration || registration.expired)
      return { error: noPendingRegistration() };
    if (registration.failed_attempts >= MAX_ATTEMPTS_PER_CODE) {
      return {
        error: new ApiError(
          410,
          "CODE_ATTEMPTS_EXCEEDED",
          "Trop d’essais : demande un nouveau code",
        ),
      };
    }
    if (registration.code_expired) {
      return {
        error: new ApiError(
          410,
          "CODE_EXPIRED",
          "Code expiré : demande un nouveau code",
        ),
      };
    }
    const code = normalizeCode(rawCode);
    if (
      !code ||
      !sameHash(codeHash(registration.id, code), registration.code_hash)
    ) {
      // L'échec est enregistré (commit) AVANT de répondre : sinon les essais seraient illimités.
      const failures = await repo.recordCodeFailure(client, registration.id);
      if (failures.total_failures >= MAX_TOTAL_FAILURES)
        await repo.deleteRegistration(client, registration.id);
      return {
        error: new ApiError(400, "INVALID_CODE", "Code incorrect", {
          details: {
            remainingAttempts: Math.max(
              0,
              MAX_ATTEMPTS_PER_CODE - failures.failed_attempts,
            ),
          },
        }),
      };
    }
    if (await repo.findAccountByEmail(registration.email, client)) {
      await repo.deleteRegistration(client, registration.id);
      return {
        error: new ApiError(
          409,
          "ACCOUNT_ALREADY_EXISTS",
          "Un compte existe déjà pour cette adresse",
        ),
      };
    }
    const username =
      newUsername === undefined
        ? registration.username
        : checkUsername(newUsername);
    if (await repo.usernameTaken(username, client))
      return { error: usernameUnavailable() };

    const account = await repo.insertAccount(client, {
      email: registration.email,
      username,
      avatar: registration.avatar,
      passwordHash: registration.password_hash,
    });
    await repo.deleteRegistration(client, registration.id);
    return { session: await openSession(client, account) };
  });
  if (outcome.error) throw outcome.error;
  return outcome.session;
}

// --- Connexion, jetons, déconnexion --------------------------------------------------------------

const invalidCredentials = () =>
  new ApiError(
    401,
    "INVALID_CREDENTIALS",
    "Identifiant ou mot de passe incorrect",
  );

/** Connexion par email ou pseudo. Le message ne dit jamais lequel des deux est faux. */
export async function login({ identifier, password }) {
  let account = null;
  if (identifier.includes("@")) {
    const email = normalizeEmail(identifier);
    if (email) account = await repo.findAccountByEmail(email);
  } else {
    const username = normalizeUsername(identifier);
    if (username) account = await repo.findAccountByUsername(username);
  }
  const valid = await verifyPassword(account?.password_hash, password);
  if (!account || !valid) throw invalidCredentials();
  // Date d'effacement passée : le compte est déjà perdu, la purge le retirera à son prochain passage.
  if (account.erasure_scheduled_at && account.erasure_scheduled_at <= new Date()) {
    throw invalidCredentials();
  }

  await repo.touchLogin(
    account.id,
    needsRehash(account.password_hash) ? await hashPassword(password) : null,
  );
  // Se reconnecter pendant les 10 jours annule la demande de suppression.
  if (account.erasure_scheduled_at && (await repo.cancelAccountDeletion(account.id))) {
    await sendMailQuietly(account.email, templates.accountDeletionCancelled());
  }
  return transaction((client) => openSession(client, account));
}

const refreshRefused = () =>
  new ApiError(
    401,
    "INVALID_REFRESH_TOKEN",
    "Session expirée : reconnecte-toi",
  );

/**
 * Échange un jeton de rafraîchissement contre une nouvelle paire (rotation). Un jeton déjà
 * échangé qui revient signale un vol : toute sa famille est révoquée.
 */
export async function refresh({ refreshToken }) {
  const outcome = await transaction(async (client) => {
    const token = await repo.lockRefreshToken(client, sha256(refreshToken));
    if (!token || token.revoked_at) return { error: refreshRefused() };
    if (token.replaced_at) {
      await repo.revokeFamily(client, token.family_id);
      logger.warn(
        { family: token.family_id },
        "Jeton de rafraîchissement réutilisé : famille révoquée",
      );
      return { error: refreshRefused() };
    }
    const account = await repo.findAccountById(token.account_id, client);
    if (
      token.expired ||
      !account ||
      account.credential_version !== token.credential_version
    ) {
      return { error: refreshRefused() };
    }
    await repo.markReplaced(client, token.id);
    return { session: await openSession(client, account, token.family_id) };
  });
  if (outcome.error) throw outcome.error;
  return outcome.session;
}

/** Déconnexion de l'appareil : la famille du jeton est révoquée. Toujours un succès. */
export async function logout({ refreshToken }) {
  await transaction(async (client) => {
    const token = await repo.lockRefreshToken(client, sha256(refreshToken));
    if (token) await repo.revokeFamily(client, token.family_id);
  });
}

// --- Mot de passe oublié ------------------------------------------------------------------------

/** Même réponse que l'adresse ait un compte ou non. */
export async function requestPasswordReset({ email: rawEmail }) {
  const email = checkEmail(rawEmail);
  const account = await repo.findAccountByEmail(email);
  if (!account || (await repo.recentResetExists(account.id))) return;
  const token = randomToken();
  await transaction((client) =>
    repo.replaceReset(client, account.id, sha256(token)),
  );
  const separator = config.resetPasswordUrl.includes("?") ? "&" : "?";
  await sendMailQuietly(
    account.email,
    templates.passwordReset(
      `${config.resetPasswordUrl}${separator}token=${token}`,
    ),
  );
}

export async function resetPassword({ token, password, confirmation }) {
  checkNewPassword(password, confirmation);
  const passwordHash = await hashPassword(password);
  const account = await transaction(async (client) => {
    const reset = await repo.lockReset(client, sha256(token));
    if (!reset) throw new ApiError(400, "INVALID_LINK", "Lien invalide");
    if (reset.used_at)
      throw new ApiError(410, "USED_LINK", "Lien déjà utilisé");
    if (reset.expired)
      throw new ApiError(
        410,
        "EXPIRED_LINK",
        "Lien expiré : refais une demande",
      );
    await repo.markResetUsed(client, reset.id);
    return repo.changePassword(client, reset.account_id, passwordHash);
  });
  await sendMailQuietly(account.email, templates.passwordChanged());
  return { changed: true };
}

const MAX_PASSWORD_FAILURES = 3;
const PASSWORD_LOCK_MINUTES = 15;

/** 429 : trop d'échecs sur le mot de passe actuel, la modification est bloquée jusqu'à lock.until. */
const passwordLocked = (lock) =>
  new ApiError(
    429,
    "PASSWORD_LOCKED",
    `Trop d’essais : réessaie dans ${Math.ceil(lock.seconds / 60)} min`,
    {
      retryAfter: lock.seconds,
      details: { lockedUntil: lock.until },
    },
  );
/** Changement du mot de passe connecté : les autres appareils sont déconnectés, celui-ci reçoit une nouvelle session. */
export async function changeOwnPassword(
  accountId,
  { currentPassword, password, confirmation },
) {
  const lock = await repo.passwordLock(accountId);
  if (lock) throw passwordLocked(lock);
  const account = await repo.findAccountById(accountId);
  if (!(await verifyPassword(account?.password_hash, currentPassword))) {
    const failure = await repo.recordPasswordFailure(
      accountId,
      MAX_PASSWORD_FAILURES,
      PASSWORD_LOCK_MINUTES,
    );
    if (failure.until) throw passwordLocked(failure);
    throw new ApiError(
      401,
      "INVALID_CREDENTIALS",
      "Mot de passe actuel incorrect",
      {
        details: {
          remainingAttempts: MAX_PASSWORD_FAILURES - failure.attempts,
        },
      },
    );
  }
  checkNewPassword(password, confirmation);
  if (password === currentPassword) {
    throw new ApiError(
      400,
      "SAME_PASSWORD",
      "Le nouveau mot de passe doit être différent de l’ancien",
    );
  }
  const passwordHash = await hashPassword(password);
  const session = await transaction(async (client) => {
    const updated = await repo.changePassword(client, accountId, passwordHash);
    return openSession(client, updated);
  });
  await sendMailQuietly(account.email, templates.passwordChanged());
  return session;
}

// --- Suppression du compte ------------------------------------------------------------------------

/** Délai avant l'effacement définitif : le jeune peut changer d'avis en se reconnectant. */
export const ERASURE_DELAY_DAYS = 10;

/**
 * Demande de suppression (RGPD, article 17) : le mot de passe est redemandé, puis la demande est
 * enregistrée et toutes les sessions sont fermées dans une seule transaction (aucun état partiel).
 * Le compte et ses données sont effacés par la purge à la date renvoyée.
 */
export async function requestAccountDeletion(account, { password }) {
  if (!(await verifyPassword(account.password_hash, password))) {
    throw new ApiError(401, "INVALID_CREDENTIALS", "Mot de passe incorrect");
  }
  const erasureScheduledAt = await transaction((client) =>
    repo.requestAccountDeletion(client, account.id, ERASURE_DELAY_DAYS),
  );
  await sendMailQuietly(
    account.email,
    templates.accountDeletionRequested(erasureScheduledAt),
  );
  return { erasureScheduledAt };
}

export { verifyPassword };
