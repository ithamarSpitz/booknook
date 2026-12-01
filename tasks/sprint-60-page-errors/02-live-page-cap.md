---
id: S60-T2
stage: 2
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on:
  - S60-T1
allowed_paths:
  - scripts/lib/provider-cache.ts
  - scripts/measure-links.ts
  - tests/functions/provider-cache-fresh.test.ts
  - tests/functions/measure-page-live.test.ts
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

The S59 post-merge `measure --all` rerun stopped with exit 4 (`page_cap_reached`, cap 3000) after 1080 of 1834 works, although it made only 167 live Simania requests.

**The cause:** in `main`'s `pageProvider` closure, the cap count (`pageFetches++`) and the 1000 ms page spacing run **before** the cached `rawPage(id)`. So both apply to cache hits, and to repeat calls for the same Simania id (one per work by the same author). Nearly all 3000 "fetches" were cache hits, and most of the 3130 s wall time was 1 s waits in front of cached pages. See `runs/s59/report-partial.md`.

Operator decision (2026-12-01), quoted: "approved, add S60-T2 as proposed: (a) cap and spacing on live fetches only, (b) a per-run memo by simania_id, (c) page_fetches (live) and page_calls (all), with the hit flag exposed from provider-cache.ts. Keep the hit flag minimal: a read-only signal, with no change to what gets stored."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**One permitted existing-test change** (operator decision, 2026-12-01, after attempt 1 failed on it), quoted: "add measure-page-bridge.test.ts to T2's allowed_paths, with ONE permitted change: give the cap test's works distinct fake simania_ids so it still proves the cap on live fetches. Every assertion stays."
- The only test you may touch in `measure-page-bridge.test.ts` is `"the page cap stops the run with the cap code"`. Its works today all reach the same Simania id, so with the per-run memo the cap is never reached.
- Change only its fixture setup so the pages it reaches have distinct invented simania ids (e.g. a stubbed `searchBooks` that returns a different invented book id per work). Every assertion in it stays exactly as it is: exit `EXIT_PAGE_CAP`, `calls === 2`, no summary log, the `page_cap_reached` error line.
- No other line of that file changes. Report the change in the final report.

## Change 1: a read-only freshness check (provider-cache.ts)

- **New export:** `isCachedFresh(url: string, options: CacheOptions): Promise<boolean>`. It returns true exactly when `cachedFetch` with the same options would answer a GET of `url`, with no body, from its cache instead of the network. That means the entry exists, is readable, has the current entry version, and is within its TTL.
- **Use the same code as `cachedFetch`:** factor out the key computation and the freshness test, and call them from both, so the two can't disagree.
- **Non-cached hosts:** for a host the cache doesn't handle, the result is `false`.
- **Read-only:** it never writes, deletes or bumps stats.
- **Everything else in `cachedFetch` is unchanged:** what gets stored, the body checks, the TTLs, the key format and the stats.

## Change 2: live-only cap and spacing, and a per-run memo (measure-links.ts)

1. **New optional `RunDeps.pageCached?: (simaniaId: number) => Promise<boolean>`.**
   - `main` sets it, when a cache dir is active, to `(id) => isCachedFresh(simaniaPageUrl(id), { dir: cacheDir })`, with `simaniaPageUrl` from `scripts/lib/simania-page.ts`.
   - Without a cache, or when the dep is absent, every call counts as live, as today.
   - Tests inject a stub.
2. **In the `pageProvider` closure:**
   - **(b) Per-run memo by simania id:** a repeat call for an id returns the same promise. It isn't counted as a fetch, isn't spaced, and doesn't call `rawPage` again.
     - A memoised rejection is **not** kept: a failed call (a block, a cap, a `PageServerError`, any throw) is removed from the memo, so the existing S59/S60 stop and recheck behaviour is unchanged.
   - **(a) Cap and spacing on live fetches only:** for a first call, if `pageCached(id)` is true, call `rawPage(id)` with no cap check, no count and no spacing. Otherwise apply exactly today's sequence: the cap check (`PageCapError` when another live fetch would exceed the cap), then `pageFetches++`, then the spacing, then `rawPage(id)`.
   - **(c) Counts:** `pageCalls` counts every call to the closure, memo hits included. `pageFetches` now means **live** fetches only.
3. **Summary:** next to `page_fetches` (live), add `page_calls` (all), when the page provider is set. S60-T1's `page_errors` and its 5xx stop rules count live fetches as their denominator, unchanged in meaning.
4. **Unchanged:**
   - block exit 3, cap exit 4, S60-T1's exit 5;
   - the cache body check;
   - every non-page provider.

## Tests (invented ids; stubbed fs, fetch and providers only, no network)

`provider-cache-fresh.test.ts`:
- **Fresh entry → true.** An entry stored through `cachedFetch` with a stub fs makes `isCachedFresh` true for the same URL.
- **Not fresh → false:** a missing entry, an expired entry (injected `now`), a wrong version, or a non-cached host.
- **Read-only:** `isCachedFresh` performs no fs write and leaves the stats unchanged.

`measure-page-live.test.ts`:
- **Cached pages cost nothing:** with `pageCached` true for every id, 10 page calls with `--page-cap 2` finish with exit 0. The summary has `page_fetches: 0`, `page_calls: 10`, and there is no spacing wait (inject `pageSpacingMs` and assert that no wait happened, or that time stayed under a bound).
- **The cap counts only live fetches:**
  - live, uncached ids beyond the cap → exit 4, as today;
  - a mix of cached and live ids → only the live ones count.
- **Memo:** the same id requested by two works → `rawPage` is called once. `page_calls` is 2 and `page_fetches` 1 (when live).
- **A failed call isn't memoised:**
  - a stub that throws a non-HTTP error for an id → the work is `failed` and the end-of-run recheck calls `rawPage` again for that id (today's recheck behaviour);
  - a block still exits 3.
- **Without `pageCached`:** behaviour equals today's, with every call live.

All existing tests pass unedited.

## Contract

- **Page cap (S59):** the cap and the 1000 ms spacing apply to **live** page fetches only. A cache-fresh page (`isCachedFresh`) costs nothing, and a repeat id in a run is served from a per-run memo.
- **Summary:** `page_fetches` (live) and `page_calls` (all).
- **Response cache:** one line on `isCachedFresh`, read-only and sharing the key and freshness logic with `cachedFetch`.

# Acceptance criteria

1. Cache hits and repeat ids never count against the cap and are never spaced. Live fetches behave exactly as before.
2. `isCachedFresh` is read-only and agrees with `cachedFetch`. Nothing about what gets stored changes.
3. All existing tests pass unedited. The HARD RULE check exits 0, and all verification commands pass.
