-- Droits du rôle PostgreSQL de l'API (moindre privilège), à donner par le propriétaire de la base
-- après les migrations :
--   psql -v ON_ERROR_STOP=1 -v api=emploigo_api -f db/grants/api.sql
-- L'API lit la carte sans jamais l'écrire : seul l'import (worker) écrit les établissements.
-- Chaque instruction peut être rejouée.

GRANT USAGE ON SCHEMA reference TO :"api";
GRANT SELECT ON ALL TABLES IN SCHEMA reference TO :"api";

GRANT SELECT ON establishments, transit_stops, transit_lines, transit_stop_lines, address_streets,
    address_numbers, dataset_publications TO :"api";

-- Comptes et authentification.
GRANT SELECT, INSERT, UPDATE, DELETE ON accounts, registrations, refresh_tokens, password_resets
    TO :"api";

-- Carnet de démarches et historique.
GRANT SELECT, INSERT, UPDATE, DELETE ON logbook_entries, consultation_history TO :"api";
