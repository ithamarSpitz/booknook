---
id: S58b-T2
stage: 2
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on:
  - S58b-T1
allowed_paths:
  - supabase/functions/_shared/bridges.ts
  - tests/functions/wikidata-batch-authored.test.ts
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

S58's writer check in `wikidataHebrewAuthors` drops real authors whose Wikidata entity has an occupation that isn't writer-ish: scientists, judges, chefs, mangaka, memoirists. The post-merge batch diff changed 58 authors, many of them correct drops (painters, athletes, politicians), but some were real authors.

Add a third arm of writer evidence.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change (bridges.ts, `wikidataHebrewAuthors` query only)

Operator decision (2026-12-01), quoted: "the person is P50 (author) of at least one item whose type is a written work (P31/P279* into WORK_TYPES). That's "has authored a book", which is general and catches the scientists, memoirists, chefs and mangaka. Keep the no-P106 → kept rule."

The `P31/P279*` in that quote is superseded by the operator's later choice of the direct form (below).

- New arm: `authored` = `EXISTS { ?b wdt:P50 ?item . ?b wdt:P31 ?t . VALUES ?t { <WORK_TYPES> } }`, with a **direct `wdt:P31`, no `P279*`**.
- Operator decision (2026-12-01), quoted: "P50 arm: B (direct P31). The same verdicts at 6.6 s beat 44 s near the timeout."
- `writer = !hasOcc || writerOcc || writtenWork || authored`.
- Nothing else changes: chunking, retries, other queries, and the keep-a-row-without-a-binding compatibility.

**Planner live probes (2026-12-01).** One WDQS request each, 100 real first authors: the 58 S58 batch-diff authors plus others.
- **As specified** (`?b wdt:P31/wdt:P279* ?t`): HTTP 200 in **44.4 s**. The S58 query took 6.9 s, and WDQS times out at 60 s.
- **Direct type** (`?b wdt:P31 ?t`, no `P279*`): HTTP 200 in **6.6 s**, with **identical** writer verdicts on all 110 rows.
- Effect on the S58 dropped answers, in both forms:
  - **13 come back:** scientists, a judge, chefs, mangaka, some memoirists.
  - **Still dropped:** painters (incl. the Homer case and the "(צייר)" entries), athletes ("(כדורסלן)", "(כדורגלן)"), politicians, and other people with the same name.
  - Also still dropped: some real memoirists with no P50 book item, and alternative spellings.

**Chosen: (B), the direct form.**

The operator, verbatim: "If the P50 arm makes the batch query time out or 429 repeatedly, report back; don't drop the arm silently." The worker can't measure WDQS (tests never call providers). It ships the arm as specified, and the planner checks it live after the merge.

## Tests (new file, fake SPARQL responses)

- An invented person whose only evidence is `authored` gets `writer: "true"` and is kept.
- The query text contains the P50 arm, with a direct `?b wdt:P31` (no `P279*` inside the authored arm) and the WORK_TYPES values.
- The existing writer tests (`wikidata-batch-writer.test.ts`, `wikidata-batch.test.ts`) pass unedited.

## Contract

Add the authored arm to **Hebrew author names (S57p)**. Record that the direct `wdt:P31` form was chosen for WDQS cost, after a live probe showed identical verdicts to the `P31/P279*` form (6.6 s vs 44.4 s per 100 names).

# Acceptance criteria

1. The query contains the authored arm. All existing tests pass unedited.
2. The HARD RULE check exits 0, and all verification commands pass.
3. Post-merge, run by the planner:
   - a live batch diff against pre-S58, reporting how many of the 58 changed authors come back, and confirming that the painters, athletes and politicians stay dropped;
   - WDQS timing and any 429 or timeout, reported, not silently worked around;
   - then a full measure `--all`.
