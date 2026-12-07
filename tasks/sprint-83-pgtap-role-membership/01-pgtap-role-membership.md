---
id: S83-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/tests/14_link_changes.sql
  - supabase/tests/15_relink_insert_editions.sql
  - tests/functions/pgtap-relink-role.test.ts
context:
  - architecture.testing
environment: null
verification:
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

The Dec 4 Release/Deploy run (47319848677) **failed at test-db**, so nothing was deployed. The error was `permission denied to set role "relink_job"` at `supabase/tests/14_link_changes.sql:33` and `15_relink_insert_editions.sql:12`.

The test DB user (`postgres` in the Supabase CLI test DB) isn't a **member** of `relink_job`. S76 added only `grant usage on schema extensions to relink_job`, which was needed but isn't enough.

Operator decision (2026-12-08), quoted: "S83 (tiny, worker, on main), tests only:
- in both files, inside the existing begin…rollback and before the first `set local role relink_job`, add `grant relink_job to current_user;` (rolled back with the test);
- if the local supabase `postgres` lacks admin on the role, use the role that does, but stay test-only: no migration, no prod change;
- extend the static test to assert the membership grant precedes the set role."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Never run `supabase test db`, `supabase db reset`, `npm run test:db`, `supabase start` or `supabase stop`.** CI is the check. **No migration** and no file under `supabase/migrations/`.

## Change

1. **In `supabase/tests/14_link_changes.sql` and `15_relink_insert_editions.sql`,** inside the existing `begin; … rollback;` and **before the first `set local role relink_job;`**, add `grant relink_job to current_user;` with a comment: test-only, rolled back by the final rollback; the test DB user isn't a member of relink_job.
   - Put it next to the existing S76 `grant usage on schema extensions to relink_job;` line.
   - **Admin on the role:** `relink_job` is created by the migration `20261203000100_link_changes.sql`, run by `postgres`. The Supabase CLI test DB is PostgreSQL **15** (`supabase/config.toml` `[db] major_version = 15`; don't edit it).
     - On PG15, a role with **CREATEROLE** may grant membership in any non-superuser role, and Supabase's `postgres` has CREATEROLE. So `grant relink_job to current_user;` is expected to work.
     - If the repo shows otherwise (e.g. relink_job is created as a superuser, or postgres lacks CREATEROLE in the migrations/seed), STOP and report rather than guessing another role.
2. **Extend `tests/functions/pgtap-relink-role.test.ts`:** for both files, assert that the membership grant `grant relink_job to current_user;` appears **before** the first `set local role relink_job;`, and **inside** begin…rollback.
   - Keep the existing S76 assertions **unedited**.
   - Also assert that no file in `supabase/migrations/` grants relink_job membership to postgres or any role (a static scan).

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge:** the operator pushes main; the planner watches the Deploy run's test-db, supabase and pages jobs.
