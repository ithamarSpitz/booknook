---
id: S55b-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/title-rules.ts
  - tests/functions/fixtures/title-rules-cases.ts
  - tests/functions/title-rules.test.ts
  - tests/functions/title-rules-part1.test.ts
  - tests/functions/title-rules-guard.test.ts
  - tests/functions/title-rules-parity.test.ts
  - tests/functions/fallback-parity.test.ts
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

An offline replay of the 99 step-4 proposals under the S55 rules found two false blocks and one miss in `scripts/lib/title-rules.ts`. Fix the three rules exactly as the operator decided (2026-12-01). Only `title-rules.ts`, its fixtures and tests, and the contract change; callers stay as they are.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented, with the same shape as the real cases. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Fix 1: shared_prefix, plural or typo remainder

In `sharedPrefixConflict`, the two remainders (the words after the shared leading words) count as equal, so there is no conflict, when they are identical after lowercasing and stripping one trailing "s". Nothing broader: no fuzzy match and no other suffixes. Everything else in the rule is unchanged.

Fixtures (invented):
- "<X> in Five Years" vs "<X> in Five Year" → no shared_prefix block. Assert the resulting verdict, and say in the report what it is.
- "<X>: Rising" vs "<X>: Falling" → still differ, shared_prefix.

## Fix 2: companion phrases and the overlap gate

**Phrase list.** The companion phrases are exactly these six (operator's approved meaning), matched case-insensitively as whole words, without a leading "The":
- "history of"
- "companion to"
- "guide to"
- "making of"
- "art of"
- "notes on"

Remove "world of" and "behind the". The same list is used wherever `companionPhrases` is used, including `tailIsPlain`.

**Overlap gate.** The companion rule fires only when every significant word of the phrase-free side appears among the words of the phrase side, i.e. the companion is about that title.
- Significant word: a `normWords` word longer than 2 characters, other than "the" and "and". This is the same definition `titleVerdict` uses.
- If a phrase is on both sides, it doesn't count; this is unchanged.

No gate on shared_prefix, beyond Fix 1. `looksEnglish` is unchanged.

Fixtures (invented):
- The existing companion fixtures keep their results: "companion history", "companion history part one", "companion art of", "empty remainder, companion tail".
- New: a work with a companion phrase vs a foreign-language candidate that shares no significant word with it → `unknown`, `not_english` (step 3). Example shape: "The Art of Ember Tide" vs "Kunst von Morgen".
- New: "The World of <X Y>" vs "<X Y>" → no companion block, because "world of" is no longer a phrase. Assert the resulting verdict.

## Fix 3: omnibus split

Add a split rule to the omnibus step (step 2) of `titleBlock`, next to the existing marker and sibling rules.
1. **Split.** Split the work title at the leftmost occurrence of any of " & ", " / ", " + ", " and " (case-insensitive) into exactly two parts.
2. **Size.** The split applies only when one part has ≥2 significant words and the other has ≥1 (same definition as Fix 2). Two one-word parts ("<Word> and <Word>") never split.
3. **Agrees with a part.** `sameOrSubtitle(part, candidate)` is not null, or `max(similarity(part, candidate), similarity(main(part), main(candidate))) ≥ 0.6`.
4. **Agrees with the whole.** `sameOrSubtitle(workTitle, candidate)` is not null, or every significant word of both parts appears in the candidate.
5. **Block.** The rule returns `omnibus` only when the candidate agrees with exactly one part AND does not agree with the whole.

Fixtures (invented):
- "<Name Name> and the <Object Object>" vs the same full title → agree, exact.
- "<Name Name> and the <Object Object>" vs "<Name Name>" alone (a series name vs its first book) → differ, omnibus. This is the accepted cost, a block in the safe direction.
- "<A>, the <B> and the <C>" (one-word last part) vs the same full title → agree (no block).
- "<Word> and <Word>" (the "Pride and Prejudice" shape) vs the same title → agree.
- "<Two Words> & <Two Words>" vs part 2 → differ, omnibus.
- "<Word> & <Two Words>" (a one-word first part) vs part 2 → differ, omnibus.

**Expected side effect.** The existing "omnibus by siblings" fixture ("Ember Tide & Glass Wing" vs "Ember Tide") is `unknown`/`not_english` today; with the split rule it becomes `differ`/`omnibus`. Change that fixture's expectation and say so in the report. Any other existing fixture that changes result is a STOP-and-report under the standing rule.

## Contract

Update **Title rules (S55)** with:
- the six phrases;
- the overlap gate;
- the trailing-s remainder rule;
- the split rule with its five steps;
- a **known trade-off** line: a series name alone vs "<series name> and the <title>" is blocked (safe direction).

## Tests

Add the fixtures above to `tests/functions/fixtures/title-rules-cases.ts`. They flow into the tests that iterate `TITLE_CASES`. In the other allowed test files, change only what a changed fixture forces, and list each change in the report.

# Acceptance criteria

1. All new fixtures pass, and existing fixtures are unchanged except "omnibus by siblings".
2. `looksEnglish`, the decision order and the callers are unchanged.
3. The HARD RULE check exits 0, and all verification commands pass.
4. After the merge, the operator re-replays the 99 step-4 proposals offline. That replay must still block "Return of the Shadow"-type (companion) and "Henry IV"-type (numeral). This is done outside the task, for information.
