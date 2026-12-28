---
id: S113-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/stock-worker.ts
  - tests/functions/stock-worker.test.ts
  - docs/contract.md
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

## Planner decisions (2026-12-28, after the first attempt correctly stopped on two conflicts)

- **Existing test:** in `tests/functions/stock-worker.test.ts`, in the test around lines 190–211, you may update **only** the two `worker.claims().length` counts (about line 201, and the total about line 209) to the counts the lane design produces. Update the comment above the total to match. `release.length === 1` and `most === 1` must stay unchanged.
- **Contract:** in `docs/contract.md`, in the stock-worker paragraph, replace "It takes one request at a time through the service-only `claim_stock_request()` RPC" with wording that says it claims requests through that RPC and looks them up in one lane per catalog: Haifa and Tirat in parallel, at most one in-flight lookup per catalog. Keep the rest of the paragraph. This is an operator-approved change: "parallelizes Haifa/Tirat". Change nothing else in the contract.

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
- **Immediate claims:** a wake-up (Realtime insert or the 30 s timer) that arrives while lanes are busy must **claim right away**. It must not wait for lane work to finish. Otherwise a Tirat row that arrives just after a Haifa lookup starts still waits about 7 s, which is the very delay this task removes. The claiming loop and the lanes are independent: lane work never blocks claiming.
- **No duplicates:** `claim_stock_request()` hands out an unfinished row again after 1 minute. Keep a local set of row ids that are queued or running. A claimed id already in that set is dropped, never queued or looked up twice by this worker. Remove the id once its row is done.
- **Ending:** the drain finishes only when no row could be claimed **and** both lanes are idle.

## Tests (add to `tests/functions/stock-worker.test.ts`)

1. A Haifa row's lookup is pending (deferred). A Tirat row is then **inserted** (a Realtime wake-up): the Tirat lookup starts before the Haifa lookup resolves.
4. The same row id is claimed twice, simulating the 1-minute reclaim while queued: it's looked up and written once.
2. Two Haifa rows: the second lookup starts only after the first resolves, and each row is written and marked done once.
3. A wake-up during lane work doesn't start a second claiming loop, and rows claimed during lane work are still processed.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real E2E. The Haifa answer reaches the card in about 8 s or less.
