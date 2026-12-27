---
id: S101-T1
stage: 1
model_class: hard_worker
timeout_minutes: 70
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261227000600_stock_cache.sql
  - supabase/tests/21_stock_cache.sql
  - supabase/functions/where-to-get/index.ts
  - supabase/functions/_shared/tlv-libraries.ts
  - supabase/functions/_shared/stock.ts
  - supabase/functions/_shared/types.ts
  - supabase/config.toml
  - docs/contract.md
  - tests/functions/where-to-get.test.ts
  - tests/functions/stock.test.ts
context:
  - contract
  - architecture.functions
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8 (approved by the reporter): the book card gets a "איפה להשיג" section. One part of it is "קרוב אליך, במלאי", a list of nearby places where this book is **confirmed** in stock. Today the only source with per-branch stock is the Tel Aviv–Yafo municipal libraries catalog (Ex Libris Primo, public guest access). This task adds the server side: a new Edge Function `where-to-get` that returns the Tel Aviv library branches that have this book available to borrow now.

Owner decisions (2026-12-27, relayed by the operator), quoted:
- "TLV library stock: only on demand when this book's card opens, 1–2 requests, cached, rate-limited, honest User-Agent. Any error counts as unknown (hidden)."
- "The card renders first. Where-to-get loads lazily: about 3s timeout per lookup, each row isolated."
- Bookstores have no per-branch stock, so they are never confirmed and never shown (approved by the operator).

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Test fixtures use made-up titles such as "ספר לדוגמה" and made-up authors.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Upstream (measured 2026-12-27 with real requests)

Host `https://tlv-libraries.primo.exlibrisgroup.com`, institution `972SZA_INST`, view `972SZA_INST:972SZA`.

1. Guest token: `GET /primaws/rest/pub/institution/972SZA_INST/guestJwt?isGuest=true&lang=he&targetUrl=<host>/discovery/search&viewId=972SZA_INST:972SZA` returns a JSON string (the JWT, quotes included). Keep it in module memory and reuse it for 30 minutes, so most lookups need only one request.
2. Search: `GET /primaws/rest/pub/pnxs?inst=972SZA_INST&vid=972SZA_INST:972SZA&lang=he&tab=Everything&scope=MyInstitution&q=any,contains,<title> <author>&limit=10&offset=0&sort=rank&skipDelivery=N&rtaLinks=true&pcAvailability=false&getMore=0` with header `Authorization: Bearer <jwt>`. The value of `q` is URL-encoded. Response: `{ docs: [...] }`. For each doc:
   - `pnx.display.title[0]`: for example `"<main title> : <subtitle> / <statement>"`;
   - `pnx.display.creator[]` and `pnx.display.contributor[]`: strings such as `"Surname, Name, 1903-1950, author$$Q..."`;
   - `delivery.holding[]`: items like `{ "libraryCode": "YD", "mainLocation": "יפו ד'", "subLocation": "השאלה", "availabilityStatus": "available" }` (other statuses: `unavailable`, `check_holdings`).
3. Every request sends `User-Agent: BookNook/1.0 (personal reading app; on-demand availability lookup)` and uses `fetchTimeout` from `_shared/utils.ts` with **3000 ms** for the whole lookup (token + search share the budget; give the search whatever time is left).

## `_shared/stock.ts` (pure, no network)

- `normTitle(s)`: drop niqqud and the Hebrew cantillation range; cut at the first ` / `, ` : ` or ` ; `; drop punctuation (`"'״׳-–—.,:;!?()[]`); collapse spaces; trim; lowercase.
- `matchesBook(doc, { title, author })`: `true` when `normTitle(doc title) === normTitle(title)`. If `author` is non-empty, it is also required that the doc's joined creator and contributor text, after `normTitle`, contains the author's last word after `normTitle` (at least 2 letters). The title alone counts when `author` is empty.
- `inStockCodes(docs, book)`: the set of `libraryCode` values over the matching docs where `availabilityStatus === "available"` and `subLocation` does not match `/מחסן|עיון|שמור/` (a storeroom, reading room or reserved copy is not "borrow it now").
- `placesFor(codes)`: the `TLV_LIBRARIES` entries whose `code` is in the set, in table order. Unknown codes are skipped.

## `_shared/tlv-libraries.ts` (exact data, collected 2026-12-27 from ariela.today branch pages and Primo holdings)

