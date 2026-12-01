---
id: S60-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/measure-links.ts
  - tests/functions/measure-page-errors.test.ts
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

Since S59, `scripts/measure-links.ts` treats **any** non-2xx Simania book page other than 404 as a block, and a block stops the run (exit 3). The first full `measure --all` with the page bridge stopped after 836 works and 1515 good pages on a **single HTTP 502**. That was a server hiccup, not a block.

Split the server errors (5xx) from real blocks, so that an isolated 5xx costs one book and not the whole run.

Operator decision (2026-12-01), quoted: "distinguish the cases. 403/429/challenge → stop the run, as now. An isolated 5xx → that book stays unbridged for this run (recorded as page_error), and the run continues. 3 consecutive 5xx, or more than 1% 5xx overall → stop the run. Nothing is retried within the run."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (measure-links.ts only)

1. **Classify the page error in `fetchPageOriginal`.**
   - 404 → `null`, as today.
   - **5xx** (500–599) → throw a new exported `PageServerError(simaniaId, status)`.
   - **Everything else stays a block, as today:**
     - any other non-2xx, including 403 and 429;
     - a 200 that `blockReason` flags (a challenge title, or no title containing `סימניה`).
   - A non-HTTP failure (a timeout or a network error) keeps today's behaviour, which is unchanged by this task.
2. **Handle it in main's `pageProvider` closure** (the one that already does the cap, the count and the spacing). On a `PageServerError`:
   - count it in `page_errors`;
   - log one stderr line `{"warn":"simania_page_error","simania_id":<id>,"status":<status>}`;
   - return `null`. The book then has no page original, so it stays unbridged for this run, exactly like a page without an original. Don't retry it, and don't mark the work `failed`: a `failed` work is rechecked at the end of the run, and that would be a retry.
   - A successful page fetch resets the consecutive count.
3. **Stop rules.** Raise a new exported `PageErrorsError`. Like the block and cap errors, `decideMissedTranslation` must rethrow it, and main stops the run with a new distinct exit code `EXIT_PAGE_ERRORS = 5` and `{"error":"simania_page_errors","consecutive":n,"page_errors":n,"page_fetches":n}`. No summary is written. It fires when either:
   - **3 consecutive** page fetches were 5xx; or
   - `page_errors` is **more than 1%** of `page_fetches`. Planner choice, for the operator's read: this rate rule is checked only once `page_fetches >= 100`, so that one early 5xx can't stop a run by itself. The consecutive rule always applies.
4. **Summary.** Add `page_errors` next to `page_fetches` when the page provider is set.
5. **Unchanged:**
   - block exit 3, cap exit 4, spacing, the cap counting;
   - the cache body check (a 5xx is never stored);
   - every non-page provider.

## Tests (new file `measure-page-errors.test.ts`; invented ids; stubbed fetch and providers only, no network)

- `fetchPageOriginal`: a 502 and a 500 throw `PageServerError`. A 403 and a 429 still throw `PageBlockedError`, and a 404 still returns null.
- One 5xx in a run of good pages:
  - main finishes with exit 0;
  - the work whose only unbridged book got the 5xx is `unbridged_books`;
  - the summary has `page_errors: 1`;
  - the warn line is logged;
  - the page stub was called exactly once for that id (no retry, no end-of-run recheck).
- 3 consecutive 5xx → exit 5 and the error line, with no summary.
- 2 consecutive 5xx then a good page then 2 more → no stop from the consecutive rule.
- The rate rule: more than 1% 5xx after 100 or more fetches → exit 5. Two non-consecutive 5xx in the first 20 fetches → no stop.
- A 403 page still exits 3, and the cap still exits 4.

All existing tests pass unedited.

## Contract

In the measure section, replace "A non-2xx other than 404 … is a block" with:
- the three cases (404 empty; 5xx `page_error` with the book unbridged; everything else a block);
- the two stop rules and exit 5;
- `page_errors` in the summary.

# Acceptance criteria

1. An isolated 5xx no longer stops the run and is never retried. Blocks and the cap behave as before.
2. 3 consecutive 5xx, or more than 1% 5xx (from 100 fetches on), stop the run with exit 5.
3. All existing tests pass unedited. The HARD RULE check exits 0, and all verification commands pass.
