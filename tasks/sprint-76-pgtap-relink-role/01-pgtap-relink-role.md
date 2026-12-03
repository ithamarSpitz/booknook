---
id: S76-T1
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

`supabase/tests/14_link_changes.sql` and `15_relink_insert_editions.sql` call pgTAP functions (`results_eq`, `is`, `throws_ok`) while `set local role relink_job` is active. pgTAP lives in the `extensions` schema.

On the real database, `extensions` grants USAGE only to postgres, anon, authenticated and service_role (planner, read-only check on prod, 2026-12-02: `has_schema_privilege('relink_job','extensions','USAGE') = false`). So in CI's test-db job (release.yml, `npx supabase test db`), these calls fail with "permission denied for schema extensions". That blocks the release.

Operator plan (2026-12-02), quoted: "NOTE: release.yml's test-db job runs pgTAP 14 and 15 in CI for the first time. Read them once more for anything that assumes prod data."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Never run** `supabase db reset`, `supabase start`/`stop`, `supabase test db` or `npm run test:db`. CI runs them.

## Change (the two pgTAP files only; no migration)

In each file, right after `create extension if not exists pgtap …` and **before** any `set local role relink_job`, add `grant usage on schema extensions to relink_job;` with a comment: test-only, inside the test's own transaction and rolled back by its final `rollback;`, so it never reaches a real database. It's needed because pgTAP's functions live in `extensions`.

Nothing else changes: every assertion, role switch and expected value stays as it is.

## Test (`tests/functions/pgtap-relink-role.test.ts`, static)

- For both files: the first `set local role relink_job` comes after a `grant usage on schema extensions to relink_job`.
- The file starts with `begin;` and ends with `rollback;`.
- No migration file grants `extensions` usage to `relink_job`; the grant is test-only.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and the verification passes.
3. Verified for real by CI's test-db job on the release.
