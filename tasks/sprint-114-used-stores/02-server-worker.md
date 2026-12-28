---
id: S114-T2
stage: 2
model_class: worker
timeout_minutes: 75
review: true
allow_protected: true
depends_on: [S114-T1]
allowed_paths:
  - supabase/migrations/20261228000300_store_requests.sql
  - supabase/tests/24_store_requests.sql
  - supabase/functions/_shared/types.ts
  - docs/contract.md
  - supabase/functions/where-to-get/index.ts
  - tests/functions/where-to-get.test.ts
  - scripts/lib/stock-worker.ts
  - tests/functions/stock-worker.test.ts
  - docs/stock-worker.md
context:
  - architecture.functions
  - architecture.data_model
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8: show nearby second-hand bookstores. S114-T1 added two lookups:
- `lookupSimaniaStores` in `_shared/simania-stores.ts`;
- `lookupBooksefer` in `_shared/booksefer.ts`.

Read both first. This task wires them in:
- **Simania store sellers** go through the existing VM stock worker queue, because simania.co.il answers 403 to every Supabase region. Source `simania-stores`.
- **Booksefer** is called directly from `where-to-get`, because it answers Supabase. Source `booksefer`.

Operator decisions, quoted:

> Probe result (deployed, run from 3 regions, deleted): Simania bookpage + api/mcp = 403 everywhere (Israel-blocked). Neta sitemap/product + Booksefer search = 200 everywhere (Supabase-direct). Build it:
> 1) Simania seller source → via the existing VM stock-worker (new source key, same pattern as Haifa): one book-page fetch per book, parse initialSellers, keep only the curated STORE accounts that are in-stock AND active, place each at its configured address. …
> 2) Booksefer → Supabase-direct on-demand search (not a Simania seller), in-stock only, title+author match, its own address דרך העצמאות 82.
> 3) Leave the live Goldmund catalog path as-is; de-dupe if Goldmund also appears via Simania.
> Rules unchanged: in-stock only, honest UA, caches, rate limit, no evading blocks, no new services. Card never blocks; worker-down → those rows "לא הצלחנו לבדוק כרגע".
> … Update docs/stock-worker.md for the new source.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no book ids;
- no author names;
- no allow-lists or deny-lists of books.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

Protected files: change `docs/contract.md` and `types.ts` only as described below.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Every existing `where-to-get` and `stock-worker` test stays unchanged and passing: the existing sources and the Haifa/Tirat lanes behave exactly as now. Tests never call the network. Don't run `npm run test:db` or `supabase test db`: the planner runs them post-merge. Don't modify `_shared/simania-stores.ts`, `_shared/booksefer.ts`, `scripts/stock-worker.ts`, `scripts/stock-worker.service` or the existing migrations.

## Migration `supabase/migrations/20261228000300_store_requests.sql`

- Replace the check on `public.stock_requests.source` so it also allows `'simania-stores'`. The constraint is the inline check from `20261228000200`, which Postgres names `stock_requests_source_check`. Drop it with `if exists`, then add it again with `('haifa-libraries','tirat-library','simania-stores')`.
- Nothing else changes: same claim function, same grants, same publication.
- `supabase/tests/24_store_requests.sql` (pgTAP):
  - a `simania-stores` row inserts and is claimed by `claim_stock_request()`;
  - an unknown source is still rejected;
  - authenticated still can't insert.

## `types.ts` / `docs/contract.md`

- Both source unions (`WhereToGetRequest.source`, `WhereToGetResponse.source`) gain `"simania-stores" | "booksefer"`.
- Contract: document both sources.
  - **`simania-stores`:** queued like Haifa, key `simstores:<id>`. The worker reads the Simania book page and keeps only the configured store sellers that are in stock and active. Each place's `website` is the Simania book page.
  - **`booksefer`:** direct, key `booksefer:<id>`, TTLs 6 h for `ok` and 10 min for `unknown`, admission through `acquire_stock_lookup`. The place `website` is the item page.
  - State that private sellers are never shown.

## `where-to-get/index.ts`

- **Accept** both new sources in the allowed list.
- **`simania-stores`:** use the existing `queuedLookup` with key prefix `simstores`. Generalise its source parameter and key prefix; keep the Haifa/Tirat keys exactly `haifa:` / `tirat:`. Never fetch Simania pages from the function.
- **`booksefer`:** the same flow as `tlv-libraries`, with key `booksefer:<id>`:
  1. a fresh cache hit (`ok` 6 h, `unknown` 10 min) returns it;
  2. on a miss, call `acquire_stock_lookup`; a rejection → `unknown`, not cached;
  3. if admitted, run `lookupBooksefer(edition, deps.fetch, …)` through an injectable `deps.lookupBooksefer`, as `lookupEvrit` is injected;
  4. upsert the cache and return it with `source: "booksefer"`.
- No other source changes behaviour.

## Worker, `scripts/lib/stock-worker.ts`

- **`StockRequest.source`:** add `"simania-stores"`.
- **Dispatch:** for `simania-stores`, call `deps.lookupStores ?? lookupSimaniaStores` with `(row.simania_id, deps.fetch)`. Catalog sources keep `lookup`/`lookupCatalog`. A throw → `unknown`, as today.
- **Lanes:** `simania-stores` gets its own lane through the existing per-source lane map. At most one Simania page is in flight, and it never waits for the library lanes.
- **Logging:** the same single line per row.

## `docs/stock-worker.md`

Add a section for the new source:
- what it does;
- why it is on the VM: the Simania 403 from Supabase;
- the 5 stores, and where their config lives (`_shared/simania-stores.ts`);
- the migration `20261228000300_store_requests.sql`;
- how to verify, with a `simania-stores` log line.

Add a **Deploying a code change** section (or extend it if one exists):

```
cd ~/projects/booknook && git pull --ff-only && systemctl --user restart stock-worker
```

The running process doesn't reload code by itself.

## Tests

`tests/functions/where-to-get.test.ts` (add only):
1. `simania-stores`:
   - a miss → admission + insert with key `simstores:<id>` → `pending`;
   - an open request → `pending` with no admission;
   - a cache hit → cached places.
2. `booksefer`:
   - a miss → admission → lookup → cache upsert → `ok` with the place;
   - a rejected admission → `unknown`, with no lookup and no upsert;
   - a cache hit → no lookup.
3. An unknown source → 400. The existing sources are covered by the existing tests.

`tests/functions/stock-worker.test.ts` (add only):
1. A `simania-stores` row calls the store lookup with the row's `simania_id`, not the catalog lookup, and writes the cache + done.
2. A `simania-stores` row and a `haifa-libraries` row are in flight at the same time; that is, separate lanes.
3. A store-lookup throw → `unknown` is cached.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:**
   - `supabase migration up --local` + `supabase test db` pass;
   - the local worker serves a real `simania-stores` request from this VM;
   - Booksefer answers from the local functions.
