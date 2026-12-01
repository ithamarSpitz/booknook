---
id: S61-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/nli-names.ts
  - tests/functions/nli-names.test.ts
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

Measure classes 640 unlinked works (all works) `no_hebrew_author`: none of the DB names, the strict Wikidata label, the Wikidata batch or the sound lookup gave a Hebrew name. Spot checks and a bench (`runs/nli-names/report.md`, `runs/nli-gate1/report.md`) show:
- About 1 in 6 of those authors does have Hebrew editions.
- The National Library of Israel catalog has the Hebrew name form in its records.

This task adds **one new pure module**, `scripts/lib/nli-names.ts`, that turns an NLI answer into Hebrew author names, or into an honest "no Hebrew records". S61-T2 wires it into measure.

Operator decisions (2026-12-01), quoted:
- "the positive NLI name route first (Latin name → Hebrew heading by majority rule → the normal Simania search and title rules). Add all spelling variants of the heading"
- "Accept single-record names; you measured them at the same precision."
- "a first-name-only heading → reject; NLI>0 with no Hebrew heading → stays no_evidence, never negative."
- "the heading needs at least min(2, number of words in the Latin name) words."
- "the positive route must match names by a spelling-variant skeleton (fold matres lectionis י/ו/א, strip niqqud, normalise final letters, ignore middle names), not plain similarity ≥ 0.6. Use the same skeleton function for the Simania author filter."
- "The Latin↔Hebrew sound check on derived names (nameSoundScore ≥0.6, or surname spelling + ≥0.4). It's validated on Gate 1, so it goes into the brief with invented fixtures for a token collision."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented: invented Latin names, invented Hebrew headings, and invented MARC XML. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## The module (`scripts/lib/nli-names.ts`)

Everything except `fetchNliAuthor` is pure, with no I/O.

1. **`nliAuthorQuery(englishName): string`.** It builds the CQL `alma.creator all "<clean>" AND alma.language==heb`.
   - `<clean>` replaces every character that isn't a letter, digit, space, `'` or `-` with a space, then collapses whitespace.
   - An empty clean name gives `""`.
2. **`parseNliAuthorRecords(xml): { records: number; headings: string[] }`.**
   - `records` is `numberOfRecords`.
   - `headings` holds one entry per record that satisfies both:
     - a `100` field with subfield `9` = `heb`;
     - a translation record: a `041` field with at least one `$h` that is not `heb`.
   - The entry is the `100 $a`, turned from "Last, First, dates," into "First Last": split on commas, drop empty parts and trailing punctuation, then put the second part first. With no comma, it's the single part.
   - A response with no `numberOfRecords`, or with an SRU `diagnostics` element, **throws**. It is never read as 0.
3. **`skeletonWords(name): string[]` and `sameAuthorSkeleton(a, b): boolean`.**
   - The skeleton of a word:
     - strip niqqud and cantillation (U+0591–U+05C7);
     - normalise final letters (ך→כ, ם→מ, ן→נ, ף→פ, ץ→צ);
     - remove `י`, `ו`, `א`, `'`, `"`, `` ` ``, `׳`, `״` and `.`.
   - Words split on whitespace and `-`; empty skeletons are dropped.
   - Two names are the same person when both hold:
     - their last words have equal skeletons;
     - their first words have equal skeletons, when both names have at least 2 words.
   - Middle words are ignored.
   - For 2-word names the order may be swapped (first↔last).
4. **`spellingVariants(name, max = 8): string[]`.**
   - The name comes first.
   - Then come variants that change **one word at a time**, from the closure (two passes) of these rules:
     - `יי`→`י`;
     - `וו`→`ו`;
     - `אי`↔`יא`.
   - The list is de-duplicated, in a stable order, capped at `max`.
   - Required: the closure reaches a form that needs two rules in sequence. For example, the invented word `דאיין` reaches `דיאן` (`יי`→`י` gives `דאין`, then `אי`→`יא` gives `דיאן`).
