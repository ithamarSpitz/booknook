---
id: B1-T2
stage: 2
model_class: hard_worker
timeout_minutes: 90
review: true
allow_protected: true
depends_on:
  - B1-T1
allowed_paths:
  - scripts/relink.ts
  - scripts/relink-revert.ts
  - scripts/lib/relink-plan.ts
  - tests/functions/relink.test.ts
  - tests/functions/relink-revert.test.ts
  - package.json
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

Approved relink plan (`runs/relink-plan.md`), parts (b) and (c): `scripts/relink.ts`, a thin job over the shared matcher (`_shared/match`: `matchWork`, the duplicate guard, the audit classifier). It covers ALL cached works, linked and unlinked.

Operator decisions (2026-12-02), quoted:
1. "Dry mode writes NO prod rows: an artifact only (JSONL of would-be link_changes plus the report). link_changes is written only in live mode."
2. "Brake: the live run compares its plan to the last dry run's artifact for the same MATCHER_VERSION, and stops before writing if any action count (link/unlink) differs by >5%, or if unlinks exceed 1% of current links in one run. Per-run caps are fine too, as long as they're expressed as rules, not ids."
3. "Re-check age: 30 days."
- "Report rows are counts per rule, route and action, plus strict before/after. Any per-book detail stays in the artifact for audit, not in anything the user is asked to approve."
- "Hardcover quota sharing: the job and the live app share one key. Give the job a budget slice that leaves the app a fixed daily headroom."

Operator decision on DB credentials (2026-12-02), quoted: "Dry mode opens the DB only through `openProdDb({ readOnly: true })` (a read-only transaction, as measure does). A test asserts that dry never requests a writable connection. Live mode connects only with a dedicated env pair (e.g. `RELINK_DB_USER` / `RELINK_DB_PASSWORD`, for the relink_job role). It must refuse (exit 2, before connecting) if those are absent. Never the admin `TORIMITOR_DB_PASSWORD`. relink.yml (dry) may keep the existing secret for now, since dry is read-only by construction. Add a comment that it moves to the read-only role once the user sets its password."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

Tests never call providers or a DB: everything is injected.

## Change

1. **`scripts/relink.ts`:** the CLI `relink:run`.
   - **Flags:**
     - `--mode dry|live` (default `dry`);
     - `--out <dir>` (artifact dir, default under the runs dir);
     - `--dry-artifact <path>` (required for live: the last dry run's plan);
     - `--min-hardcover <n>` (app headroom, default 1500), `--page-cap`, `--limit`, `--incremental` (default on: process a work when `work_match_state.matcher_version < MATCHER_VERSION`, or `matched_at` is older than 30 days, or it has no state).
   - **DB credentials (decision above):**
     - **dry:** the DB is opened ONLY via `openProdDb({ readOnly: true })`, a read-only transaction, as measure does;
     - **live:** connects ONLY with `RELINK_DB_USER` / `RELINK_DB_PASSWORD` (the relink_job role), never `TORIMITOR_DB_PASSWORD` or any admin fallback.
   - **Live refusal:** live also requires the env `RELINK_MODE=live`. Without it, or without both `RELINK_DB_*` vars, the run exits 2 before any connection is opened.
   - **Per work:**
     - **unlinked works:** call `matchWork`; a proposal becomes a `link` plan row with rule `match:<via>` and route `MatchResult.route`.
     - **linked works:** run the audit classifier on each linked edition. **Only the unlink rules approved by name** in the config constant `UNLINK_RULES` (empty by default) produce an `unlink` row with rule `audit:<reason>`. An unlink plus a new proposal for the same work in the same run is a `relink`.
     - **`unlinked` editions** are reconsidered only when their stored `matcher_version` is older than `MATCHER_VERSION`.
   - **Run level:** the duplicate guard over the whole run's link rows. Two works never claim one edition.
   - **Artifacts, dry and live:**
     - `plan.jsonl`: one row per would-be change, with `simania_id`, the before and after work, the before and after status, `action`, `rule`, `route`, `evidence`, `matcher_version` and `run_id`;
     - `report.json`: counts by rule × route × action, works seen, skipped by reason, provider stats, and `matcher_version`.
   - **Strict before/after:** computed by the planner with measure, not by this script.
   - **Dry:** nothing is written to the DB, not even `work_match_state`.
   - **Live:**
     - build the full plan first, then apply the **brake** (decision 2) against `--dry-artifact` (same `matcher_version` required): exit 9, writing nothing, on breach;
     - then, per row in one transaction: update `editions.work_id` and `resolve_status` (an unlink sets `unlinked`; never a delete), insert the `link_changes` row, and upsert `work_match_state`;
     - stops: Hardcover remaining < headroom → stop before the next work, exit 4 (as rematch); page stops 6/7/8 (as rematch S64).
2. **`scripts/relink-revert.ts --run <run_id> [--apply]`:**
   - reads that run's `link_changes` and restores `work_id_before` and `status_before`, newest first;
   - inserts its own `link_changes` rows with rule `revert:<run_id>`;
   - is dry by default, and needs `RELINK_MODE=live` with `--apply`;
   - is a whole-run revert only, with no per-book flag.
3. **`package.json`:** add the scripts `relink:run` and `relink:revert`.

## Tests (stubbed matcher, DB and providers)

- **Dry:**
  - writes plan and report and makes **zero** DB write calls;
  - the counts are by rule × route × action.
- **Unlinks:**
  - with `UNLINK_RULES` empty, no unlink rows;
  - with one rule named in the test's injected config, only that reason unlinks.
- **Duplicates:** two works proposing one edition → neither is linked, and the reason is counted.
- **Live refusals:**
  - without `RELINK_MODE=live` → exit 2, and no connection opened;
  - live without `RELINK_DB_USER`/`RELINK_DB_PASSWORD` → exit 2, and no connection opened, even when `TORIMITOR_DB_PASSWORD` is set;
  - live connects with the `RELINK_DB_*` credentials only (the stubbed connect receives those, never the admin password);
  - **dry never requests a writable connection:** the stubbed `openProdDb` is called only with `readOnly: true`, and no other connect path is used;
  - brake: link count +6% vs the dry artifact → exit 9, zero writes;
  - unlinks above 1% of links → exit 9;
  - different `matcher_version` → exit 9.
- **Live writes:**
  - each row's update, `link_changes` insert and state upsert happen in one transaction;
  - an unlink sets `unlinked` and never deletes.
- **Incremental:** a fresh state with the current version is skipped; an older version or a 31-day-old one is processed.
- **Budget:** remaining below the headroom → exit 4 before the next work.
- **Revert:** restores before-values, newest first, and writes `revert:` rows; dry by default.

All existing tests pass unedited.

## Contract

A "Relink job" section: the modes, the artifact, the brake, the exit codes (2, 4, 6/7/8, 9), `UNLINK_RULES`, revert, and the Hardcover headroom.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, run by the planner, dry only:**
   - a dry run over all cached works, giving the artifact and report;
   - its link rows on the S65 corpus must equal the rematch dry proposals;
   - strict before/after via measure.
