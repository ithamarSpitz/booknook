---
id: S114-T1
stage: 1
model_class: worker
timeout_minutes: 50
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - supabase/functions/_shared/simania-stores.ts
  - supabase/functions/_shared/booksefer.ts
  - tests/functions/simania-stores.test.ts
  - tests/functions/booksefer.test.ts
context:
  - architecture.functions
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8: the reporter, at HaHotrim, asks why no bookstores near them show up, and says many of them are second-hand stores. This task adds two pure lookup modules:

- **Simania store sellers:** a Simania book page lists who sells that book.
- **Booksefer:** a used-book store in Haifa with its own searchable catalog.

S114-T2 wires both modules into `where-to-get` and the stock worker.

Operator decisions, quoted:

> - Stores only. Build a curated config of the area STORE seller accounts with real street addresses + coords … No private individuals, and no "all sellers by city" — the reporter asked for bookstores, and private listings are city-level with no navigable address.
> - Per-title in-stock from the Simania book page's initialSellers, matched by simania_id, filtered to the configured store accounts, in-stock only, drop inactive.
> - Simania seller source → via the existing VM stock-worker … keep only the curated STORE accounts that are in-stock AND active, place each at its configured address. Curated stores with addresses from store-addresses.md: Neta (148489) בית אל 5, מרתף הספר (24057) סירקין 3, מובי דיק (41412) מסדה 9א, מסחר הספר (208586) החלוץ 31, קרון ספרים (293332) הכלניות 2 קרית טבעון. Exclude ZENO (no address).
> - Booksefer → Supabase-direct on-demand search (not a Simania seller), in-stock only, title+author match, its own address דרך העצמאות 82.
> - Leave the live Goldmund catalog path as-is; de-dupe if Goldmund also appears via Simania.
> - Rules unchanged: in-stock only, honest UA, caches, rate limit, no evading blocks, no new services.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no book ids;
- no author names;
- no allow-lists or deny-lists of books.

The store seller account numbers below identify stores, not books, and they are the approved config. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. In tests, use made-up titles, authors, ids and synthetic HTML fixtures written inline in the test file.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network; stub `fetch`. Reuse `normTitle`, `bookTitleForSearch` and `authorKey` from `_shared/stock.ts`, and `STOCK_USER_AGENT` from `_shared/evrit.ts`. Don't modify those files.

## `supabase/functions/_shared/simania-stores.ts`

### Stores

`SIMANIA_STORES: Array<{ sellerId: number; place: StockPlace }>`, in this order. Every place has `type: "store"` and `website: null` in the config; the lookup sets `website` per book (below).

| sellerId | id | code | name | address | phone | lat | lng |
|---|---|---|---|---|---|---|---|
| 148489 | `neta` | `NETA` | נטע ספרים – יד שנייה | בית אל 5, חיפה | 054-3179382 | 32.81539 | 34.97655 |
| 24057 | `martef` | `MARTEF` | מרתף הספר | סירקין 3, חיפה | 04-8625719 | 32.81132 | 34.99992 |
| 41412 | `moby-dick` | `MOBYDICK` | מובי דיק – ספרים יד שנייה | מסדה 9א, חיפה | 04-8705533 | 32.80877 | 34.99432 |
| 208586 | `mishar-hasefer` | `MISHAR` | מסחר הספר יוסף יצחק | החלוץ 31, חיפה | 04-8628540 | 32.80956 | 34.99954 |
| 293332 | `karon` | `KARON` | קרון הספרים | הכלניות 2, קרית טבעון | 04-9533461 | 32.72194 | 35.12986 |

Goldmund isn't in this list; it keeps its own catalog source. That is the de-dupe: a Goldmund listing on Simania is ignored here.

### Page

- `simaniaBookUrl(id)` → `https://simania.co.il/bookdetails.php?item_id=<id>`.
- The page is a Next.js page. Its data is in inline scripts of the form `self.__next_f.push([1,"<JSON string literal>"])`.
- `parseSellers(html): Seller[] | null`:
  1. Decode every such string literal with `JSON.parse` and concatenate the results in order.
  2. Find `"initialSellers":`. Parse the JSON array that follows by scanning balanced brackets, respecting JSON strings and escapes.
  3. Return `null` when the marker is missing or the array doesn't parse, meaning the page wasn't recognised.
  4. Keep only entries with a numeric `userId` and a boolean `inStock`. `activityLevel` is a string.
- An empty array is a valid page with no sellers.

### Lookup

`lookupSimaniaStores(simaniaId, fetcher, { timeoutMs = 12000 } = {}): Promise<{ status: "ok" | "unknown"; places: StockPlace[] }>`:

