---
id: S88-T1
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/provider-throttle.ts
  - scripts/relink.ts
  - tests/functions/provider-throttle-long-retry.test.ts
  - tests/functions/relink-wikidata-throttle.test.ts
environment: null
context:
  - architecture.testing
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Full `--no-incremental` dry relinks have failed closed three times on 2026-12-08 with `www.wikidata.org returned 429`, at 02:48, 03:29 and 06:31. The third came after about an hour of work. No artifacts were written, and nothing was written to the database.

**Cause (planner read):**
1. **No throttle in relink.** `scripts/relink.ts` doesn't wrap its fetch in the host throttle. `scripts/measure-links.ts:859` does (`throttledWikimediaFetch`), and measure runs complete.
2. **No real 429 handling below it.** Relink's Wikidata calls reach `bridges.ts` (the `getJson` path, around line 20). On a 429 it retries once after `min(2 s, Retry-After)` and then throws `ProviderError`.
3. **The 60 s cap.** Even through the throttle, `MAX_RETRY_AFTER_S = 60` returns the 429 at once when Wikidata asks for longer.
4. **A related trap:** `QUEUE_TIMEOUT_MS` (5 min) rejects every request queued behind one that is sleeping. A longer cap alone would only turn 429s into "host queue timeout".

Operator decision (2026-12-08), quoted: "If the dry relink 429s a third time, propose a brief for the throttle to honour a long Retry-After in dry mode (capped, e.g. 10 min), rather than retrying blindly."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never call providers or a DB; use the injectable `sleep`/`now`.

## Change

1. **`provider-throttle.ts`:**
   - Add an optional `options?: { maxRetryAfterS?: number; queueTimeoutMs?: number }` parameter to `hostLimitedFetch` and `throttledWikimediaFetch`, after the existing `sleep`/`now` parameters.
   - **Defaults are today's values (60 s and 5 min),** so every existing caller and test behaves byte-for-byte the same.
   - When a 429's Retry-After exceeds `maxRetryAfterS`, behaviour stays as today: return the 429.
   - The queue timeout uses `queueTimeoutMs`.
2. **`relink.ts`:**
   - Wrap the provider fetch with `throttledWikimediaFetch`, the same place in the chain as measure, i.e. inside `providerSession.wrap` / the cache, so cache hits aren't throttled.
   - **Dry mode:** `{ maxRetryAfterS: 600, queueTimeoutMs: 15 * 60 * 1000 }`. The queue timeout must exceed the cap.
   - **Live mode:** the throttle with **default** options (60 s / 5 min), i.e. measure's behaviour.
   - Log each long wait (> 60 s) as one JSON line to stderr: host, seconds. No URL query strings.
3. **Not in scope:**
   - `bridges.ts` and `utils.ts` (Edge Function code) are untouched.
   - Hardcover, Simania and NLI groups aren't added to relink's throttle.
   - The Node-compat `TimeoutNegativeWarning` seen in runs: its source is undiagnosed and not in our throttle (all our waits are clamped ≥ 0). `--trace-warnings` isn't honoured by Deno. No change for it here.
4. **No effect on matching:** `MATCHER_VERSION` unchanged; no change to proposals, evidence or apply.

## Tests

**`provider-throttle-long-retry.test.ts`** (fake fetch/sleep/now):
1. Default options: a 429 with Retry-After 120 is returned at once, with no sleep (today's behaviour).
2. `maxRetryAfterS: 600`: a 429 with Retry-After 120, then 200 → one sleep of 120 000 ms, and 200 returned.
3. `maxRetryAfterS: 600`: Retry-After 900 → the 429 is returned at once.
4. With `queueTimeoutMs` 15 min, a second request queued behind a 120 s sleep isn't rejected with "host queue timeout". With the default 5 min and a 400 s sleep, today's rejection is kept.
5. A missing or invalid Retry-After → today's 15 s default.

**`relink-wikidata-throttle.test.ts`:**
6. Dry mode builds the throttle with 600 / 15 min; live mode uses the defaults (via an injected factory or an exported options helper).

7. **All existing tests pass unedited,** including provider-throttle.test.ts and the relink-* tests.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** a full `--no-incremental` dry relink completes. It runs against the current main (S85+S86+S87, all evidence-only), and the expected result is **0 plan rows**. If it isn't 0, the planner bisects with worktrees at 642056c / 6b67d24 before anything else.
