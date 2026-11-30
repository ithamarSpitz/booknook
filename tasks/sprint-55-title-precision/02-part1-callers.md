---
id: S55-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S55-T1
allowed_paths:
  - scripts/lib/rematch.ts
  - scripts/measure-links.ts
  - tests/functions/title-rules-part1.test.ts
  - tests/functions/measure-links.test.ts
  - scripts/lib/title-rules.ts
  - tests/functions/fixtures/title-rules-cases.ts
  - tests/functions/title-rules.test.ts
  - docs/contract.md
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Use `scripts/lib/title-rules.ts` (S55-T1, see **Title rules (S55)** in the contract) in the title matches of the reverse author-books path and the measurement, so rematch and measure decide identically. Scripts only. Do not edit `supabase/functions/**`, `scripts/rematch-cached.ts` or `scripts/lib/nli-english-mismatch.ts`; those belong to S55-T3.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented, with the same shape as the real cases. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0; a FAIL line is blocking.

## Planner change to the numeral rule (operator decision, 2026-12-01)

> "A number that appears ONLY in the subtitle tail of one title, while the other title has no number at all, is a series-position marker and does NOT block. The subtitle-only rule wins → AGREE. The numeral rule blocks only when (a) both titles carry numbers and they differ (Henry IV vs Henry V), or (b) the number is in the main title of one side. The companion rule (6) still catches 'X: The History of Y, Part One', because it fires on the companion phrase, not the number."

Apply it in `scripts/lib/title-rules.ts`:
- **Main and tail.** Main part = the text before the first `:`, `,`, ` - `, ` – ` or `(`; tail = the rest.
- **Numeral rule, same script.**
  - Conflict when both titles carry numbers and the sets differ.
  - Conflict when exactly one side carries numbers and at least one of them is in its main part.
  - A number only in the tail of one side, with no number at all on the other side, is not a conflict.
- **Numeral rule, across scripts:** unchanged. A conflict only when both sides carry numbers and they differ.
- **`sameOrSubtitle`.** A tail whose only extra content is such a series-position number (with or without a marker word: "Book One", "Volume 2", "#3", "Part Two") no longer prevents `subtitle_only`, provided the other side has no number. A companion phrase or an omnibus marker in the tail still prevents it.

Update `tests/functions/fixtures/title-rules-cases.ts` (invented titles only) and `title-rules.test.ts`:
- **change** the existing "part one vs no number" style case: a work "Alder Crown: Book One" against a candidate "Alder Crown" is now `match: true`, `verdict: agree`, `rule: subtitle_only`;
- **add:** "Alder Crown: Book One" vs "Alder Crown: Book Two" → rejected, differ, numeral;
- **add:** "Queen Mara IV" vs "Queen Mara" (number in the main title) → rejected, differ, numeral;
- **keep:** a companion title with a part number in its tail vs its subject → rejected, differ, companion.
- **expected side effects on existing cases:**
  - "part one vs no number" ("<X>, Part One" vs "<X>") becomes `match: true`, `agree`, `subtitle_only`. That is the change above.
  - "omnibus by range" ("<X>, Books 1-3" vs "<X>") stays rejected and differ, but its rule becomes `omnibus`, because the numeral rule no longer fires on a tail-only number.
  - Cases with a number in the main title (e.g. "<X> II" vs "<X>") are unchanged.

Update the **Title rules (S55)** contract section to state the refined numeral rule.

## Language uncertainty is unknown, never differ (operator decision A, 2026-12-01)

A multi-word Latin title with no English function word (e.g. an invented two-word sequel title such as "Ember Tide") is `unknown` (step 3, `not_english`), exactly as specified.
- Do NOT broaden `looksEnglish`. An earlier attempt added "a word ending in -ing counts as English"; that was rejected by review, so do not re-add it or any similar heuristic. `looksEnglish` stays exactly as S55-T1 defined it, and the contract's step 3 is unchanged.
- **`tests/functions/measure-links.test.ts`, the test "wrong-link decision covers agree, differ and unknown" only.** Rewrite it with invented titles and invented Hebrew title and author (this test currently uses a real book; none may remain), with exactly these four cases:
  1. work "<Series>: Book One" vs NLI "<Series>" → `agree`;
  2. the same work vs an invented two-word sequel title without an English function word → `unknown`;
  3. the same work vs an invented sequel title that contains an English function word (e.g. "The Ember of Dawn") → `differ`;
  4. NLI original `null` → `unknown`.
  Change nothing else in that file.
