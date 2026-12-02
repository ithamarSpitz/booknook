---
id: S74-T1
stage: 1
model_class: hard_worker
timeout_minutes: 75
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261204000100_relink_job_insert_editions.sql
  - supabase/tests/15_relink_insert_editions.sql
  - tests/functions/relink-insert-migration.test.ts
  - tests/functions/relink-new-editions.test.ts
  - scripts/relink.ts
  - scripts/relink-revert.ts
  - scripts/lib/relink-plan.ts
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

A prod rehearsal of the relink job's live path (2026-12-02) found that **134 of the 137 link rows** in the first full dry run point at Simania editions that aren't in `public.editions` yet.
- Rematch's apply inserts such an edition first (`insertEdition` in `scripts/rematch-cached.ts`, about line 376, when `!proposal.existed`).
- The relink job's `applyRow` only UPDATEs, so a live run would throw "stale relink row" on the first new edition.
- `relink_job` has no INSERT on editions.

Operator decision (2026-12-02), quoted: "S74 is approved, points 1, 2, 3 (insert only) and 5, with one change: **no DELETE grant for relink_job at all.**
- Revert of an inserted edition: restore work_id = null and set status `unlinked` (never retried by the old matcher), with `edition_inserted_reverted: true` in the revert row's evidence. The edition row stays as an orphan Hebrew record. That's harmless and needs no FK case: a user who shelved it keeps it.
- The writer role never gets DELETE on any table. Add that to the static migration test: no `grant delete` and no `for delete` policy.
- The insert: column grant only for the insertEdition columns plus resolve_status; policy `editions_insert_relink_job` TO relink_job WITH CHECK (work_id is null), so the insert itself can't link. The link only happens in the guarded update that follows, in the same tx."

Earlier rulings still apply, quoted: "role-specific RLS policies `TO relink_job` … Never BYPASSRLS, and no policy may widen anything for anon/authenticated."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Never run** `supabase db reset`, `supabase start`/`stop` or `npm run test:db`. The migration is applied by the planner, not by this task. Tests never call providers or a DB.

## Change

1. **Migration `supabase/migrations/20261204000100_relink_job_insert_editions.sql`** (new file; the S67 migration is not edited). Idempotent, as in S67:
   - **Insert grant:** `grant insert (simania_id, resolve_status, title, author, translator, publisher, series, category, year, pages, description, cover_url, simania_rating, simania_rating_count, details_at) on table public.editions to relink_job;` This is exactly rematch's `insertEdition` column list. **No `work_id`** in the grant.
   - **Insert policy:** `editions_insert_relink_job` on `public.editions` **for insert TO relink_job with check (work_id is null)`. Create it through a `pg_policies` existence check.
   - **Nothing else:**
     - no DELETE grant;
     - no `for delete` policy;
     - no `bypassrls`;
     - no change for anon/authenticated;
     - no existing policy altered or dropped.
2. **Planner (`scripts/lib/relink-plan.ts`):**
   - A link plan row carries `existed: boolean` (from `MatchResult.proposal.existed`).
   - When `existed` is false, it also carries `edition`: the proposal's edition fields for exactly the insert columns above.
   - These go to `plan.jsonl`, the artifact only. Counts and the brake are unchanged.
3. **`scripts/relink.ts` `applyRow`:**
   - **New edition** (`row.existed === false`): as the **first** statement in the same transaction, `insert into public.editions (<the columns above>) values (…, resolve_status 'pending') on conflict (simania_id) do nothing`. Then come the existing guarded update, the link_changes insert and the state upsert, unchanged. The link_changes evidence adds `edition_inserted: true`.
   - **Other rows** (`existed` true or absent): keep today's exact 3 statements. The existing test "applyRow writes update, audit, and state together…" must pass unedited.
4. **`scripts/relink-revert.ts` `applyChanges`:** for a change whose evidence has `edition_inserted: true`, the revert:
   - sets `work_id = null`, `resolve_status = 'unlinked'` and `resolved_at` = the captured `resolved_at_before`, as in S73;
   - uses the same guard (current work and status equal the change's after-values);
   - writes the revert row with `status_after 'unlinked'` and evidence `{ reverted_change_id, resolved_at_before, edition_inserted_reverted: true }`;
   - **never deletes**.
   Other rows revert exactly as today.
5. **pgTAP `supabase/tests/15_relink_insert_editions.sql`** (written, not run here):
   - as `relink_job`, inserting an edition with `work_id` null adds exactly 1 row (`is()` on a count);
   - inserting with a non-null `work_id` fails;
   - `relink_job` has no DELETE privilege on any public table: `is()` on a count of `has_table_privilege('relink_job', c.oid, 'DELETE')` over public tables = 0;
   - anon/authenticated can't insert into editions (the same result as before).

## Tests

- **`tests/functions/relink-insert-migration.test.ts`** (static; reads **both** relink migration files, `20261203000100_link_changes.sql` and the new one):
  - no `grant delete`, no `for delete` and no `bypassrls` (case-insensitive);
  - every `create policy` is `TO relink_job` only;
  - the insert grant's column list has no `work_id`;
  - the insert policy has `with check (work_id is null)`.
- **`tests/functions/relink-new-editions.test.ts`** (stubbed sql that records statements):
  - **New edition:** a plan row with `existed: false` → 4 statements in order (edition insert, guarded update, link_changes insert with `edition_inserted: true`, state upsert), in one transaction;
  - **Existing edition:** `existed: true` → today's 3;
  - **Planner:** carries `existed` and `edition` for a new-edition proposal, with no `edition` for an existing one;
  - **Revert:** of an `edition_inserted` change → an update to work_id null and `unlinked`, evidence `edition_inserted_reverted: true`, and no delete statement anywhere.
- **All existing tests pass unedited.**

## Contract

In the "Relink schema" and "Relink job" sections:
- the insert grant and policy, and that there is no DELETE;
- new-edition apply;
- revert of inserted editions → `unlinked` orphan.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - the migration rehearsal in a rolled-back tx → apply → read-only re-assert → history row;
   - then the live-path rehearsal as relink_job with 3 rows including ≥ 2 new editions: insert → link → revert → unlinked.
