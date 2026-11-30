---
id: S54-T13
stage: 11
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S54-T12
allowed_paths:
  - scripts/lib/provider-cache.ts
  - scripts/lib/provider-stats.ts
  - docs/contract.md
  - tests/functions/provider-cache.test.ts
  - tests/functions/provider-stats.test.ts
  - tests/functions/fetch-hang-guard.test.ts
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - >-
    node -e "const s=require('fs').readFileSync('scripts/lib/provider-cache.ts','utf8');if(/inFlight/.test(s))throw new Error('single-flight must be removed')"
---

# Goal

Remove the in-process hang added by S54-T12, and make any future hang visible. Scripts only. Spend few tokens.

Evidence from a live probe on the T12 code:
- 4 workers stopped for 600 s (the per-work deadline). During that time:
  - throttle `pendingHosts()` was empty;
  - no fetch was in flight below the throttle;
  - no provider socket was open;
  - no DB query was outstanding.
- So the hang is a promise that never settles above the throttle. The only new waiting point there is the single-flight `inFlight` map in `cachedFetch` (`scripts/lib/provider-cache.ts`).
- The fetch stack is `callCountFetch(cachedFetch(statsFetch(throttle(fetch))))`, built in `statsSession().wrap` and `rematch-cached.ts main()`.

1. **Revert single-flight.** Remove the `inFlight` map and the waiter path from `cachedFetch`, restoring its pre-T12 behavior: concurrent identical requests each fetch. Remove the single-flight tests. Keep everything else from T12 unchanged: the `wdqs` lane, `queue_ms` and the throttle's timeout-from-dispatch re-arm. Update the S54 cache sentence in `docs/contract.md` if it mentions single-flight.
2. **Hang guard.** In `scripts/lib/provider-stats.ts`, the outermost layer `statsSession().wrap` returns (wrapping the cache, so it sees waits at every layer) tracks each open call.
   - A call still open after `STALL_MS` (default 60 s, injectable for tests) logs one stderr JSON line `{"stalled":{"group":"<group>","url":"<origin+path, no query string, no body>","open_s":n}}`, once per call.
   - The call's group gets `stalled` incremented in the providers line. Add `stalled` to `GroupStats` as a new field, and name it in the provider-stats sentence of `docs/contract.md`.
   - The guard only observes. It never aborts, retries or changes a response, and it clears its timer when the call settles.
   - It must not log request bodies, headers or keys: the Hardcover body contains no secret, but keep the line minimal anyway.
3. Change nothing in `scripts/lib/provider-throttle.ts`, `scripts/rematch-cached.ts` or `supabase/functions/**`.

# Acceptance criteria

1. `provider-cache.test.ts`: two concurrent identical requests produce two fetches. A rejected/failed/non-storable first response leaves no caller pending; assert all promises settle within a fake-timer bound.
2. `fetch-hang-guard.test.ts` (fake clock/timers, fake fetch, no network):
   - a call that never settles logs exactly one `stalled` line after `STALL_MS` and counts `stalled: 1` for its group;
   - a call that settles before `STALL_MS` logs nothing;
   - the guard's timer is cleared, so no leaked timers (Deno test sanitizers on).
3. Existing tests pass. Update only the assertions that list the stats fields, and name them in the report.
4. All verification commands pass.
