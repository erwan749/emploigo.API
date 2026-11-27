# API EmploiGo — Node.js / Express

API REST d'EmploiGo, le serious game de la **Mission Locale de l'arrondissement de Dijon** : les comptes des jeunes, la carte des entreprises de Dijon et de son agglomération, et le carnet de démarches.

Elle reprend le modèle de données et la logique de recherche du backend Java/Spring Boot du dépôt `emploi-go-app`, et suit la note de cadrage du Projet 2 :

| Exigence de la note de cadrage                        | Où c'est fait                                                                                  |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Node.js, REST, documentée avec OpenAPI                | Express 5 · `openapi/openapi.yaml` · interface Swagger sur `/api/docs`                         |
| Mots de passe hachés                                  | Argon2id (`src/modules/auth/passwords.js`)                                                     |
| Jetons JWT                                            | JWT d'accès de 15 min + jeton de rafraîchissement avec rotation (`src/modules/auth/tokens.js`) |
| Validation de l'e-mail                                | Code à 6 chiffres envoyé par e-mail, compte créé seulement après validation                    |
| Compte : e-mail, pseudo, avatar (3 choix)             | `POST /api/auth/signup`, `GET /api/avatars`                                                    |
| Connexion, mot de passe oublié, suppression du compte | `/api/auth/login`, `/api/auth/password/*`, `DELETE /api/me`                                    |
| Carte, filtres combinables par secteur et par métier  | `/api/establishments`, `/api/establishments/points`                                            |
| Fiche entreprise : nom, adresse, secteur, métiers     | `GET /api/establishments/{siret}`                                                              |
| Favoris, « Je veux contacter », « J'ai postulé »      | `/api/logbook/...`                                                                             |
| Historique des entreprises consultées                 | `/api/history` (noté automatiquement à chaque fiche ouverte)                                   |
| Géolocalisation volontaire, jamais conservée          | En-tête `Search-Area`, ni stocké ni journalisé                                                 |
| Conteneuriser l'API et la base (OPS)                  | `Dockerfile`, `compose.yml`                                                                    |

## Démarrer en local

