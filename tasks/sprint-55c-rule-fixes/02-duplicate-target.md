---
id: S55c-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S55c-T1
allowed_paths:
  - scripts/rematch-cached.ts
  - tests/functions/rematch-duplicate-target.test.ts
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

A dry run proposed the same Simania edition for two different works. One Hebrew book can be the translation of only one work, so such proposals must never be linked automatically.

Add a **duplicate-target guard** to `scripts/rematch-cached.ts`. It only reports: it never picks a winner and uses no tie-breaking heuristic (operator decision, 2026-12-01).

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names. Fixtures are invented, with the same shape as the real cases. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Changes

1. **Apply from a saved file (`--from`).** This is the route by which a dry run's proposals get applied.
   - Before the per-proposal loop, and before any DB write, count the distinct `book_id`s per `simania_id` in the file.
   - Every proposal whose `simania_id` appears with ≥2 distinct `book_id`s is skipped with reason `duplicate_target`, using the existing `skip(...)` output.
   - The existing `linked_elsewhere` check (the edition is already linked to a work in the DB) stays as it is. It already covers "already linked to a different work".
2. **Dry and direct runs (no `--from`).**
   - Keep a run-level map from `simania_id` to the first `hardcover_id` that proposed it.
   - When a different work proposes the same `simania_id`, that later proposal is not proposed or applied. It is emitted as a skipped line with `skipped: "duplicate_target"` and `duplicate_of: <first hardcover_id>`, and counted in the summary's `skipped`.
   - The run summary also gets `duplicate_targets: [{ simania_id, hardcover_ids: [...] }]`, empty when there are none.
   - The earlier proposal's output line is unchanged. A file applied with `--from` is protected by point 1 only if it contains both proposals, so in dry runs, keep emitting the later proposal's normal proposal line as well, followed by the skipped line. Then `--from` sees both and skips both. State this in the contract.
   - In direct `--apply` the earlier proposal may already be applied. Report that pair in `duplicate_targets` and never apply the later one. Do not undo the earlier one.
3. **Contract.** Add a **Duplicate targets (S55c)** paragraph: the reason name, the summary field, the dry-run output rule from point 2, and "no tie-breaking: a duplicated target is never auto-linked through `--from`".

## Tests (`tests/functions/rematch-duplicate-target.test.ts`, fakes only, no network, no DB)

- `--from` with two proposals for the same invented `simania_id` and different `book_id`s: both are skipped as `duplicate_target`, and nothing is written.
- `--from` with one proposal whose edition is already linked: still `linked_elsewhere` (unchanged).
- A dry run where two fake works resolve to the same invented `simania_id`:
  - the second gets a skipped line with `duplicate_of`;
  - the summary lists the pair;
  - both proposal lines are present in the output.
- A dry run with distinct targets: `duplicate_targets` is empty, and the output is unchanged from today.

# Acceptance criteria

1. The tests above pass. Existing rematch-cached tests pass unchanged.
2. No DB write happens for a `duplicate_target` proposal on any path.
3. The HARD RULE check exits 0, and all verification commands pass.
