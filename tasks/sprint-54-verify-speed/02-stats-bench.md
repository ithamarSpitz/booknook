---
id: S54-T2
stage: 2
model_class: worker
timeout_minutes: 90
review: true
depends_on:
  - S54-T1
allowed_paths:
  - scripts/lib/provider-stats.ts
  - scripts/bench-rematch.ts
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - package.json
  - tests/functions/provider-stats.test.ts
  - tests/functions/bench-rematch.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - >-
    node -e "const p=require('./package.json');if(!p.scripts['bench:rematch'])throw new Error('bench:rematch');const b=require('fs').readFileSync('scripts/bench-rematch.ts','utf8');if(/--apply/.test(b)&&!/reject|refuse|not allowed|usage/i.test(b))throw new Error('bench must refuse --apply')"
---

# Goal

Implement **Provider stats (S54)** and **Bench (S54)** from `docs/contract.md`. Spend few tokens.

1. **`scripts/lib/provider-stats.ts`:** `statsFetch(fetchImpl, stats, now?)` wraps a fetch. It classifies each URL into `hardcover` / `wikimedia` / `simania` / `nli` / `other` using the same matchers as `HOST_GROUPS` in `scripts/lib/provider-throttle.ts` (import them; don't copy the regexes). It counts requests, ms, ok, s4xx, s429, s5xx and errors.
   - Wire it in `rematch-cached.ts` and `measure-links.ts` so it sits **under** the cache and **over** the throttle: `cachedFetch(statsFetch(throttledProviderFetch(fetch)))`. Then `requests` counts the network only.
   - Fold the existing cache stats in as `cache_hits` per group. Print the stderr `providers` line at the end of every run, including the budget stop (exit 4).
2. **`scripts/bench-rematch.ts`** plus the `bench:rematch` npm script (same deno permissions as `rematch:cached`). It calls the exported `main` of `rematch-cached.ts` in-process twice, with `--limit n --concurrency <c>` (default 4) and one cache dir (default `<os temp>/booknook-bench-cache`, or `--cache-dir`). It collects the stdout lines of each run through the `log` dependency.
   - In run 2, a network request (a stats `requests` increment) is a failure.
   - It compares the lines by work id, ignoring lines whose result is a timing class (**Timing classes (S54)**). It prints one JSON report: `{runs:[{wall_s, providers, cache}], compared, differing:[ids], network_in_run2}`, and exits 1 on any difference or network use in run 2.
   - It refuses `--apply` and `--from` with a usage error.
   - Until S54-T4 exists, the cache is the S49 one. Use whatever `main` uses.
3. **Tests**, with a stubbed fetch and fake DB deps only, never the network:
   - `provider-stats.test.ts`: counts by group and status. A thrown fetch counts as `errors`. Timing uses an injected clock.
   - `bench-rematch.test.ts`: with fake deps and a fake fetch, two identical runs report `differing: []` and exit 0. A fake that changes one answer in run 2 gives exit 1 with that id. A provider_failure difference is ignored. `--apply` is rejected.

# Acceptance criteria

1. The tests above pass, and existing tests pass.
2. With the same fake answers, the stdout of `rematch:cached` is unchanged by this task; only the stderr gets the `providers` line.
3. All verification commands pass.