Prérequis : Node.js 22 ou plus (24 conseillé, comme le dépôt d'origine) et Docker.

```sh
npm ci
cp .env.example .env          # puis remplacer JWT_SECRET par un vrai secret
docker compose up -d postgres # PostgreSQL 18 + PostGIS
npm run migrate               # crée les tables et charge les référentiels NAF / ROME
npm run seed:dev              # charge des entreprises FICTIVES pour développer
npm run dev                   # http://localhost:3000/api/docs
```

Générer un secret JWT : `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`

En développement (`MAIL_MODE=log`), les e-mails ne partent pas : le code de confirmation s'affiche dans la console.

### Tests

Les tests d'intégration tournent contre une vraie base PostGIS (ils la vident). Créer une base `emploigo_test`, adapter `DATABASE_URL` dans `.env.test`, puis :

```sh
npm test
```

95 tests : le parcours complet d'inscription, la connexion, la rotation des jetons, le mot de passe oublié, la carte, le carnet, l'historique, l'export et la suppression du compte. Les règles du mot de passe et du pseudo sont vérifiées avec **les mêmes cas partagés que le projet d'origine** (`contracts/*-rule-cases.json`, copiés dans `test/fixtures`).

## Organisation du code

Architecture en couches, comme le N-tier demandé côté Android : **routes** (HTTP, validation) → **service** (règles métier) → **repository** (SQL).

```
src/
  server.js              démarrage, arrêt propre, purge périodique
  app.js                 assemblage Express (sécurité, journaux, routes, erreurs)
  config.js              variables d'environnement, vérifiées au démarrage
  db.js                  pool PostgreSQL, transactions
  errors.js              format d'erreur { code, message }
  logger.js              journaux JSON (Loki), champs sensibles masqués
  mail/mailer.js         envoi des e-mails (smtp / log / memory)
  middlewares/           authentification JWT, validation zod, limites de débit
  modules/
    auth/                inscription, connexion, jetons, mot de passe oublié
    account/             profil, avatar, export et suppression (RGPD)
    map/                 recherche, points, suggestions, fiche, lieux
    logbook/             carnet de démarches et historique
db/
  migrations/            SQL appliqué par `npm run migrate`, dans l'ordre
  seed/dev.sql           données fictives (SIRET en 999…)
  grants/api.sql         droits minimaux du rôle PostgreSQL de l'API
openapi/openapi.yaml     contrat de l'API
```

**Pour comprendre le code, à lire dans cet ordre :** `src/app.js` → `src/middlewares/authenticate.js` → `src/modules/auth/auth.service.js` (fonctions `signup`, `confirmSignup`, `login`, `refresh`) → `src/modules/map/map.repository.js` (fonction `whereClauses`).

## Utiliser l'API depuis l'app Android

1. **Inscription** : `POST /api/auth/signup` → `{ registrationId }`. Le jeune reçoit un code par e-mail.
2. **Validation** : `POST /api/auth/signup/confirm { registrationId, code }` → une session.
3. **Connexion** : `POST /api/auth/login { identifier, password }` (e-mail ou pseudo) → une session.
4. Une session contient `accessToken` (JWT, 15 min) et `refreshToken` (30 jours). Envoyer `Authorization: Bearer <accessToken>` sur chaque appel. Garder le `refreshToken` dans un stockage chiffré.
5. Sur `401 TOKEN_EXPIRED` : `POST /api/auth/refresh { refreshToken }` → nouvelle paire. L'ancien jeton ne sert plus (le réutiliser ferme la session : protection contre le vol).
6. **Position** : seulement si le jeune l'accepte, dans l'en-tête `Search-Area: longitude,latitude,rayonKm` (ex. `5.0415,47.3220,2`), jamais dans l'URL.

Les `operationId` de l'OpenAPI permettent de générer un client Kotlin (OpenAPI Generator). `DELETE /api/me` attend un corps JSON (`{ "password": "..." }`) : avec Retrofit, utiliser `@HTTP(method = "DELETE", hasBody = true)` ; Ktor l'accepte directement.

## Sécurité et RGPD

- **Mots de passe** : Argon2id (paramètres minimum OWASP). Règle : 12 à 128 caractères, avec majuscule, minuscule, chiffre et caractère spécial. Comparaison à temps constant, même quand le compte n'existe pas.
- **JWT** : HS256 imposé (pas de `alg: none`), émetteur et audience vérifiés, aucune donnée personnelle dedans. Le compte est relu à chaque requête : changer de mot de passe ou supprimer le compte coupe l'accès tout de suite.
- **Pas d'énumération des comptes** : l'inscription et le mot de passe oublié répondent pareil, que l'adresse ait un compte ou non.
- **Codes et liens** : seule leur empreinte est stockée (HMAC / SHA-256). 5 essais par code, inscription supprimée après 15 échecs, renvoi au plus 1 fois par minute, lien de réinitialisation valable 30 min et une seule fois.
- **Limites de débit** sur la connexion, les e-mails et les codes (`429 RATE_LIMITED`).
- **Injection SQL** : toutes les requêtes sont paramétrées.
- **En-têtes** : Helmet, CORS fermé par défaut, corps JSON limité à 20 ko.
- **Minimisation** : e-mail, pseudo, avatar et hachage du mot de passe, rien de plus. Aucune colonne de position dans les tables des jeunes (c'est vérifié par un test).
- **Droits des jeunes** : export de toutes leurs données (`GET /api/me/export`), effacement de l'historique, suppression du compte en cascade.
- **Durées de conservation** : inscriptions non validées supprimées après 24 h ; jetons et liens expirés purgés toutes les heures (`PURGE_INTERVAL_MINUTES`, ou `npm run purge` en tâche planifiée).

## Pour l'équipe OPS

- `Dockerfile` : Node 24 Alpine, dépendances de production seulement, utilisateur non root, `HEALTHCHECK` sur `GET /api/ping` (vérifie aussi la base).
- `compose.yml` : conteneur en lecture seule, `no-new-privileges`, rotation des journaux Docker.
- Journaux **JSON sur stdout**, prêts pour la collecte puis Loki / Grafana. Les en-têtes `Authorization`, `Search-Area` et `Place-Query` sont masqués.
- Migrations : `node scripts/migrate.js` (verrou PostgreSQL : deux conteneurs ne migrent jamais en même temps). Puis appliquer `db/grants/api.sql` pour donner à l'API un rôle aux droits minimaux, distinct du propriétaire de la base.
- En production : `NODE_ENV=production` impose `MAIL_MODE=smtp` et refuse un `JWT_SECRET` de moins de 32 caractères. Derrière un reverse proxy, mettre `TRUST_PROXY=1`.

## Différences avec le backend Java d'origine

- **Authentification** : sessions par cookie + CSRF remplacées par des JWT (demandés par la note de cadrage et adaptés à une app Android). L'interface web React du dépôt d'origine devra être adaptée si elle doit utiliser cette API.
- **Connexion Google** : non reprise (hors périmètre du MVP).
- **Nouveau** : avatar, carnet de démarches, historique, export et suppression du compte.
- **Repris à l'identique** : schéma et référentiels (communes, secteurs, NAF, ROME, correspondances métiers ↔ activités), recherche tolérante aux fautes, tri par distance, suggestions « Quoi ? » et « Où ? », mise en forme des noms.
- **Import des données** (SIRENE, BAN, GTFS Divia) : c'est le rôle du _worker_, pas de l'API. L'API lit les tables qu'il remplit ; en développement, `npm run seed:dev` les remplit avec des données fictives.

## Limites connues et suites possibles

- Les limites de débit sont gardées en mémoire : avec plusieurs conteneurs, brancher un magasin partagé (Redis) dans `src/middlewares/rate-limit.js`.
- Les identifiants d'avatar (`AVATAR_1` à `AVATAR_3`) sont à aligner sur les noms retenus dans les maquettes Figma.
- Le worker d'import reste à porter en Node.js si l'équipe veut un seul langage côté serveur.
