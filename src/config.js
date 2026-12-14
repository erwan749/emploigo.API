// Lecture et vérification de la configuration (variables d'environnement), une seule fois au
// démarrage : une API mal configurée doit refuser de démarrer plutôt que tourner de travers.

function read(name, fallback) {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
}

function required(name) {
  const value = read(name);
  if (value === undefined) throw new Error(`Variable d'environnement manquante : ${name}`);
  return value;
}

function integer(name, fallback) {
  const value = Number.parseInt(read(name, String(fallback)), 10);
  if (!Number.isFinite(value)) throw new Error(`${name} doit être un nombre entier`);
  return value;
}

const env = read('NODE_ENV', 'development');
const isProduction = env === 'production';

const jwtSecret = required('JWT_SECRET');
if (jwtSecret.length < 32) throw new Error('JWT_SECRET doit faire au moins 32 caractères');

const mailMode = read('MAIL_MODE', isProduction ? 'smtp' : 'log');
if (!['smtp', 'log', 'memory'].includes(mailMode)) throw new Error('MAIL_MODE : smtp, log ou memory');
// Le mode « log » écrit les codes dans les journaux : réservé au développement.
if (isProduction && mailMode !== 'smtp') throw new Error('En production, MAIL_MODE doit valoir smtp');

export const config = Object.freeze({
  env,
  isProduction,
  isTest: env === 'test',
  port: integer('PORT', 3000),
  // Nombre de proxys de confiance devant l'API (reverse proxy, load balancer Azure) : sert à lire
  // la vraie adresse IP du client pour les limites de débit.
  trustProxy: integer('TRUST_PROXY', 0),
  corsOrigins: read('CORS_ORIGINS', '')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
  logLevel: read('LOG_LEVEL', isProduction ? 'info' : 'debug'),

  databaseUrl: required('DATABASE_URL'),
  databasePoolSize: integer('DATABASE_POOL_SIZE', 10),

  jwt: {
    secret: jwtSecret,
    issuer: read('JWT_ISSUER', 'emploigo-api'),
    audience: read('JWT_AUDIENCE', 'emploigo-app'),
    accessTtlSeconds: integer('JWT_ACCESS_TTL_SECONDS', 15 * 60),
  },
  refreshTtlDays: integer('REFRESH_TTL_DAYS', 30),

  mail: {
    mode: mailMode,
    from: read('MAIL_FROM', 'EmploiGo <no-reply@emploigo.local>'),
    smtpUrl: read('SMTP_URL'),
  },
  // Adresse de la page « nouveau mot de passe » (lien web ou lien profond de l'app Android).
  resetPasswordUrl: read('RESET_PASSWORD_URL', 'emploigo://reinitialiser-mot-de-passe'),

  // Connexion Google : identifiant(s) du client OAuth « Web » (audience des jetons), séparés par
  // des virgules. Vide = connexion Google désactivée (réponse 503).
  google: {
    clientIds: read('GOOGLE_CLIENT_IDS', '')
      .split(',')
      .map((id) => id.trim())
      .filter(Boolean),
  },

  establishmentImagesDir: read('ESTABLISHMENT_IMAGES_DIR', './data/establishment-images'),
  purgeIntervalMinutes: integer('PURGE_INTERVAL_MINUTES', 60),
});
