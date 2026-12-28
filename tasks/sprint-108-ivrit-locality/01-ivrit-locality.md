---
id: S108-T1
stage: 1
model_class: worker
timeout_minutes: 30
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/index.html
  - public/js/where-to-get.js
  - public/js/locality-search.js
  - tests/web/where-to-get.test.mjs
  - tests/web/locality-search.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Two fixes for report b28151b8, both found in real checks.

1. **The Ivrit (e-vrit) button can't link to search results.** Operator, quoted: "the Ivrit fix doesn't work. In real Chrome, https://www.e-vrit.co.il/?search=<title> redirects to the homepage (the URL loses ?search=) and shows the bestsellers, not search results." Also: "hide place website buttons that don't work." The planner checked on 2026-12-28. Ivrit's own search box and its "עוד תוצאות" button both keep the URL `https://www.e-vrit.co.il/`, and a cold open of any URL shows no results. The site has no addressable search-results page. Planner decision: remove the Ivrit button. Steimatzky and Tzomet stay.
2. **The locality type-ahead misses a multi-word query in the middle of a name.** In the real E2E, typing `גבעת עדה` found nothing, although the official name is `בנימינה-גבעת עדה`. Also, a query whose letters are all ו/י gives an empty skeleton, and every name then matches tier 3.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Planner decision: the existing Ivrit assertions in `tests/web/where-to-get.test.mjs` (the fixture's `"evrit"` anchor at ~103, `links[2]` at ~166, `links.evrit` at ~196) test the removed button. Remove or update only those. No other existing assertion may change.

## Change

1. `public/index.html`: remove the `<a data-online="evrit" …>` anchor. `public/js/where-to-get.js`: remove `evrit` from `onlineLinks`. Steimatzky, booknet and simania are unchanged.
2. `public/js/locality-search.js`, in `matchTier`:
   - tier 2 also matches when `(" " + basic).includes(" " + query)` (the query starts at a word boundary and may span several words);
   - tier 4 uses the same rule on skeletons;
   - tiers 3 and 4 apply only when the skeleton query is non-empty.

## Tests (add)

1. `onlineLinks` has no `evrit` key; the card renders exactly two store links (steimatzky, booknet).
2. A list entry `"אלפא-גבעת בדויה"` is found by the query `"גבעת בדויה"` (tier 2) and by `"גיבעת בדויה"` (tier 4).
3. A query made only of ו/י (for example `"וי"`) returns only tier 0–2 matches. With a list that has no such names, the result is `[]`.

# Acceptance criteria

1. As above. `npm run test:web` passes, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** real E2E at 390 px standalone; the store links open real result pages that list the book.
