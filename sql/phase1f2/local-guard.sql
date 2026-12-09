-- Read-only identity check. Include first in EVERY local verification connection.
\set ON_ERROR_STOP on
DO $guard$
BEGIN
  IF current_database() IS DISTINCT FROM 'jcn_studio_v2_test'
     OR session_user IS DISTINCT FROM 'postgres'
     OR current_user IS DISTINCT FROM 'postgres'
     OR inet_server_addr() IS DISTINCT FROM '127.0.0.1'::inet
     OR inet_server_port() IS DISTINCT FROM 5432
     OR (current_setting('server_version_num', true)::integer BETWEEN 190000 AND 199999) IS DISTINCT FROM true THEN
    RAISE EXCEPTION USING ERRCODE = 'P0001', MESSAGE = 'PHASE1F2_WRONG_TARGET';
  END IF;
END;
$guard$;
SET statement_timeout = '20s';
SET lock_timeout = '10s';
SET search_path = pg_catalog, public;
