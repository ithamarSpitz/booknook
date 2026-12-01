---
id: S58-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/functions/_shared/bridges.ts
  - scripts/lib/hebrew-names.ts
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - tests/functions/wikidata-batch-writer.test.ts
  - tests/functions/hebrew-names-strict.test.ts
  - tests/functions/strict-label-cli.test.ts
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

The S57p measure rerun found two recall losses in the shared Hebrew-name resolution (`scripts/lib/hebrew-names.ts`):
- The `wikidataHebrewAuthors` batch can answer with a different person who has the same English name (e.g. a painter with the same surname as a poet).
- It can also answer with nothing, while the strict Wikidata label (`wikidataHebrewAuthorStrict`, which measure used before S57p) has the right Hebrew name.

Operator decision (2026-12-01), two general fixes:
1. The strict Wikidata label joins the name list, as a union after the DB names.
2. The batch verifies that the person is a writer, and drops the answer otherwise.

Rematch and measure both get the fixes through the shared module.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change 1: writer check in `wikidataHebrewAuthors` (bridges.ts)

The operator's rule, quoted: "the entity must be a writer (occupation writer/poet/novelist/author/playwright…, or "notable work" present). Otherwise drop that answer."

Operator refinements (2026-12-01), quoted:
1. "(b) Yes: a notable work counts only if it's a written work (WORK_TYPES)."
2. "Occupations: instead of a growing list, match P106 = writer Q36180 OR any subclass of it (`wdt:P106/wdt:P279* wd:Q36180`), plus author Q482980 and playwright Q214917 explicitly. That covers poet, novelist, essayist, screenwriter, children's writer and the rest, generically. If WDQS gets slow or times out with the path query in the batch, fall back to the explicit list: the 5 named plus screenwriter Q28389, essayist Q11774202, children's writer Q4853732, short story writer Q15949613. The worker reports which one it used."
3. "Missing data is not evidence. writer=false only when the entity HAS at least one P106 and none is writer-ish, and it has no written notable work. An entity with no P106 at all is kept (many lesser-known authors lack occupation data)."

The writer evidence is computed in the SPARQL query, as a boolean binding per row, e.g. `BIND(… AS ?writer)`. Per item:
- **writer-ish occupation:** `wdt:P106/wdt:P279* wd:Q36180`, or `wdt:P106` is `wd:Q482980` (author) or `wd:Q214917` (playwright).
- **written notable work:** `wdt:P800` is an item whose `wdt:P31` is in the existing `WORK_TYPES` set in bridges.ts.
- **has occupation:** the item has at least one `wdt:P106`.
- `writer` is `"false"` only when *has occupation* is true and both *writer-ish occupation* and *written notable work* are false. In every other case it is `"true"`, including an item with no P106 at all.

**Fallback.** If the path query (`wdt:P279*`) makes the batch slow or time out on WDQS, replace only the occupation test with the explicit list:
- writer Q36180, poet Q49757, novelist Q6625963, author Q482980, playwright Q214917;
- screenwriter Q28389, essayist Q11774202, children's writer Q4853732, short story writer Q15949613.

The rest of the rule is unchanged. The worker must state in its report which form it shipped, and why.

**Planner live probe (2026-12-01).** One request with 100 real first authors, using the path form and the `writer` BIND above, came back HTTP 200 in 6.9 s: 64 rows, 4 of them `writer=false`, each a different person with the same name. **Use the path form.** Fall back only if the existing chunk timeout or retry handling shows it failing. Tests use fake responses, so this choice can't be verified in tests. The planner checks it live after the merge.

The code drops a row whose `writer` binding is `"false"`. A row with no `writer` binding is kept. That keeps the existing `wikidata-batch.test.ts` fakes valid, and real responses always carry the binding.

Nothing else in the query or chunking changes. `wikidataOriginals` and `wikidataHebrewAuthorStrict` are unchanged.

## Change 2: strict label in the shared resolution (hebrew-names.ts)

- Add an optional dep `strictLabel?: (englishName: string) => Promise<string | null>` to `HebrewNameDeps`.
- The resolution order becomes:
  1. DB names, non-wikidata sources first (unchanged);
  2. the strict label, if the dep is set and the answer is non-empty;
  3. this run's batch answers (unchanged).
