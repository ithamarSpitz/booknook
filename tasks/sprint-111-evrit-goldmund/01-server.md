---
id: S111-T1
stage: 1
model_class: worker
timeout_minutes: 75
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261228000100_store_sources.sql
  - supabase/tests/22_store_sources.sql
  - supabase/functions/_shared/evrit.ts
  - supabase/functions/_shared/goldmund.ts
  - supabase/functions/_shared/types.ts
  - supabase/functions/where-to-get/index.ts
  - tests/functions/evrit.test.ts
  - tests/functions/goldmund.test.ts
  - tests/functions/where-to-get.test.ts
  - docs/contract.md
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

Fix report b28151b8, server side. Two new sources go into the existing `where-to-get` function:

1. **Ivrit (e-vrit)**: the address of the book's own product page.
2. **Goldmund**: a used bookstore in Haifa that publishes its whole stock as a public catalog file.

Operator decisions, quoted:

> Go: build the Ivrit product-page restore, Haifa libraries (18 branches) and Goldmund … Rules:
> 2) Same as TLV: on demand only, cache, rate limit, honest UA, and in-stock only …
> 3) Goldmund: use their public catalog file, refreshed at most daily. No per-book requests.
> 5) If Ivrit can't resolve a book's page, keep the button and fall back to the Ivrit home page.

