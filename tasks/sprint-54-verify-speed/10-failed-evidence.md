---
id: S54-T10
stage: 9
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on:
  - S54-T9
allowed_paths:
  - scripts/rematch-cached.ts
  - tests/functions/rematch-evidence.test.ts
context:
  - contract
  - architecture.matching
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
---

# Goal

A failed provider lookup must never be reported as a settled result. Spend few tokens.

Found by the live 50-work bench: 3 works were `author_mismatch` without `evidence` in run 1 and `author_mismatch` with `evidence: "unbridged_books"` in run 2.

Cause, in the English per-work path of `scripts/rematch-cached.ts`:
- `authorMismatch` can already be true when the evidence step (the `classifyEnglishEvidence`-style block guarded by `!proposal && !anyFailed && !linkedElsewhere`, around line 1649) runs.
- If that step fails, it sets `anyFailed = true`.
- The final reason chain (around line 1736) is `authorMismatch ? "author_mismatch" : anyFailed ? "provider_failure" : ...`.
- So the provider failure is hidden. The line is emitted as a clean `author_mismatch` with no evidence: it is not rechecked, and it counts as settled in history and in the headline.

1. **Fix.** In the final reason chain, `anyFailed` takes precedence over `authorMismatch`. That matches `reasonBeforeDictionary`, which already ranks `anyFailed` first. Such a line is `skipped: "provider_failure"` with its `failures`, is a timing class in history, and is rechecked once like any other provider failure.
2. Change nothing else in the matcher. Proposals, the other reasons and their evidence stay as they are.

# Acceptance criteria

1. `rematch-evidence.test.ts` gains tests with stubbed fetch and fakes, no network:
   - a work whose author check fails (author_mismatch) and whose evidence lookup (wikidata or nli fake) throws is emitted as `skipped: "provider_failure"` with `failures`, and no `evidence`;
   - the same work with a working evidence lookup is `author_mismatch` with its `evidence` class;
   - with the failure first and success on the recheck, the final line is the second form.
2. Existing tests pass unchanged. If one asserted the old precedence, say so in the report.
3. All verification commands pass.
