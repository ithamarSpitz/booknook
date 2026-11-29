---
id: S54-T7
stage: 2
model_class: worker
timeout_minutes: 45
review: true
depends_on:
  - S54-T1
allowed_paths:
  - scripts/lib/dictionary.ts
  - tests/functions/dictionary.test.ts
  - tests/functions/dictionary-contradictions.test.ts
context:
  - architecture.matching
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
---

# Goal

In `scripts/lib/dictionary.ts`, stop grammar notes from Wiktionary glosses from counting as meaning. Spend few tokens. General rules only, no word lists tied to specific books.

Wiktionary often defines a Hebrew form by its grammar, for example `plural indefinite form of X`, `defective spelling of X` or `construct state of X`. Today every gloss is joined and searched as is, so the words of such notes (`plural`, `form`, `spelling`, `defective`, `indefinite`, `construct`, `masculine`, `feminine`, `singular`) can count as matches or as contradictions.

1. **Form-of glosses.** A gloss matching `^(?:[a-z-]+ )*(?:form|spelling|state|plural|singular|participle|infinitive|inflection) of (.+)$` (after the existing lowercasing and tag stripping) is a form-of gloss. Replace it with the glosses of the lemma it names, when the lemma is Hebrew script, through the same `Glosses` function and cache, one level deep, with no recursion. Otherwise drop it.
2. **Grammar words.** Remove parenthesized notes and the grammar vocabulary above from glosses before matching. Keep them in a single exported constant.
3. `dictionaryScore`, `dictionaryVerdict` and `pickByDictionary` keep their signatures and thresholds.

# Acceptance criteria

1. `dictionary.test.ts` adds:
   - a fake where word A's gloss is `plural indefinite form of B` and B's gloss is `eye`: A covers `eye`, and `plural` and `indefinite` cover nothing;
   - a gloss `defective spelling of <latin>` is dropped;
   - a lemma lookup happens at most once per lemma (counted calls).
2. `dictionary-contradictions.test.ts`: a grammar note no longer counts as a contradiction.
3. Existing tests pass, and all verification commands pass.
