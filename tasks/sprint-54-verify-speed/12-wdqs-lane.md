---
id: S54-T12
stage: 10
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S54-T10
  - S54-T11
allowed_paths:
  - scripts/lib/provider-throttle.ts
  - scripts/lib/provider-stats.ts
  - scripts/lib/provider-cache.ts
  - docs/contract.md
  - tests/functions/provider-throttle.test.ts
  - tests/functions/provider-stats.test.ts
  - tests/functions/provider-cache.test.ts
  - tests/functions/bench-rematch.test.ts
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
---

# Goal

Stop slow Wikidata SPARQL from stalling every other Wikimedia call in the operator scripts. Script-only: do not edit `supabase/functions/**` or `public/**`. Spend few tokens.

Measured on the live bench (50 works) and a 15-work probe:
- The run spends most of its time on Wikimedia (run 1: 2,715 s of 4,580 s summed provider ms). The warm run 2 took 628 s against 899 s cold, so the cache barely helps.
- `query.wikidata.org/sparql` takes about 4.9 s per call, with 12 s timeouts. `www.wikidata.org/w/api.php` takes about 0.25 s. `en.wiktionary.org` 404s are valid and cached.
- `HOST_GROUPS.wikimedia` in `scripts/lib/provider-throttle.ts` puts WDQS, www.wikidata.org and Wiktionary in **one** lane, with one request in flight. So every fast api.php or Wiktionary call queues behind 5–12 s SPARQL calls from all 4 workers.
- The `fetchTimeout` signal (12 s) also runs while a request waits in that queue. Queued calls then abort before they are sent (AbortError after 0 ms), which turns into `provider_failure` rows and network traffic again in the next run.

1. **Separate WDQS lane.** Split the throttle group:
   - `wdqs`: `query.wikidata.org` only, one request in flight (WDQS penalizes parallel clients), spacing at least 300 ms, the same 429/Retry-After handling;
   - `wikimedia`: the other Wikimedia hosts (www.wikidata.org, wiktionary, wikipedia), one in flight, 300 ms spacing, as today.
   `throttledProviderFetch` uses both. Keep `throttledWikimediaFetch` limiting all Wikimedia hosts (both lanes).
2. **Stats.** `STAT_GROUPS` gains `wdqs`, so the providers line reports it separately from `wikimedia`. Update the provider-stats sentence in `docs/contract.md` (the groups list) and the stats tests.
3. **Single-flight in the cache.** In `scripts/lib/provider-cache.ts`, concurrent requests with the same cache key share one network request. The first caller fetches; the others wait for it, then read the stored entry, or, if the body was not storable, get their own copy of the response (`clone()`), not a second request. Count the waiters as `cache_hits` in stats, not as requests. A failure is passed to every waiter; nothing is cached for it.
4. Do not change query text, timeouts, retry counts or any matcher logic.

# Acceptance criteria

1. `provider-throttle.test.ts` (fake fetch and clock):
   - a slow `query.wikidata.org` request in flight does not delay a `www.wikidata.org` request;
   - two `query.wikidata.org` requests never overlap;
   - two `www.wikidata.org`/wiktionary requests never overlap.
2. `provider-stats.test.ts`: a WDQS URL is classified as `wdqs`, api.php as `wikimedia`.
3. `provider-cache.test.ts`:
   - two concurrent identical requests produce one fetch, and both get the body;
   - a failing shared fetch rejects both, and nothing is stored;
   - a non-storable response gives each caller a readable body.
4. Existing tests pass. Update only the assertions that list the stat groups, and name them in the report.
5. All verification commands pass.
