---
id: S89-T1
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - tests/functions/relink-wikidata-body-retry.test.ts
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

The full `--no-incremental` dry relink on 4a0ffef (S88) failed closed at 09:27 on 2026-12-08 with "www.wikidata.org returned an invalid search response". It had run for 1h40. No artifacts were written and nothing was written to the DB.

The S88 throttle worked as designed: it absorbed 14 WDQS 429s with 120 s waits each.

The failure was different. A `www.wikidata.org/w/api.php` call returned HTTP 200 with a MediaWiki error object in the body, so `bridges.ts` `wikidataField` threw `WikidataResponseError`. The throttle only looks at the status (429), so the body passed straight through. The error code wasn't captured, because the provider cache never stores error bodies. The likely codes are `maxlag` or `ratelimited`.

Operator decision (2026-12-08), quoted: "S89 approved as drafted: dry-only body retry for maxlag/ratelimited, capped, other codes fail closed."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never call providers or a DB; use the injectable `sleep`/`now`/fetch.

## Change (`scripts/relink.ts` only)

1. **Dry mode only:** add a small wrapper next to `logLongWikimediaWaits`, in the same place in the chain (inside the cache, so cached hits are untouched). For `www.wikidata.org` `/w/api.php` responses with status 200, the wrapper reads a clone of the body as JSON.
   - If the body has `error.code` in exactly {`maxlag`, `ratelimited`}, it sleeps for Retry-After (header, else `error.lag`, else 15 s), capped at 600 s, then retries the same request.
   - At most 5 retries per request. After that it returns the last response unchanged, so today's fail-closed behaviour holds.
   - Each wait is logged as one JSON line to stderr: `{host, code, seconds}`. No URL or query string.
   - Any other `error.code`, a non-JSON body, or a non-200 status passes through untouched.
2. **Live mode:** no wrapper; behaviour is byte-for-byte as today.
3. **Not in scope:** `bridges.ts`, `utils.ts`, `provider-throttle.ts`, `provider-cache.ts`, matching, `MATCHER_VERSION`, proposals, evidence and apply.

## Tests (`relink-wikidata-body-retry.test.ts`, fakes only)

1. `maxlag` body with Retry-After 5, then a good body → one sleep of 5 000 ms; the good body is returned.
2. `ratelimited` body without Retry-After → a 15 000 ms sleep.
3. A Retry-After of 900 is capped at 600 000 ms.
4. Six `maxlag` bodies in a row → 5 sleeps, and the 6th (error) response is returned.
5. Other error codes (e.g. `badvalue`), non-JSON bodies, non-200 statuses and non-Wikidata hosts → passed through with no sleep.
6. Live mode doesn't install the wrapper (via an exported helper, as with `relinkWikimediaThrottleOptions`).
7. All existing tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** a full `--no-incremental` dry relink completes. The expected result is **0 plan rows**. If it isn't 0, the planner bisects with worktrees at 642056c / 6b67d24 before anything else.
