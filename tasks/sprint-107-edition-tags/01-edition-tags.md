---
id: S107-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - supabase/functions/_shared/stock.ts
  - supabase/functions/where-to-get/index.ts
  - tests/functions/stock.test.ts
  - tests/functions/where-to-get.test.ts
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

Fix report b28151b8. The operator asked for real E2E "against every request in the thread", with several books in different title and author forms. During that E2E the planner found that the Tel Aviv libraries lookup returns 0 branches for real Simania titles that carry an edition tag. Real lookups measured on 2026-12-28:

| Book | Title with the Simania edition tag | Same title without the tag |
|---|---|---|
| A | `<title> [מהדורת 1995]`, author `<first> <last> (<alt spelling>)` → 0 branches | 16 branches |
| B | `<title> [מהדורת 2003]` → 0 branches | 15 branches |
| C | `<title> [מהדורת 2003]` → 0 branches | 15 branches |

Two causes:
1. `searchQuery` sends the bracketed tag to Primo, so `title,contains` finds nothing.
2. `matchesBook` compares `normTitle(book.title)` with the catalog title, and the tag's words remain. In the author, a parenthetical alternate spelling becomes the "last word", so `authorKey` and `authorSearchWord` pick the alternate spelling instead of the surname.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. No existing assertion needs to change.

## Change (`supabase/functions/_shared/stock.ts`, `where-to-get/index.ts`)

1. Export `bookTitleForSearch(title)`: remove every `[...]` segment (square brackets with their content), collapse whitespace, trim. Apply it **only to the book's own title** (the Simania side):
   - in `searchQuery`, before `clean`;
   - in `matchesBook`, compare `normTitle(catalogTitle)` with `normTitle(bookTitleForSearch(book.title))`.
   - Catalog titles are unchanged. Don't strip parentheses from titles, because a volume number in parentheses must still tell volumes apart.
2. Export `bookAuthorForSearch(author)`: remove every `(...)` segment, collapse whitespace, trim. `authorKey` and `authorSearchWord` apply it first, so the last word is the surname, not a parenthetical alternate spelling. `null` and empty stay `""`.
3. The cache key, the response and the rate limiting are unchanged.

## Tests (add, made-up names only)

1. `bookTitleForSearch("כותרת בדויה [מהדורת 1999]")` gives `"כותרת בדויה"`; a title without brackets is unchanged; a title with `(כרך ב)` keeps it.
2. `authorKey("נועה בדויה (בדוייה)")` gives `"בדויה"`; `authorSearchWord` gives the same.
3. `matchesBook`: a book titled `"כותרת בדויה [מהדורת 1999]"` by `"נועה בדויה (בדוייה)"` matches a catalog record titled `"כותרת בדויה / נועה בדויה"` with creator `"בדויה, נועה"`. A catalog title `"כותרת בדויה (כרך ב)"` doesn't match a book titled `"כותרת בדויה (כרך א)"`.
4. `where-to-get.test.ts`: for that book, the Primo search URL contains `title%2Ccontains%2C` plus the encoded clean title, and doesn't contain `%5B` / `מהדורת`.

# Acceptance criteria

1. As above. All verification passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real lookups for the same 4 real books with their Simania titles return the same branch counts as their clean titles.
