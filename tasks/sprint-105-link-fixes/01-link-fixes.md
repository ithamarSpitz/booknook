---
id: S105-T1
stage: 1
model_class: worker
timeout_minutes: 40
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/where-to-get.js
  - supabase/functions/_shared/tlv-libraries.ts
  - tests/web/where-to-get.test.mjs
  - tests/functions/stock.test.ts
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

Fix report b28151b8: the reporter says some outbound links are broken. Operator instruction, quoted: "Broken links are a bug, no mockup needed. Actually open every outbound link in the app ... Fix what's broken."

The planner opened every outbound link in a real browser at 390 px on 2026-12-28. The app's outbound links all sit in the "איפה להשיג" section; there are no others. Measured results:

1. **Ivrit (e-vrit) is broken for every book.** `https://www.e-vrit.co.il/search?q=…` and `/search/<q>` both redirect to `/404`. The site's own schema.org `SearchAction` target is `https://www.e-vrit.co.il/?search={search_term_string}`. With the title alone, that opens real results. With title plus author, the results get worse (one book dropped from 6 title hits to 1).
2. **Tzomet Sfarim (booknet) is broken when the author is appended.** `…/חיפוש?q=<title> <author>` shows an empty results page for all 5 test books. `…/חיפוש?q=<title>` shows real results (3–6 hits each).
3. **Steimatzky works** with title plus author for all test books, including titles with edition tags.
4. **Real Simania titles carry noise** that ends up in search queries: edition tags such as `[מהדורת 2003]`, trailing spaces, and an alternate author spelling in parentheses such as `(דוסטוייבסקי)`.
5. **The navigation button opens the wrong spot.** The branch coordinates are the Google map-view centre, not the pin, so they're 60–460 m off. Google then labels the destination as a nearby business (a hair salon, an aikido club, a café). Navigating by `name, address` resolved to the library or its community-centre building for 22 of 23 branches. Navigating by bare address resolved `זלמן שז״ר 12` to Ramat Gan.
6. Simania book pages, all 24 library website links, and all 22 phone numbers (each matches the number on the official branch page) are fine.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0. Use made-up titles in tests.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. Planner decision (2026-12-28): `tests/web/where-to-get.test.mjs` around lines 160–162 asserts the old booknet and e-vrit URLs. Those are the broken links themselves, so update **only those URL assertions** to the new rules. No other existing assertion may change.

## Change

### `public/js/where-to-get.js`

- Export `searchTitle(title)`: trim; remove every `[...]` and `(...)` segment; cut at the first ` : `, ` / ` or ` ; `; collapse whitespace; trim.
- Export `searchAuthor(author)`: remove every `(...)` segment; collapse whitespace; trim (`""` when null).
- `onlineLinks(book)`:
  - steimatzky: `https://www.steimatzky.co.il/catalogsearch/result/?q=` + encodeURIComponent of `(searchTitle + " " + searchAuthor).trim()`;
  - booknet: `https://www.booknet.co.il/%D7%97%D7%99%D7%A4%D7%95%D7%A9?q=` + encodeURIComponent of `searchTitle` only;
  - evrit: `https://www.e-vrit.co.il/?search=` + encodeURIComponent of `searchTitle` only;
  - simania: unchanged.
- The navigation link for a place: `https://www.google.com/maps/dir/?api=1&destination=` + encodeURIComponent of `place.name + ", " + place.address`. Distance still uses lat/lng.

### `supabase/functions/_shared/tlv-libraries.ts`

Replace every branch's `lat` / `lng` with these exact pins. They come from the `!3d…!4d…` pin in each official branch page's Google Maps link; SZ and MS are from OpenStreetMap house matches.

| code | lat | lng |
|---|---|---|
| SZ | 32.0765605 | 34.7864209 |
| ST | 32.0410533 | 34.7477718 |
| BB | 32.0536981 | 34.802184 |
| BZ | 32.0622575 | 34.7968164 |
| BD | 32.050565 | 34.7893011 |
| YL | 32.0919548 | 34.7931124 |
| SM | 32.1157227 | 34.7969056 |
| HY | 32.1077262 | 34.8217597 |
| SL | 32.0772828 | 34.7982135 |
| KH | 32.1014988 | 34.7863037 |
| MG | 32.0924812 | 34.7791798 |
| MY | 32.0511947 | 34.7600525 |
| MS | 32.0644734 | 34.7699118 |
| NE | 32.0465422 | 34.8103656 |
| NO | 32.0392356 | 34.7676488 |
| NS | 32.1173011 | 34.8422683 |
| NT | 32.0860499 | 34.7718496 |
| RG | 32.1268644 | 34.8041037 |
| RI | 32.0685258 | 34.8008498 |
| SS | 32.0503179 | 34.7808005 |
| YD | 32.0351598 | 34.756645 |
| YG | 32.032594 | 34.7478316 |
| ZA | 32.1250729 | 34.8323813 |

## Tests (add)

1. `searchTitle` strips `[...]`, `(...)`, a subtitle after ` : ` and trailing spaces. `searchAuthor` strips a parenthetical alternate spelling.
2. `onlineLinks` for a made-up book with an edition tag and a parenthetical author: steimatzky has the clean title plus the clean author; booknet and evrit have the clean title only, with the exact URL shapes above.
3. The navigation href decodes to `<name>, <address>`.
4. `stock.test.ts`: every branch's lat/lng is still inside the bounding box (existing test). Add one check that SZ is within 100 m of `32.0765605, 34.7864209`.

# Acceptance criteria

1. As above. All verification commands pass, and the HARD RULE check exits 0.
2. **Post-merge, by the planner:** re-open every link type for the same 7 real books and all 23 branches in a real browser at 390 px standalone; screenshots plus a list.
