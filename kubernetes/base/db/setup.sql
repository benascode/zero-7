-- One database and one login per service (ADR-0008). Idempotent: runs before every
-- rollout with an administrative login, once per service:
--   SERVICE_PASSWORD=... psql -v service=inventory -f setup.sql
-- The password comes from the environment, so it never appears in the process list.
-- Used by the Kubernetes job zero7-db-setup and the compose service db-setup.
\set ON_ERROR_STOP on
\set password ''
\getenv password SERVICE_PASSWORD
SELECT :'password' = '' AS missing_password \gset
\if :missing_password
  DO $$ BEGIN RAISE EXCEPTION 'SERVICE_PASSWORD is not set'; END $$;
\endif

SELECT format('CREATE ROLE %I LOGIN', :'service')
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'service') \gexec

-- Sets (or rotates) the password. The generated statement contains it: keep statement
-- logging (log_statement) at its default 'none' on the server.
SELECT format('ALTER ROLE %I WITH LOGIN PASSWORD %L', :'service', :'password') \gexec

-- Managed PostgreSQL (RDS, Azure, Cloud SQL): CREATE DATABASE ... OWNER needs the SET
-- option on the role. Since PostgreSQL 16 the creator only gets ADMIN implicitly.
SELECT format('GRANT %I TO CURRENT_USER WITH SET TRUE, INHERIT FALSE', :'service')
 WHERE NOT pg_has_role(CURRENT_USER, :'service', 'SET') \gexec

SELECT format('CREATE DATABASE %I OWNER %I', :'service', :'service')
 WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'service') \gexec

-- A database created earlier by the administrative login (e.g. by the cloud stack) is
-- handed to the service, so it can revoke access below.
SELECT format('ALTER DATABASE %I OWNER TO %I', :'service', :'service')
  FROM pg_database d JOIN pg_roles o ON o.oid = d.datdba
 WHERE d.datname = :'service' AND o.rolname <> :'service' \gexec

-- Only the owner connects; no other service sees this data.
-- Revoked as the owner: a non-owner admin (managed PostgreSQL) cannot revoke the
-- owner's default grants to PUBLIC.
SELECT format('SET ROLE %I', :'service') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'service') \gexec
RESET ROLE;

-- Existing installations: objects that the administrative login created in the service
-- database (an older setup ran the app with it, or a dump was restored with it) are
-- handed to the service, so its migrations can change them. Objects of other roles are
-- left alone and reported. The administrative login may connect (and, for ALTER SCHEMA,
-- create) only meanwhile.
SELECT format('SET ROLE %I', :'service') \gexec
SELECT format('GRANT CONNECT, CREATE ON DATABASE %I TO SESSION_USER', :'service') \gexec
RESET ROLE;
\connect :"service"
-- A new owner needs CREATE on the schema of the object. Also schemas of a role the
-- administrative login belongs to without being a superuser (Azure: public belongs to
-- azure_pg_admin); a superuser belongs to every role, so it takes only its own.
SELECT format('GRANT USAGE, CREATE ON SCHEMA %I TO %I', n.nspname, :'service')
  FROM pg_namespace n
 WHERE (n.nspowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER)
        OR (NOT (SELECT rolsuper FROM pg_roles WHERE rolname = CURRENT_USER)
            AND pg_has_role(CURRENT_USER, n.nspowner, 'MEMBER')))
   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' \gexec
-- Tables, views, materialized views, foreign tables and free-standing sequences; sequences
-- of serial and identity columns follow their table.
SELECT format('ALTER %s %I.%I OWNER TO %I',
              CASE c.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                             WHEN 'S' THEN 'SEQUENCE' WHEN 'f' THEN 'FOREIGN TABLE' ELSE 'TABLE' END,
              n.nspname, c.relname, :'service')
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE c.relowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER)
   AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
   AND NOT EXISTS (SELECT 1 FROM pg_depend d
                    WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid
                      AND d.refobjsubid > 0 AND d.deptype IN ('a', 'i')) \gexec
SELECT format('ALTER ROUTINE %s OWNER TO %I', p.oid::regprocedure, :'service')
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE p.proowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER)
   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' \gexec
-- Enums, domains, ranges and stand-alone composite types (table row types follow the table).
SELECT format('ALTER TYPE %I.%I OWNER TO %I', n.nspname, t.typname, :'service')
  FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
 WHERE t.typowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER)
   AND (t.typtype IN ('e', 'd', 'r')
        OR (t.typtype = 'c' AND (SELECT relkind FROM pg_class WHERE oid = t.typrelid) = 'c'))
   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' \gexec
-- Schemas last: the administrative login needs them to reach the objects above.
SELECT format('ALTER SCHEMA %I OWNER TO %I', n.nspname, :'service')
  FROM pg_namespace n
 WHERE (n.nspowner = (SELECT oid FROM pg_roles WHERE rolname = CURRENT_USER)
        OR (NOT (SELECT rolsuper FROM pg_roles WHERE rolname = CURRENT_USER)
            AND pg_has_role(CURRENT_USER, n.nspowner, 'MEMBER')
            AND n.nspowner <> (SELECT oid FROM pg_roles WHERE rolname = :'service')))
   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema' \gexec
SELECT format('object %s owned by %s is not handed to %s', c.oid::regclass, r.rolname, :'service') AS warning
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_roles r ON r.oid = c.relowner
 WHERE r.rolname NOT IN (:'service', CURRENT_USER)
   AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
   AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema';
SELECT format('SET ROLE %I', :'service') \gexec
SELECT format('REVOKE CONNECT, CREATE ON DATABASE %I FROM SESSION_USER', :'service') \gexec
RESET ROLE;
