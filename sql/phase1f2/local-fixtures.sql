-- Retained reference only. No role creation, role changes, or schema grants.
-- Existing fixture tables and roles must already satisfy the read-only preflight.
-- PUBLIC grants are checked directly in the ACL catalog; anon/authenticated test denial.
\ir local-guard.sql
\ir preflight.sql
