---
id: S55-T4
stage: 4
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on:
  - S55-T2
  - S55-T3
allowed_paths:
  - tests/functions/title-rules-parity.test.ts
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Add one test file that proves that rematch, measure and the NLI guard cannot drift apart: the same fixture table runs through all three call sites. Tests only; change no other file. If a call site disagrees, stop and report it as blocked (with the case names) instead of changing code.

## HARD RULE (acceptance criterion)

No specific book may appear in tests: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names. Fixtures come from `tests/functions/fixtures/title-rules-cases.ts`, or are invented with the same shape. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0; a FAIL line is blocking.

## Test (`tests/functions/title-rules-parity.test.ts`)

For every entry of `TITLE_CASES`:
- `titleMatches(work, candidate, { siblingTitles })` (scripts/lib/rematch.ts) equals `match`;
- `decideMissedTranslation` with fake providers (one Hebrew book by the agreeing author, NLI original = candidate, siblings from the case) reports missed iff `match`;
- `nliEnglishMismatch(work, candidate)` is true iff `verdict === "differ"`;
- `nliVerdict(work, candidate).verdict` equals `verdict`;
- `match === true` implies `verdict === "agree"` or `verdict === "unknown"`, never `differ`.

Also assert that the table covers every `TitleRule` value at least once.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

# Acceptance criteria

1. The test passes on the merged S55-T2 and S55-T3 code.
2. The HARD RULE check exits 0.
3. All verification commands pass.
