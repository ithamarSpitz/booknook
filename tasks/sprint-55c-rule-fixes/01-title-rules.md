---
id: S55c-T1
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

A replay of the 99 step-4 proposals, and a check against all 1229 currently linked work/edition pairs in prod, found three more title shapes that `scripts/lib/title-rules.ts` lets through.

The operator approved three rule changes (2026-12-01): a separator-aware omnibus split, a new **extension** rule, and a new **shared_suffix** rule. Change only `title-rules.ts`, its fixtures and tests, and the contract. Callers stay as they are.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented, with the same shape as the real cases. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Definitions used below (unchanged from today):
- **Significant word:** a `normWords` word longer than 2 characters, other than "the" and "and".
- **Separator:** the `SPLIT` pattern (`:` `,` `(` ` - ` ` – `).

## Change 1: separator-aware omnibus split

Today's split rule (S55b) splits the work title at the leftmost " & ", " / ", " + " or " and ", and requires one part with ≥2 significant words and the other with ≥1.

New size requirement, by the separator that was split on. Operator decision, quoted: "' / ' and ' & ' are strong omnibus markers, so a 1+1 significant-word split is enough. ' and ' keeps b2 (one part ≥2), so the 'Pride and Prejudice' shape stays safe."
- " / " or " & ": each part needs ≥1 significant word.
- " and ": unchanged, one part ≥2 and the other ≥1.
- " + ": unchanged, one part ≥2 and the other ≥1.

Steps 3–5 of the split rule are unchanged: agreement with a part, agreement with the whole, and the block condition.

Fixtures (invented):
- "<Word> / <Word>" with candidate = the first part → differ, omnibus.
- "<Word> & <Word>" with candidate = the second part → differ, omnibus.
- "<Word> and <Word>" (the "Pride and Prejudice" shape) vs the same title → agree.
- "<Word> and <Word>" vs the first part alone → no omnibus block. Assert the resulting verdict, and report it.

## Change 2: extension rule (new, step 2)

The candidate is the work title plus extra trailing words, which is the sequel shape (e.g. an invented "Ember Tide" vs "Ember Tide Returns").

It fires (rule `extension`) when all of these hold:
1. Neither title contains a separator.
2. The candidate's `normWords` start with all of the work's `normWords`, in order, and have ≥1 extra word after them.
3. The extra words remain non-empty after both exemptions:
   - **Format tails.** Strip these from the end of the extra words, repeatedly, as whole words. Operator's list, verbatim: "a novel", "novel", "graphic novel", "illustrated", "edition", "unabridged", "complete".
   - **"and other <plural noun>".** If what remains is exactly "and other <word>", and that word ends in "s", it is not an extension: the edition contains the work.

It is one-directional: a candidate shorter than the work never fires this rule.

**Planner change to an existing fixture (operator decision, 2026-12-01).** The existing fixture "empty remainder, no separator" (work "Hollow Crown", candidate "Hollow Crown Chronicles", today `match: true`, `unknown`, `not_english`) encodes the shape this rule now forbids. Operator, verbatim: "'<X> Chronicles' vs '<X>' is a series or collection, not the same work, so differ/extension is correct."
- Change exactly that fixture to `match: false`, `verdict: "differ"`, `rule: "extension"`.
- Do not change its name, titles or any other fixture.
- Every test that iterates `TITLE_CASES` follows from the fixture. If a test file hard-codes this case separately, adjust only that assertion, and list it in the report.

Fixtures (invented):
- "<X>" vs "<X> Returns" → differ, extension.
- "<X>" vs "<X> A Novel" → no extension block. Assert the verdict.
- "<X>" vs "<X> and Other Tales" → agree, as the operator specified. If the existing step 3/4 logic gives something else, STOP and report under the standing rule.
- "<X>" vs "<X>: Returns" → not extension (separator).
- "<X> Returns" vs "<X>" (shorter candidate) → not extension.

## Change 3: shared_suffix rule (new, step 2)

This is the mirror of shared_prefix, for the same trailing words with a different head (e.g. an invented "Mara of Ember Vale" vs "Lio of Ember Vale"). It fires (rule `shared_suffix`) when all of these hold:
1. The two titles' `normWords` share k ≥ 2 identical trailing words, and k is smaller than both word counts.
2. The heads (the words before the shared trailing words), lowercased and joined, are not equal after stripping one trailing "s".
3. **Not a spelling variant.** Operator's spec, verbatim: "the differing heads have the same word count, and each differing word pair has both words ≥4 letters and a Levenshtein distance ≤2 → spelling variant, no conflict." Implement Levenshtein locally; no new dependency.
4. `similarity(headA, headB) < 0.6`.

Fixtures (invented):
- "<Name> of <Place Place>" vs "<OtherName> of <Place Place>", with names ≥4 letters and distance > 2 → differ, shared_suffix.
- A spelling variant: "<Name> of <Place Place>" vs the same title with the name misspelt (distance 1, ≥4 letters) → no shared_suffix block. Assert the verdict.
- A 3-letter name: "<Abc> of <Place Place>" vs "<Abd> of <Place Place>" (distance 1, but 3 letters) → shared_suffix fires. Unless similarity ≥ 0.6 stops it: then pick 3-letter names that are dissimilar enough for rule step 4 and still distance ≤ 2, and say in the report which you used.

## Order

The step-2 order becomes: numeral, omnibus, companion, shared_prefix, extension, shared_suffix. Step 1 (exact/subtitle_only) still comes first. Steps 3–4 are unchanged.

## Contract

Update **Title rules (S55)** with:
- the separator-aware split sizes;
- the extension rule and both exemptions, with the list verbatim;
- the shared_suffix rule with the spelling-variant exemption;
- the new step-2 order;
- known trade-off: the extension rule blocks an original that is recorded in a longer form without a separator (safe direction).

# Acceptance criteria

1. All new fixtures pass. Existing fixtures are unchanged, except the one "empty remainder, no separator" planner change above. Any other change is a STOP under the standing rule.
2. `looksEnglish`, steps 1, 3 and 4, and the callers are unchanged.
3. The HARD RULE check exits 0, and all verification commands pass.
