---
id: S54-T5
stage: 5
model_class: hard_worker
timeout_minutes: 120
review: true
depends_on:
  - S54-T4
allowed_paths:
  - scripts/lib/run-history.ts
  - scripts/lib/matcher-version.ts
  - scripts/report-stuck.ts
  - scripts/rematch-cached.ts
  - scripts/measure-links.ts
  - package.json
  - tests/functions/run-history.test.ts
  - tests/functions/matcher-version.test.ts
  - tests/functions/report-stuck.test.ts
  - tests/functions/rematch-evidence.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - >-
    node -e "const p=require('./package.json');if(!p.scripts['report:stuck'])throw new Error('report:stuck');if(/allow-net/.test(p.scripts['report:stuck']))throw new Error('report:stuck must not use the network')"
---

# Goal

Implement **Matcher version (S54)**, **Run history (S54)**, **Timing classes (S54)**, **English evidence (S54)** and **Stuck report (S54)**. Spend few tokens.

1. **`scripts/lib/matcher-version.ts`:** `matcherVersion(readFile?, listDir?)`, exactly as in the contract. File access is injectable for tests.
2. **`scripts/lib/run-history.ts`:**
   - `appendRun` and `appendHistory` write to `<runsDir>/runs.jsonl` and `history.jsonl` with the same flushed append writer as `scripts/lib/run-out.ts` (reuse it);
   - `isTimingClass(result)`;
   - `latestByKey(lines, mode)`.
   `rematch:cached` (English and `--hebrew` dry runs) and `measure:links` append a history line per final result, recheck results included (`rechecked: true`; the replaced first result is not written), and one `runs.jsonl` line at the end. A crash leaves the history lines already written. A `--from` / `--apply` run writes neither file.
3. **English evidence:** carry the evidence class of the existing `decideMissedTranslation` result onto the English skip line as `"evidence"`. Reuse the classifier `measure-links.ts` uses (export it if needed; don't duplicate it). Don't add provider calls.
4. **`scripts/report-stuck.ts`** plus the npm script `report:stuck` (`deno run --allow-read --allow-env`). It reads only `history.jsonl` and prints the contract's JSON (including the `has_translator` split for Hebrew keys: editions without a translator are their own group `no_translator_recorded`, which is never counted as fine or resolved, because a missing field doesn't prove the book is an original), with `--top` and `--mode`. Ages are computed against an injectable `now`.

# Acceptance criteria

1. `matcher-version.test.ts`: the same contents with CRLF vs LF give the same version; changing any listed file changes it; files are taken in sorted order.
2. `run-history.test.ts`: for a fake run with one proposal, one `no_candidate` and one provider_failure that is rechecked into `no_candidate`, history has 3 lines with the right `timing` / `rechecked`. `--apply` writes nothing.
3. `report-stuck.test.ts`: the Hebrew `has_translator` split is counted; fixture history over 3 runs gives the right reason counts, age buckets, runs-unresolved and top-N order. A key that got a proposal in its latest run is not stuck. A timing-class key is counted under `provider_failure`, never as an evidence class.
4. `rematch-evidence.test.ts`: an English work with no proposal gets `evidence` equal to what `measure:links` gives for the same fake answers.
5. Existing tests pass, and all verification commands pass.
