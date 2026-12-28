---
id: S114-T3
stage: 3
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: [S114-T2]
allowed_paths:
  - public/js/stock-coverage.js
  - public/js/card.js
  - tests/functions/stock-coverage.test.ts
  - tests/web/where-to-get.test.mjs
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

Fix report b28151b8, client side. Nearby second-hand bookstores become stock sources on the book card. S114-T2 added two `where-to-get` sources:
- `simania-stores`: five Haifa/Tivon stores through the stock worker; it may answer `pending`;
- `booksefer`: direct.

The pending retries and the honest give-up from S112/S113 already work for any source. This task only declares the two sources and their coverage points.

Operator decision, quoted:

> Card never blocks; worker-down → those rows "לא הצלחנו לבדוק כרגע".

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Existing tests stay unchanged and passing. Don't change `public/js/where-to-get.js`. If the change seems to need it, STOP and report.

## Change

### `public/js/stock-coverage.js`

Add:
- `SIMANIA_STORE_POINTS`: one `[latE4, lngE4]` (`Math.round(x * 1e4)`) per `SIMANIA_STORES[i].place` in `supabase/functions/_shared/simania-stores.ts`, in the same order;
- `BOOKSEFER_POINTS`: `[[…]]` for `BOOKSEFER_PLACE` in `_shared/booksefer.ts`.

### `public/js/card.js`

Append to `extraSources`, after Tirat:
- `{ name: FUNCTIONS.WHERE_TO_GET, body: { source: "simania-stores" }, points: SIMANIA_STORE_POINTS }`;
- `{ name: FUNCTIONS.WHERE_TO_GET, body: { source: "booksefer" }, points: BOOKSEFER_POINTS }`.

## Tests

1. `tests/functions/stock-coverage.test.ts`: parity tests for both new point lists against the server config, the same way as the Goldmund and Haifa tests.
2. `tests/web/where-to-get.test.mjs` (add only), with a fake `callFunction`:
   - With two extra sources whose bodies are `{ source: "simania-stores" }` and `{ source: "booksefer" }`, and a location in range:
     - each is called with its body;
     - a `store` place from each renders with its `website` link.
   - `simania-stores` stays `pending` through every retry while `booksefer` returns a place → the Booksefer place renders. The pending source then gives up without blocking it.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** a real E2E at 390 px standalone from HaHotrim at 20 km with 3 real books:
   - store rows from Simania sellers and from Booksefer appear when in stock, with links that open a page listing the book;
   - with the worker stopped, the other sources still render, and the store rows give up honestly.
