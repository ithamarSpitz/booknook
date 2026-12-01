---
id: S59-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S59-T1
allowed_paths:
  - scripts/measure-links.ts
  - tests/functions/measure-page-bridge.test.ts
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

In `scripts/measure-links.ts`, `decideMissedTranslation` classes a work `unbridged_books` when at least one of the author's unlinked Hebrew books has neither an NLI nor a Wikidata original. Many Simania book pages show the original title.

Add the **Simania page original as a third bridge**, used only for books that have neither of the other two.

The bench is in `runs/s59-bench/report.md`: 50 titles, 276 pages, all HTTP 200.
- 18% of pages carry an original.
- 6 of 52 works settle (4 catalog_checked, 2 missed, both correct).
- Unlinked books without an original went 312 → 255.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Operator rules (2026-12-01, quoted)

- "Fetch pages only through the existing provider client with its normal throttle and honest UA, cached. No evasion of anything Simania does, and stop on any block or challenge page."
- "A book counts as bridged by its page only if the page original passes the same title rules. catalog_checked only when EVERY unlinked book of the author is bridged."
- "Keep the hard cap and the stop on non-book pages."

## Change (measure-links.ts only)

1. **New optional provider** on `MeasureProviders`: `pageOriginal?: (simaniaId: number) => Promise<{ title: string } | null>`.
   - Without it, behaviour is exactly as today, so every existing test is unaffected.
2. **In `decideMissedTranslation`,** for each book where both `nli?.title` and `wikidata?.title` are empty and `providers.pageOriginal` is set:
   - call it once;
   - treat a non-null title as a third original;
   - accept a match only through `titleMatches(work.original_title, original, ctx)`, the same rules as the other two bridges.
   - A book counts as bridged when at least one of the three sources returned an original.
   - `unbridged_books` still means "at least one book with no original from any source". `catalog_checked` therefore means every unlinked book was bridged and none matched.
3. **Default wiring, CLI entry only.** Put it in `cliOverrides()`, the same pattern as `strictLabel` in S58. It is never a `runDefaults` default, so no test can reach the network.
   - The provider is `(id) => fetchSimaniaPage(id).then(pageOriginal)`, using the S59-T1 honest UA, the `/book/<id>` URL and cache storage.
   - A 404 → null.
4. **Block handling.** `fetchSimaniaPage` throws on a non-2xx, and the global fetch is the throttled, cached client.
   - Also treat a 200 whose `<title>` elements include none containing `סימניה`, or any challenge title, as a block. A page has several `<title>` elements (SVG icons), so check them all.
   - A block must **stop the run**: exit with a distinct code and a `{"error":"simania_page_blocked", …}` log line. It must not be caught as an ordinary per-work `failed`, and nothing may retry around it.
5. **Hard cap.** A `--page-cap <n>` flag (default 3000; the bench extrapolates to about 2,800 for a full run) stops the run cleanly with a distinct exit code when exceeded. Report the count in the summary JSON as `page_fetches`.
6. **Spacing.** Page fetches go through the throttled client. Add a page-only minimum spacing of 1000 ms, as in the bench, implemented in measure's provider closure. Don't change the global throttle table.

## Tests (new file, invented fixtures, stubbed providers only)

`measure-page-bridge.test.ts`:
- A book with no NLI/WD original and a page original that agrees → missed.
- A page original that differs, with every other book bridged → catalog_checked.
- A page returning null → still unbridged_books.
- Without `pageOriginal` the results equal today's.
- The page provider is called only for books with neither of the other originals.
- A blocked page (stub that throws the block error) → `main` exits with the block code, and the summary isn't written as a normal result.
- The page cap → the cap exit code.
- `cliOverrides()` includes `pageOriginal`, and `runDefaults` does not.

All existing tests pass unedited.

## Contract

Update the measure section with:
- the third bridge and its order;
- the stricter meaning of catalog_checked;
- the CLI-only wiring;
- the block stop and the page cap.

# Acceptance criteria

1. With the provider set, the page bridge works as above. Without it, behaviour is unchanged. All existing tests pass unedited.
2. Block → the run stops. Cap → the run stops. Neither is ever retried or worked around.
3. The HARD RULE check exits 0, and all verification commands pass.
4. Post-merge, run by the planner: a full `measure --all`, reporting:
   - the measured settle rate;
   - missed found via the page, each checked;
   - page fetch count and timing;
   - any stop.
