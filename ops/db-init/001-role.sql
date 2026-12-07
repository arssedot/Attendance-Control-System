\getenv app_password POSTGRES_APP_PASSWORD
CREATE ROLE attendance LOGIN PASSWORD :'app_password';
ALTER DATABASE attendance OWNER TO attendance;
