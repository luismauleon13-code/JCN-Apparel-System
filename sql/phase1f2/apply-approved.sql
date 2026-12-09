-- DO NOT EXECUTE without explicit schema-change approval from the user.
\ir local-guard.sql
\ir preflight.sql
DO $$ BEGIN
  IF to_regclass('public.jcn_studio_v2_artwork_manifests') IS NOT NULL
    OR to_regclass('public.jcn_studio_v2_review_keys') IS NOT NULL
    OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname LIKE 'jcn_studio_v2_%') THEN
    RAISE EXCEPTION 'Fresh installation required; inspect existing Studio objects';
  END IF;
END $$;
-- Candidate owns its BEGIN/COMMIT. Do not wrap this file in --single-transaction.
\ir ../jcn_studio_v2_phase1f1_COMPLETE_CANDIDATE.sql
\ir verify-catalog.sql
\ir inspect-readonly.sql
