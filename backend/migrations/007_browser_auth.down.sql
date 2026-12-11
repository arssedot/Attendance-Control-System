ALTER TABLE auth_sessions
    ADD COLUMN client text NOT NULL DEFAULT 'web' CHECK (client IN ('web', 'mobile'));
ALTER TABLE auth_sessions ALTER COLUMN client DROP DEFAULT;
