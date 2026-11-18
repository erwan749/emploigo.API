-- In production an administrator creates the extension first, so this statement needs no privilege.
CREATE EXTENSION IF NOT EXISTS postgis;

-- Both extensions are trusted: the owner of the database creates them without being a superuser.
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;

-- The form a text is searched in: lower case, without accents, words separated by one space.
-- unaccent() is only stable, as its dictionary could change; an index needs an immutable function.
CREATE FUNCTION search_text(value TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN btrim(regexp_replace(
    lower(public.unaccent('public.unaccent'::REGDICTIONARY, value)), '[^a-z0-9]+', ' ', 'g'));