(Haifa libraries were later dropped by the operator: "Haifa/Tirat are out". Don't build them.)

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles and authors in tests.

Protected files: this task may change `docs/contract.md` and `supabase/functions/_shared/types.ts` only as described below. That is the operator-approved interface change for this build.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Every existing `where-to-get` test (no `source` in the request) must pass unchanged: that request still means the Tel Aviv libraries, with identical behaviour.

Tests never call the network. Stub `fetch`.

## Request and response (`types.ts`, `docs/contract.md`)

- `WhereToGetRequest = { simania_id: number; source?: "tlv-libraries" | "goldmund" | "evrit" }`. A missing `source` means `"tlv-libraries"`. Any other value returns 400.
- `WhereToGetResponse.source` widens to the same union, and the response gains an optional `url?: string | null`, used only by `evrit`.
- In `docs/contract.md`, in the `where-to-get` section, document the two sources in the same style as the TLV text: what is called, the UA, timeouts, the cache TTLs, whether a lookup counts against the rate limit, and the response shape. Keep the existing paragraphs.

## Migration `supabase/migrations/20261228000100_store_sources.sql`

- `alter table public.stock_cache add column url text;` (nullable, used by `evrit:` keys).
- `create table public.store_catalogs (source text primary key, items jsonb not null default '[]', fetched_at timestamptz, claimed_at timestamptz);`
  - RLS enabled;
  - revoke all from public, anon, authenticated;
  - grant all to service_role.
- `public.claim_store_catalog_refresh(p_source text) returns boolean`:
  - `security definer`, `set search_path = ''`;
  - serialized with `pg_catalog.pg_advisory_xact_lock(20261228000100)`.
  - It returns true, and sets `claimed_at = now()` (inserting the row with empty items if it's missing), only when:
    - the row is missing, or `fetched_at` is null, or `fetched_at < now() - interval '24 hours'`; **and**
    - `claimed_at` is null or `claimed_at < now() - interval '5 minutes'`.
  - Otherwise it returns false.
  - Execute is revoked from public, anon, authenticated and granted to service_role.

`supabase/tests/22_store_sources.sql` (pgTAP, same style as `21_stock_cache.sql`):
- the table exists with RLS;
- authenticated can neither select nor execute the claim function;
- the claim is true once, then false within 5 minutes;
- it's false when `fetched_at` is fresh;
- it's true again when `fetched_at` is older than 24 h and `claimed_at` older than 5 min;
- the `stock_cache.url` column exists.

## `supabase/functions/_shared/evrit.ts`

- `EVRIT_HOME = "https://www.e-vrit.co.il/"`.
- `lookupEvrit(book, fetcher, timeoutMs = 3000): Promise<{ status: "ok" | "unknown"; url: string | null }>`:
  - `POST https://www.e-vrit.co.il/api/search` with headers `content-type: application/json` and the same `USER_AGENT` string as the TLV lookup;
  - body `JSON.stringify({ q: bookTitleForSearch(book.title) })`, with a 3 s budget for the request and the body.
  - The response is `{ results: { product: { r: [{ pd: { title, author, siteUrl } }] } } }`. Any other shape, a non-2xx status, a timeout or a throw → `{ status: "unknown", url: null }`.
  - Pick the first `pd` where `normTitle(pd.title) === normTitle(bookTitleForSearch(book.title))` and, when `authorKey(book.author)` is non-empty, `normTitle(pd.author)` includes it. A book with no author matches on title alone. A book whose author has no usable key never matches (same rule as `matchesBook`).
  - Accept `siteUrl` only if `new URL(siteUrl)` has protocol `https:`, hostname `e-vrit.co.il` or `www.e-vrit.co.il`, and pathname matching `^/product/\d+(/|$)`. Return `new URL(siteUrl).href`.
  - A valid response with no accepted match → `{ status: "ok", url: null }`.

## `supabase/functions/_shared/goldmund.ts`

- `GOLDMUND_CATALOG_URL = "https://files.goldmundbooks.com/catalog.json"`.
- `GOLDMUND_PLACE: StockPlace`:

  ```
  { id: "goldmund", code: "GOLDMUND", name: "גולדמונד – ספרים יד שנייה", type: "store",
    address: "עקרון 6, חיפה", phone: "04-8622472", website: "https://goldmundbooks.com/",
    lat: 32.8101, lng: 35.0009 }
  ```

- `parseGoldmundCatalog(value: unknown): Array<[string, string]> | null`:
  - the file is a JSON array of `{ title: string, author: string, price, condition }`;
  - keep `[title, author]` for items with a non-empty string title (author `""` when not a string);
  - return null when the value isn't an array or fewer than 1000 items are valid (treat it as a broken file and keep the old catalog).
- `goldmundPlaces(items, book): StockPlace[]` returns `[GOLDMUND_PLACE]` when any item matches by the same title and author rule as Ivrit above (`bookTitleForSearch` + `normTitle` on **both** sides, so an edition tag `[...]` on either side is ignored), and `[]` otherwise.

## `where-to-get/index.ts`

The shared steps stay as they are: auth, `simania_id` validation, the edition lookup, and `unknown` when there's no title. Then the handler branches on `source`:

- **`tlv-libraries`**: exactly as today, unchanged.
- **`evrit`**:
  - cache key `evrit:<simania_id>` in `stock_cache`, using the `url` column with `places: []`;
  - TTL: `ok` 24 h, `unknown` 10 min;
  - a cache miss consumes `acquire_stock_lookup` like TLV (if rejected → `unknown`, no upstream call, not cached);
  - response `{ source: "evrit", status, places: [], url }`.
  - The lookup is injectable (`deps.lookupEvrit`), like `deps.lookup`.
- **`goldmund`**: no per-book upstream request, no `acquire_stock_lookup`, no per-book cache.
  1. Read `store_catalogs` where `source = 'goldmund'`.
  2. If items are empty, or `fetched_at` is null or older than 24 h, call `claim_store_catalog_refresh('goldmund')`. If it returns true:
     - fetch `GOLDMUND_CATALOG_URL` with the UA and an 8 s budget;
     - parse it;
     - on success upsert `items` and `fetched_at = now`;
     - on any failure keep the old row.
  3. If there are still no items → `{ source: "goldmund", status: "unknown", places: [] }`. Otherwise `status: "ok"` with `goldmundPlaces(items, edition)`, even if the items are stale because the refresh failed.
  4. Keep parsed items in module memory keyed by `fetched_at`, so a warm isolate doesn't re-read the 1–2 MB row on every call.
  - The catalog fetch is injectable (`deps.fetch` is fine).

## Tests (Deno; stub fetch and the DB the way `tests/functions/where-to-get.test.ts` already does)

- `evrit.test.ts`:
  - match on title + author picks the matching product rather than an earlier non-matching one;
  - an `[...]` tag in the book title is ignored;
  - an author mismatch gives no match;
  - a non-product URL, a foreign host or `http:` is rejected;
  - malformed JSON, a non-2xx status or a timeout gives `unknown`;
  - the request is a POST to the documented URL with the UA and the cleaned title.
- `goldmund.test.ts`:
  - parse: non-array or fewer than 1000 items gives null; mixed items keep only the valid ones;
  - places: an edition tag on the item side matches; an author mismatch gives `[]`.
- `where-to-get.test.ts` (add; don't change existing tests):
  - an unknown `source` gives 400;
  - evrit: a cache hit doesn't call upstream or admission; a miss calls admission then the lookup; the result is cached with `url`; a rejected admission gives `unknown` without a lookup;
  - goldmund:
    - a fresh catalog: no fetch, no claim, a match gives `[GOLDMUND_PLACE]`;
    - a stale catalog with the claim won: fetch + upsert;
    - the claim lost: old items are used and there's no fetch;
    - fetch failure with old items: `ok` from the old items;
    - fetch failure with no items: `unknown`;
    - admission is never called;
  - no `source` behaves exactly as before (one representative assertion).

Don't run `npm run test:db` or `supabase test db`. The shared stack isn't reachable from the worker; the planner runs the DB tests post-merge.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. A request with no `source` behaves exactly as before; every existing test is unchanged and passing.
3. **Post-merge, by the planner:** `supabase migration up --local` and `supabase test db` (including `22_store_sources.sql`) pass; both sources are proven against the real services from the local stack.
