---
id: S61-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S61-T1
allowed_paths:
  - scripts/measure-links.ts
  - tests/functions/measure-nli-names.test.ts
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

Wire `scripts/lib/nli-names.ts` (S61-T1) into `scripts/measure-links.ts`. It does two things:
- **Positive route:** when every existing name source gives nothing, NLI may give the Hebrew name. The normal Simania search and title rules then run on it.
- **Negative:** when NLI has **no Hebrew records at all** for the author, the work gets a new class `no_hebrew_editions`. It counts as a real negative, but with an honest error term.

User decision (via the operator, 2026-12-01), quoted: "Those unclear is a part of the miss rate". The headline is `missed_rate_strict_high`.

Operator decisions (2026-12-01), quoted:
- "The negative (no_hebrew_editions) counts, with your two guards … plus an honest error term. The headline's strict rate adds `no_hebrew_editions × 0.0276` (the 95% upper bound of the measured false-"none" rate) as expected hidden misses, so the negatives are never treated as perfectly clean. Put the factor in the contract with its source, and re-measure it whenever the gate is rerun."
- "agreed, drop the year guard … Keep the name guard and the 0.0276 factor."
- "Pseudonyms: accepted as a known residual, covered by the error term."
- "Surname-only query as a fallback only when the full-name variants find 0 books, with the skeleton filter, and never counted as catalog_checked if it truncates."
- "Use the same skeleton function for the Simania author filter."

Evidence:
- `runs/nli-gate1/report.md`, Gate 1: 708 known-translated authors, 1.55% false "none", 95% upper bound 2.76%.
- `runs/nli-names/report.md`, the positive bench:
  - 640 works, 85 named, +15 missed;
  - the sanity cases pass;
  - strict, in-use: 0.1495 → 0.0964;
  - strict, all: 0.4949 → 0.3343.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (measure-links.ts only)

1. **New optional provider:** `MeasureProviders.nliAuthor?: (englishName: string) => Promise<{ records: number; names: string[] }>`. Without it, behaviour is exactly as today.
2. **In `decideMissedTranslation`:** this applies only when the resolved name list (from `hebrewNames` or `hebrewAuthor`, as today) is **empty** and `nliAuthor` is set. Call it once with the English author.
   - `names` non-empty → scan them as today's names. Mark them NLI-derived, for step 4.
   - `names` empty, `records === 0` and `nameGuardOk(englishAuthor)` → class **`no_hebrew_editions`**.
   - Anything else stays `no_hebrew_author`, including `records > 0` with no name, and a name that fails the guard.
   - A thrown error is a provider failure, handled exactly like today's provider failures (`failed`). **An error is never a negative.**
3. **Author filter:** the Simania book filter becomes `similarity(name, book.author) >= 0.6 || sameAuthorSkeleton(name, book.author)`, for every name.
   - Planner choice, for the operator's read: a union, so every book accepted today is still accepted and existing results can only gain books.
4. **Surname fallback, NLI-derived names only:** if the full-name scan over all NLI-derived names accepted 0 books, scan each name again with the query = its last word.
   - Same paging and `truncated` logic as today.
   - The filter is `sameAuthorSkeleton(name, book.author)` only.
   - If this scan truncates, the work can't be `catalog_checked`; it's `catalog_truncated` unless missed, as today.
5. **New class `no_hebrew_editions`** in `EvidenceClass`, in the classification output, and in the in-use output.
   - It isn't part of `no_evidence`, `missed_rate_low` or `missed_rate_high`.
   - Export a named constant `NO_HEBREW_EDITIONS_FALSE_NONE = 0.0276`, with a comment naming its source (Gate 1, 2026-12-01, 95% upper bound of the false-"none" rate on 708 known-translated authors; re-measure when the gate reruns).
   - `missed_rate_strict_high` adds `NO_HEBREW_EDITIONS_FALSE_NONE × no_hebrew_editions` to its numerator, and keeps every class it counts today.
6. **CLI-only wiring:** `cliOverrides()` supplies `nliAuthor: (name) => fetchNliAuthor(name)`, with a per-run memo by English name, through `RunDeps` like `pageOriginal`.
   - It is never a `runDefaults` value, so no test can reach the network.
   - NLI requests go through the existing throttled, cached client (nli group).
7. **Unchanged:**
   - `classifyUnlinkedWork` keeps running its `wikidata_he` route after a non-missed existing decision, as today, so it may replace `no_hebrew_editions` exactly as it replaces other classes.
   - `rematch:cached` passes no `nliAuthor`, so it is unchanged.
   - The page bridge, its block stop and cap, and the title rules are unchanged.

## Tests (new file `measure-nli-names.test.ts`; invented fixtures, stubbed providers only)

- **Without `nliAuthor`:** results equal today's for a no-name work and a named work.
- **Empty names + NLI names:** the NLI names are searched. A matching book with an agreeing original → `missed`, with `hebrewName` set when `withName` is on.
- **Empty names + `records: 0`:** → `no_hebrew_editions`. With an initial or `Jr.` in the Latin name → `no_hebrew_author`.
- **Empty names + `records > 0`, `names: []`:** → `no_hebrew_author`, never the negative.
- **`nliAuthor` throws:** → `failed`, never the negative.
- **Names from `hebrewNames` exist:** `nliAuthor` is not called.
- **Skeleton filter:** a book whose author is a plene/defective spelling of the name, below 0.6 similarity, is now accepted. A book accepted by similarity today is still accepted.
- **Surname fallback:**
  - Runs only when the NLI full-name scan accepted 0 books.
  - Doesn't run for non-NLI names.
  - Accepts only skeleton-matching authors.
  - A truncating fallback is never `catalog_checked`.
- **Summary:**
  - With 1 `no_hebrew_editions` work out of N, `missed_rate_strict_high` equals `(today's numerator + 0.0276) / N`, rounded as today.
  - `missed_rate_low` and `missed_rate_high` are unchanged.
  - The class count appears in the output.
- **Wiring:** `cliOverrides()` includes `nliAuthor`, and `runDefaults` doesn't.

All existing tests pass unedited.

## Contract

- **Evidence classes:** add `no_hebrew_editions` with its exact condition.
- **Measure parity:** update the name order (… then sound, then NLI only if still empty) and the author filter (similarity OR skeleton).
- **New paragraph, NLI author names (S61):**
  - the query;
  - the derive rules (majority, single record, word count, sound check);
  - the variants;
  - the guard;
  - the surname fallback;
  - the error-is-never-a-negative rule;
  - the strict formula with `NO_HEBREW_EDITIONS_FALSE_NONE = 0.0276` and its source;
  - the note that pseudonyms are a known residual covered by the term.

# Acceptance criteria

1. With the provider set, the route and the negative work as above. Without it, every result is unchanged, and all existing tests pass unedited.
2. The strict formula includes the error term, and the low and high rates are unchanged.
3. The HARD RULE check exits 0, and all verification commands pass.
4. Post-merge, run by the planner: a full `measure --all` and an in-use report. The **strict rate first**, for in-use and all; then the class changes vs the S60 run (`runs/s60/`, by index and title), the new missed (each checked), the `no_hebrew_editions` count, and NLI request count and timing.
