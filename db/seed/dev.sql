-- Jeu de données FICTIF pour le développement et les tests : en production, les établissements
-- viennent de l'import SIRENE (worker), les arrêts du GTFS Divia et les adresses de la BAN.
-- Les SIRET commencent par 999 pour ne jamais ressembler à un vrai établissement.
-- Le script peut être rejoué : il remplace les données fictives.

BEGIN;

DELETE FROM establishments WHERE siret LIKE '999%';
DELETE FROM transit_stop_lines;
DELETE FROM transit_stops;
DELETE FROM transit_lines;
DELETE FROM address_streets;

INSERT INTO establishments (siret, name, company_name, address, commune_code, longitude, latitude,
    activity_nomenclature, activity_code, company_type, headcount_range, company_category,
    company_created_on, ess, seen_at, visible, description, jobs_url)
VALUES
    ('99900000100011', 'BOULANGERIE DE LA GARE', 'SARL LES PAINS DORES', '12 AVENUE FOCH', '21231',
     5.0280, 47.3230, 'NAF_REV2', '10.71C', 'COMPANY', '02', 'PME', '2012-03-01', FALSE, now(), TRUE,
     'Boulangerie artisanale qui forme des apprentis chaque année.', NULL),
    ('99900000200012', 'LE BISTROT DU MARCHE', 'SAS BISTROT DIJONNAIS', '5 RUE BANNELIER', '21231',
     5.0395, 47.3245, 'NAF_REV2', '56.10A', 'COMPANY', '11', 'PME', '2018-06-15', FALSE, now(), TRUE,
     NULL, NULL),
    ('99900000300013', 'CODE ET CAFE', 'CODE ET CAFE', '20 BOULEVARD DE LA TREMOUILLE', '21231',
     5.0410, 47.3270, 'NAF_REV2', '62.01Z', 'IT_SERVICES', '12', 'PME', '2020-01-10', FALSE, now(), TRUE,
     'Petite entreprise de développement web et mobile.', 'https://example.org/recrutement'),
    ('99900000400014', 'HYPER DIJON EST', 'DISTRIBUTION BOURGOGNE', '1 AVENUE DE BOURGOGNE', '21515',
     5.1100, 47.3150, 'NAF_REV2', '47.11F', 'COMPANY', '42', 'GE', '1995-09-01', FALSE, now(), TRUE,
     NULL, NULL),
    ('99900000500015', 'CENTRE HOSPITALIER FICTIF', 'CENTRE HOSPITALIER FICTIF', '14 RUE PAUL GAFFAREL', '21231',
     5.0670, 47.3200, 'NAF_REV2', '86.10Z', 'COMPANY', '52', NULL, NULL, FALSE, now(), TRUE,
     NULL, NULL),
    ('99900000600016', 'GARAGE DU LAC', 'SARL GARAGE DU LAC', '30 RUE DU LAC', '21231',
     5.0050, 47.3150, 'NAF_REV2', '45.20A', 'COMPANY', '03', 'PME', '2001-04-20', FALSE, now(), TRUE,
     NULL, NULL),
    ('99900000700017', 'L''ATELIER COIFFURE', 'L''ATELIER COIFFURE', '8 RUE DE LA LIBERTE', '21231',
     5.0360, 47.3220, 'NAF_REV2', '96.02A', 'COMPANY', '01', 'PME', '2015-11-02', FALSE, now(), TRUE,
     NULL, NULL),
    ('99900000800018', 'INTERIM BOURGOGNE', 'INTERIM BOURGOGNE', '3 PLACE DARCY', '21231',
     5.0335, 47.3225, 'NAF_REV2', '78.20Z', 'TEMP_AGENCY', '11', 'PME', '2010-02-01', FALSE, now(), TRUE,
     NULL, NULL),
    ('99900000900019', 'FORMATION AVENIR', 'ASSOCIATION FORMATION AVENIR', '2 RUE DE CHENOVE', '21166',
     5.0010, 47.2915, 'NAF_REV2', '85.59A', 'TRAINING', '11', 'PME', '2008-09-01', TRUE, now(), TRUE,
     'Organisme de formation qualifiante pour les 16-25 ans.', NULL),
    -- Masqué : un établissement que la carte ne montre pas.
    ('99900001000010', 'ENTREPRISE MASQUEE', 'ENTREPRISE MASQUEE', '1 RUE CACHEE', '21231',
     5.0300, 47.3300, 'NAF_REV2', '43.21A', 'COMPANY', '01', 'PME', '2019-01-01', FALSE, now(), FALSE,
     NULL, NULL),
    -- Sans position : présent dans la liste, absent des points de la carte.
    ('99900001100011', 'ELEC SERVICES', 'ELEC SERVICES', 'ZONE ARTISANALE', '21355',
     NULL, NULL, 'NAF_REV2', '43.21A', 'COMPANY', '02', 'PME', '2016-05-05', FALSE, now(), TRUE,
     NULL, NULL);

INSERT INTO transit_lines (name, mode) VALUES ('T1', 'TRAM'), ('T2', 'TRAM'), ('L3', 'BUS');

WITH stops AS (
    INSERT INTO transit_stops (name, mode, longitude, latitude)
    VALUES ('Darcy', 'TRAM', 5.0340, 47.3228),
           ('Gare', 'TRAM', 5.0275, 47.3233),
           ('République', 'TRAM', 5.0420, 47.3275),
           ('Lac Kir', 'BUS', 5.0060, 47.3160)
    RETURNING id, name
)
INSERT INTO transit_stop_lines (stop_id, line_name)
SELECT id, line FROM stops
JOIN (VALUES ('Darcy', 'T1'), ('Darcy', 'T2'), ('Gare', 'T1'), ('Gare', 'T2'),
             ('République', 'T1'), ('Lac Kir', 'L3')) AS l(stop, line) ON l.stop = stops.name;

WITH streets AS (
    INSERT INTO address_streets (commune_code, name, longitude, latitude)
    VALUES ('21231', 'Avenue Foch', 5.0283, 47.3232),
           ('21231', 'Rue de la Liberté', 5.0365, 47.3221)
    RETURNING id, name
)
INSERT INTO address_numbers (street_id, label, number, longitude, latitude)
SELECT id, label, number, lon, lat FROM streets
JOIN (VALUES ('Avenue Foch', '6', 6, 5.0290, 47.3231),
             ('Avenue Foch', '6 bis', 6, 5.0291, 47.3231),
             ('Avenue Foch', '12', 12, 5.0280, 47.3230),
             ('Rue de la Liberté', '8', 8, 5.0360, 47.3220)) AS n(street, label, number, lon, lat)
  ON n.street = streets.name;

INSERT INTO dataset_publications (dataset, published_at, imported_at)
VALUES ('TRANSIT_STOPS', '2026-09-30T00:00:00Z', now()), ('ADDRESSES', '2026-10-01T00:00:00Z', now())
ON CONFLICT (dataset) DO UPDATE SET published_at = EXCLUDED.published_at, imported_at = now();

COMMIT;

ANALYZE establishments, transit_stops, address_streets, address_numbers;
