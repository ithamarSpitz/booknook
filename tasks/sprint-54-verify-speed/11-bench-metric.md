---
id: S54-T11
stage: 9
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on:
  - S54-T9
allowed_paths:
  - scripts/bench-rematch.ts
  - tests/functions/bench-rematch.test.ts
  - docs/contract.md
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

Make the bench's network check meaningful against live, flaky providers. Spend few tokens.

Today `network_in_run2` counts every provider request in run 2 and fails the bench if it is above 0. But when a work hits a provider failure in run 1, its lookup stops early: the rest of that lookup is never fetched, so never cached. Run 2 then fetches it for the first time. That is correct, but the bench reports it as a cache miss. (Live bench: 524 requests in run 2, almost all from the 9 works that failed in run 1. On a stable 15-work set, run 2 had 0 requests.)

1. **Per-work attribution.** Count run 2's provider requests per work. Use the same `statsSession` / fetch wrapper the bench already uses, plus the work identity the rematch run is processing; add the smallest hook to `RunDeps` or the observe argument if needed. That hook may touch only `scripts/bench-rematch.ts`. If it truly needs a change in `scripts/rematch-cached.ts`, stop and report it rather than editing it.
   If per-work attribution is not possible without editing rematch-cached.ts, use the fallback instead: run run 2 only on works that were not a timing class in run 1, report the excluded ids, and count network only for that run.
2. **Report fields.**
   - `network_in_run2` (kept): the total.
   - `network_clean_in_run1`: requests for works that were clean (not a timing class) in run 1.
   - `network_after_run1_failure`: the rest.
   - `run1_timing_ids`: the work ids that were a timing class in run 1.
3. **Pass rule.** The bench passes only if `network_clean_in_run1 == 0`, `differing` is empty, `compared > 0` and both runs exit 0. `network_after_run1_failure` is informational.
4. **Contract.** Update the bench section of `docs/contract.md` to name the new fields and the pass rule.

# Acceptance criteria

1. `bench-rematch.test.ts` (fakes only, no network):
   - a work that is a timing class in run 1 and makes requests in run 2 does not fail the bench and is counted in `network_after_run1_failure`;
   - a work that was clean in run 1 and makes a request in run 2 fails the bench and is counted in `network_clean_in_run1`;
   - the existing differing and exit-code tests still hold.
2. All verification commands pass.
