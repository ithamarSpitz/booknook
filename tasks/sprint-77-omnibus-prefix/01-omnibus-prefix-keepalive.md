---
id: S77-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/functions/_shared/match/title-rules.ts
  - supabase/functions/_shared/match/version.ts
  - tests/functions/title-rules-omnibus-prefix.test.ts
  - scripts/lib/prod-db.ts
  - tests/functions/prod-db-keepalive.test.ts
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

Two items: an omnibus title rule (part 1) and a DB keepalive fix (part 2).

Operator decisions (2026-12-02/03), quoted:
- "#21 is wrong under our own rules: an omnibus "<A> / <A Revisited>" linked to a Hebrew edition of only <A>. This must be fixed by RULE before live, otherwise a known-wrong link goes in."
- "The general rule: " / " (and " & ") between two parts, each ≥2 words, where the second part's words BEYOND the shared prefix don't appear in the candidate → omnibus → differ. That must hold in sameOrSubtitle, the equal-main exemption and every route."
- "(b) approved too: a small sprint, KEEPALIVE_MS → 20s plus a test that keepalive < the role's idle timeout."
- "Then bump MATCHER_VERSION."
- After the first draft: "rule the 1-word case in. The first part may be ≥1 significant word, and the second part must be ≥2 words (a "<W> / <W> <X>" vs "<W>" shape, e.g. a sequel volume)."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

Fixtures are **invented**, e.g. "Glass Harbor / Glass Harbor Returns". `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Part 1: the omnibus rule with shared-prefix parts (`title-rules.ts`)

**Diagnosis (planner, from the real code):** in `splitOmnibus` (about line 403), the work title `"<A> / <A> <X>"` splits into the parts `"<A>"` and `"<A> <X>"`. Against the candidate `"<A>"`, **both** parts "agree" (`agreesWithPart`): the first exactly, and the second by similarity ≥ 0.6 because of the shared prefix. The check `if (agreeing !== 1) return false` then gives up, and no rule blocks. `sameOrSubtitle` returns null for this pair, and the equal-main exemption doesn't apply. The candidate `"<A> <X>"` is already blocked (`shared_prefix`).

**Change:** in `splitOmnibus`, handle `agreeing === 2` instead of returning false:
- only for a **strong** separator (`" / "` or `" & "`);
- with the **first part having ≥ 1 significant word and the second part ≥ 2** (`significantWords`), per the operator's ruling above;
- when `sameOrSubtitle(workTitle, candidate) === null`;
- when the two parts share a **word prefix** of length k ≥ 1 (`normWords`).

Then return true (omnibus) if **some** part has ≥ 1 significant word beyond that shared prefix and **none** of those words appear in `normWords(candidate)`. In every other case, keep today's behaviour. The `agreeing === 1` path is untouched.

The planner's prototype of exactly this is `runs/s77-blast/title-rules-proto.ts`, in the `agreeing === 2` block. It's a reference only; write the code in the module's own style.

**Planner blast with that prototype (cache-only, read-only):**
- **Pairs:** 1,681. Links 1,406 (NLI/WD originals), p99 98, and B's 150 link rows with NLI, WD and Simania-page originals (172 pairs).
- **Changes: exactly 1.** The B150 omnibus pair (`unknown/not_english` → `differ/omnibus`).
- **Links: 0 changes. p99: 0 changes.** The p99 `replay_blocked` pairs are unchanged (no agree gained).
- Output: `runs/s77-blast/out.jsonl`.

**Re-blast after the 1-word ruling** (`runs/s77-blast/out2.jsonl`): still **exactly 1 change**, the same B150 omnibus pair. Links and p99 have 0 changes.

## Part 2: keepalive (`scripts/lib/prod-db.ts`)

- **The bug:** `KEEPALIVE_MS = 60_000` (about line 130) equals the reader role's former `idle_in_transaction_session_timeout` (60 s). That role's sessions were killed mid-run, and measure classed 1,341 works `failed`. The operator raised the role's timeout to 15 min.
- **Change:** set `KEEPALIVE_MS = 20_000`, and add an exported constant `READER_IDLE_TIMEOUT_FLOOR_MS = 60_000` with a comment: the lowest idle-in-transaction timeout the read-only role may have; the keepalive must stay well below it.
- **Test (`prod-db-keepalive.test.ts`):** `KEEPALIVE_MS * 2 <= READER_IDLE_TIMEOUT_FLOOR_MS`, and the guard's keepalive timer is scheduled with the default `KEEPALIVE_MS`, using the existing test hooks (`timers`).
- Existing prod-db tests pass unedited. One passes its own `keepaliveMs: 1234`.

## Part 3: `MATCHER_VERSION` (`version.ts`)

`MATCHER_VERSION = 2`, since this changes matcher behaviour. If any existing test pins the value 1, **STOP and report**. The planner found none by grep.

## Tests (`title-rules-omnibus-prefix.test.ts`; invented titles)

- `"<A> / <A> <X>"` vs `"<A>"` → `titleBlock` = `"omnibus"`, and `titleMatches` = false.
- `"<A> / <A> <X>"` vs `"<A> and <A> <X>"` (both parts present) → not blocked by omnibus.
- `"<A> / <A> <X>"` vs `"<A> <X>"` → still `shared_prefix`, as today.
- `"<A> & <A> <X>"` behaves like `/`.
- `" and "` as the separator, with the same shape → unchanged from today. It's a weak separator.
- A single-word first part (`"<W> / <W> <X>"` vs `"<W>"`) → `"omnibus"` (ruled in).
- A single-word second part (`"<A B> / <A>"` vs `"<A B>"`) → unchanged from today.
- Two unrelated parts → unchanged (today's `agreeing === 1` path).
- `MATCHER_VERSION === 2`.

All existing tests pass unedited.

## Contract

- the title-rules section: the omnibus rule for shared-prefix parts;
- the matcher version note;
- the prod-db keepalive.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:**
   - re-blast merged rules against the base snapshot: identical to the prototype blast (exactly 1 change);
   - rerun measure-before (now as the reader with a 20 s keepalive): no mass `failed`;
   - dry B2 (one full run; the brake reference becomes B2);
   - diff vs B = exactly the omnibus row(s) removed;
   - strict before/after from B2;
   - the live rehearsal on B2's first 3 rows.
