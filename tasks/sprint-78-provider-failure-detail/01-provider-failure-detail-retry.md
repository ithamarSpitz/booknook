---
id: S78-T1
stage: 1
model_class: worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/relink-plan.ts
  - scripts/lib/rematch.ts
  - scripts/relink.ts
  - supabase/functions/_shared/bridges.ts
  - supabase/functions/_shared/catalog.ts
  - supabase/functions/_shared/match/match-work.ts
  - tests/functions/relink-failure-detail.test.ts
  - tests/functions/relink-failure-retry.test.ts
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

The first live relink run (2026-12-03, run 57ce85d2) was stopped by the brake (`action_count:link`, 90 vs 149 rows), with 0 writes.

- **Cause:** Wikimedia was degraded during the run, with 84 works in `provider_failure`.
- **What the artifacts couldn't show:**
  - provider_failure skip rows carry `evidence: null`, so the failing provider and error can't be read;
  - one work fell to `no_candidate` instead of `provider_failure`, because an error on the forward hint path was swallowed.

Operator decision (2026-12-03), quoted. Approved as drafted, plus the catalog.ts label-only constraint below:
"S78 after S75 (stage it for my read):
- skips.jsonl provider_failure rows carry provider + error text (≤200 chars), including the findCandidates catch-all and the forward hint path;
- the planner retries provider_failure works ONCE at the end of the run (after a 60s pause) before the plan is final, so transient outages don't trip the brake.
- The brake and its tolerance are unchanged.
Also find out why simania 980600 went to no_candidate rather than provider_failure. If it's a swallowed error on the hint path, S78 fixes that path too."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never call providers or a DB: stub `fetch` and the sql.

## Planner diagnosis (from the real code)

1. **The hint path swallows errors (this is the no_candidate case).**
   - `scripts/relink.ts` (about line 377) builds `hebrewHint` from `defaultHebrewHint` (`supabase/functions/recommendations/index.ts`) with the bridges `{ wikidataHebrew, nliHebrew, hardcoverHebrewEdition }`.
   - `defaultHebrewHint` wraps `hardcoverHebrewEdition` in `catch { return null }`.
   - `wikidataHebrew` (`bridges.ts`, about line 141) is the recommendations variant: `catch { return null }`.
   - A provider error therefore looks like "no hint". `findCandidates` doesn't fail, and the work ends as `no_candidate`.
   - Verified for the affected work: with healthy providers, its forward hint comes from `hardcoverHebrewEdition`, since Wikidata and NLI give none.
2. **`findCandidates` (`scripts/lib/rematch.ts`, about line 145):** `catch { return { …, failed: true } }` drops the error.
3. **`catalog.ts` `tryMatch` (about line 413)** records any error inside a resolve operation under the provider label `"hardcover"`. In the live run, that gave 166 "hardcover" failures from 31 Hardcover requests, all ok.
4. **The planner (`scripts/lib/relink-plan.ts`)** writes provider_failure skip rows with `evidence: null`.

## Change

1. **Failure detail:**
   - A provider_failure skip row in `skips.jsonl` carries `evidence: { failures: [{ provider, error }] }`, with `error` ≤ 200 chars (the existing `failureDetail` shape), and at most 5 entries.
   - `findCandidates` returns the caught error, e.g. `failed: true, failure: { provider, error }`. The provider comes from the URL (`classifyUrl`-style host mapping) when available, otherwise `"search"`. `matchWork` adds that error to `failures`.
   - `tryMatch` keeps its `"hardcover"` label only when the error came from a Hardcover URL. Otherwise it records the real provider when one is known (the error message or host), or `"resolve"`.
   - `ProviderError` messages already name the host. **Don't change any fetch or retry behaviour.**
   - **`catalog.ts` is shared app code. The `tryMatch` change is label-only:** the same try/catch, the same `return null`, the same call sites, and no control-flow change (operator, 2026-12-03: "keep it label-only (no control-flow change) and say so in the brief"). Only the provider string passed to `recordFailure` may differ.
2. **The relink hint path stops swallowing errors:**
   - In `scripts/relink.ts`, the relink job's hint must **not** use swallowing variants:
     - use a non-swallowing Wikidata Hebrew lookup (export the existing `wikidataHebrewLookup` from `bridges.ts`, or an equivalent; **export only**, with `wikidataHebrew` unchanged);
     - wrap `hardcoverHebrewEdition` so an error is recorded for the work before `defaultHebrewHint`'s catch swallows it;
     - leave `nliHebrew` as is.
   - A recorded hint error makes the work `provider_failure` (with detail), never `no_candidate`.
   - **The recommendations app path (`defaultHebrewHint` and `wikidataHebrew` used by recommendations) must behave exactly as today.** Don't edit `supabase/functions/recommendations/**`.
