---
id: S55-T6
stage: 5
model_class: worker
timeout_minutes: 60
review: true
allow_protected: false
depends_on:
  - S55-T4
allowed_paths:
  - tests/functions/dictionary-contradictions.test.ts
  - tests/functions/dictionary.test.ts
  - tests/functions/measure-links.test.ts
  - tests/functions/rematch-cached.test.ts
  - tests/functions/rematch-failure-detail.test.ts
  - tests/functions/rematch-hebrew.test.ts
context:
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py --modified-tests
  - python3 /home/ubuntu/operator/s55-check-diff.py --branch
---

# Goal

This is the final gate of S55: the hard rule "no specific book anywhere" must hold for every test file this branch modifies, including lines that were already on `main`. Tests only; change no code.

Run `python3 /home/ubuntu/operator/s55-check-diff.py --modified-tests` to list the exact FAIL lines (27 today). They are in:
- `dictionary-contradictions.test.ts`
- `dictionary.test.ts`
- `measure-links.test.ts`
- `rematch-cached.test.ts`
- `rematch-failure-detail.test.ts`
- `rematch-hebrew.test.ts`

In those files, replace every flagged real title (English or Hebrew), Simania or Hardcover id, and author name with invented values of the same shape:
- same word count and script;
- the same structure (series name plus subtitle, "X and Y", a Hebrew form with a dash or gershayim);
- an id of the same magnitude.

Change values consistently within each test, so every test keeps its exact meaning and assertions. Where a test relies on a real dictionary gloss or a real word relationship (e.g. a Hebrew word and its English gloss), invent a pair with the same relationship, and keep the fake gloss data consistent with it.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Also stop if a test's meaning cannot survive the replacement; report which test and why.

# Acceptance criteria

1. `s55-check-diff.py --modified-tests` and `s55-check-diff.py --branch` both exit 0 (no FAIL lines). Report the remaining WARN lines; generic one-word words are fine.
2. Every test in the six files still passes, with the same number of tests and assertions as before.
3. No file outside `allowed_paths` changes.
4. All verification commands pass.
