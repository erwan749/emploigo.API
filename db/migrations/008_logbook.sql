-- Carnet de démarches d'un jeune : favoris, « Je veux contacter cette entreprise », « J'ai postulé ».
-- Une ligne par couple (compte, établissement). La suppression du compte supprime tout (RGPD).
-- Un établissement retiré de la carte par l'import disparaît du carnet avec lui.
CREATE TABLE logbook_entries (
    account_id BIGINT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    siret VARCHAR(14) NOT NULL REFERENCES establishments (siret) ON DELETE CASCADE,
    favorite BOOLEAN NOT NULL DEFAULT FALSE,
    favorited_at TIMESTAMPTZ,
    status VARCHAR(16) CHECK (status IN ('TO_CONTACT', 'APPLIED')),
    contact_wanted_at TIMESTAMPTZ,
    applied_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (account_id, siret),
    CONSTRAINT logbook_favorite_date_check CHECK (favorite = (favorited_at IS NOT NULL)),
    CONSTRAINT logbook_applied_date_check CHECK ((status = 'APPLIED') = (applied_at IS NOT NULL))
);
CREATE INDEX logbook_entries_siret_idx ON logbook_entries (siret);

-- Historique des fiches consultées : la dernière consultation et leur nombre, rien de plus.
CREATE TABLE consultation_history (
    account_id BIGINT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE,
    siret VARCHAR(14) NOT NULL REFERENCES establishments (siret) ON DELETE CASCADE,
    first_viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_viewed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    views INTEGER NOT NULL DEFAULT 1 CHECK (views > 0),
    PRIMARY KEY (account_id, siret)
);
CREATE INDEX consultation_history_recent_idx ON consultation_history (account_id, last_viewed_at DESC);
CREATE INDEX consultation_history_siret_idx ON consultation_history (siret);
