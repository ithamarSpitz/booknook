---
id: S57p-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S57p-T1
allowed_paths:
  - scripts/measure-links.ts
  - tests/functions/measure-hebrew-names.test.ts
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

Make `scripts/measure-links.ts` count unlinked works the same way the rematch finds them, for two parts:
- **(a)** Hebrew author names come from the shared `scripts/lib/hebrew-names.ts` (S57p-T1).
- **(b)** Candidate titles are accepted through rematch's own title path.

Measure keeps its other routes: the `wikidata_he` route and the `wikidataOriginal` (wbsearchentities) bridge stay as they are. Do not port them into rematch, and do not remove them from measure (operator decision, 2026-12-01).

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change 1: Hebrew names

- Add an optional provider `hebrewNames?: (englishName: string) => Promise<string[]>` to `MeasureProviders`.
- `decideMissedTranslation` resolves names by precedence:
  1. `providers.hebrewNames`, if set.
  2. Otherwise `providers.hebrewAuthor`: a non-empty answer becomes `[answer]`, and null becomes `[]`.
  3. Otherwise `[]`.
- An empty list → `no_hebrew_author`, as today.
- With names, measure runs its existing per-author catalog scan for each name in order:
  - query `authorQuery(name)`;
  - the same 300-offset paging and `truncated` logic;
  - book filter `similarity(name, book.author) >= 0.6`.
- Union the books by simania_id, keeping the first name a book was found under; that name is passed to `nliOriginal`.
- `catalog_truncated`, `unbridged_books`, `no_author_books` and `catalog_checked` keep their meaning over the union. `no_author_books` means no name's search returned any book.
- **Defaults in `main`.** `runDefaults.providers` no longer sets `hebrewAuthor` (drop the `wikidataHebrewAuthorStrict` default).
  - When the providers in use set neither `hebrewNames` nor `hebrewAuthor`, `main` builds `hebrewNames` from the shared module:
    - a store from `sqlAuthorStore(sql)` on the **read-only** connection, wrapped so every write method is a no-op (the same shape as rematch's `soundStore`);
    - one `wikidataHebrewAuthors` batch for the unknown first authors of the checked works, from the shared picker;
    - `hebrewAuthorBySound(name, searchBooks)` for sound;
    - a per-run memo by English name.
  - Add whatever RunDeps fields are needed to stub these in tests, with defaults on `runDefaults`.
  - Measure must never write to the DB.
- Tests that pass `hebrewAuthor` keep the old single-name behaviour. They must pass unchanged.

## Change 2: title acceptance

In `decideMissedTranslation`, accept a bridged original only through `titleMatches(work.original_title, original, ctx)` from `scripts/lib/rematch.ts`. That is `titleBlock`, then `sameOrSubtitle`, then similarity ≥ 0.72 on the full or stripped titles. It replaces the current `titleBlock` + `sameOrSubtitle` + `similarity ≥ 0.6` (measure's `stripTitle`) block.

Measure's acceptance is then the rematch's. This only tightens measure; it adds no match. If an existing measure test relies on a 0.6–0.72 match, STOP under the standing rule; don't edit the test.

The `wikidata_he` route is unchanged. It has no title comparison, and that is what the post-merge precision sample checks.

## Change 3: record the name behind a miss (opt-in)

The post-merge gate needs to know which Hebrew name produced each `existing`-route miss.

- Add an option `withName?: boolean`:
  - to `decideMissedTranslation`'s options. With it, a missed decision carries `hebrewName`, the name the matched book was found under.
  - as an optional options argument to `classifyUnlinkedWork`, which passes it through and copies `hebrewName` onto an `existing`-route decision.
- Without the option, every returned shape is exactly as today. Existing tests assert exact objects, including `withBook`'s `book`. Do not add the name to `book`.
- `main` passes `withName: true`. Its per-work output line (`workLine`) adds `hebrew_name` only when the decision has one.

## Tests

New `tests/functions/measure-hebrew-names.test.ts`, invented fixtures only:
- `hebrewNames` takes precedence over `hebrewAuthor`, and two names are scanned in order with their books unioned.
- A book reached under the second name only → missed. An empty list → `no_hebrew_author`.
- A `main` run with stubbed shared-module deps: the store's write methods are never called, the Wikidata batch is called once for the unknown authors only, and sound is used only for names with no DB or Wikidata answer.
- `withName`: the decision carries the name the book was found under (the second name in the two-name case). Without the option, the shape is unchanged.
- Title: an original with similarity in [0.6, 0.72) and no rule → not missed (it was missed before). An exact match → missed. A `titleBlock` shape (e.g. invented numeral) → not missed.

The existing measure, title-rules and evidence tests (`measure-links.test.ts`, `measure-evidence.test.ts`, `title-rules-part1.test.ts`, `title-rules-parity.test.ts`, `in-use-population.test.ts`, `matcher-version.test.ts`) are not in `allowed_paths` and must pass unchanged.

## Contract

Update the measure section:
- the names source (shared module) and the precedence;
- acceptance via `titleMatches` (0.72);
- the `wikidata_he` route and the wbsearch bridge are measure-only, pending a precision review.

# Acceptance criteria

1. `decideMissedTranslation` uses `titleMatches`. Its default names come from `hebrew-names.ts`, the same function rematch uses, not a copy.
2. No DB write path is reachable from measure.
3. All existing tests pass unedited. The HARD RULE check exits 0, and all verification commands pass.
4. Post-merge, run by the planner (not the harness), on a full `measure-links.ts --all` with a warm cache:
   - **Report:** the no_hebrew_author delta against step-4 (928).
   - **Gate:** every newly missed work's missed evidence must come from a book found under a Hebrew name that step-4 did NOT have for that author. Step-4 had one name per author, the strict Wikidata label.
   - A newly missed work that is legitimate may have been no_hebrew_author, no_author_books, unbridged_books or catalog_checked in step-4.
   - Anything newly missed under the same name set counts as looser matching: STOP and report it. A new miss via `wikidata_he` has no name, so it is always a STOP.
   - The report logs the name that produced each new miss (from `hebrew_name`, Change 3).
