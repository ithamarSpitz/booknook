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
4. **Timeout counts from dispatch, not from queueing.** `fetchTimeout` (`supabase/functions/_shared/utils.ts`, app code: do NOT edit it) creates its abort signal and starts its 12 s / 25 s timer *before* calling `fetch`, so today time spent waiting in the throttle queue counts against the timeout. In `hostLimitedFetch`, for a request with `init.signal`:
   - do not pass the caller's signal while the request is queued, and do not fail a request whose caller signal fired while it was queued;
   - at dispatch, pass a new signal of your own;
   - when the caller's signal aborts at time `t`, abort your signal at `t + queueMs`, where `queueMs` = dispatch time − enqueue time. That way the request gets its full timeout from dispatch, whatever the timeout value;
   - if the caller's signal already fired during the queue, schedule your abort `(abortTime − enqueueTime)` after dispatch;
   - clear that pending abort once the response headers arrive (fetchTimeout clears its own timer at that point too);
   - a later abort rejects with an `AbortError` DOMException, so `fetchRetry`'s retry still works;
   - do not cancel a request because of the queue, except for the existing QUEUE_TIMEOUT_MS host queue timeout.
   If this cannot be done in `scripts/lib/provider-throttle.ts` alone, stop and report it; do not edit `supabase/functions/**`.
5. **Queue time in stats.** Each stats group gains `queue_ms`: the summed time requests waited in the throttle before dispatch. `ms` keeps its current meaning (queued plus network). Name the field in the provider-stats sentence of `docs/contract.md`.
6. Do not change query text, timeout values, retry counts or any matcher logic.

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
4. `provider-throttle.test.ts` (fake clock and fetch): a request queued behind a slow request for longer than its caller's timeout still succeeds once its turn comes, while a request whose network time exceeds its timeout counted from dispatch is aborted with an `AbortError`.
5. `provider-stats.test.ts`: `queue_ms` sums the queue wait.
6. Existing tests pass. Update only the assertions that list the stat groups or fields, and name them in the report.
7. All verification commands pass.
