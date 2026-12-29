---
id: S116-T1
stage: 1
model_class: worker
timeout_minutes: 45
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

Fix report b28151b8: the Haifa and Tirat Carmel library lookup must show every branch that has a free shelf copy and no branch that hasn't.

The planner compared the worker's output branch by branch against the live catalogs, for 9 books × 2 catalogs. Of 113 available branch-cells, 52 were shown and 61 were missed (54%), with 0 false positives. Every miss came from one of the causes below, each seen on the live catalogs:

1. **The search query keeps edition and volume labels.** Simania titles such as `<title> (2002)` or `<title> - 2 כרכים [מהדורת 2012]` are sent as is, and the catalog returns 0 hits.
2. **The title match is exact.** A catalog record `<title> - <subtitle>`, such as `<title> - כרך ג - ד [מהדורה חדשה]` or `<title> (א-ב)`, does not equal `<title>`, so it is dropped.
3. **The author match only ignores ו/י.** The catalog writes surnames with other spellings: an א dropped, or ג in place of כ. Two examples: a Simania surname of the form `סאראמאגו` against catalog `סרמגו`, and `אכזיפרי` against `אגזיפרי`. Simania also puts an alternative spelling in parentheses, for example `<name> (<other spelling>)`, and that alternative is never tried.
4. **`MAX_ITEMS = 3`.** A title with 5 or 15 matching records (editions, translations, volumes) loses the branches held only by the later records.
5. **No paging.** Haifa shows 25 results per page and Tirat 10. Matching records on page 2 and later are never seen.
6. **The row parser merges rows.** In Haifa result pages, a quoted attribute value can contain a `"` (Hebrew abbreviations such as `ע"ש`, `ד"ר`). The attribute-aware tag regex in `resultRows` then runs past the row end, so up to 12 result rows merge into one and all get the first row's author. Real matching records are then dropped for the wrong author, and the same bug could also produce false positives.
7. **Copies that cannot be borrowed count as available.** Shelf sections `אבד` (lost), `העותק יצא מהמלאי` (withdrawn) and the reading room (`חדר קריאה`, and its abbreviation `ח"ק` / `חק`) are not excluded today.

Operator decisions, quoted:

