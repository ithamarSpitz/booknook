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

# Required design (after review failures in attempts 1-3)

Unknown means don't cache. Body checks are an allowlist, never a denylist: store only when the body positively matches its provider's shape, otherwise count it as `rejected`.
- Simania: the framing may be SSE (the repo's own client accepts it), but the content is checked strictly: check EVERY SSE `data:` line when present (each frame must pass; one error frame rejects the whole body) (same rule as `parseMcp` in `supabase/functions/_shared/simania.ts`), else the raw body. It must parse as JSON-RPC with a `result` object, no `error`, `result.isError !== true`. If `result.content[].text` parses as JSON with an `error` field, reject.
- Wikidata: JSON with no `error`, and one of: `results.bindings` is an array (SPARQL), an `entities` object (wbgetentities), or a `search` array (wbsearchentities). Anything else is rejected.
- Hardcover: JSON object with a `data` object and no `errors` or `error`.
- NLI: text containing `searchRetrieveResponse` (any namespace prefix) and no `diagnostics` element (any prefix, e.g. `<zs:diagnostics`).
- Wiktionary: 404, or a 200 JSON object.
Tests: one malformed 200 per provider (HTML page, `{"foo":1}`, no `result`, no `data`, non-SRU XML) is rejected; an SSE Simania error is rejected; an SSE stream with a valid frame followed by an error frame is rejected; a prefixed NLI diagnostics is rejected; each valid shape is stored.
- Budget query test: respond with a valid Hardcover body (e.g. `{"data":{"me":[{"id":1}]}}`) and assert `stored === 0`, `rejected === 0`, 2 network calls; a control with a non-budget query and the same body must be stored.
- Empty detection uses the same unwrapping as the shape check: Simania looks at the inner `result.content[].text` JSON (empty array, `null`, or no items → empty); NLI `numberOfRecords` 0 (any prefix) → empty; Hardcover: every top-level `data` field null or an empty array → empty; Wikidata: empty `search`, empty `results.bindings`, or no entities → empty. Test one empty case per provider (7-day expiry) and one non-empty (30-day).

# Current state (2026-11-30)

The task worktree already holds the finished implementation: the attempt-4 work plus a reviewed hand-fix (allowlist body checks, strict SSE frames, empty detection, Wiktionary empty answers, temp cleanup, percent-decoded file URLs without `@std/path`). Both the operator review and `harness review S54-T4` passed it. Run the verification commands. Change nothing unless a command fails, and in that case only fix that failure. Report STATUS `implementation finished`.
