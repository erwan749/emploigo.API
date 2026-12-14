-- Suppression du compte en deux temps (US 31, tâche AB#73) : la demande est enregistrée et le
-- compte est effacé définitivement 10 jours plus tard par la purge planifiée. Une connexion réussie
-- avant cette date annule la demande.
-- Pas de BEGIN / COMMIT : npm run migrate exécute déjà ce fichier dans une transaction.

ALTER TABLE accounts
    ADD COLUMN deletion_requested_at TIMESTAMPTZ,
    ADD COLUMN erasure_scheduled_at TIMESTAMPTZ,
    -- Les deux dates vont ensemble : soit aucune demande, soit une demande avec sa date d'effacement.
    ADD CONSTRAINT ck_accounts_deletion_request CHECK (
        (deletion_requested_at IS NULL AND erasure_scheduled_at IS NULL)
        OR (deletion_requested_at IS NOT NULL AND erasure_scheduled_at > deletion_requested_at)
    );

-- La purge ne parcourt que les comptes en attente d'effacement.
CREATE INDEX accounts_erasure_idx ON accounts (erasure_scheduled_at)
    WHERE erasure_scheduled_at IS NOT NULL;