- De-duplicate, keeping the first occurrence. Sound is used only if all three are empty (unchanged).
- A strict-label failure calls `onFailure("wikidata", error)` and propagates. Add `"wikidata"` to the step union.
- Without the dep, behaviour is exactly as today.

## Wiring

**Planner decision (2026-12-01), after attempts 1–3 failed 6 existing tests that reached the real strict default through `runDefaults`.** Operator, verbatim: "the real strictLabel must NOT be a runDefaults default. runDefaults gets `strictLabel: undefined` (the dep is optional, so behaviour = today). The real wikidataHebrewAuthorStrict is wired in only at the CLI entry point (the import.meta.main path / the function the npm script calls), in both rematch-cached and measure, the same way measure's main builds the hebrewNames default only when it isn't provided. Add one new test proving the CLI-entry wiring passes strictLabel, using a stub."

So:
- **RunDeps, in both scripts.** Add an optional field, e.g. `strictLabel?: (englishName: string) => Promise<string | null>`. Its `runDefaults` value is `undefined`. `main(args, overrides)` behaves exactly as today unless a caller passes it.
- **CLI entry.** Only the `import.meta.main` path, i.e. what `npm run rematch:cached` / `npm run measure:links` executes, passes `strictLabel: wikidataHebrewAuthorStrict` into `main`'s overrides. Put it in a small exported helper, e.g. `cliOverrides()`, so it can be tested.
- **measure-links.ts.** `defaultHebrewNames` passes `deps.strictLabel` through to the shared module.
- **rematch-cached.ts.** Its `resolveHebrewNames` call passes `deps.strictLabel`. A failure is noted as provider `wikidata` through the existing `memoized` note.
- **New test:** `tests/functions/strict-label-cli.test.ts`. It shows that the CLI-entry wiring (the exported helper) supplies a `strictLabel` for each script and that `runDefaults` doesn't. Use a stub, never the real provider. One more stub test: when `main` gets a stub `strictLabel`, the stub is called and its answer comes after the DB names.
- **Test safety.** No existing test may reach a provider. The 6 tests that failed in attempts 1–3 must pass unedited:
  - author books ×2;
  - rematch-cached batch ×3;
  - measure "main builds read-only shared-module names".

## Tests (new files only, invented fixtures)

**`wikidata-batch-writer.test.ts`** (fake SPARQL responses):
- Same invented English name, two rows: a painter with `writer: "false"` and a writer with `writer: "true"`. Only the writer's Hebrew label is kept.
- A row without a `writer` binding is kept.
- An invented person with no occupation → kept (operator fixture). Fake the row with `writer: "true"`, and assert the query text builds `writer` from has-occupation, so an item without P106 can't be false.
- The query text contains the writer-ish occupation test (the `wdt:P279* wd:Q36180` path plus Q482980 and Q214917, or the fallback list) and the P800 / WORK_TYPES clause.

**`hebrew-names-strict.test.ts`:**
- Order: DB, then strict, then batch, de-duplicated.
- Strict only (no DB row, no batch answer) → `[strict]`, and sound is not called.
- A strict failure → `onFailure("wikidata")` and a rejection.
- Without `strictLabel`, the result equals today's.

All existing tests, including `hebrew-names.test.ts`, `measure-hebrew-names.test.ts` and `wikidata-batch.test.ts`, must pass unedited.

## Contract

Update **Hebrew author names (S57p)**:
- the strict label in the order;
- the batch writer check: the writer-ish occupation (path or fallback, whichever shipped), the written-notable-work clause, and "no P106 → kept".

# Acceptance criteria

1. The batch drops non-writer answers. The strict label joins the list after the DB names. Without the new deps, behaviour is unchanged.
2. No existing test is edited, and no test reaches a provider.
3. The HARD RULE check exits 0, and all verification commands pass.
4. Post-merge, run by the planner: a full measure `--all`, reporting how many of the 635 no_hebrew_author works move, and to which class. Plus a batch before/after diff over all first authors: answers dropped by the writer check, each listed for a manual look.