> Strip the search query to a clean title (drop "(2002)", "- 2 כרכים", subtitles after " - ", edition tags) and match on the core title; reuse matchTitle for ranking.
> Author spelling variants (סרמגו/סאראמאגו, אגזיפרי…): normalize/relax author matching so variants still match.
> Raise MAX_ITEMS so all catalog records for the matched title are covered; add pagination (Haifa 25/page, Tirat 10/page) until no more matching records.
> Fix the ע"ש-in-attribute parser bug that merges rows under one author.
> Exclude lost/withdrawn (אבד, יצא מהמלאי) and reading-room (חדר קריאה/ח"ק) copies from "available". Keep display (תצוגה) — confirmed borrowable.

(Those example words are catalog vocabulary and spelling patterns quoted from the operator. Tests must use made-up names; see the HARD RULE.)

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles and made-up surnames in tests. Shelf-section words (`אבד`, `חדר קריאה` …) and volume words (`כרך`, `כרכים`) are catalog vocabulary, not books, and are allowed.

If a test outside `allowed_paths` fails, STOP and report.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Tests never call the network. Don't modify `_shared/catalog.ts` or `_shared/stock.ts`; import from them.

**One intended test change:** the existing test `lookupCatalog requests at most 3 items` encodes the old cap that the operator decided to raise. Replace it with the new cap test (test 9 below). No other existing test may be changed or deleted.

## Changes, `supabase/functions/_shared/haifa-catalog.ts`

### A. Core title (search and match)

- Add and export `coreTitle(title: string): string`:
  - Start from `matchTitle(title)`, the existing export in `_shared/catalog.ts`. Import it; don't copy it.
  - Strip a trailing volume or part label: ` - ` / ` – ` followed by `כרך …`, `כרכים …`, `ספר <ordinal word or Hebrew letter>`, or `<n> כרכים`. Also strip a trailing parenthesised Hebrew-letter range such as `(א-ב)`. Repeat until nothing changes.
  - Then strip any remaining trailing ` - <subtitle>` (the last ` - ` / ` – ` separator and everything after it), but only when a non-empty title remains.
  - Never return an empty string; fall back to the trimmed input.
- **Search:** `FreeText_1` becomes `bookTitleForSearch(coreTitle(book.title))`, with the existing punctuation and whitespace clean-up.
- **Title match:** a record matches when `normTitle(bookTitleForSearch(coreTitle(row.title)))` equals `normTitle(bookTitleForSearch(coreTitle(book.title)))`. `normTitle` already cuts at ` : `.

### B. Volumes

- Add `volumes(title): Set<number>`, read from the *original* title with brackets included:
  - Hebrew volume letters א–י (with or without geresh) or digits that follow `כרך` / `כרכים`.
  - A parenthesised letter range such as `(א-ב)`.
  - Ranges expand: `ג-ד` → {3, 4}.
  - `<n> כרכים` is a count, not a volume, and yields nothing.
- If both the book and a record have a non-empty volume set and the sets don't intersect, the record does not match. In every other case the volume check passes.

### C. Author match

- Candidate keys:
  - `authorKey(book.author)`;
  - plus `authorKey` of each parenthesised alternative inside `book.author` (for example `<first> <surname> (<other surname>)`).
- Compare loosely. Skeleton = the word with niqqud removed and with `א ה ו י ׳ ' "` removed.
- A record author word matches a key when:
  - the skeletons are equal; or
  - both skeletons have at least 4 letters and their edit distance is ≤ 1.
- As today: if the book has no author, the title alone decides, and a key shorter than two letters never matches.

### D. All pages

After the first search page, read the total from `נמצאו <N>`. If fewer rows than N were parsed:

- **Haifa:**
  - Take `search_num:<digits>` from the page.
  - POST `application/x-www-form-urlencoded` to `/BuildaGate8library/general/srchResCtlg_jqry.php` with fields `gpByPageNum=0`, `ThisCard=Card1`, `numOfResultsInPage=200`, `srchResCtlgOrderBy` and `srchResCtlgOrderByAD`, plus `search_num`.
  - Read `srchResCtlgOrderBy` and `srchResCtlgOrderByAD` from the page's hidden inputs (defaults `DataCardName` / `Asc`).
  - Parse rows from the response.
- **Tirat:**
  - For each distinct `MovPageString('<s>')` argument whose first `~` field is a number > 0, in ascending order, POST the same search form again to `/BuildaGate8library/general2/company_search_tree.php?PageString=<encodeURIComponent(s)>`.
  - Union the rows by item.
- **Shared rules:**
  - Stop at 200 rows.
  - The same pause, cookie and budget rules apply to every request.
  - If paging was needed and the rows collected are still fewer than `min(N, 200)`, the lookup is `unknown`. A partial result list must never answer `ok`.

### E. All matching records

- `MAX_ITEMS` becomes 25. Fetch the item page of every matching record, up to 25, and union the branches across records.
- Stop early once every branch in `BRANCHES[key]` is already in stock.
- If there are more than 25 matching records, the lookup is `unknown`.
- Default `pauseMs` becomes 250 and default `timeoutMs` 15000.
- As today: any failed step or a budget overrun makes the whole lookup `unknown`. No partial answer.

### F. Row parser

- When classified (`srcRes`) rows exist, find them by the raw positions of `<tr` start tags whose class contains `srcRes`. Each row's slice runs to the next such start (the last runs to the end of the results).
- Classified-row boundaries must not depend on the attribute-aware tag regex. A stray `"` or `'` inside any attribute value must never merge two rows.
- The unclassed (Tirat) path stays as is.

### G. Available copies

- `availableCopies` also excludes these sections: `אבד`, `יצא מהמלאי`, `חדר קריאה`, and a section name that is `ח"ק` / `חק` / `ח״ק` alone or followed by a space.
- `תצוגה` (display) stays available.
- The result is never below 0.

### H. Unmapped branches

- `CatalogLookup` gains an optional `unmapped?: string[]`: the `branchKey`s of headings with available copies that match no `BRANCHES[key]` entry, sorted and de-duplicated. They are not places.
- The field is present only when non-empty. When there are none, and always on `unknown`, the key is absent, so the existing exact `{ status, places }` assertions keep passing unchanged.

## Tests (add to `tests/functions/haifa-catalog.test.ts`; made-up titles and surnames only)

1. `coreTitle`, with each case mapping to the bare `<title>`:
   - `<title> (2002)`
   - `<title> - 2 כרכים [מהדורת 2012]`
   - `<title> - ספר שני [כרכים ג'-ד']`
   - `<title> - <subtitle words>`
   - `<title> (א-ב)`
   - `<title> - כרך ג - ד [מהדורה חדשה]`
   - `<title> : <subtitle>` (via `normTitle`)

   `<title>` alone is unchanged, and a title that is only ` - <x>` never becomes empty.
2. **Search query:** a book `<title> (1999)` sends `FreeText_1 = <title>`.
3. **Subtitle records match:** catalog records `<title> - <subtitle>`, `<title> (א-ב)` and `<title> : <subtitle>` all match a book `<title>`.
4. **Volumes:**
   - a book `<title> - ספר שני [כרכים ג'-ד']` matches a record `<title> (ג-ד)` and a record `<title>`, but not a record `<title> (א-ב)`;
   - a book `<title> - 2 כרכים` matches both `(א-ב)` and `(ג-ד)`;
   - `volumes("<title> - כרך ג - ד [מהדורה חדשה]")` is {3, 4}.
5. **Author variants:**
   - made-up surnames that differ only by an א, or by one substituted letter (skeleton ≥ 4), match;
   - a made-up parenthesised alternative surname matches;
   - a completely different surname does not;
   - a 3-letter skeleton that differs by one letter does not.
6. **Haifa paging:** the first page says `נמצאו 30` with 25 rows and `search_num:123`. The stub returns the remaining rows from `srchResCtlg_jqry.php`.
   - The matching record from the second response is fetched and its branch shown.
   - Assert the exact URL, method and fields of the paging call.
   - If paging fails, or returns too few rows, the lookup is `unknown`.
7. **Tirat paging:** the first page has 10 rows, `נמצאו 14`, and `MovPageString('0~…')` / `MovPageString('10~…')`. The second POST goes to `…?PageString=<encoded 10~…>` with the same form, and its matching row is used.
8. **Merged-row bug:** a Haifa results page has row 1 with an attribute value such as `aria-label="… ע"ש …"`, followed by rows 2–3, each with its own author link. Each row gets its own author, and a row-3 record with the right author matches.
9. **Cap (replaces `requests at most 3 items`):**
   - 30 matching rows → `unknown`;
   - 6 matching rows → all 6 item pages are fetched, and the branches are the union.
   - Early stop: when the first record already has every branch, no further item page is fetched.
10. **Shelf sections:**
    - `אבד:1`, `העותק יצא מהמלאי:1`, `חדר קריאה:1` and `ח"ק <words>:1` blocks each give 0;
    - `תצוגה:1` gives 1;
    - a block with `השאלה:1` and `אבד:1` and notLoaned 2 gives 1.
11. **Unmapped:** a heading with free copies that matches no branch appears in `unmapped` and not in `places`. A heading with no free copies does not appear, and with nothing unmapped the result has no `unmapped` key.

Every existing test stays green, except the one cap test named above.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** the same 9-book × 2-catalog live check (scratch script outside the repo) shows ~0 misses and 0 false positives, and every lookup finishes within the 15 s budget.
