-- Connexion avec Google (« Continuer avec Google », écran 04).
-- On ne garde de Google que l'identifiant stable du compte (sub) : ni nom, ni photo, ni jeton.
-- L'e-mail reste celui du compte EmploiGo.
ALTER TABLE accounts ADD COLUMN google_sub VARCHAR(255) UNIQUE;
-- Un compte créé par Google n'a pas de mot de passe (il pourra en définir un par « mot de passe oublié »).
ALTER TABLE accounts ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE accounts ADD CONSTRAINT accounts_credential_check
    CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL);

-- Première connexion Google : une inscription déjà vérifiée (Google a confirmé l'adresse) attend
-- le pseudo, l'avatar et l'acceptation des CGU (écran 08).
ALTER TABLE registrations ADD COLUMN google_sub VARCHAR(255);
ALTER TABLE registrations ALTER COLUMN password_hash DROP NOT NULL;
-- Inscription Google : les CGU sont acceptées à l'écran 08, la date est donc vide jusque-là.
ALTER TABLE registrations ALTER COLUMN terms_accepted_at DROP NOT NULL;
ALTER TABLE registrations ALTER COLUMN terms_accepted_at DROP DEFAULT;
ALTER TABLE registrations ADD CONSTRAINT registrations_credential_check
    CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL);