1. Make one GET to `simaniaBookUrl(simaniaId)` with `User-Agent: STOCK_USER_AGENT` and an abort timeout.
2. A non-2xx status, a network error, a timeout or `parseSellers` returning `null` → throw. The worker turns a throw into `unknown`.
3. Otherwise return `ok`, with one place per configured store whose seller has a listing with `inStock === true && activityLevel === "active"`.
   - Set the place's `website` to `simaniaBookUrl(simaniaId)`. That page lists the store as a seller of this book.
   - Keep the config order, and return a store at most once even if it has several listings.
   - Return a copy; never mutate the config.

## `supabase/functions/_shared/booksefer.ts`

`BOOKSEFER_PLACE`: id `booksefer`, code `BOOKSEFER`, name `בוקספר – ספרים יד שנייה`, type `store`, address `דרך העצמאות 82, חיפה`, phone `04-8663451`, website `https://www.booksefer.co.il/` (the lookup overrides it per book), lat `32.81723`, lng `35.00222`.

### Search page

GET `https://www.booksefer.co.il/index.php?dir=site&page=search&q=<encodeURIComponent(bookTitleForSearch(title))>`.

`parseBookseferResults(html): Array<{ item: string; text: string }> | null`:
- Each result is an anchor `href="index.php?dir=site&page=catalog&op=item&cs=<digits>…"` (`&` or `&amp;`) that contains a `<div class="box-product__title …">TEXT</div>`.
- `text` is the HTML-decoded, whitespace-collapsed TEXT. De-dupe by `item`.
- Return `null` if the page isn't a search page, meaning it doesn't contain `page=search`. Real result pages contain a search form posting there.

### Stock and match

Booksefer prints stock only inside the result title, for example:
- `<title> <author> יד שנייה במלאי 2`;
- `… נמכר`;
- `… אזל זמנית`;
- `… חסר`.

A result **is in stock** only when its text contains `במלאי` and none of `נמכר`, `אזל`, `חסר`. Treat a result with no stock word as not in stock.

A result **matches** the book when both hold:
- `normTitle(text)` starts with `normTitle(bookTitleForSearch(book.title))`;
- `authorKey(book.author)` is empty or `normTitle(text)` includes it.

If the book has an author but `authorKey` is empty, nothing matches, as in `goldmund.ts`.

### Lookup

`lookupBooksefer(book, fetcher, { timeoutMs = 8000 } = {}): Promise<{ status: "ok" | "unknown"; places: StockPlace[] }>`:
- Make one GET with `User-Agent: STOCK_USER_AGENT` and an abort timeout.
- A non-2xx status, an error, a timeout or `null` from the parser → `unknown`, with no places. Unlike the Simania module, this one never throws.
- Otherwise return `ok`:
  - with `[{ ...BOOKSEFER_PLACE, website: <item URL> }]` for the first result that matches and is in stock. The item URL is `https://www.booksefer.co.il/index.php?dir=site&page=catalog&op=item&cs=<item>`, a stable page that shows the book;
  - with `[]` if no result both matches and is in stock.

## Tests

`tests/functions/simania-stores.test.ts`:

1. `parseSellers`: two push chunks that split the data, with escaped quotes inside a seller name → the full array. A missing marker gives `null`; `"initialSellers":[]` gives `[]`.
2. Lookup with a fake fetch: a configured store that is active and in stock is returned with the per-book `website`. The same store listed twice is returned once.
3. A configured store that is `inactive`, `recent` or `inStock:false` isn't returned.
4. An unconfigured seller, a private person or Goldmund's account is never returned.
5. Status 403 → throws. An unrecognised page → throws. The UA header is `STOCK_USER_AGENT`.
6. The config has 5 stores in the order of the table, with unique ids, and coordinates inside Israel.

`tests/functions/booksefer.test.ts`:

1. Parser: `&amp;` and `&` hrefs work, items are de-duped, a non-search page gives `null`, a search page with no results gives `[]`.
2. In stock + match → one place with the item URL.
3. `נמכר`, `אזל זמנית`, `חסר` or no stock word → `ok` with `[]`.
4. A wrong author → `[]`. A title prefix of a different, longer title that also matches the author → it matches. This is the documented starts-with rule.
5. 500 → `unknown`. A thrown fetch → `unknown`. The query uses `bookTitleForSearch`; the UA is `STOCK_USER_AGENT`.

# Acceptance criteria

1. Both modules exist as specified. All verification passes, and the HARD RULE check exits 0.
2. No network in tests; no changes outside `allowed_paths`.
