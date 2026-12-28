---
id: S113-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - scripts/lib/stock-worker.ts
  - tests/functions/stock-worker.test.ts
context:
  - architecture.functions
  - architecture.testing
environment: null
verification:
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8, S112 follow-up. The planner's real E2E (local stack, real catalogs, 390 px) found a problem with `scripts/lib/stock-worker.ts`: it handles one row at a time. When a card opens, the Haifa and Tirat requests arrive together, and the second one waits for the first. The Haifa answer then lands about 10–11 s after the request, right at the client's give-up time (about 12 s). Haifa takes about 6–7.5 s and Tirat about 4 s.

Operator decision, quoted:

> runs 1–2 catalog calls (honest UA, rate limit, 6h cache) … Client re-asks ~12s then shows "לא הצלחנו לבדוק כרגע".

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network.

## Change

- **Lanes:** process rows in one **lane per source**, so Haifa and Tirat lookups run concurrently. There is still at most **one** in-flight lookup per source; the two catalogs are different hosts, and `lookupCatalog` keeps its own pause between requests.
- **Draining:** the drain keeps claiming rows (`claim_stock_request`) until none are left. Each claimed row goes to its source's lane. A lane runs its rows one after another, first in, first out. A row for a busy lane waits in that lane's local queue; it's already claimed, so no other worker takes it.
- **Unchanged:** the rest stays exactly as it is now:
  - the single-drain guard and the run-again flag;
  - the 30 s safety drain;
  - cache upsert then `done_at`;
  - the log line;
  - unknown handling;
  - key redaction.
- **Ending:** the drain finishes only when no row could be claimed **and** both lanes are idle.

## Tests (add to `tests/functions/stock-worker.test.ts`)

1. One Haifa and one Tirat row with deferred lookups: both lookups start before either resolves.
2. Two Haifa rows: the second lookup starts only after the first resolves, and each row is written and marked done once.
3. A wake-up during lane work doesn't start a second drain, and rows claimed during lane work are still processed.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real E2E. The Haifa answer reaches the card in about 8 s or less.
