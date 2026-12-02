---
id: S69-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - tests/functions/relink-premigration.test.ts
  - tests/web/stale-rec-rows.test.mjs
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

The plan's rollout is: dry runs first, then the user applies the `link_changes` migration, then live. But `scripts/relink.ts` `loadWorks` always runs `select … from public.work_match_state` (about line 184). That table exists only after the migration, so today **every dry run against prod fails** with `relation "public.work_match_state" does not exist`.

Operator decisions, quoted:
- "S69 is approved as drafted. Also check, in the same task, that dry never depends on anything else from the migration: no `unlinked` enum literal in a query that would fail on the old enum (e.g. a filter `resolve_status = 'unlinked'` errors with 22P02 before the migration). Treat that the same way: dry with the old enum means no unlinked editions. Add a test for it."
- "Dry mode writes NO prod rows: an artifact only".
- "Rollout: dry mode first (it writes a report, not links), then a single user decision to switch it live."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (`scripts/relink.ts` only)

1. **Dry mode only:** when the `work_match_state` query fails with Postgres `42P01` (undefined_table), treat the state as empty: every work has no state, so incremental processes it. Record `"match_state": "absent"` in `report.json`. Any other error is rethrown, as today.
2. **Live mode:** unchanged. A missing table stays an error, and it is reported before any write. Live also checks, before building the plan, that `public.link_changes` and `public.work_match_state` exist. If they don't, it exits 2 with `live relink requires the link_changes migration` and makes no writes.
3. **The old enum (planner check, 2026-12-02):** today the dry path compares `'unlinked'` only in JavaScript (`scripts/lib/relink-plan.ts`) and puts no such literal in SQL. Keep it so:
   - no dry-mode SQL may contain an `unlinked` literal or parameter;
   - if a future dry query needs one, a `22P02` (invalid enum input) on it means "no unlinked editions", as above.
4. Nothing else changes.

## Also: guard for the S68 stale-rec check (operator, quoted)

"Make sure the new stale-rec test for recs.js also asserts the recs select string includes `work_id` inside editions(…) (in the new file, not the old one), so a future select change can't silently disable the check."

S68 merged without this assertion. In **`tests/web/stale-rec-rows.test.mjs` only**, add tests asserting:
- the select string passed by `loadStoredRecommendations` (`public/js/recs.js`) includes `work_id` inside the `editions ( … )` part;
- likewise for `loadGenreShelves` (`public/js/data.js`).

Use a stubbed client that records `.select(...)`. Don't touch `public/js/*` or any other test file.

## Tests (`relink-premigration.test.ts`; stubbed sql)

- **Dry:**
  - a stubbed state query that throws 42P01 → the run completes, every work is processed, and the report has `match_state: "absent"`;
  - a stubbed state query that throws another error → it's rethrown (the run fails, as today).
- **Live:** with the tables missing → exit 2 with the message, and zero write calls.
- **Old enum:** a dry run whose stubbed sql records every query's text and parameters → none contains `unlinked`. Also, a stubbed edition query that throws `22P02` → treated as no unlinked editions, if such a query exists. Otherwise assert the recorded-SQL check only.

All existing tests pass unedited.

## Contract

One line in the "Relink job" section: dry runs before the migration treat match state as absent; live requires the migration.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
