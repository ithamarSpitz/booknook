---
id: S101-T2
stage: 1
model_class: hard_worker
timeout_minutes: 80
review: true
allow_protected: false
depends_on: []
allowed_paths:
  - public/js/where-to-get.js
  - public/js/location.js
  - public/js/card.js
  - public/js/settings.js
  - public/js/contract.js
  - public/index.html
  - public/css/where-to-get.css
  - public/css/settings.css
  - tests/web/where-to-get.test.mjs
  - tests/web/location.test.mjs
  - tests/web/settings-location.test.mjs
context:
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix report b28151b8 (approved by the reporter, mockup v6): add an "איפה להשיג" section at the bottom of the book card. The same card serves the library and the recommendation screens. The server side is the new Edge Function `where-to-get`, built in parallel by S101-T1. Its interface is fixed here; call it only through `callFunction`.

```ts
// request
{ simania_id: number }
// response 200
{ source: "tlv-libraries", status: "ok" | "unknown",
  places: { id, code, name, type: "library" | "store", address, phone: string | null, website: string | null, lat, lng }[] }
```

Owner and operator decisions (2026-12-27), quoted:
- "The card renders first. Where-to-get loads lazily: about 3s timeout per lookup, each row isolated."
- "Any error counts as unknown (hidden)."
- "For the first run with no saved location, choose a sensible default and say which you chose." Chosen and approved: **Tel Aviv**, because it's the only city whose stock can be checked today.
- Approved spec: "Show ONLY places where the book is confirmed in stock; no stock status badges."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Layout (RTL, matches the approved v6 mockup; no footer notes)

The section `section.bk-where` goes after `.bk-meta` inside `.bk-body` (static markup in `index.html`, filled by JS).

```
איפה להשיג                                   (h3)
באינטרנט                                     (small bold label)
[סטימצקי ↗] [צומת ספרים ↗] [עברית (ספר דיגיטלי) ↗]      (pill links, wrap)
לראות אצל אילו מוכרים יש את הספר (סימניה) ↗           (small underlined link)

קרוב אליך, במלאי                              (bold)
המרחק מ: <label> · שינוי                     (small caption; "שינוי" links to #settings)
┌──────────────────────────────────────────┐
│ <full place name, wraps> [ספרייה]        │   line 1; type label: ספרייה / חנות
│ <address> · <distance>      (📞)(🌐)(➤)  │   line 2, small text; icons vertically centered
└──────────────────────────────────────────┘
(one card per place; 8 px gap; skeleton cards while loading)
```

- **Online links** open in a new tab (`target="_blank" rel="noopener"`). The query is `encodeURIComponent((title + " " + (author ?? "")).trim())`:
  - סטימצקי: `https://www.steimatzky.co.il/catalogsearch/result/?q=<q>`
  - צומת ספרים: `https://www.booknet.co.il/%D7%97%D7%99%D7%A4%D7%95%D7%A9?q=<q>`
  - עברית: `https://www.e-vrit.co.il/search?q=<q>`
  - Simania link: `https://simania.co.il/bookdetails.php?item_id=<simania_id>`. Hide it when `simania_id <= 0` (an English edition).
- **Place card** `li.where-place`: line 1 is the name (never truncated, wraps) plus `span.where-type`. Line 2 is `small` with `address · distance` (single line with ellipsis), followed by `span.where-icons` with three round 32 px icon links, centered vertically:
  - call: `tel:<digits>` (`aria-label="חיוג"`), hidden when `phone` is null;
  - website: `aria-label="אתר"`, new tab, hidden when null;
  - navigate: `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lng>` (`aria-label="ניווט"`), new tab.
- **Distance:** haversine from the saved location. Under 1 km shows `<n> מ׳` rounded to 50 m; otherwise `<x.x> ק״מ`. Wrap it in `<bdi>`. Sort the places nearest first.
- **Skeleton:** while the lookup is pending, show 2 skeleton cards (`li.where-skeleton`, `aria-busy="true"`) with the same 2-line shape and the icons at the end of line 2 (shimmer; no animation under `prefers-reduced-motion`).
- **Empty state:** when every source has settled and no place is confirmed, show `div.where-empty` with an up-arrow icon and the text exactly: `לא נמצא במלאי בסביבתך. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה.`
- **Styles** go in the new `public/css/where-to-get.css`, linked from `index.html`. Use the mockup palette (cards `#fffaf0` with border `#eee2cc`, radius 12 px; pills `#f3e6c8` with `#6b3d14` text). No layout change to the rest of the card.

## Loading rules (`public/js/where-to-get.js`)

Export `createWhereToGet(sectionEl, { callFunction, getLocation, timeoutMs = 3500, now })` returning `{ show(book), clear() }`. Also export the pure helpers `onlineLinks(book)`, `distanceKm(a, b)`, `formatDistance(km)` and `sortByDistance(places, from)`.

