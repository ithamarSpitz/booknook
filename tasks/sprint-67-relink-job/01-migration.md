---
id: B1-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261203000100_link_changes.sql
  - supabase/tests/14_link_changes.sql
  - tests/functions/link-changes-migration.test.ts
  - supabase/functions/_shared/types.ts
  - public/js/contract.js
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Approved relink plan (`runs/relink-plan.md`), part (b): the schema the relink job writes in **live** mode.

**This migration is written and reviewed here, but never applied by the harness or the planner.** Merge to main and deploy are the user's (plan, "Approvals the user must give", item 1).

Operator decisions (2026-12-02), quoted:
- "Unlink status: a new `unlinked` enum value in the same migration, which ensureResolved doesn't retry."
- "Only the relink job may move a work out of `unlinked`, and only by the shared decision under a newer MATCHER_VERSION."
- "my recommendation to the user is a narrow job role (UPDATE only editions.work_id/status and the per-work matcher state, INSERT only on link_changes, SELECT as needed), created by a migration, with the password set by the user, like the read-only role. … the user decides."
- "Dry mode writes NO prod rows … link_changes is written only in live mode."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Never run** `supabase db reset`, `supabase start`/`stop` or `npm run test:db`. The pgTAP file is run later by the user.

## Change (one migration file)

1. **Enum:** `alter type public.resolve_status add value if not exists 'unlinked';`
**Idempotent where Postgres allows (review finding):** `create table if not exists`, `create index if not exists`; create policies and triggers guarded by `drop … if exists` only for objects this migration itself creates, or by a `pg_policies`/`pg_trigger` existence check; the role in a `do $$ … if not exists` block.

2. **Table `public.link_changes`:**
   - **Columns:**
     - `id bigint generated always as identity primary key`;
     - `simania_id integer not null references public.editions(simania_id)`;
     - `work_id_before uuid null`, `work_id_after uuid null`;
     - `status_before public.resolve_status not null`, `status_after public.resolve_status not null`;
     - `action text not null check (action in ('link','unlink','relink'))`;
     - `rule text not null`;
     - `route text null`;
     - `evidence jsonb not null default '{}'`;
     - `matcher_version integer not null`;
     - `run_id text not null`;
     - `created_at timestamptz not null default now()`.
   - **Append-only:** a trigger rejects UPDATE and DELETE.
   - **RLS:** enabled, with no policies for `anon`/`authenticated`, so users can't read it.
   - **Index:** on `(run_id)`.
3. **Per-work matcher state:** a side table `public.work_match_state (work_id uuid primary key references public.works(id) on delete cascade, matcher_version integer not null, matched_at timestamptz not null)`. RLS is enabled with no user policies. The `works` schema is unchanged.
4. **Job role, recommended and the user decides:** `create role relink_job nologin;` (the user sets a login and password later, as for the read-only role). Grants:
   - `SELECT` on `works`, `editions`, `author_names`, `authors` and `link_changes`;
   - `UPDATE (work_id, resolve_status, resolved_at)` on `editions`;
   - `INSERT` on `link_changes`;
   - `SELECT, INSERT, UPDATE` on `work_match_state`. SELECT is needed because an UPDATE … WHERE work_id = … and an upsert read the row. Planner fix after two reviews; within the ruling's "SELECT as needed".
   - `USAGE` on the identity sequence;
   - **nothing on** `shelf_books`, `shelves`, `book_events`, `recommendations` or `profiles`.
   - Wrap it in `do $$ … if not exists (select 1 from pg_roles where rolname='relink_job') …`.
   - **RLS, per operator ruling (2026-12-02), quoted:** "role-specific RLS policies `TO relink_job` (SELECT on the read tables; UPDATE on editions limited by the column grants; INSERT on link_changes; INSERT/UPDATE on work_match_state). Never BYPASSRLS, and no policy may widen anything for anon/authenticated."
     - One policy per table and command, each `TO relink_job` only (a single role, never a role list). No existing policy is altered or dropped.
     - The policy set must cover every command the role uses: SELECT on works, editions, authors, author_names, link_changes and work_match_state; UPDATE on editions; INSERT on link_changes; INSERT and UPDATE on work_match_state.
     - **Why not copy the reader role (S56), which does have BYPASSRLS:** the operator, quoted: "it's SELECT-only and needs to read every row to measure, so bypassing RLS widens what it can read, not what it can write. The write role is different: a bypass there would let a leaked password change any row its grants allow." So: **no `bypassrls` anywhere in this migration.**
5. **Types:** add `'unlinked'` to the `resolve_status` union in `_shared/types.ts` and the JSDoc in `public/js/contract.js`. Nothing else in the app changes here; B1-T3 handles the readers.

## Tests

- **`supabase/tests/14_link_changes.sql` (pgTAP; written, not run here):**
  - the enum has `unlinked`;
  - `link_changes` rejects UPDATE and DELETE;
  - as `relink_job` (`set local role`), an UPDATE of one edition's `work_id` changes **exactly 1 row**, proved with `results_eq`/`is()` on the row count and the new value, never `lives_ok` alone;
  - an UPDATE of `editions.title` fails (column grant);
  - an INSERT into `link_changes` adds exactly 1 row (`is()` on a count);
  - an INSERT of one `work_match_state` row adds exactly 1 row, and an UPDATE of it changes exactly 1 row (`is()` on counts for both; no bare statements);
  - `relink_job` can neither read nor update `shelf_books` (`throws_ok` 42501 for both);
  - `relink_job` is not BYPASSRLS (`is((select rolbypassrls from pg_roles where rolname='relink_job'), false)`);
  - for `anon`/`authenticated`, nothing new is visible or writable: they can't select, insert into or update `link_changes` or `work_match_state` (assert each as a denial or 0 rows), and they can't update `editions.work_id` (the same result as before the migration);
  - `authenticated` can't select `link_changes`.
- **`tests/functions/link-changes-migration.test.ts` (deno, static):** reads the migration file and asserts that it contains no `bypassrls` (case-insensitive), and that every `create policy` names exactly one role, `relink_job`: parse the `to <roles>` list and reject any other role or a comma list, for example `to relink_job, authenticated`. It also asserts that it has no `alter policy`, and no `drop policy` except an `if exists` on a policy this file creates.
- **All existing deno tests pass unedited**, and the types compile.

## Contract

A "Relink schema" section: the table, the state table, the role and its grants, and the `unlinked` status meaning ("set only by the relink job's unlink; never retried by `ensureResolved`").

# Acceptance criteria

1. As above. The SQL is idempotent where Postgres allows it.
2. The HARD RULE check exits 0, and the deno verification passes.
3. Not applied anywhere by this task. The user runs `test:db` and deploys.
