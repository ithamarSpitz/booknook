---
id: S104-T1
stage: 1
model_class: worker
timeout_minutes: 35
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - supabase/functions/where-to-get/index.ts
  - supabase/functions/_shared/stock.ts
  - tests/functions/where-to-get.test.ts
  - tests/functions/stock.test.ts
context:
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

In the S101 E2E (2026-12-28) the same book gave 20 in-stock branches in one run and 0 in the next, with the same code. Measured cause: the free-text query `q=any,contains,<title> <author>` returns Primo's top 10 by rank, and that ranking varies between requests. Sometimes the 10 results are articles *about* the book, with the book's own records missing, so the match finds nothing and the answer is a wrong `ok` with no places.

Also measured, 3 of 3 runs stable: the advanced field query `q=title,contains,<title>,AND;creator,contains,<author>,AND&mode=advanced` returns only the book's records (6 docs), and the same 20 branches every time.

Owner rule, quoted: "TLV library stock: only on demand when this book's card opens, 1–2 requests". This change keeps that.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. In `_shared/stock.ts`, export `authorKey(author)`: the author's last word after `normTitle`, or `""` if it has fewer than 2 letters. `matchesBook` uses it, with unchanged behavior.
2. In the search request of `lookupTlvLibraries`:
   - when `authorKey(author)` is non-empty: `q = "title,contains," + title + ",AND;creator,contains," + authorKey + ",AND"` and `mode = "advanced"`;
   - otherwise: `q = "title,contains," + title + ",AND"` and `mode = "advanced"`;
   - `limit = "20"`;
   - every other parameter, the token handling, the 3 s budget and the request count stay the same.
   - Strip any `,` and `;` from the title and the author key before building `q` (they are Primo query separators), and replace them with a space.
   - Planner amendment (2026-12-28): the query word may differ from `authorKey`. Use `authorSearchWord(author)`, which is the author's last whitespace-separated word, lowercased, with niqqud removed. A geresh or apostrophe **inside** the word is kept (`'`, `׳`; Hebrew names like `ד'` and `צ'` are tokenized with it, and cutting there leaves a fragment). Quote marks and gereshes at the **start or end** of the word are trimmed (`'`, `"`, `׳`, `״`). If fewer than 2 letters remain, there's no creator clause. `matchesBook` keeps using `authorKey`.
3. `matchesBook` / `inStockCodes` filtering stays as it is (exact normalized title plus the author check). The field query only narrows what Primo returns.

## Tests (add)

1. `stock.test.ts`: `authorKey` returns the normalized last word, and `""` for a one-letter or empty author. `authorSearchWord` keeps an inner geresh, trims leading and trailing quotes or gereshes, and returns `""` under 2 letters.
2. `where-to-get.test.ts`: the search URL has `mode=advanced`, `limit=20`, and a `q` built as above (decode it and compare). A title containing `,` or `;` is sanitized. With no author, `q` has no creator clause. Still exactly 2 fetches on a cold token and 1 on a warm token.
3. Planner decision (2026-12-28): `tests/functions/where-to-get.test.ts` currently asserts `calls[1].url.includes("q=any%2Ccontains%2C")` (around line 217). That assertion pins the free-text query this task replaces, which is the bug itself. Update **only that assertion** so it checks the new field query (`q` starting with `title,contains,` and `mode=advanced`). All other existing tests pass unedited. If any *other* test asserts the old query, STOP and report.

# Acceptance criteria

1. As above. All verification commands pass, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** three real lookups in a row through the local function return the same non-empty branch set.
