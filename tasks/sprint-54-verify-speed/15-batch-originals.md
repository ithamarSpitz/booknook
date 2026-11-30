---
id: S54-T15
stage: 14
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S54-T16
allowed_paths:
  - scripts/lib/rematch.ts
  - scripts/rematch-cached.ts
  - tests/functions/rematch-author-books.test.ts
  - tests/functions/rematch-batch-originals.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
---

# Goal

Cut the Wikidata SPARQL calls in the English rematch path by batching the "Hebrew title → original title" lookups per author-search page. Match results must not change. Scripts only; do not edit `supabase/functions/**`. Spend few tokens.

Measured on the live bench:
- 85 of 86 SPARQL answers are `wikidataOriginals` lookups, and 50 of them are empty.
- They come from `scripts/lib/rematch.ts` (the reverse author-books loop, around line 148: `deps.originals(book.title, name)` per eligible book, up to `MAX_BOOKS` = 60 per work).
- `originals` in `scripts/rematch-cached.ts` (around line 1324) calls `deps.wikidataOriginals([title])` with ONE title, then `deps.nliOriginal`.
- `wikidataOriginals` (`supabase/functions/_shared/bridges.ts`) already accepts many titles: one SPARQL query per 100, with results filtered per input. A batched answer for a title is therefore identical to its single-title answer.
- Each SPARQL call takes about 5 s, and WDQS is one lane.

1. **Prefetch per page.** In `findCandidates` (the reverse loop in `scripts/lib/rematch.ts`), for each search page:
   - first compute the eligible books with exactly the same filter, `seen` and `MAX_BOOKS` logic as today, in page order;
   - then call an optional new dep `prefetchOriginals?(titles: string[]): Promise<void>` once with their titles, in page order;
   - then run the existing loop unchanged.
   When the dep is absent, behavior is exactly today's.
2. **Seed in rematch-cached.** `prefetchOriginals` calls `deps.wikidataOriginals(titles)` once and stores each title's answer in a per-run map (title → string[], with `[]` for no answer). `originals(title, name)` uses that stored Wikidata answer when present, instead of calling `wikidataOriginals([title])`. The NLI part of `originals` is unchanged.
   - If the batch call fails, store nothing and do not record a failure. The per-title path then runs as today, records its own failures and keeps today's failure semantics.
3. **Deterministic cache keys.** The batch is always the full eligible-title list of that page, in page order. Do NOT drop titles that are already in a memo: the query body, and so the disk-cache key, must depend only on the page, not on what other works ran before. Leave `wikidataSparqlChunks`' dedupe and trim as is.
4. Leave the evidence path (`wikidataOriginal` around line 1674) and all other callers unchanged.

# Acceptance criteria

1. `rematch-batch-originals.test.ts` (fakes and stubbed fetch only):
   - **Same results:** on a cached fixture (fake search pages, fake `wikidataOriginals` and `nliOriginal` answers), the candidates, `authorBooks` and `failed` from `findCandidates` are identical with and without `prefetchOriginals`;
   - **Fewer calls:** with prefetch, `wikidataOriginals` is called once per page with all eligible titles in page order, and never per title;
   - **Deterministic key:** the batch argument for a page is the same whether or not some of its titles were already looked up by an earlier work;
   - **Failure:** a failing batch falls back to per-title calls, and the outcome (including `failed` and the failure detail) is identical to today's.
2. Existing tests pass unchanged.
3. All verification commands pass.