Export `TLV_LIBRARIES: StockPlace[]` with `type: "library"` and `website` = `https://ariela.today/libraries/<slug>`. The exception is SZ, whose website is `https://ariela.today`. `phone: null` where the table says none.

| code | slug | name | address | phone | lat | lng |
|---|---|---|---|---|---|---|
| SZ | – | בית אריאלה – הספרייה המרכזית | שדרות שאול המלך 25, תל אביב | none | 32.076689 | 34.7862804 |
| ST | analaura | ספריית המרכז הערבי־יהודי (אנה לאורה) | קדם 109, יפו | 073-3844186 | 32.0410578 | 34.7451969 |
| BB | barbur | ספריית בארבור | דרך ההגנה 135, תל אביב | 073-3844222 | 32.0537026 | 34.7996091 |
| BZ | batzion | ספריית בת־ציון | בת־ציון 10, תל אביב | 03-7247950 | 32.062262 | 34.7942415 |
| BD | beitdani | ספריית בית דני | סמטת כביר 21, תל אביב | 073-3844484 | 32.0505695 | 34.7844302 |
| YL | beityadlebanim | ספריית בית יד לבנים | פנקס 63, תל אביב | 03-7242956 | 32.0919593 | 34.7905375 |
| SM | chess | ספריית בית השחמט | טאגור 26, תל אביב | 073-3844398 | 32.1157272 | 34.7943307 |
| HY | hadaryosef | ספריית הדר יוסף | קיציס יוסף 23, תל אביב | 073-3844011 | 32.1077307 | 34.8191848 |
| SL | hashulami | הספרייה ע״ש יאיר השולמי | טירת צבי 9, תל אביב | 03-7240415 | 32.0770018 | 34.7976255 |
| KH | kochav | ספריית כוכב הצפון | אבא קובנר 16, תל אביב | 073-3842336 | 32.1014988 | 34.7863037 |
| MG | magid | ספריית מרכז קהילתי מגיד | שדרות נורדאו 63, תל אביב | 073-3844462 | 32.0924857 | 34.7766049 |
| MY | mandel | ספריית מנדל ביפו | התקומה 1, יפו | 073-3844264 | 32.0511992 | 34.7574776 |
| MS | migdalshalom | ספריית מגדל שלום | אחד העם 9, תל אביב | 073-3842366 | 32.0642896 | 34.7698171 |
| NE | neveeliezer | ספריית נווה אליעזר | שדרת ששת הימים 6, תל אביב | 073-3844136 | 32.0465467 | 34.8077907 |
| NO | neveofer | ספריית נווה עופר | זלמן שז״ר 12, תל אביב | 073-3844368 | 32.0392401 | 34.7627779 |
| NS | nevesharet | ספריית נווה שרת | קהילת קליבלנד 4, תל אביב | 073-3842626 | 32.1173056 | 34.8396934 |
| NT | nistor | ספריית ניסטור | לסל 7, תל אביב | 073-3844162 | 32.0860499 | 34.7718496 |
| RG | ragimel | ספריית רמת אביב ג׳ | יחיאל דב דרזנר 2, תל אביב | 073-3844106 | 32.1268644 | 34.8041037 |
| RI | ramatisrael | ספריית רמת ישראל – ביצרון | דם המכבים 22, תל אביב | 073-3844061 | 32.0685303 | 34.7982749 |
| SS | sherman | הספרייה ע״ש שרמן (שכונת שפירא) | רבי ישראל מסלנט 27, תל אביב | 03-6393386 | 32.0498331 | 34.7804586 |
| YD | yaffodalet | ספריית יפו ד׳ | הרב רובינשטיין 14, יפו | 073-3842620 | 32.0351643 | 34.7540701 |
| YG | yafogimel | ספריית יפו ג׳ | אייזיק חריף 23, יפו | 073-3844299 | 32.0325985 | 34.7452567 |
| ZA | zahala | ספריית צהלה | אבנר 1, תל אביב | 03-7242981 | 32.1250774 | 34.8298064 |

## Types (`_shared/types.ts`, add)

```ts
export type StockPlace = { id: string; code: string; name: string; type: "library" | "store"; address: string; phone: string | null; website: string | null; lat: number; lng: number };
export type WhereToGetRequest = { simania_id: number };
export type WhereToGetResponse = { source: "tlv-libraries"; status: "ok" | "unknown"; places: StockPlace[] };
```

