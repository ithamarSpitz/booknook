---
id: S112-T3
stage: 3
model_class: worker
timeout_minutes: 50
review: true
allow_protected: false
depends_on: [S112-T2]
allowed_paths:
  - public/js/where-to-get.js
  - public/js/stock-coverage.js
  - public/js/card.js
  - tests/web/where-to-get.test.mjs
  - tests/functions/stock-coverage.test.ts
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8, client side. Haifa municipal libraries and the Tirat Carmel library become stock sources. S112-T2 made `where-to-get` answer `status: "pending"` for `source: "haifa-libraries" | "tirat-library"` while our VM worker fetches the catalog (usually 3–8 s). The client re-asks briefly and then renders, or gives up honestly.

Operator decision, quoted:

> If the worker is down or slow: those rows show "לא הצלחנו לבדוק כרגע", the card is never blocked, and the other sources still render.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Existing tests stay unchanged and passing. Without a `pending` response, behaviour is identical to today.

## Change

### `public/js/stock-coverage.js`

Add:
- `HAIFA_LIBRARY_POINTS`: one `[latE4, lngE4]` per `BRANCHES["haifa-libraries"]` entry in `supabase/functions/_shared/haifa-catalog.ts`, in the same order;
- `TIRAT_LIBRARY_POINTS`: the same for `BRANCHES["tirat-library"]`.

Extend `tests/functions/stock-coverage.test.ts` with parity tests, as for TLV.

### `public/js/card.js`

Append to `extraSources`:
- `{ name: FUNCTIONS.WHERE_TO_GET, body: { source: "haifa-libraries" }, points: HAIFA_LIBRARY_POINTS }`;
- `{ name: FUNCTIONS.WHERE_TO_GET, body: { source: "tirat-library" }, points: TIRAT_LIBRARY_POINTS }`.

### `public/js/where-to-get.js`

- **Pending:** when a source's response has `status === "pending"`, the source isn't settled yet. Keep its skeleton or placeholder, and call the same source again with the same body after `PENDING_DELAYS_MS = [1500, 2500, 3500, 4500]` (about 12 s in total), while the same book is still shown.
  - A later `ok` settles it as validated, like any `ok`.
  - Still `pending` after the last retry, `unknown`, or a rejection → settled as **not validated**.
  - A pending response is never cached client-side.
- **Rendering:** other sources render as soon as they settle; a pending source never delays them.
  - The S110 empty-state rules apply once **all** in-range sources have settled. With places in range, they render as normal.
  - With none: if any source wasn't validated (which includes a Haifa give-up) → `notCheckedNowText()`; if all were validated → `emptyText(radius)`.
- **Retry timers** are cancelled on `clear()` and on `show()` of another book.

## Tests (add, `tests/web/where-to-get.test.mjs`, fake timers or short injected delays)

Make `PENDING_DELAYS_MS` injectable through an option, for example `pendingDelaysMs`, so tests use small delays.

1. `pending` then `ok` with a place → the place renders, and the source was called twice with the same body.
2. Always `pending` → after the last retry, not validated. With no other places → `notCheckedNowText`. The number of calls is 1 + the number of delays.
3. One source `ok` with a place immediately, plus one pending: the place renders before the pending source settles.
4. `show(B)` during A's pending retries → no further calls for A.
5. With no pending responses, existing behaviour and call counts are unchanged (covered by the existing suite).

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real E2E at 390 px standalone from HaHotrim at 20 km:
   - the reporter's book shows the Haifa branches that have it on the shelf;
   - with the worker stopped, the other sources still render and the Haifa rows give up with the honest text.
