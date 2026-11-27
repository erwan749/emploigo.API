-- Blocage du changement de mot de passe après des échecs répétés sur le mot de passe actuel
-- (décision du PO : 3 échecs, 15 minutes). Le blocage est enregistré sur le compte : il résiste
-- au redémarrage de l'API et à un changement d'adresse IP, contrairement aux limites de débit.
-- Pas de BEGIN / COMMIT : npm run migrate exécute déjà ce fichier dans une transaction.

ALTER TABLE accounts
    ADD COLUMN password_failed_attempts SMALLINT NOT NULL DEFAULT 0,
    ADD COLUMN password_locked_until TIMESTAMPTZ,
    ADD CONSTRAINT ck_accounts_password_failed_attempts CHECK (password_failed_attempts >= 0);