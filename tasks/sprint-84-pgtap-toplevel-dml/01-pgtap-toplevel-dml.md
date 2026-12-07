---
id: S84-T1
stage: 1
model_class: worker
timeout_minutes: 45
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

After S83, Deploy run 47937573710 still fails at **test-db**. `SET ROLE relink_job` now passes, but the test SQL itself is invalid. These two files have never run anywhere:
- `14_link_changes.sql:66` and `15_relink_insert_editions.sql:23`: `WITH clause containing a data-modifying statement must be at the top level`.

PostgreSQL allows a data-modifying CTE only at the top level of a statement. The current files put `with x as (insert/update … returning 1) select count(*) from x` **inside** a scalar subquery passed to pgTAP `is(...)`, or as the text of `results_eq(...)`, which pgTAP runs in a cursor where DML CTEs aren't allowed either.

Operator decision (2026-12-08), quoted: "Rewrite those statements so every insert/update runs at top level. For example: do the DML first (top-level, or via `lives_ok($$ ... $$)` / `throws_ok` with the statement as text), then assert with plain selects. Keep each test's intent and its count unchanged, and quote the original assertions in the brief." Also: "No migrations, no prod."

## The original assertions (keep their intent and count; 5 in total)

1. `14_link_changes.sql` ~line 38–48, **results_eq**, "the relink role updates exactly one edition":
   `results_eq($$with changed as (update public.editions set work_id = '41000000-…-0002', resolve_status = 'unlinked', resolved_at = now() where simania_id = 0 returning 1) select count(*)::bigint from changed$$, $$values (1::bigint)$$, 'the relink role updates exactly one edition')`
2. `14_link_changes.sql` ~line 55–66, **is**, "the relink role appends exactly one link change":
   `is((with added as (insert into public.link_changes (simania_id, work_id_before, work_id_after, status_before, status_after, action, rule, route, evidence, matcher_version, run_id) values (0, '…-0001', '…-0002', 'pending', 'unlinked', 'unlink', 'synthetic_rule', 'synthetic_route', '{}', 2, 'live-test') returning 1) select count(*) from added), 1::bigint, …)`
3. `14_link_changes.sql` ~line 68–74, **is**, "the relink role inserts exactly one matcher state": an insert into `work_match_state` (work `…-0002`, version 2).
4. `14_link_changes.sql` ~line 75–82, **is**, "the relink role updates exactly one matcher state": an update of `work_match_state` set matcher_version = 3 for work `…-0002`.
5. `15_relink_insert_editions.sql` ~line 16–23, **is**, "the relink role inserts exactly one unlinked edition": an insert into editions (920001, 'pending', 'Synthetic inserted edition').

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. **Every other assertion** in both files (throws_ok permission checks, privilege checks, finish/rollback) stays **byte-for-byte**.

**No migration.** Nothing under `supabase/migrations/`, and no prod.

## Change

For each of the 5 assertions, keep the **same role context** (still under `set local role relink_job`), the same statement and the same description. Turn it into a top-level DML plus an assertion that proves "exactly one row":
- Run the DML **at top level**. Either:
  - `lives_ok($$<insert/update without CTE>$$, '<description>: runs')`, followed by an `is(...)` with a **plain select** proving exactly one row was affected. Use a predicate unique to the synthetic row, e.g. `select count(*) from public.link_changes where run_id = 'live-test' and simania_id = 0` = 1; or
  - a top-level `with x as (… returning 1) select is(count(*), 1::bigint, '<description>') from x;`, which **is** allowed because the CTE is at the top level of the outer statement. **This form is preferred:** one assertion, the same count, the same description.
- **Plan counts:** the files use `no_plan()`. Keep the same number of assertions per file where possible. If `lives_ok` + `is` adds one, that's acceptable, but say so in the report.
- **The update assertions (1, 4)** must still prove that exactly one row was updated, not just that the final state is right. The top-level CTE form does this directly.
- **The privilege-failure assertions** that are already `throws_ok($$…$$)` with plain DML text stay as they are.

## Local pgTAP run

The operator's decision permits `npx supabase db start` + `npx supabase test db` locally for this task, and asks for all pgTAP files green (not just 14/15) with the full TAP summary reported.
- **Current blocker:** the `ubuntu` user can't reach the Docker daemon (`permission denied … /var/run/docker.sock`; not in the `docker` group).
- **If `docker info` succeeds at run time,** run `npx supabase db start` then `npx supabase test db`, and report the full TAP summary. Never run `supabase stop`, `db reset`, or edit `config.toml`.
- **If Docker is still unavailable,** don't attempt sudo or any workaround. Say so in the report; CI is then the check.

## Static test (`tests/functions/pgtap-relink-role.test.ts`)

Add a check: in every `supabase/tests/*.sql` file, no `with … as (insert|update|delete …)` appears **inside parentheses or inside a pgTAP `$$…$$` string**, i.e. data-modifying CTEs only at the top level. A simple heuristic is fine; document it. Keep the S76/S83 assertions unedited.

# Acceptance criteria

1. As above: the 5 assertions are rewritten with the same intent; every other line in both files is unchanged.
2. The HARD RULE check exits 0, and all verification commands pass.
3. The local pgTAP summary, if Docker was available; otherwise CI, after the operator pushes main.