1. `card.open(book)` renders everything it renders today first, synchronously, exactly as now. Then it calls `where.show(book)`, which:
   - fills the online links synchronously (no network);
   - shows the skeleton;
   - starts the lookup in a macrotask (`setTimeout(…, 0)`), so the card is painted and interactive first.
2. Sources are a list (today one: `where-to-get`). Each source runs on its own, inside its own try/catch and its own timeout (`timeoutMs`, default 3500 ms: the 3 s server budget plus transit). A source that rejects, times out, returns non-`ok`, or returns malformed data contributes no places. It never throws out of `show`, never shows an error or toast, and never blocks another source. The structure must allow adding a second source with its own skeleton/rows without touching the first.
3. **Stale guard:** each `show` gets a token. Results that arrive after `clear()`, after the card closed (`card.close` calls `where.clear()`), or after another book was opened are dropped.
4. The same book opened again within 10 minutes reuses the in-memory result, with no new call. Only a validated `ok` response is kept; a rejection, timeout, `unknown` or malformed result is not cached, so the next open tries again.
5. `simania_id` missing → online links only, plus the empty state.

## Location (`public/js/location.js` + Settings)

- Stored only on this device: `localStorage["booknook.location"] = {"label","lat","lng","kind":"city"|"gps"}`. Wrap every read/write in try/catch; a broken value counts as none. Coordinates are rounded to 3 decimals before saving. The location never leaves the device; distance is computed in the browser.
- `getLocation()` returns the saved value or the default `{ label: "תל אביב", lat: 32.0809, lng: 34.7806, kind: "default" }`.
- Export `CITIES`: תל אביב 32.0809,34.7806 · ירושלים 31.7683,35.2137 · חיפה 32.7940,34.9896 · באר שבע 31.2520,34.7915 · רמת גן 32.0684,34.8248 · גבעתיים 32.0722,34.8125 · חולון 32.0158,34.7874 · בת ים 32.0171,34.7454 · ראשון לציון 31.9730,34.7925 · פתח תקווה 32.0840,34.8878 · הרצליה 32.1663,34.8433 · רעננה 32.1848,34.8713 · כפר סבא 32.1750,34.9069 · נתניה 32.3215,34.8532 · רחובות 31.8928,34.8113 · מודיעין 31.8980,35.0104 · אשדוד 31.8014,34.6435.
- **Settings screen:** a new card below the name form, titled `מיקום למרחקים`, with:
  - the text `המרחק מחושב מ: <label>`;
  - a button `להשתמש במיקום שלי` that calls `navigator.geolocation.getCurrentPosition` with a 10 s timeout and saves `label: "המיקום שלי"`; when permission is denied or the call fails, toast `לא הצלחנו לקבל מיקום` and keep the old value;
  - a `select` of `CITIES` that saves on change;
  - a small line: `המיקום נשמר רק במכשיר הזה.`
- **Card caption:** `המרחק מ: <label>` + ` · ` + link `שינוי` (`href="#settings"`). When the location is the default, the label is `תל אביב`.

## Contract

Add `WHERE_TO_GET: "where-to-get"` to `FUNCTIONS` in `public/js/contract.js`.

## Tests (node --test, no network, stubbed `callFunction` / timers / `localStorage`)

`tests/web/where-to-get.test.mjs`:
1. `show` fills the online links synchronously, with correctly encoded URLs. The Simania link is hidden for a negative id.
2. Before the lookup resolves, there are 2 skeleton cards and `callFunction` has not been called synchronously (it's called after a macrotask).
3. `ok` with 3 places → 3 cards sorted by distance, with the name, type label, address and distance text. The call icon is absent when `phone` is null.
4. `ok` with no places → the empty-state text exactly.
5. A rejection, a hang past `timeoutMs`, `status: "unknown"`, or malformed JSON → the empty state, no throw, no toast.
6. Stale guard: open A, then B before A resolves; A's late result never renders.
7. Reopening the same book within 10 minutes makes no second call.
8. `formatDistance(0.42)` → `450 מ׳`; `formatDistance(2.14)` → `2.1 ק״מ`; `distanceKm` is within 1 % on a known pair of coordinates.

`tests/web/location.test.mjs`: the default when nothing is stored, when the stored JSON is broken, or when `localStorage` throws; saving rounds to 3 decimals.

`tests/web/settings-location.test.mjs`: picking a city saves it; denied geolocation toasts and keeps the previous value.

Existing card tests must pass unedited. In particular, the markup order test: `.bk-where` comes after `.bk-meta`.

# Acceptance criteria

1. As above. All verification commands pass, and the HARD RULE check exits 0.
2. The card's existing rendering is unchanged until `show` runs, and nothing in this section can delay, throw into, or break the rest of the card.
3. **Post-merge, by the planner:** real local-stack E2E at 390 px and standalone:
   - the card is interactive in normal time with the endpoint delayed 10 s and with it failing (500);
   - a real lookup shows in-stock branches;
   - screenshots and timings.
