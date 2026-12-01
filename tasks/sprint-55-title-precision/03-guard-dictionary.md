---
id: S55-T3
stage: 3
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: false
depends_on:
  - S55-T2
  - S55-T5
allowed_paths:
  - scripts/lib/nli-english-mismatch.ts
  - scripts/rematch-cached.ts
  - tests/functions/title-rules-guard.test.ts
  - tests/functions/nli-english-mismatch.test.ts
  - tests/functions/rematch-cached.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Make the NLI agreement guard and the dictionary proposals use `scripts/lib/title-rules.ts` (S55-T1, see **Title rules (S55)** in the contract). Scripts only. Do not edit `supabase/functions/**`, `scripts/lib/rematch.ts` or `scripts/measure-links.ts`; those belong to S55-T2.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented, with the same shape as the real cases. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0; a FAIL line is blocking.

## Changes

1. **Guard.** In `scripts/lib/nli-english-mismatch.ts`:
   - `nliEnglishMismatch(workTitle, nliTitle)` returns `titleVerdict(workTitle, nliTitle).verdict === "differ"`;
   - also export `nliVerdict(workTitle, nliTitle)` returning the full `titleVerdict` result.

   Consequences:
   - a numeral, omnibus-marker, companion or shared-prefix mismatch now blocks (`nli_english_mismatch`);
   - a non-English original or a subtitle-only difference no longer blocks.

   `proposalHasEnglishMismatch` in `scripts/rematch-cached.ts` keeps its call and its failure semantics: a lookup error still means no mismatch.
2. **Dictionary proposals.** In the English pass of `scripts/rematch-cached.ts`, a proposal with `via: "dictionary"` is kept only when the NLI original of its edition exists and `sameOrSubtitle(work.original_title, nliTitle)` is `exact` or `subtitle_only`.
   - Reuse the NLI lookup the guard already makes for the same edition; make no extra provider call for the same edition and title.
   - Otherwise drop the proposal, and the work's skip line gets the new reason `dictionary_unconfirmed`. It is a final reason: not a timing class, counted in the summary like the other skip reasons, never a proposal and never applied.
   - If the NLI lookup fails, the existing failure path applies (provider_failure with its failure detail), not `dictionary_unconfirmed`.
3. **Sibling titles for rematch.** Wire `siblingTitles(englishAuthor, workTitle)` in the real `RunDeps` of `scripts/rematch-cached.ts` as one read-only query: `select original_title from public.works where $1 = any(original_authors) and original_title <> $2 order by original_title limit 200`.
   - Pass it to the rematch deps (the optional field S55-T2 adds to `RematchDeps`) and to the providers of the `decideMissedTranslation` call.
   - The optional field is already in `RematchDeps` and `MeasureProviders` (S55-T2, merged before this task).
   - A failure is a provider failure of the work, as for every other lookup (failure detail provider `db`).
4. Do not change the `--apply` path, the `--from` path or the Hebrew pass beyond what points 1–2 need.

## Tests (`tests/functions/title-rules-guard.test.ts`, fakes and stubbed fetch only)

- Every `TITLE_CASES` entry through `nliEnglishMismatch`: true iff the verdict is `differ`.
- A rematch English run on fakes:
  - a dictionary proposal whose NLI original is exactly the work title → proposal;
  - one whose NLI original is different, or missing → `dictionary_unconfirmed`, with no proposal line;
  - an NLI error → provider_failure.
- A non-English NLI original on an author_books proposal no longer produces `nli_english_mismatch`, while a numeral mismatch does.
- `tests/functions/nli-english-mismatch.test.ts`: update only the cases whose expected value encoded the old behaviour (non-English or subtitle-only reported as a mismatch), and list each changed case in the report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Planned update to existing tests (planner decision, 2026-12-01)

The decided spec (operator: "a single-word dictionary proposal is applied only when NLI's original matches it exactly … otherwise it stays blocked and is reported as unresolved") intentionally changes the behaviour that two existing tests in `tests/functions/rematch-cached.test.ts` encode: "dictionary fallback proposes the author's book for the current work" and "apply links a dictionary proposal with dictionary status". Both expect a dictionary proposal when NLI returns `null`. This is a planned change, not a conflict.

Update only those two tests:
- Make their fake NLI return an original that is `exact` against the work title. The test's purpose is unchanged: the proposal and the apply path still work for a confirmed dictionary proposal.
- If they use a real title, replace it with an invented one of the same shape.

The `null` → `dictionary_unconfirmed` behaviour is covered in `title-rules-guard.test.ts`. Change nothing else in `rematch-cached.test.ts`.

Also fix the new test "dictionary NLI error is a provider failure" so it accounts for the automatic end-of-run recheck (S50). The final line after the recheck must still be `provider_failure` while the NLI fake keeps failing. Do not weaken it.

# Acceptance criteria

1. The tests pass, existing tests pass (apart from the listed, justified updates), and the HARD RULE check exits 0.
2. A dry run never writes: no new write path, and the read-only per-query guard from S54 covers the new query.
3. All verification commands pass.
