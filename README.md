# API EmploiGo — Node.js / Express

API REST d'EmploiGo, le serious game de la **Mission Locale de l'arrondissement de Dijon** : les comptes des jeunes, la carte des entreprises de Dijon et de son agglomération, et le carnet de démarches.

Elle reprend le modèle de données et la logique de recherche du backend Java/Spring Boot du dépôt `emploi-go-app`, et suit la note de cadrage du Projet 2 :

| Exigence de la note de cadrage | Où c'est fait |
| --- | --- |
| Node.js, REST, documentée avec OpenAPI | Express 5 · `openapi/openapi.yaml` · interface Swagger sur `/api/docs` |
| Mots de passe hachés | Argon2id (`src/modules/auth/passwords.js`) |
| Jetons JWT | JWT d'accès de 15 min + jeton de rafraîchissement avec rotation (`src/modules/auth/tokens.js`) |
| Validation de l'e-mail | Code à 6 chiffres envoyé par e-mail, compte créé seulement après validation |
| Compte : e-mail, pseudo, avatar (8 choix) | `POST /api/auth/signup`, `/signup/verify`, `/signup/confirm`, `GET /api/avatars` |
| Connexion, mot de passe oublié, suppression du compte | `/api/auth/login`, `/api/auth/password/*`, `DELETE /api/me` |
| Carte, filtres combinables par secteur et par métier | `/api/establishments`, `/api/establishments/points` |
| Fiche entreprise : nom, adresse, secteur, métiers | `GET /api/establishments/{siret}` |
| Favoris, « Je veux contacter », « J'ai postulé » | `/api/logbook/...` |
| Historique des entreprises consultées | `/api/history` (noté automatiquement à chaque fiche ouverte) |
| Géolocalisation volontaire, jamais conservée | En-têtes `Search-Area` et `Search-Bounds`, ni stockés ni journalisés |
| Conteneuriser l'API et la base (OPS) | `Dockerfile`, `compose.yml` |

## Lancer l'API en local

Prérequis : **Node.js 22 ou plus** (24 conseillé), **Docker Desktop** démarré, et Git. Les commandes ci-dessous se tapent dans PowerShell, à la racine du dépôt (`emploiGo.API`).

### Première fois

```powershell
npm ci                                  # installe les dépendances (dont argon2, jose)
Copy-Item .env.example .env             # puis ouvrir .env et remplir JWT_SECRET (voir plus bas)
docker compose up -d postgres           # PostgreSQL 18 + PostGIS sur localhost:5432
npm run migrate                         # crée les tables et charge les référentiels NAF / ROME
npm run seed:dev                        # quelques entreprises FICTIVES (SIRET en 999…)
npm run import:sirene                   # facultatif : les vraies entreprises de Dijon (~1 min)
npm run dev                             # démarre l'API sur http://localhost:3000
```

Générer `JWT_SECRET` (32 caractères au moins) et le coller dans `.env` :

