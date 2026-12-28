---
id: S112-T1
stage: 1
model_class: worker
timeout_minutes: 50
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - supabase/functions/_shared/haifa-catalog.ts
  - tests/functions/haifa-catalog.test.ts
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

Fix report b28151b8: add stock from the Haifa municipal libraries and the Tirat Carmel library. Both run the same public catalog platform (libraries.co.il, "BuildaGate"). No login is needed to search or to see per-branch copy status. This task is the pure lookup module that S112-T2's worker will call.

Operator decision, quoted:

> It's a geo-block, not bot protection, and our VM is in Israel, so we connect through the VM … runs the 1–2 catalog calls (honest UA, rate limit, plus the existing 6h cache).

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles, authors and item numbers in tests, with synthetic HTML fixtures inline in the test file.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network; stub `fetch`.

## `supabase/functions/_shared/haifa-catalog.ts`

### Libraries

`CATALOGS` describes two catalogs:

| key | host | session GET path | `NewNameMade` | `SiteName` |
|---|---|---|---|---|
| `haifa-libraries` | `haifa.libraries.co.il` | `/BuildaGate8library/general2/company_search_tree.php?mc=101155` | `30213` | `LIB_haifa` |
| `tirat-library` | `tirat-carmel.libraries.co.il` | `/BuildaGate8library/general2/company_search_tree.php?mc=30213~Card1~~` | `30213` | `LIB_tirat-carmel` |

`BRANCHES: Record<string, StockPlace & { catalogName: string }[]>`. `id` = `` `${prefix}-${code}` `` (prefix `haifa` or `tirat`), `type: "library"`, `website` = `https://<host>/`. The `catalogName` is the branch heading exactly as the item page prints it (before the colon). Haifa addresses get `, חיפה` appended.

| code | catalogName | name | address | phone | lat | lng |
|---|---|---|---|---|---|---|
| PEV | ספרייה מרכזית ע"ש פבזנר | ספריית פבזנר – הספרייה המרכזית | פבזנר 53 | 04-8667766 | 32.8086 | 34.9975 |
| YLB | ספריה ע"ש אלעד ריבן בבית יד לבנים | ספריית יד לבנים ע״ש אלעד ריבן | הירקון 48 | 04-8348760 | 32.7898 | 34.9844 |
| MHK | ספריית מרכז הכרמל | ספריית מרכז הכרמל (זמנית בבית יד לבנים) | הירקון 48 | 04-8381211 | 32.7898 | 34.9844 |
| ILN | ספריית אילנות | ספריית אילנות | הסנה 8 | 04-8384712 | 32.8121 | 34.9695 |
| BHN | ספריית בית היינה | ספריית בית היינה | הקונגרס 43 | 04-8403108 | 32.8345 | 35.0568 |
| BNG | ספריית בית נגלר | ספריית בית נגלר | שדרות בן צבי 14 | 04-8490748 | 32.8134 | 35.0729 |
| BGL | ספריית בת גלים | ספריית בת גלים | העלייה 45 | 04-8513074 | 32.8321 | 34.9777 |
| NDV | ספריית נווה דוד | ספריית נווה דוד | יהושפט 6 | 04-8374871 | 32.8077 | 34.9610 |
| NYS | ספריית נווה יוסף | ספריית נווה יוסף | הרב משאש 1 | 04-8129209 | 32.7929 | 35.0205 |
| NSH | ספריית נווה שאנן ע"ש ש.שלום | ספריית נווה שאנן ע״ש ש. שלום | טרומפלדור 28 | 04-8326255 | 32.7866 | 35.0199 |
| SRK | ספריית סורוקה | ספריית סורוקה | סורוקה 39 | 04-8343447 | 32.7735 | 34.9923 |
| KEL | ספריית קרית אליעזר | ספריית קריית אליעזר | אבנר 10 | 04-8514286 | 32.8296 | 34.9790 |
| KSM | ספריית קרית שמואל | ספריית קריית שמואל | הנציב 17 | 04-8737593 | 32.8319 | 35.0678 |
| KSP | ספריית קרית שפרינצק | ספריית קריית שפרינצק | דרך צרפת 38 | 04-8314950 | 32.8202 | 34.9593 |
| RMM | ספריית רוממה | ספריית רוממה | אורן 27 | 04-8343445 | 32.7847 | 34.9959 |

Tirat (`tirat-library`): code `TCL`, catalogName `ספרייה טירת כרמל`, name `הספרייה העירונית טירת כרמל`, address `הפלמ״ח, טירת כרמל`, phone `null`, lat `32.7604`, lng `34.9749`.

### Name normalization

`branchKey(text)`: remove U+200F/U+200E, drop a trailing `:`, collapse whitespace and trim. Match a heading to a branch by `branchKey(heading) === branchKey(catalogName)`. Unknown headings are ignored.

### Parsers (pure)

