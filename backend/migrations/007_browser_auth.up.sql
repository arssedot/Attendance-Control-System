DELETE FROM auth_sessions WHERE client <> 'web';
ALTER TABLE auth_sessions DROP COLUMN client;