```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

### Les fois suivantes

```powershell
docker compose up -d postgres   # si Docker a été redémarré
npm run migrate                 # seulement après un git pull qui ajoute une migration (sans risque sinon)
npm run dev
```

`npm run dev` relance l'API à chaque fichier modifié. Après une erreur de syntaxe, elle attend la prochaine modification : enregistrer un fichier (ou relancer la commande) suffit. `Ctrl+C` l'arrête.

### Vérifier que ça marche

- http://localhost:3000/api/ping : répond si l'API et la base sont joignables ;
- http://localhost:3000/api/docs : interface Swagger, pour essayer toutes les routes.

En développement (`MAIL_MODE=log`), aucun e-mail ne part : **le code d'inscription à 6 chiffres s'affiche dans la console** de `npm run dev`.

### Connexion Google (facultatif)

Mettre dans `.env` l'identifiant du client OAuth « Web » de Google Cloud : `GOOGLE_CLIENT_IDS=xxx.apps.googleusercontent.com`. C'est le même que `GOOGLE_WEB_CLIENT_ID` dans le `local.properties` de l'app. Sans lui, « Continuer avec Google » répond `503 GOOGLE_NOT_CONFIGURED` ; tout le reste fonctionne.

### Depuis le téléphone (app Android)

Le téléphone ne voit pas le `localhost` du PC : il faut exposer le port 3000 par un tunnel (*dev tunnel* de VS Code / Visual Studio : onglet **Ports**, transférer le port 3000, visibilité **Public**). Mettre l'adresse obtenue dans le `local.properties` de l'app :

```properties
API_BASE_URL=https://xxxx-3000.euw.devtunnels.ms
```

puis recompiler l'app.

### Problèmes fréquents

| Symptôme | Cause et solution |
| --- | --- |
| `ECONNREFUSED 127.0.0.1:5432` | La base ne tourne pas : lancer Docker Desktop puis `docker compose up -d postgres`. |
| `Cannot find package 'jose'` (ou autre) | Dépendances pas à jour après un `git pull` : `npm ci`. |
| L'API refuse de démarrer à cause de `JWT_SECRET` | Secret absent ou trop court dans `.env` (32 caractères au moins). |
| `database "…" does not exist` | Le conteneur a été recréé sans la base : la créer (`docker exec <conteneur> psql -U emploigo -d postgres -c "CREATE DATABASE <nom> TEMPLATE template_postgis"`), puis `npm run migrate`, `npm run seed:dev`, `npm run import:sirene`. |
| `relation "…" does not exist` | Migrations pas appliquées : `npm run migrate`. |
| La base est vide après avoir recréé le conteneur | Refaire `npm run migrate`, `npm run seed:dev`, `npm run import:sirene`. |
| `EADDRINUSE :3000` | Une autre API tourne déjà : la fermer, ou changer `PORT` dans `.env`. |

### Tout lancer dans Docker (sans Node sur le PC)

```powershell
docker compose up -d --build
docker compose run --rm api node scripts/migrate.js
docker compose run --rm -e NODE_ENV=development api node scripts/seed-dev.js
```

`JWT_SECRET` doit alors être défini dans `.env` (lu par `compose.yml`).

### Tests

Les tests d'intégration tournent contre une vraie base PostGIS, **qu'ils vident** : jamais sur la base de développement. Créer une base de test à part, mettre son adresse dans `DATABASE_URL` de `.env.test` (et `GOOGLE_CLIENT_IDS=test-client.apps.googleusercontent.com` pour les tests Google), puis :

```powershell
npm test
```

116 tests : le parcours complet d'inscription (e-mail, code, profil), la connexion Google, la connexion, la rotation des jetons, le mot de passe oublié, la carte, le carnet, l'historique, l'export et la suppression du compte, et le mapping SIRENE. Les règles du mot de passe et du pseudo sont vérifiées avec **les mêmes cas partagés que l'app Android** (`test/fixtures/*-rule-cases.json`). Si Docker est arrêté, les tests qui touchent la base sont annulés (`cancelled`).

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

1. **Inscription (écran 06)** : `POST /api/auth/signup { email, password, confirmation, acceptedTerms }` → `{ registrationId }`. Le jeune reçoit un code par e-mail.
2. **Code (écran 07)** : `POST /api/auth/signup/verify { registrationId, code }` → `{ verified: true }`.
3. **Profil (écran 08)** : `POST /api/auth/signup/confirm { registrationId, username, avatar }` → compte créé, une session.
4. **Connexion** : `POST /api/auth/login { identifier, password }` (e-mail ou pseudo) → une session.
5. Une session contient `accessToken` (JWT, 15 min) et `refreshToken` (30 jours). Envoyer `Authorization: Bearer <accessToken>` sur chaque appel. Garder le `refreshToken` dans un stockage chiffré.
6. Sur `401 TOKEN_EXPIRED` : `POST /api/auth/refresh { refreshToken }` → nouvelle paire. L'ancien jeton ne sert plus (le réutiliser ferme la session : protection contre le vol).
7. **Position** : seulement si le jeune l'accepte, dans l'en-tête `Search-Area: longitude,latitude,rayonKm` (ex. `5.0415,47.3220,2`), jamais dans l'URL. La zone visible de la carte passe de la même façon dans l'en-tête Search-Bounds: minLng,minLat,maxLng,maxLat (ex. 5.0250,47.3200,5.0450,47.3280).

Les `operationId` de l'OpenAPI permettent de générer un client Kotlin (OpenAPI Generator). `DELETE /api/me` attend un corps JSON (`{ "password": "..." }`) : avec Retrofit, utiliser `@HTTP(method = "DELETE", hasBody = true)` ; Ktor l'accepte directement.

## Sécurité et RGPD

- **Mots de passe** : Argon2id (paramètres minimum OWASP). Règle : 12 à 128 caractères, avec majuscule, minuscule, chiffre et caractère spécial. Changement du mot de passe bloqué 15 minutes après 3 erreurs sur le mot de passe actuel, et refusé s'il est identique à l'ancien. Comparaison à temps constant, même quand le compte n'existe pas.
- **JWT** : HS256 imposé (pas de `alg: none`), émetteur et audience vérifiés, aucune donnée personnelle dedans. Le compte est relu à chaque requête : changer de mot de passe ou supprimer le compte coupe l'accès tout de suite.
- **Pas d'énumération des comptes** : l'inscription et le mot de passe oublié répondent pareil, que l'adresse ait un compte ou non.
- **Codes et liens** : seule leur empreinte est stockée (HMAC / SHA-256). 5 essais par code, inscription supprimée après 15 échecs, renvoi au plus 1 fois par minute, lien de réinitialisation valable 30 min et une seule fois.
- **Limites de débit** sur la connexion, les e-mails et les codes (`429 RATE_LIMITED`).
- **Injection SQL** : toutes les requêtes sont paramétrées.
- **En-têtes** : Helmet, CORS fermé par défaut, corps JSON limité à 20 ko.
- **Minimisation** : e-mail, pseudo, avatar et hachage du mot de passe, rien de plus. Aucune colonne de position dans les tables des jeunes (c'est vérifié par un test).
- **Droits des jeunes** : export de toutes leurs données (`GET /api/me/export`), effacement de l'historique, suppression du compte en cascade, 10 jours après la demande (se reconnecter avant annule la demande ; la purge horaire efface le compte à la date prévue).
- **Durées de conservation** : inscriptions non validées supprimées après 24 h ; jetons et liens expirés purgés toutes les heures (`PURGE_INTERVAL_MINUTES`, ou `npm run purge` en tâche planifiée).

## Pour l'équipe OPS

- `Dockerfile` : Node 24 Alpine, dépendances de production seulement, utilisateur non root, `HEALTHCHECK` sur `GET /api/ping` (vérifie aussi la base).
- `compose.yml` : conteneur en lecture seule, `no-new-privileges`, rotation des journaux Docker.
- Journaux **JSON sur stdout**, prêts pour la collecte puis Loki / Grafana. Les en-têtes `Authorization`, `Search-Area`, `Place-Query` et `Search-Bounds` sont masqués.
- Migrations : `node scripts/migrate.js` (verrou PostgreSQL : deux conteneurs ne migrent jamais en même temps). Puis appliquer `db/grants/api.sql` pour donner à l'API un rôle aux droits minimaux, distinct du propriétaire de la base.
- En production : `NODE_ENV=production` impose `MAIL_MODE=smtp` et refuse un `JWT_SECRET` de moins de 32 caractères. Derrière un reverse proxy, mettre `TRUST_PROXY=1`.

## Différences avec le backend Java d'origine

- **Authentification** : sessions par cookie + CSRF remplacées par des JWT (demandés par la note de cadrage et adaptés à une app Android). L'interface web React du dépôt d'origine devra être adaptée si elle doit utiliser cette API.
- **Connexion Google** : non reprise (hors périmètre du MVP).
- **Nouveau** : avatar, carnet de démarches, historique, export et suppression du compte.
- **Repris à l'identique** : schéma et référentiels (communes, secteurs, NAF, ROME, correspondances métiers ↔ activités), recherche tolérante aux fautes, tri par distance, suggestions « Quoi ? » et « Où ? », mise en forme des noms.
- **Import des données** (BAN, GTFS Divia) : c'est le rôle du *worker*, pas de l'API. L'API lit les tables qu'il remplit ; en développement, `npm run seed:dev` les remplit avec des données fictives. L'import **SIRENE** est porté en Node.js (ci-dessous).

## Import des entreprises (SIRENE)

```sh
npm run import:sirene                      # télécharge puis importe (≈ 9 000 établissements, 1 min)
npm run import:sirene -- --dry-run         # tout sauf l'écriture en base
npm run import:sirene -- --save=dump.json  # garde l'export téléchargé
npm run import:sirene -- --file=dump.json  # rejoue un export sans réseau
npm run import:sirene -- --min-score=0.8   # seuil du géocodage (0,7 par défaut, ou SIRENE_MIN_SCORE)
```

- **Source** : copie Opendatasoft du stock SIRENE de l'INSEE (Licence Ouverte 2.0, mise à jour mensuelle), qui contient déjà la géolocalisation calculée par l'INSEE. Filtre : les 23 communes de `reference.communes`, établissements actifs, employeurs et diffusibles.
- **Géocodage** : seulement pour les adresses sans coordonnées, par la Géoplateforme IGN (`data.geopf.fr/geocodage`, l'ancienne `api-adresse.data.gouv.fr` est fermée), en un seul envoi CSV. Un résultat sous le seuil, introuvable ou dans une autre commune est rejeté. Les coordonnées déjà calculées pour la même adresse sont réutilisées : une adresse n'est géocodée qu'une fois.
- **Rejets** : `logs/sirene-import-<date>.csv` (SIRET, raison, score, adresse envoyée, résultat proposé). Un établissement sans position fiable est gardé mais caché (`INCOMPLETE`) : ni sur la carte ni dans la liste.
- **Relançable** : écriture par SIRET (`ON CONFLICT`), sans doublon. Les établissements disparus de la source sont notés `NOT_FOUND`, sauf si la source paraît incomplète (moins de la moitié des établissements publiés). Les colonnes éditoriales (`visible`, `description`, `image_file`, `jobs_url`) et les SIRET fictifs `999…` ne sont jamais touchés.
- **RGPD** : un entrepreneur individuel sans enseigne n'est pas importé (son nom serait celui d'une personne) ; les établissements en diffusion partielle ne sont jamais téléchargés.
- Premier import (6 décembre 2026) : 8 933 lus, 8 541 importés, 8 257 publiés ; 390 sans enseigne, 23 adresses non géocodées (voies sans numéro, ex. « ZONE MILITAIRE »), 2 incomplets. Les syndicats de copropriété (9110) et les SCI (6540) sont importés mais cachés : ils emploient sans recruter de jeunes.

## Limites connues et suites possibles

- Les limites de débit sont gardées en mémoire : avec plusieurs conteneurs, brancher un magasin partagé (Redis) dans `src/middlewares/rate-limit.js`.
- Les avatars `AVATAR_1` à `AVATAR_8` suivent l'ordre de l'écran Figma 09 : Neo, Max, Sam, Ace, Tao, Lily, Zen, Mika.
- Le worker d'import reste à porter en Node.js si l'équipe veut un seul langage côté serveur.