5. **`soundAgrees(hebrewName, englishName): boolean`.** True when either:
   - `nameSoundScore(hebrewName, [englishName]) >= 0.6`; or
   - one of the heading's word skeletons equals a skeleton in `surnameSpellings(<Latin surname, lower-cased, diacritics removed>, 30)`, **and** the score is `>= 0.4`.
   - Import both functions from `supabase/functions/_shared/names.ts` and `author-sound.ts`; don't edit those files.
   - For this rule's skeleton, also fold `ה`.
6. **`deriveNliNames(englishName, parsed): string[]`.** It returns `[]` unless every rule holds:
   - the most common heading has at least 1 record;
   - its count / `headings.length` is ≥ 0.6;
   - it has at least `min(2, words in the clean Latin name)` words;
   - `soundAgrees(heading, englishName)`.

   Otherwise it returns `spellingVariants(heading)`. Ties keep the first heading seen.
7. **`nameGuardOk(englishName): boolean`.** False when the Latin name has either:
   - a 1-letter token, with or without a period, e.g. initials; or
   - a token `jr`, `sr`, `ii` or `iii` (case-insensitive, with or without a period).
8. **`fetchNliAuthor(englishName, fetchFn = fetch): Promise<{ records: number; names: string[] }>`.**
   - It sends GET `https://nli.alma.exlibrisgroup.com/view/sru/972NNL_INST` with `version=1.2`, `operation=searchRetrieve`, `query=<nliAuthorQuery>`, `maximumRecords=50` and `recordSchema=marcxml`, and an `Accept: application/xml,text/xml` header.
   - It uses the same `fetchRetry` from `supabase/functions/_shared/utils.ts` with an 18 s timeout, like `nliSearchQuery`.
   - A non-2xx throws `ProviderError` (from bridges.ts).
   - An empty clean name returns `{ records: 0, names: [] }` **without a request**.
   - This is the only I/O in the module.

## Tests (`tests/functions/nli-names.test.ts`; invented fixtures, stubbed fetch only)

- **Query:** punctuation is stripped, and the language clause is present.
- **Parse:**
  - Hebrew `100` translation records give "First Last" headings.
  - A `100 $9=lat` record is ignored.
  - A record without `041 $h` (an original Hebrew work) is ignored.
  - A `700`-only match gives no heading.
  - `numberOfRecords` 0 gives `{0, []}`.
  - A diagnostics response, or a response with no count, throws.
- **Skeleton:**
  - Plene and defective spellings are the same person.
  - A middle name is ignored.
  - Swapped order of a 2-word name is the same person.
  - A different surname is not.
  - The 61 spelling disagreements of Gate 2 are the test basis: write at least 8 invented pairs of the same shapes (yod/vav doubling, alef–yod order, a final letter, niqqud, an added middle name, hyphen vs space).
- **Variants:** the `דאיין`→`דיאן`-shape case above, the cap, the order, and no duplicates.
- **Derive:**
  - **Single record:** 1 record → a name.
  - **Majority:** 3 of 4 → a name; 2 of 4 → `[]`.
  - **First-name only:** a 2-word Latin name with a 1-word heading → `[]`.
  - **Mononym:** a 1-word Latin name with a 1-word heading → a name.
  - **NLI > 0 with no Hebrew heading:** `records > 0`, `headings = []` → `[]`.
  - **Token collision:** an invented Latin name whose only heading is a sound-unrelated invented Hebrew name → `[]`, rejected by `soundAgrees`.
  - **Surname case:** a heading whose surname matches a `surnameSpellings` form while its score is between 0.4 and 0.6 → a name.
- **Guard:** initials, `Jr.`, `III` → false; a plain 2-word name → true.
- **Fetch:**
  - The URL and parameters are as specified.
  - A 503 → throws.
  - An empty name → no request.

# Acceptance criteria

1. The module is as specified; everything except `fetchNliAuthor` is pure.
2. All existing tests pass unedited.
3. The HARD RULE check exits 0, and all verification commands pass.