- `parseSearchResults(html): Array<{ item: string; title: string; author: string }>`. Each result row holds:
  - a link `href="javascript:date_card_popup('<digits>','Card1');">TITLE</a>`;
  - an author link whose `href` is `javascript:sherch_on('DataCardField_0~…','AUTHOR','Card1',…)`. Take the first `sherch_on` argument string in the same row whose field list starts with `DataCardField_0`; the author is `""` if there's none.
  - **Rows:** Haifa's rows start at `<tr class="srcRes`. Tirat's results page has **no** `srcRes` class, so when a page has no `srcRes` rows, split rows at each item's own result-row start instead. The author must come from inside the **same row**: never let a row take an author from a later row or from text after the results table, and use `""` when the row has none. Decode HTML entities. Deduplicate by item, first wins.
  - **Author decoding (review finding):** Tirat sends an escaped geresh as `%5C%27` inside the `sherch_on` argument. Percent-decode **first**, then remove the backslash escapes, so `\'` becomes `'`. Test fixtures must use the real encodings: `%5C%27` for Tirat, and the HTML-entity form for Haifa.
- `parseItemBranches(html): Array<{ heading: string; sections: Array<{ name: string; copies: number }>; loaned: number; notLoaned: number; holds: number }>`. After stripping tags (one line per text node), the item page is a sequence of blocks. Each block is:
  1. a heading line ending with `:` (optionally followed by U+200F), not starting with `מדור` or `מספר`;
  2. section lines `מדור <name>: <n>`;
  3. `מספר העותקים המושאלים: <n>`;
  4. `מספר העותקים שאינם מושאלים: <n>`;
  5. `מספר הזמנות: <n>` (U+200F may appear before the colon).
  - Ignore the first line (the item title). A block missing a count line is dropped.
- `availableCopies(block) = notLoaned − (copies in sections whose name contains מחסן, עיון or שמור) − holds`. A branch is **in stock** only when this is > 0. This is deliberately conservative: a storage copy or one held for another reader is not "on the shelf".

### Matching

`matchesCatalogItem(row, book)`:
- Title: `normTitle(bookTitleForSearch(row.title)) === normTitle(bookTitleForSearch(book.title))`, using the helpers in `stock.ts`.
- Author: catalog authors are written "Last, First". When `authorKey(book.author)` is non-empty, some word of `normTitle(row.author)` must equal it after **removing every ו and י from both** (Hebrew spelling varies, e.g. a double vav vs a single one). A book with no author matches on title alone. A book author with no usable key never matches.

### Lookup

`lookupCatalog(key, book, fetcher, { timeoutMs = 12000, pauseMs = 1000, sleep })`:
1. GET the session page and keep the session cookie. Use `headers.getSetCookie()`, take the `PHPSESSID=…` pair, and send it as `cookie`.
2. POST multipart `FormData` to `https://<host>/BuildaGate8library/general2/company_search_tree.php` with:
   `NewNameMade`, `Referral=button`, `SiteName`, `SearchType=Card1`, `ThisCard=Card1`, `frtFlag=c`, `searchNum=2`, `ourChoiceSel_Card1=-1`, `SearchFildType_1=DataCardName~DataCardField_1`, `FreeText_1=<bookTitleForSearch(title) with , ; " ' removed and spaces collapsed>`, `Bool_1= and `, `srcResWRflag=r`.
3. For up to 3 matching items, GET `https://<host>/BuildaGate8library/general/itmInfSqr.php?itmNum=<item>&itmType=Card1&libCat=-1&clsIcn=on&borderAddedToStyle=`.

- Every request sends `User-Agent: BookNook/1.0 (personal reading app; on-demand availability lookup)`. Wait `pauseMs` (via the injectable `sleep`) between consecutive requests, so a lookup is a gentle trickle.
- Return `{ status: "ok", places }`:
  - `places` are the branches with `availableCopies > 0` across the matched items, deduplicated, in `BRANCHES` order;
  - no matching row → `ok` with `[]`.
- Any non-2xx, timeout over the whole budget, throw, or a search page with no results table **and** no recognisable form → `{ status: "unknown", places: [] }`.

## Tests (`tests/functions/haifa-catalog.test.ts`)

Use inline synthetic HTML that mirrors the shapes above, including U+200F, entities, a heading with a trailing space before `:`, and a section with `מחסן`.

1. `parseSearchResults` gives item, title and author; deduplicates; returns an empty author when the link is missing. A row with no author doesn't take an author from a following row or from after `</table>`. A Tirat-shaped page (no `srcRes`) with a `%5C%27` geresh author matches the book author ending in `'`.
2. `parseItemBranches` with:
   - a branch with only a storage copy → available 0;
   - a branch with a hold that equals its free copies → 0;
   - a normal branch → > 0;
   - a block missing a count line → dropped.
3. Matching:
   - "Last, First" author matches "First Last";
   - a double vs single vav in the surname matches;
   - another surname → no match;
   - `[...]` in the book title is ignored.
4. `lookupCatalog` with a stubbed fetch:
   - call order: GET, then POST with the cookie and the exact form fields, then item GET(s); UA on all; `sleep` called between requests;
   - unknown headings are ignored;
   - Tirat uses its own host and fields;
   - 500 on any step, or a timeout → `unknown`;
   - no matching rows → `ok []`;
   - at most 3 item requests.
5. Every `BRANCHES` entry has a unique id, a finite lat/lng inside 32.7–32.9 / 34.9–35.1, and a non-empty `catalogName`.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** a real lookup from the VM for a known title returns the expected branches.
