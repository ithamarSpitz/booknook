---
id: S70-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/relink.ts
  - scripts/lib/relink-plan.ts
  - tests/functions/relink.test.ts
  - tests/functions/relink-budget.test.ts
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

The first prod dry run of the relink job (2026-12-02) stopped with exit 4 after 2850 of 3053 works.

`relink-plan.ts` calls `hardcoverRemaining()` before **every** work. That is a `{ me { id } }` Hardcover request, so the job made 2851 Hardcover requests, all of them probes: every search came from cache. The probes alone used up the daily quota down to the headroom.

The artifact also has no per-work skip reason, so differences between runs can't be explained.

Operator decisions (2026-12-02), quoted:
- "S70 is approved with one refinement to item 1: take `remaining` from the rate-limit headers of the job's real Hardcover responses whenever there are any (zero cost). Probe only at start, then at most once per 100 works if no real response has updated it, and always before a live write batch. The stop rule is unchanged. Tests: 250 cached works → 3 probes; real responses → 0 extra probes; and below headroom → exit 4. Items 2 and 3 are approved as written. skips.jsonl stays in the artifact only."
- Item 2: add `skips.jsonl`, one row per processed work that produced no plan row: `work_id`, `reason`, `evidence`, `route`. It's per-book detail and stays in the artifact.
- Named test change (quoted): "the named change to that one test is approved as proposed (start probe 1499 → exit 4, 0 matches, works_processed 0)."
- Item 3: add `works_total`, `works_processed` and `stopped` (the exit code, or null) to report.json, so a partial run is visible as one.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exception is the named change below.

Tests never call providers: everything is injected.

## Change

1. **Budget tracking (`relink.ts` / `relink-plan.ts`):**
   - Keep a run-level `remaining` value.
   - **Passive update:** wrap the fetch the job's Hardcover calls go through, the same place `statsSession` instruments providers. On every response from the Hardcover host that carries a valid integer `x-ratelimit-daily-remaining` header, set `remaining` from it and mark it "fresh since the last check". A 429 with no header doesn't update it. Don't change `scripts/lib/provider-stats.ts` or `hardcover-budget.ts`; wrap them in `relink.ts`.
   - **Probes** (`hardcoverRemaining()`):
     - once at the start, before the first work;
     - then at most once per 100 processed works, and only if no real response has updated `remaining` during those 100;
     - in live mode, always immediately before a write batch.
   - **The stop rule is unchanged:** before each work, if the known `remaining` (from a probe or a header) is below `--min-hardcover`, stop before that work with exit 4. A `null` result never stops the run, as today.
   - Inject the fetch observer and the probe so tests can drive both.
2. **`skips.jsonl` in the artifact dir:** one JSON line per processed work that produced no plan row:
   - `work_id`;
   - `reason` (the same value counted in `skipped`);
   - `evidence` (the MatchResult evidence class, or null);
   - `route` (or null);
   - `run_id`.
   Written in dry and live mode. Not printed and not in report.json.
3. **report.json:**
   - `works_total` (works loaded);
   - `works_processed` (works that reached matching);
   - `stopped` (4/6/7/8/9 or null).
   Existing fields are unchanged.

## Existing test (named planner change, approved by the operator 2026-12-02)

`tests/functions/relink.test.ts`, "hardcover headroom stops before the next work with exit four" (about line 477). It feeds `remaining = [1500, 1499]` and expects a stop **before the second work** (1 match). That pins the old probe-per-work behaviour, which the operator decision replaces.

**Allowed change:** in that one test only, make the start probe return 1499, then expect exit 4 with **0** matches and `works_processed: 0`. No other existing test may change. Any other failure: STOP and report.

## New tests (`tests/functions/relink-budget.test.ts`)

- **Probes without real responses:** 250 stubbed works, no Hardcover fetches, probe always 5000 → exactly **3** probes (start, after 100, after 200), and the run completes.
- **Real responses:** every work triggers a stubbed Hardcover fetch whose response has the header → **1** probe (the start one) and 0 extra.
- **Header below headroom:** a real response sets `remaining` below `--min-hardcover` mid-run → exit 4 before the next work. The works after it are not matched, and the report has `stopped: 4`.
- **Probe below headroom:** at the 100-work probe → exit 4.
- **Live:** a probe happens immediately before each write batch. Use a stubbed live run with injected credentials and a matching dry artifact, as in the existing live tests.
- **`skips.jsonl`:** one row per processed no-plan work, with the reason equal to the counted skip. Its line count plus the number of **distinct works** in plan rows equals `works_processed`. A work is `work_id_after ?? work_id_before`, since a work can yield more than one plan row (operator precision, quoted: "Count distinct work_ids in plan rows instead."). The report has `works_total`, `works_processed` and `stopped`.

## Contract

In the "Relink job" section:
- budget: passive header tracking, a start probe, at most one probe per 100 works, and a probe before each live write batch;
- `skips.jsonl`;
- the new report fields.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner, dry only:** full runs A and B after the Hardcover daily reset.
