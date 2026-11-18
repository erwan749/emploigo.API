-- Comptes des jeunes et authentification par jetons JWT.
-- Principe RGPD de minimisation : on ne garde que l'email, le pseudo, l'avatar et le hachage du
-- mot de passe. Aucune position n'est jamais enregistrée.

-- public_id : identifiant donné aux clients (sub du JWT), aléatoire, pour ne révéler ni l'email
-- ni l'ordre des inscriptions comme le ferait l'identifiant interne.
-- credential_version : augmentée à chaque changement de mot de passe ; un JWT d'une version
-- antérieure est refusé, ce qui révoque tous les anciens accès.
CREATE TABLE accounts (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
    email VARCHAR(320) NOT NULL UNIQUE CHECK (email = lower(email)),
    username VARCHAR(32) NOT NULL UNIQUE CHECK (username = lower(username)),
    avatar VARCHAR(16) NOT NULL CHECK (avatar IN ('AVATAR_1', 'AVATAR_2', 'AVATAR_3')),
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'JEUNE' CHECK (role IN ('JEUNE', 'ADMIN')),
    credential_version INTEGER NOT NULL DEFAULT 0,
    terms_accepted_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ
);

-- Une inscription attend la validation de l'email par un code à 6 chiffres. Le compte n'est créé
-- qu'à la validation : tant qu'elle n'a pas eu lieu, l'adresse n'est liée à rien.
-- Plusieurs inscriptions peuvent viser la même adresse : seule celle dont on connaît l'identifiant
-- ET le code reçu par email aboutit, ce qui empêche de piéger l'inscription d'un autre.
CREATE TABLE registrations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email VARCHAR(320) NOT NULL,
    username VARCHAR(32) NOT NULL,
    avatar VARCHAR(16) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    -- Le code : HMAC-SHA256 (clé du serveur), valable 15 minutes, 5 essais. Après 15 échecs au
    -- total (tous codes confondus), l'inscription est supprimée : deviner un code à 6 chiffres
    -- devient impossible en pratique.
    code_hash VARCHAR(64) NOT NULL,
    code_sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    code_expires_at TIMESTAMPTZ NOT NULL,
    failed_attempts SMALLINT NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
    total_failures SMALLINT NOT NULL DEFAULT 0 CHECK (total_failures >= 0),
    -- L'inscription elle-même expire au bout de 24 heures.
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX registrations_expiry_idx ON registrations (expires_at);

-- Jetons de rafraîchissement : seul leur hachage SHA-256 est gardé. Chaque usage remplace le
-- jeton (rotation) ; réutiliser un jeton déjà remplacé révoque toute sa famille (vol probable).
CREATE TABLE refresh_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id BIGINT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    family_id UUID NOT NULL,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    credential_version INTEGER NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    replaced_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_account_idx ON refresh_tokens (account_id);
CREATE INDEX refresh_tokens_family_idx ON refresh_tokens (family_id);
CREATE INDEX refresh_tokens_expiry_idx ON refresh_tokens (expires_at);

-- Mot de passe oublié : un lien à usage unique, valable 30 minutes, dont seul le hachage est gardé.
CREATE TABLE password_resets (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id BIGINT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_account_idx ON password_resets (account_id);
CREATE INDEX password_resets_expiry_idx ON password_resets (expires_at);
