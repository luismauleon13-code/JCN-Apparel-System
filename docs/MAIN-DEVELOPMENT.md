# JCN main-only development

The official source branch is `main`. Luis and Jover should use the same repository and pull the current main before editing. Use `git pull --ff-only origin main`; if it refuses, preserve local work and coordinate rather than force-pushing. Do not run `git reset --hard` on uncommitted work.

The production Supabase project is `jcn-system` (wxnhqntrydzzwzwrqghk). Do not use the old staging launch scripts or staging credentials. Existing migration/reference SQL and automated security tests may still contain historical staging references: do not execute them on the live database without reviewing dependencies, backup, permissions and rollback.

Frontend source lives in the root role folders (`admin`, `customer`, `Cashier`, `Inventory`, `graphic-designer`, `staff`, `shared`). `npm run build` copies source into `public/` for deployment. Edit source first and synchronize matching public assets; do not edit only a generated public copy. Preserve public-only assets until their references are audited.

Run `npm test` and `npm run build` before committing. Coordinate edits to the same files. Commit specific reviewed files and use `git push origin main`. Do not commit .env files or secrets. Verify the Vercel production deployment and use mock/read-only checks rather than experimental writes to production data.
