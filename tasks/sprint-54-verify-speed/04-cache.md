---
id: S54-T4
stage: 4
model_class: hard_worker
timeout_minutes: 90
review: true
depends_on:
  - S54-T3
allowed_paths:
  - scripts/lib/provider-cache.ts
  - scripts/lib/run-dirs.ts
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - scripts/bench-rematch.ts
  - .gitignore
  - tests/functions/provider-cache.test.ts
  - tests/functions/run-dirs.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - >-
    node -e "const g=require('fs').readFileSync('.gitignore','utf8');if(!/^\/?runs\/?$/m.test(g))throw new Error('runs/ must be gitignored');const c=require('fs').readFileSync('scripts/lib/provider-cache.ts','utf8');if(!c.includes('api.hardcover.app'))throw new Error('hardcover');if(/authorization|x-api-key/i.test(c)&&!/never|exclude|strip/i.test(c))throw new Error('key must never be cached')"
---

# Goal

Implement **Response cache v2 (S54)** and the runs-directory part of **Run history (S54)**. Spend few tokens.

1. **`scripts/lib/run-dirs.ts`:** `runsDir(args, env)` returns `--runs-dir`, else `BOOKNOOK_RUNS_DIR`, else `<repo root>/runs`. Derive the repo root from `import.meta.url` with `fromFileUrl`-style handling that works on Windows (`file:///C:/...`). Don't use `new URL(...).pathname` directly. `cacheDir(args, env)` returns `--cache-dir`, else `<runsDir>/cache`, and `null` with `--no-cache`. Add `runs/` to `.gitignore`.
2. **`scripts/lib/provider-cache.ts`, v2:**
   - add `api.hardcover.app` POST with the body key: the key is method + URL + normalized body, never headers;
   - add the per-provider body checks, and the 30-day non-empty / 7-day empty expiry;
   - never store a failure;
   - entries carry `v: 2`, and any other `v` is a miss;
   - add per-group stats `{hits, misses, stored, rejected}`;
   - keep the atomic temp+rename write, with temp files in the same directory. On Windows, `rename` over an existing file can fail: then remove the target and retry once, ignoring errors (the cache must never break a run);
   - the Hardcover quota/budget query is never cached. Identify it by its GraphQL body and add a test.
3. In `rematch-cached.ts`, `measure-links.ts` and `bench-rematch.ts`, use `cacheDir()` so the cache is on by default, and keep `--cache-dir` working.

# Acceptance criteria

1. `provider-cache.test.ts` (in-memory fs, fake clock) covers:
   - a Simania JSON-RPC `error` body, an `isError` result, an NLI `diagnostics` body and a Hardcover `errors` body are not stored (`rejected` counted);
   - a valid Hardcover body is stored, and the stored file text contains no request header values (send an `authorization` header in the test);
   - an empty answer expires after 7 days and a non-empty one after 30;
   - a `v:1` entry is a miss;
   - the budget query is never cached;
   - the existing cases still pass.
2. `run-dirs.test.ts` covers the flag > env > default order, `--no-cache`, and a Windows-style `file:///C:/x/scripts/lib/run-dirs.ts` URL giving a `C:` root.
3. Existing tests pass, and all verification commands pass.
