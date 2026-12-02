---
id: A1-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/functions/_shared/match/**
  - scripts/lib/title-rules.ts
  - scripts/lib/nli-names.ts
  - scripts/lib/simania-page.ts
  - scripts/lib/page-provider.ts
  - scripts/lib/rematch.ts
  - scripts/lib/link-audit.ts
  - scripts/measure-links.ts
  - tests/functions/shared-match-move.test.ts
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

Approved relink plan (`runs/relink-plan.md`), part (a): "Move the matching logic (title rules, names/skeleton, NLI names, page bridge, author check, duplicate guard) into code production can run, so add-book and the relinker use ONE implementation."

Operator decision (2026-12-02), quoted: "S65 (language gate + dictionary veto + skeleton author) goes BEFORE A1, so A1 moves the final rules."

This task is a **pure move**, with **no behaviour change**. A1-T2 extracts rematch's per-work decision.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. **Create `supabase/functions/_shared/match/`, and move the bodies there verbatim:**

   | scripts file | new `_shared/match/` file |
   |---|---|
   | `scripts/lib/title-rules.ts` | `title-rules.ts` |
   | `scripts/lib/nli-names.ts` | `nli-names.ts` |
   | `scripts/lib/simania-page.ts` | `simania-page.ts` |
   | `scripts/lib/page-provider.ts` | `page-provider.ts` |
   | the matching helpers of `scripts/lib/rematch.ts` (`authorAgreesWithWork`, `authorVariants`, `authorNamesFromLinks`, `titleMatches` and what they need) | `author.ts` / `titles.ts` |
   | the classifier of `scripts/lib/link-audit.ts` (not its I/O) | `audit.ts` |
   | from `scripts/measure-links.ts`: `decideMissedTranslation`, `MeasureProviders`, `WorkDecision`, `EvidenceClass` and the helpers it uses (`nameGuardOk`, …) | `decide.ts` |

   - Fix the relative imports to `../`.
   - **No Node, npm or `Deno.readTextFile`** in `_shared/match`: it must type-check and run in the edge runtime. Anything that needs a file or a DB stays in `scripts/`. `npm:postgres` stays out.
2. **Every old module becomes a thin re-export of the moved names:** `export { … } from "../../supabase/functions/_shared/match/…"`. Its non-moved code (CLI, I/O) stays.
   - **All existing imports work unchanged**, tests included.
   - `measure-links.ts` re-exports everything it exported before.
3. **Add `supabase/functions/_shared/match/version.ts`:** `export const MATCHER_VERSION = 1;` with a comment saying any rule sprint bumps it.
4. **No `_shared` module outside `match/` may import `match/` yet.** A2 wires `catalog.ts` later.

## Tests

- **`shared-match-move.test.ts`:**
  - each moved name is the **same function object** whether imported from `scripts/lib/…` or `_shared/match/…`;
  - `MATCHER_VERSION` is a positive integer;
  - a static check that no file under `_shared/match/` imports `npm:`, `node:` or `scripts/`, or calls `Deno.readTextFile`, `Deno.writeTextFile` or `Deno.Command`.
- **All existing tests pass unedited.**

## Contract

A short "Shared matcher" section: where the matcher lives, the re-export rule, and `MATCHER_VERSION`.

# Acceptance criteria

1. A pure move: all existing tests pass unedited, and `check:functions` passes.
2. The HARD RULE check exits 0.
3. **Post-merge, run by the planner:**
   - **Title-rules blast:** old sha vs new, 0 changes.
   - **Dry rematch over the S65 211-id corpus:** identical output.
   - **measure --all:** 0 class diffs.