3. **One end-of-run retry in the planner:**
   - after the main pass, if any works ended `provider_failure`, wait 60 s (an injectable sleep), then re-match those works **once**, in their original order;
   - a work that now succeeds replaces its skip row with its new outcome (a plan row or another skip reason);
   - a work that still fails keeps provider_failure with the detail from the retry;
   - the Hardcover budget checks apply to the retry as usual: if the budget is below the floor, stop as today;
   - `report.json` gains `retried: { attempted, recovered }`;
   - this runs in **both** dry and live modes, before the plan is final and **before** the brake comparison.
   - **The brake and its ±5% tolerance are unchanged.**
4. **The contract:** in the "Relink job" section, failure detail in skips, the single end-of-run retry, and the hint path's failure semantics.

## Tests (invented data; stubbed fetch and sql)

- **`relink-failure-detail.test.ts`:**
  - a findCandidates throw → the skip row has `evidence.failures[0]` with the provider and a ≤ 200-char error;
  - a throwing `hardcoverHebrewEdition` on the hint path → `provider_failure` with detail, **not** `no_candidate`;
  - a Wikidata hint lookup throwing → `provider_failure`;
  - `tryMatch` with a non-Hardcover error is not labelled `"hardcover"`;
  - **the recommendations path:** `wikidataHebrew` still returns null on error, and `defaultHebrewHint` still returns null when the Hardcover step throws (unchanged behaviour).
- **`relink-failure-retry.test.ts`:**
  - **retry recovers:** a provider fails once, then succeeds → the final plan contains the link, `retried = {attempted: 1, recovered: 1}`, and the sleep was called once with 60000;
  - **a still-failing work** keeps `provider_failure`;
  - **no failures** → no sleep and no retry;
  - **live:** the brake compares the post-retry plan.
- **All existing tests pass unedited.**

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - a dry run with ≤ 1% provider_failure → its plan rows equal B2's (excepting rows explained by recorded failure detail);
   - every provider_failure row in skips.jsonl has non-null detail.

## Amendment after the attempt-2 check (operator, 2026-12-03)

The attempt-1 review found three issues. Attempt 2 (kept in the worktree) fixed findings 1 and 2. Keep those fixes as they are.

**Finding 3 is only partly fixed.** Quoted from the review: "The new failure capture in match-work.ts double-records failures for the unchanged external caller rematch-cached.ts. That caller already records failures around `searchBooks`, NLI, Wikidata, and sibling lookups; `matchWork` now records the same thrown error again. Consequently one provider failure appears twice in `rematch:cached` JSON output."

**What the planner found:** in the default "caller" mode, attempt 2 still captures any error the caller didn't record itself.
- rematch-cached's `pageOriginal` wrapper has no catch, so a page error now **adds** a `simania` failure to rematch-cached's JSON.
- The same applies to the caller-mode `searchResult.failure` push.
- Also, `anyFailed = searchFailed || failures.length > 0` changes the semantics for caller mode.

Operator decision (2026-12-03), quoted: "#3 (double-recording in rematch-cached) must be fixed without changing rematch-cached's output: the capture is relink-only, or skipped when the caller records." And: "capture only in "matcher" mode, caller mode byte-for-byte as today, plus the two named tests."

### Change

- **In `match-work.ts`,** all new failure capture (the measure-provider wrapping, the `searchResult.failure` push, and the changed `anyFailed`) happens **only** when `deps.failureCapture === "matcher"`.
- In caller mode (the default, used by rematch-cached), `matchWork` behaves **byte-for-byte as before S78**:
  - no wrapping of `deps.measure` providers;
  - no push of `searchResult.failure`;
  - `anyFailed` computed as before.
- Relink keeps passing `"matcher"`.

### Tests (in `tests/functions/relink-failure-detail.test.ts`)

1. **Caller mode:** `pageOriginal`, `searchBooks` and `nliOriginal` all throw → the `failures` array and the `anyFailed`/skip outcome are identical to the pre-S78 behaviour (only what the caller's own wrappers record).
2. **A rematch-cached-shaped call** (caller wrappers that record via their own `rememberFailure`, plus a throwing `pageOriginal` with no catch) → `matchWork` adds **no** entries to `failures`.

Keep the existing tests for findings 1–2. All other existing tests pass unedited.