- **Wrong-link summary (`--wrong`).** Keep the existing fields (`n`, `agree`, `differ`, `unknown`, `differ_titles`) and add:
  - `wrong_link_unknown` (= `unknown`, its own class);
  - `wrong_rate_low` = differ / n;
  - `wrong_rate_high` = (differ + unknown) / n.
  Both rates are rounded to 4 decimals, and are 0 when n = 0. So unknown counts at the HIGH end of the range and never flatters the low end. Add a test for these fields (fakes), and state them in the contract (**Title rules (S55)** or the S43 measurement paragraph). Do not edit `tests/functions/provider-cache.test.ts` either. It has a timing-sensitive test that can fail under machine load: if it fails, rerun the tests once, and report it if it still fails. Never change it.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Changes

1. **`titleMatches(englishTitle, original, ctx?)`** in `scripts/lib/rematch.ts`:
   - `titleBlock(englishTitle, original, ctx)` → false;
   - else `sameOrSubtitle` → true;
   - else today's rule (similarity ≥ 0.72 on raw or stripped).

   `findCandidates` passes the sibling titles (point 3).
2. **`decideMissedTranslation`** in `scripts/measure-links.ts`, for each original:
   - skip it when `titleBlock(work.original_title, original, ctx)` fires;
   - count it as missed when `sameOrSubtitle` fires or today's score is ≥ 0.6.

   Everything else stays as today: the provider call order, the early return, the evidence classes and the failure semantics.
3. **Sibling titles.**
   - Add an optional provider/dep `siblingTitles?(englishAuthor: string, workTitle: string): Promise<string[]>` to `MeasureProviders` and to `RematchDeps`. It returns the `original_title` of other works by that author, excluding the work's own title.
   - When it is absent, pass no siblings, which is today's behaviour apart from the marker-based omnibus.
   - Call it at most once per work, and only when the work title contains ` and `, ` & ` or ` + `.
   - In `measure-links.ts`, wire the real CLI provider as one read-only query: `select original_title from public.works where $1 = any(original_authors) and original_title <> $2 order by original_title limit 200`. Use the existing `sql` client; it is read-only per query since S54.
   - `scripts/rematch-cached.ts` wires its own provider in S55-T3. Do not edit it here.
   - A failing sibling query counts as a provider failure of that work, exactly like the other lookups (failed / provider_failure), and is never a negative result.
4. **`decideWrongLink`** (`--wrong`) in `scripts/measure-links.ts`: use `titleVerdict(work.original_title, nliTitle)` (no siblings). `result` is its verdict, so `unknown` is now possible here for a non-English original. Keep `nliTitle` in the output. If the result type or the output summary counts only agree/differ, add `unknown` to the counts; the output shape otherwise stays the same.

## Tests (`tests/functions/title-rules-part1.test.ts`, fakes only, no network)

- Every `TITLE_CASES` entry:
  - through `titleMatches` (`match`);
  - through `decideMissedTranslation` with fake providers: one Hebrew book by the agreeing author whose NLI original is the case's candidate, and the siblings from the case. Missed iff `match`.
- Same Hebrew title, different author: two fake Hebrew books with the same invented Hebrew title, one by the work's Hebrew author and one by another author. Only the first can be returned as `book`; the other is never returned, even when it is the only book listed.
- No title overlap, correct match: an invented English work, a Hebrew candidate whose Hebrew title shares nothing with it, the same author, and an NLI original equal to the work title → missed, and the book is returned.
- `decideWrongLink` returns `unknown` for a non-English NLI original, and `differ` for a numeral mismatch with a high similarity.
- Existing tests pass unchanged. Adjust an existing assertion only if it encoded one of the wrong behaviours listed in the contract section, and say so in the report.

# Acceptance criteria

1. The tests above pass, and the HARD RULE check exits 0.
2. For inputs without numbers, omnibus markers, companion phrases or shared prefixes, `titleMatches` and `decideMissedTranslation` return what they return today.
3. All verification commands pass.
