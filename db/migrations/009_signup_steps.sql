-- Inscription en trois temps, dans l'ordre des écrans Figma :
--   06 e-mail + mot de passe + CGU  → POST /api/auth/signup
--   07 code reçu par e-mail          → POST /api/auth/signup/verify
--   08 pseudo + avatar               → POST /api/auth/signup/confirm (le compte est créé ici)
-- Le pseudo et l'avatar ne sont donc plus connus au moment de l'inscription temporaire.
ALTER TABLE registrations DROP COLUMN username;
ALTER TABLE registrations DROP COLUMN avatar;

-- Date de validation du code. Tant qu'elle est vide, le compte ne peut pas être créé.
ALTER TABLE registrations ADD COLUMN verified_at TIMESTAMPTZ;

-- Les CGU sont acceptées sur l'écran 06 : on garde la date de ce moment-là.
ALTER TABLE registrations ADD COLUMN terms_accepted_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Figma propose 8 avatars (écran 09 « Choisis ton avatar »).
ALTER TABLE accounts DROP CONSTRAINT accounts_avatar_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_avatar_check CHECK (
    avatar IN ('AVATAR_1', 'AVATAR_2', 'AVATAR_3', 'AVATAR_4', 'AVATAR_5', 'AVATAR_6', 'AVATAR_7', 'AVATAR_8')
);
