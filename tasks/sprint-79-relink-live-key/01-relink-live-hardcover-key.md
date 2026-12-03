---
id: S79-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - scripts/relink-revert.ts
  - tests/functions/relink-live-hardcover-key.test.ts
  - tests/functions/relink-revert-preview.test.ts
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

**Two live relink runs (2026-12-03) were stopped by the brake with 0 writes**, both for the same deterministic reason.

The matcher's Hardcover search (`supabase/functions/_shared/hardcover.ts`, about line 34) reads `HARDCOVER_API_KEY` from the **process env only**. Only `loadOperatorEnv()` (`scripts/lib/prod-db.ts`, about lines 66–71) puts it there, and `openProdDb` calls that.

- **Dry mode** opens the DB through `openProdDb`, so it has the key.
- **Live mode** connects through `connectLive` (`scripts/relink.ts`, about line 742). That path reads only the DB credentials and never sets the key.
  - Every matcher Hardcover search then throws "HARDCOVER_API_KEY is not configured".
  - `catalog.ts` `tryMatch` records each throw as a "hardcover" failure.
  - In both live runs, the same 83 works failed.
- The budget probe (`scripts/lib/hardcover-budget.ts`, about lines 18–32) reads the key from the file itself, which hid the bug.

Operator decisions (2026-12-03), quoted: "S79 as proposed (live loads HARDCOVER_API_KEY from the env file, plus the test), queued FIRST, before S75's retry and S78." and "Also fold the revert dry-preview status display fix into S79."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Secrets:** never log, print or write the key's value anywhere, including errors, the report and test output. Tests use an invented placeholder key.

## Change 1 (`scripts/relink.ts`)

**In live mode, before planning starts** (before the first matcher call), if `HARDCOVER_API_KEY` is absent or blank in the process env:
- read it from `BOOKNOOK_ENV_FILE` through the existing `readEnvFile` dependency (the same parsing as `resolveLiveCredentials`);
- set it into the process env through an injectable env setter (a new `RelinkDeps` member, defaulting to `Deno.env.set`), so tests can observe it.

**Failure cases:**
- If the key is still missing or blank after that: print `"HARDCOVER_API_KEY is missing from BOOKNOOK_ENV_FILE."` (no value), exit non-zero, and make **no DB connection**. This mirrors `loadOperatorEnv`'s message.
- If the key is already set in the process env, leave it unchanged.

**What stays unchanged:**
- dry mode (it already gets the key via `openProdDb`);
- the brake, the budget and the credential rules from S71;
- no other file is edited, apart from Change 2.

## Change 2: the revert preview's status display (`scripts/relink-revert.ts`)

**The bug:** the per-row preview line printed by `relink:revert` (about lines 176–183) shows `status_after: row.status_before`. For a change whose evidence has `edition_inserted: true`, `applyChanges` actually sets `unlinked` (about lines 83–96), so the preview misreports what apply would do. In the first live run, 146 rows showed `pending`.

**Change:** the preview's `status_after` uses **the same status decision as `applyChanges`**: `unlinked` for `edition_inserted` rows, `status_before` otherwise. Factor it into one shared helper so the two can't drift.

**Unchanged:**
- display only: what `applyChanges` writes, its guards and its evidence;
- the summary line;
- the row order.

**Test (`tests/functions/relink-revert-preview.test.ts`; stubbed `loadChanges`, no DB):**
- a dry revert of one `edition_inserted` change and one ordinary change → the preview lines show `unlinked` and the ordinary `status_before`, respectively;
- `applyChanges` (stubbed sql) writes the same status the preview showed, for both rows.

## Tests (`tests/functions/relink-live-hardcover-key.test.ts`; stubbed deps, no DB, no network)

- **Key only in the env file:** live mode, with the process env lacking `HARDCOVER_API_KEY` and an env file (stub `readEnvFile`) containing an invented key → the setter is called with that key **before** the planner or the first matcher dependency runs (record the call order).
- **Key already in the process env:** live mode → the setter is not called.
- **Key missing from both:** live mode → the error message, a non-zero exit, and `connectLive` never called.
- **Dry mode:** the setter is never called (unchanged).
- No test output contains the placeholder key's value except where it's asserted directly.
- **All existing tests pass unedited**, including `relink-env-file.test.ts` and `relink-budget.test.ts`.

## Contract

In the "Relink job" section:
- live mode loads `HARDCOVER_API_KEY` from `BOOKNOOK_ENV_FILE` when absent, matching dry mode;
- the revert preview shows the status apply would set.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** the next live run is launched **without** a pre-exported key, and its re-plan has 0 `"HARDCOVER_API_KEY is not configured"` failures. Its plan rows equal the reference dry run's, within the brake.
