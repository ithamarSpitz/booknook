---
id: A1-T2
stage: 2
model_class: hard_worker
timeout_minutes: 75
review: true
allow_protected: true
depends_on:
  - A1-T1
allowed_paths:
  - supabase/functions/_shared/match/**
  - scripts/rematch-cached.ts
  - tests/functions/match-work.test.ts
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

The relink job (B1) and later add-book (A2) need rematch's **per-work decision** as a function. Today it lives inline in `scripts/rematch-cached.ts` `main`, inside the `processWork` closure (about lines 1631–2000):
- the candidate routes;
- the dictionary route;
- the author_books decision;
- the author checks;
- `nliEnglishMismatch`;
- the skip-reason priority.

The run-level duplicate guard is at about line 2208.

This task extracts both, with **no behaviour change**.

Approved plan, quoted: "so add-book and the relinker use ONE implementation."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. **`_shared/match/match-work.ts`:**
   - `matchWork(work, deps): Promise<MatchResult>`. It holds the decision part of `processWork`, from `findCandidates` through the computation of the proposal or the skip reason.
   - **`MatchResult`:**
     - `{ proposal: { simania_id, edition, existed, via, status, book } | null }`;
     - `skipped` (today's reason values and priority);
     - `evidence` (EvidenceClass);
     - `failures`;
     - **`route`:** `"forward" | "reverse" | "dictionary" | "author_books"`, plus, for author_books, `"page" | "nli" | "names"` = which bridge or name source produced it. This is additive, for the relink report's "route" column.
   - **`deps`:** everything the block uses today, injected (search, NLI, Wikidata, page provider, NLI author, hebrewNames, DB lookups as functions). No DB client and no file I/O inside.
2. **`_shared/match/duplicates.ts`:** the run-level duplicate guard (today about line 2208, `duplicateIds`) as a pure function over a run's proposals.
3. **`scripts/rematch-cached.ts`:**
   - `processWork` calls `matchWork` and keeps everything run-level: tallies, output lines, run history, the apply path, budget and page stops.
   - The output lines, summary and exit codes are **byte-for-byte as today**. `route` doesn't appear in today's lines unless already present.

## Tests

- **`match-work.test.ts`:**
  - `matchWork` on invented fixtures for each route gives the same proposal or skip as `main` on the same stubs;
  - `route` is set correctly for page, NLI and names;
  - the duplicate helper equals today's guard.
- **All existing rematch tests pass unedited**, including S64 `rematch-page-nli` and S65 `rematch-s65`.

## Contract

The rematch section: `matchWork` / `MatchResult` / `route`.

# Acceptance criteria

1. No behaviour change: all existing tests pass unedited.
2. The HARD RULE check exits 0.
3. **Post-merge, run by the planner:** a dry rematch over the S65 211-id corpus is identical to before the task, line for line apart from run ids.
