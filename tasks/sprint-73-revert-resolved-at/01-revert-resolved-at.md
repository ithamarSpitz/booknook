---
id: S73-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - scripts/relink-revert.ts
  - tests/functions/relink-resolved-at.test.ts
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

`relink-revert.ts` `applyChanges` restores `work_id` and `resolve_status`, but sets `resolved_at = now()`. `ensureResolved` retries `not_found` editions by `resolved_at` age (14 days). So a revert changes app behaviour for reverted rows. Revert must be exact.

Operator decision (2026-12-02), quoted: "resolved_at: not harmless. ensureResolved retries `not_found` editions older than 14 days by resolved_at, so a revert that sets now() changes app behaviour for reverted not_found rows. Make revert exact: live writes `resolved_at_before` into link_changes.evidence, and revert restores it (falling back to now() only for rows without it). It's a small follow-up (S73), before live, with a test."

Operator approval (2026-12-02), quoted: "S73 is approved as drafted. The in-UPDATE capture is a good way to keep the 3-statement contract. Make sure the FROM subquery is locked with the row (same simania_id predicate, and `for update` isn't possible in that form, so rely on the single-statement snapshot; that's fine for a single writer)."
- So the `old` subquery uses the same `simania_id` predicate as the UPDATE, and no `for update`.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never open a DB: stubbed sql only.

## Change

1. **`scripts/relink.ts` `applyRow`:**
   - **Capture the old value in the same UPDATE:** the edition's `resolved_at` before the change is read in the existing UPDATE statement itself, e.g. `update public.editions e set … from (select simania_id, resolved_at from public.editions where simania_id = …) old where e.simania_id = old.simania_id and <the existing guards> returning old.resolved_at as resolved_at_before`. **Keep the existing three statements per row, in the same order** (update, link_changes insert, state upsert). The existing test `"applyRow writes update, audit, and state together…"` counts exactly 3 queries per transaction and must pass unedited.
   - **Write it to link_changes:** the insert's `evidence` = the row's evidence plus `resolved_at_before` (ISO string or null).
   - **Stubbed results:** when the update result has no returned row with that field (as in the existing test's stub, which returns `{ count: 1 }`), store `resolved_at_before: null`.
   - **Guard and grants unchanged:** the stale-row guard (`count !== 1` → throw) is unchanged. The `relink_job` grants already cover this: SELECT on editions, and UPDATE on (work_id, resolve_status, resolved_at).
2. **`scripts/relink-revert.ts`:**
   - **Load the field:** `loadChanges` also selects `evidence`.
   - **`applyChanges`:** sets `resolved_at` to `evidence.resolved_at_before` when that key is present. An explicit null restores null. Only when the key is absent does it fall back to `now()`.
   - **The revert row's evidence:** `{ reverted_change_id, resolved_at_before: <the edition's resolved_at just before the revert> }`, captured the same way as in `applyRow`, so a revert of a revert is exact too.
   - The guards are unchanged.

## Tests (`tests/functions/relink-resolved-at.test.ts`; stubbed sql that records queries and returns rows)

- **applyRow:** the stub update returns `resolved_at_before` = an invented timestamp → the link_changes insert values contain evidence with that `resolved_at_before`. With the stub returning no row → `resolved_at_before: null`.
- **applyChanges:**
  - evidence with a timestamp → the update sets `resolved_at` to that timestamp;
  - evidence with an explicit null → sets null;
  - evidence without the key → `now()`, as today.
- **Revert evidence:** the revert row's evidence includes `reverted_change_id` and `resolved_at_before`.
- **Existing tests pass unedited**, including the 3-queries-per-row test and the existing revert tests.

## Contract

In the "Relink job" section: live records `resolved_at_before` in the evidence, and revert restores `resolved_at` exactly, falling back to now() only without it.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** the prod rehearsal (BEGIN … ROLLBACK, as relink_job) asserts that `resolved_at` after revert equals its value before.
