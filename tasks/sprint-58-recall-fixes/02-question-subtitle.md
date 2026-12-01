---
id: S58-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S58-T1
allowed_paths:
  - scripts/lib/title-rules.ts
  - tests/functions/fixtures/title-rules-cases.ts
  - tests/functions/title-rules-question.test.ts
  - docs/contract.md
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

`sameOrSubtitle` treats `:` `,` `(` ` - ` ` – ` as a main/subtitle boundary, but not a sentence-ending `?` or `!` followed by more words. A work title shaped "<Question?> <more words>" therefore does not agree with an original recorded as just "<Question?>". That is a known recall loss found in the S57p measure rerun.

Operator decision (2026-12-01): "treat a sentence-ending "?" or "!" followed by more words as a subtitle boundary in sameOrSubtitle, like ":"."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (sameOrSubtitle only)

Inside `sameOrSubtitle`, split each title at the leftmost of:
- the existing `SPLIT` match;
- a `?` or `!` followed by whitespace and then a letter (`/[?!]\s+(?=\p{L})/u`).

The `?`/`!` stays with the main part, and the rest is the tail. Everything else in `sameOrSubtitle` is unchanged: the `norm(main) === norm(short)` comparison and the `tailIsPlain` check on the tail.

`SPLIT`, `splitMain` and every other rule that uses them (numeral, omnibus split, extension, shared_suffix, `titleVerdict`'s main-part similarity) are unchanged. Use a separate local split function, not a change to `splitMain`.

A `?` or `!` at the end of a title, or followed by a non-letter, is not a boundary.

## Fixtures (invented; add to `title-rules-cases.ts` or the new test file)

- "<Question?> <More words>" vs "<Question?>" → agree, subtitle_only (both directions).
- "<Exclaim!> <More words>" vs "<Exclaim!>" → agree, subtitle_only.
- "<Question?>" vs "<Question?>" → agree, exact (unchanged).
- "<Question?> <More words>" vs "<Other question?>" → not subtitle_only. Assert the verdict.
- "<Question?>!" or "<Word>?" with no following words → no split. Assert the verdict.
- A tail that isn't plain (it contains a companion phrase or a number, per `tailIsPlain`) → no subtitle_only.

Existing fixtures are unchanged. Any existing fixture whose verdict changes is a STOP under the standing rule.

## Blast check (done before this brief)

The planner ran the rule against all 1229 prod-linked work/edition pairs plus the 99 step-4 proposals: 1328 pairs, 1162 with an original, live provider fill-in. Result: `runs/s58-blast/blast-q.jsonl`.
- Exactly 1 pair changes, and it is the motivating replay_safe case (not_english → subtitle_only).
- 0 existing agreements are lost.

## Contract

Under **Title rules (S55)**, add the `?`/`!` boundary for sameOrSubtitle only.

# Acceptance criteria

1. The new fixtures pass, and all existing fixtures and tests pass unedited.
2. Only `sameOrSubtitle` changes behaviour.
3. The HARD RULE check exits 0, and all verification commands pass.
