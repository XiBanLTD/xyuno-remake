#!/bin/sh
set -eu
# This runs only for a new dedicated local PG volume. No role can CONNECT to
# another role's database; migrations own objects, runtime roles only use them.
for pair in v0_orders v1_client v1_business v1_platform; do
  migrator="xyuno_${pair}_migrate"
  runtime="xyuno_${pair}_run"
  database="xyuno_${pair}"
  migration_password=$(cat "/run/secrets/${pair}_migrate")
  runtime_password=$(cat "/run/secrets/${pair}_run")
  psql --username "$POSTGRES_USER" --dbname postgres -v ON_ERROR_STOP=1 \
    -v migrator="$migrator" -v runtime="$runtime" -v database="$database" \
    -v migration_password="$migration_password" -v runtime_password="$runtime_password" <<'SQL'
CREATE ROLE :"migrator" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'migration_password';
CREATE ROLE :"runtime" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE PASSWORD :'runtime_password';
CREATE DATABASE :"database" OWNER :"migrator";
REVOKE ALL ON DATABASE :"database" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"database" TO :"runtime";
SQL
  psql --username "$POSTGRES_USER" --dbname "$database" -v ON_ERROR_STOP=1 -v migrator="$migrator" -v runtime="$runtime" -v identity="$pair" <<'SQL'
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
CREATE SCHEMA release_guard AUTHORIZATION :"migrator";
SET ROLE :"migrator";
CREATE TABLE release_guard.identity (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), identity text NOT NULL);
INSERT INTO release_guard.identity VALUES(true, :'identity');
RESET ROLE;
GRANT USAGE ON SCHEMA release_guard TO :"runtime";
GRANT SELECT ON release_guard.identity TO :"runtime";
SQL
done
# Dedicated databases never need the default template DB from application roles.
psql --username "$POSTGRES_USER" --dbname postgres -v ON_ERROR_STOP=1 -c 'REVOKE CONNECT ON DATABASE postgres FROM PUBLIC; REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;'
