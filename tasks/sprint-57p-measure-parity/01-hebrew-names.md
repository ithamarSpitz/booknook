---
id: S57p-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/hebrew-names.ts
  - scripts/rematch-cached.ts
  - tests/functions/hebrew-names.test.ts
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

`scripts/rematch-cached.ts` resolves an English author's Hebrew names inline: the `hebrewNames` dep in `makeDeps`, plus the Wikidata pre-pass that picks the "unknown" authors. `scripts/measure-links.ts` resolves them differently, from a strict Wikidata label only. That gap explains most of the no_hebrew_author difference (measure 928 vs rematch 650).

Move rematch's resolution into **one shared module**, `scripts/lib/hebrew-names.ts`, and make rematch call it. S57p-T2 then makes measure call the same module. This task is a pure refactor: rematch's behaviour must not change.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## What moves

Move both pieces as they are today in `rematch-cached.ts`:

1. **Picking the authors that need Wikidata.** For each distinct first author: `nameKey`, then `store.find("en", key)`. It needs Wikidata when there is no row, when the row is stale (`wikidata_checked_at` older than 30 days), or when it was never checked and has no Hebrew name. Export it as a function that takes the names, the store and `now`, and returns the unknown names (and the found rows, if rematch still needs them).
2. **Resolving one author.** In this order:
   - DB Hebrew names from `store.find("en", nameKey(name))`, rows with `lang === "he"`, non-`wikidata` sources first (the current sort);
   - then this run's Wikidata answers for the name, de-duplicated with the DB names;
   - if that is still empty, `soundNames(store, name, lookup, now)` from `supabase/functions/_shared/authors.ts`.

   Export it as a function, e.g. `resolveHebrewNames(name, deps)`. Its deps are the store, a Wikidata-answers lookup, the sound lookup and `now`. It returns `string[]`, and `[]` for an empty name.

The module does no I/O of its own. Everything comes in through its deps, and it doesn't import the provider modules.

## What stays in rematch-cached.ts

- The 3-attempt `wikidataHebrewAuthors` call with its `wikidata_authors` exit code 3.
- `hebrewNamesMemo` and `memoized(...)`, with the per-provider failure notes `db` and `sound`. Keep the note on the same call as today; if that needs a small adapter around the shared function, add one.
- The read-only `soundStore` and the deadline-`guarded` store. The store passed in decides whether writes happen; the shared module never writes outside `soundNames`.
- `soundAnswers` recording.

## Tests

New `tests/functions/hebrew-names.test.ts`, with invented names and fake stores only:
- DB names come first, non-wikidata sources before wikidata ones.
- Wikidata answers are merged in, without duplicates.
- Sound is called only when both are empty, and a sound failure propagates.
- An empty name gives `[]`, and no store call is made.
- The unknown-author picker: no row, stale, never checked without Hebrew → unknown; fresh row, or never checked with a Hebrew name → known.

The existing rematch tests (`rematch-*.test.ts`, `in-use-population.test.ts`) are not in `allowed_paths` and must pass unchanged. If one fails, STOP under the standing rule.

## Contract

Add a short **Hebrew author names (S57p)** paragraph: the shared module, the resolution order, and that rematch and measure both use it.

# Acceptance criteria

1. Rematch behaviour is unchanged: all existing tests pass unedited.
2. `hebrew-names.ts` is the only implementation of the order above, with no copy left in `rematch-cached.ts`.
3. The HARD RULE check exits 0, and all verification commands pass.
