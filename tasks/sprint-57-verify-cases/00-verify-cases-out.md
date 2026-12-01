---
id: S57-T0
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/verify-fallback.ts
  - scripts/verify-localization.ts
  - scripts/lib/verify-cases.ts
  - tests/functions/verify-fallback-budget.test.ts
  - tests/functions/verify-cases.test.ts
  - tests/functions/fixtures/verify-cases/**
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

Two operator regression scripts on `main` hard-code real books:
- `scripts/verify-fallback.ts`: `EXPECTED_CASES`, `GUARD_CASES`, `NO_DECISION_CASES`, `OPTIONAL_CASES`. These hold real titles, authors and allowed/forbidden Hardcover ids.
- `scripts/verify-localization.ts`: `CASES`, plus the seed data around them (real titles, Hebrew titles, authors, Simania and Hardcover ids).

That breaks the hard rule "no specific book anywhere in code". Keep the scripts as a regression check, but move every real-book value out of the repository into an operator data file. Change no behaviour.

Facts checked by the operator (read-only grep, 2026-12-01):
- No app code (`supabase/functions/**`, `public/**`) imports or reads either script. They are used only by `package.json` (`verify:fallback`, `verify:localization`) and by `tests/functions/verify-fallback-budget.test.ts`, which imports `main`.
- Both scripts open the DB only with `openProdDb({ readOnly: true })` and never write.

## HARD RULE (acceptance criterion)

After this task, neither script nor any file in `allowed_paths` may contain a real title (English or Hebrew), author name, Simania id or Hardcover id. Fixtures use invented values of the same shape. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Changes

1. **Loader `scripts/lib/verify-cases.ts`.**
   - `loadVerifyCases<T>(name: "fallback" | "localization", deps?)` reads `${BOOKNOOK_VERIFY_CASES_DIR}/<name>.json`.
   - It validates the shape (see point 2) and returns the parsed value.
   - Errors:
     - env unset or file missing → throw `VerifyCasesMissing`, with a message naming the env variable and the expected file path. Never print file contents.
     - invalid JSON or a wrong shape → throw with the first offending path (e.g. `expected[3].title`).
   - `deps` (readTextFile, env) are injectable for tests. No network.
2. **JSON shapes.** These are exactly today's TypeScript types, serialised:
   - `fallback.json`: `{ expected: ExpectedCase[], guard: GuardCase[], no_decision: NoDecisionCase[], optional: OptionalCase[] }`.
   - `localization.json`: `{ cases: Array<{ hardcoverId: number, label: string, expectedSimania: number | null, seed: string | null }>, seeds: Record<string, Record<string, Record<string, unknown>[]>> }`.
     - `seed` names an entry in `seeds`, or is `null` for today's `buildDb: () => ({})`.
     - Each `seeds` entry is the resolved table object today's seed function returns, with the `edition({...})` calls already applied.
     - The script builds `new FakeDb(structuredClone(seeds[name]))`, or `new FakeDb({})` for `null`.
     - Today's named seed functions are removed.
   - The loader validates that every case `seed` exists in `seeds`.
   - Document both shapes in a short **Verify cases (S57)** contract paragraph, with the env variable name.
3. **Scripts.**
   - Replace the constant arrays and the seed with the loaded data.
   - Load lazily, only in the code paths that use the cases, so:
     - `--compare` and the budget-stop path never need the data file. The existing `verify-fallback-budget.test.ts` must pass unchanged, without the env variable set.
     - every other mode exits with a clear one-line error and a non-zero exit code (use the script's existing usage/error code convention; say which in the report) when the file is absent.
   - Everything else is unchanged: modes, output format, read-only DB access, provider calls.
4. **Tests (`tests/functions/verify-cases.test.ts`, fakes only, no network, no DB).**
   - Invented fixture files under `tests/functions/fixtures/verify-cases/` (`fallback.json`, `localization.json`) with two or three invented cases per array, ids of the same magnitude.
   - Tests cover:
     - load OK;
     - env unset → `VerifyCasesMissing` naming the variable;
     - file missing → `VerifyCasesMissing` naming the path;
     - wrong shape → an error naming the offending path;
     - the error message never contains fixture contents.

## Operator step (not part of the task)

Before this lands, the operator extracts the current arrays and seed from `origin/main` into `~/projects/book-discovery-plan/verify-cases/{fallback,localization}.json` (outside the repo), sets `BOOKNOOK_VERIFY_CASES_DIR`, and checks offline that the loaded cases deep-equal the old constants. The worker does not create or read that directory.

# Acceptance criteria

1. Neither script contains real-book data. Both `s55-check-diff.py` and `s55-check-diff.py --branch` show 0 FAIL on both files.
2. `verify-fallback-budget.test.ts` passes unchanged. The new loader tests pass.
3. With the data file absent, each case-using mode fails with one clear line naming `BOOKNOOK_VERIFY_CASES_DIR`.
4. No behaviour change when the data file is present: the same cases in the same order.
5. All verification commands pass.