`id` is `"tlv-" + code`.

## Migration `20261227000600_stock_cache.sql`

- `public.stock_cache(key text primary key, status text not null check (status in ('ok','unknown')), places jsonb not null default '[]', fetched_at timestamptz not null default now())`.
- `public.stock_lookups(id bigint generated always as identity primary key, user_id uuid not null, at timestamptz not null default now())` with an index on `(user_id, at)`.
- Enable RLS on both, add no client policies, revoke from `public`, `anon` and `authenticated`, and grant all to `service_role` (the same pattern as `search_cache`).
- pgTAP `supabase/tests/21_stock_cache.sql`: both tables exist, RLS is on, and `authenticated` cannot select or insert.

## Function `where-to-get` (`createHandler(overrides)` pattern as in `book-details`; `verify_jwt = true` in `config.toml`)

1. `requireUser`. The body must have `simania_id` as a non-zero safe integer, otherwise 400.
2. Read `title`, `author` from `editions` for that `simania_id` (service client). If there's no row or no title, respond 200 `{ status: "unknown", places: [] }`. Never accept a free-text title from the client.
3. Cache key `tlv:<simania_id>`. A row with `status = 'ok'` that is younger than 6 hours, or `status = 'unknown'` younger than 10 minutes, is returned as is, with no upstream request and no rate-limit charge.
4. Rate limit (before going upstream). Count `stock_lookups` rows: the user's rows in the last 10 minutes, at most 20; all rows in the last minute, at most 30. Over either limit → respond `{ status: "unknown", places: [] }` without an upstream request and without writing cache. Otherwise insert a `stock_lookups` row, then go upstream.
5. Upstream lookup as above, within 3000 ms total. On any error (timeout, non-2xx, bad JSON, missing fields), the result is `unknown`. Otherwise it is `ok` with `placesFor(inStockCodes(docs, book))`; an empty list is a valid `ok`.
6. Upsert the cache row, then respond 200 with `WhereToGetResponse`. Cache-write failures are ignored. The function never returns 5xx for upstream trouble: only auth (401) and bad input (400) are errors.
7. Delete `stock_lookups` rows older than 1 day opportunistically: at most once per isolate per hour, and ignore errors.

Dependencies are injectable for tests: `fetch` (or a `lookup(book)` function), `serviceClient`, `requireUser` and `now`.

## Tests (deno, stubbed fetch, no network)

`tests/functions/stock.test.ts`:
1. `normTitle` strips niqqud, the subtitle after ` : ` and the statement after ` / `.
2. `matchesBook` rejects a doc with the same title but another author, and rejects a translation whose title differs.
3. `inStockCodes` keeps `available`/`השאלה` and drops `unavailable`, `check_holdings`, `מחסן`, `אולם עיון` and `השאלה שמור`.
4. `placesFor` keeps table order and skips unknown codes; every `TLV_LIBRARIES` entry has a code, name, address, website and finite lat/lng inside Israel's bounding box.

`tests/functions/where-to-get.test.ts`:
1. Happy path: token + search are 2 fetches, sent with the honest User-Agent; the response is `ok` with the expected places; the cache row is written.
2. A second call within 6 h is served from cache with 0 fetches.
3. A second lookup within 30 minutes reuses the token (1 fetch).
4. A hanging upstream finishes in ≤ 3.5 s with `unknown` (use a fake timer or a short override, documented).
5. Upstream 500, or bad JSON → `unknown`, cached for 10 minutes only.
6. Rate limit: the 21st uncached lookup in 10 minutes for one user → `unknown` with 0 fetches.
7. Unknown edition → `unknown`, 0 fetches. Bad `simania_id` → 400. No auth → 401.

## Contract (`docs/contract.md`)

Add a `### where-to-get` section under Edge Functions: request, response example, cache and rate-limit rules, the 3 s budget, and "errors are `unknown`, never 5xx". Add a `stock_cache` / `stock_lookups` table section next to `search_cache`.

# Acceptance criteria

1. As above. All verification commands pass, and the HARD RULE check exits 0.
2. No client code changes in this task (the client is S101-T2).
3. **Post-merge, by the planner:** pgTAP on the local stack, plus one real lookup through the locally served function.
