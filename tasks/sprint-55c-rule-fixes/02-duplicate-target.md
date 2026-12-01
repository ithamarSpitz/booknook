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
  - tests/functions/rematch-recheck.test.ts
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
2. **Dry and direct runs (no `--from`).** Operator rule (2026-12-01), verbatim: "on every route, apply NEITHER proposal of a duplicate_target pair." The first proposal never wins by order; that would be tie-breaking.
   - Keep a run-level map from `simania_id` to the set of `hardcover_id`s that proposed it.
   - **Dry run.** Emit every proposal line as today, so a later `--from` sees both proposals of a pair and skips both. After all works, emit one skipped line per member of every pair, with `skipped: "duplicate_target"` and `duplicate_of: [<the other hardcover_ids>]`, and count them in the summary's `skipped`. The summary gets `duplicate_targets: [{ simania_id, hardcover_ids: [...] }]` **only when there is at least one pair**. With no duplicates the field is omitted, so the output stays byte-identical to today, and existing exact-summary tests (e.g. `rematch-cached.test.ts`) pass unchanged. Planner clarification, 2026-12-01: this resolves a contradiction in the first version of this brief.
   - **Direct `--apply`.** It must know every duplicate before writing anything:
     - **Preferred: two phases.** Phase 1 resolves all works and collects the proposals, with no DB write. Phase 2 drops every proposal of every duplicate_target pair (all members) and applies the rest. The dropped ones are reported as above.
     - **If two phases don't fit the current streaming apply** (resume, incremental, concurrency): direct `--apply` refuses, i.e. exits non-zero before or without any write, whenever any duplicate_target exists in the run. It prints one line pointing to the route "dry run → `--apply --from <file>`". If even that detection would come after a write, then direct `--apply` must collect first anyway.
     - Report which variant you implemented, and why.
3. **Deterministic order.** The end-of-run `duplicate_target` lines and the `duplicate_targets` summary list are sorted by `simania_id`, then `hardcover_id`. `--concurrency 1` and `--concurrency N` output must stay byte-identical, with or without duplicates.
4. **Planner change to an existing test (operator decision, 2026-12-01).** `tests/functions/rematch-recheck.test.ts` gives every fake work the same fake Simania id (`matchHebrewBook` → 101, `searchBooks` → [101]). That is a fixture shortcut, and under this guard it turns the recheck tests' works into a duplicate group.
   - The ONLY permitted change in that file: the fakes give each work its own Simania id, keyed by work id (e.g. 100 + work id). A literal 101 in an assertion may follow the per-work id.
   - Every other assertion stays exactly as it is, including the line counts and the `proposals`/`skipped` summaries.
   - List each touched line in the report.
5. **Contract.** Add a **Duplicate targets (S55c)** paragraph: the reason name, the summary field, the dry-run output rule from point 2, the direct `--apply` behaviour, and "no tie-breaking: no proposal of a duplicated target is ever auto-linked, on any route".

## Tests (`tests/functions/rematch-duplicate-target.test.ts`, fakes only, no network, no DB)

- `--from` with two proposals for the same invented `simania_id` and different `book_id`s: both are skipped as `duplicate_target`, and nothing is written.
- `--from` with one proposal whose edition is already linked: still `linked_elsewhere` (unchanged).
- A dry run where two fake works resolve to the same invented `simania_id`:
  - both proposal lines are present in the output;
  - BOTH get a skipped `duplicate_target` line with `duplicate_of`;
  - the summary lists the pair.
- Direct `--apply` with such a pair (fake DB): neither proposal is written. Under the two-phase variant, the other proposals of the run are written. Under the refuse variant, nothing is written, the exit code is non-zero and the pointer line is printed.
- A dry run with distinct targets: no `duplicate_targets` field, and the output is unchanged from today.
- With a duplicate pair present: `--concurrency 1` and `--concurrency 3` output is byte-identical, including the end-of-run `duplicate_target` lines and the summary. This proves the sorting rule, rather than assuming it.

# Acceptance criteria

1. The tests above pass. Existing rematch-cached tests pass unchanged, except the permitted fake-id change in `rematch-recheck.test.ts`.
2. No DB write happens for a `duplicate_target` proposal on any path.
3. The HARD RULE check exits 0, and all verification commands pass.
