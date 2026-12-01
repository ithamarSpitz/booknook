---
id: S59-T1
stage: 1
model_class: worker
timeout_minutes: 45
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/simania-page.ts
  - scripts/lib/provider-cache.ts
  - supabase/functions/_shared/simania.ts
  - tests/functions/simania-page.test.ts
  - tests/functions/simania-page-ua.test.ts
  - tests/functions/provider-cache-simania-page.test.ts
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

`scripts/lib/simania-page.ts` `fetchSimaniaPage` requests Simania book pages with a **spoofed browser User-Agent** (`Mozilla/5.0 … Chrome/124.0 Safari/537.36`). `scripts/lib/link-proposal.ts` uses it through `defaultDeps.fetchPage`.

Operator decision (2026-12-01), quoted: "The spoofed UA in fetchSimaniaPage is a violation on main. S59 must replace it with the honest UA everywhere it's used, link-proposal included, with a test asserting no browser-like UA string is sent. That part is mandatory even if the bench says the page bridge isn't worth it; if so, make it its own small task."

Also approved: "The simania_page body check is approved." Book pages are cacheable only when they are real book pages.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config: no real titles (English or Hebrew), no Simania or Hardcover ids, no author names, no allow-lists or deny-lists. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass. The only exception is the existing assertions this brief names below.

## Change 1: honest UA and the canonical page URL (simania-page.ts)

- Remove `BROWSER_USER_AGENT`. `fetchSimaniaPage` sends `User-Agent: BookNook/0.1 (personal Hebrew reading list)`, the same string the Simania MCP client (`supabase/functions/_shared/simania.ts`) sends. Export it as one constant and use it from both places, or import the MCP one; don't keep two copies.
  - In `supabase/functions/_shared/simania.ts` the only allowed change is exporting that constant (e.g. `export const SIMANIA_USER_AGENT = "BookNook/0.1 (personal Hebrew reading list)"`) and using it where the literal is today. Its value and every other line stay unchanged.
- `simaniaPageUrl(id)` becomes `https://simania.co.il/book/<id>`. That is the canonical book URL the Simania MCP returns, and Simania's robots.txt lists `Allow: /book/*`. (Planner change, for the operator's read.)
- Timeout, method, the non-2xx throw and `pageOriginal` parsing are unchanged. Don't add retries, header tricks or any handling that works around a block: a non-2xx or non-book page is an error.
- `link-proposal.ts` keeps calling `fetchSimaniaPage`. No change is needed there beyond what follows from simania-page.ts. If a change is needed, STOP and report: link-proposal.ts is not in `allowed_paths`.

**Existing assertions this brief changes** (planner decision; change nothing else in `simania-page.test.ts`):
- `"simaniaPageUrl builds the book page URL"`: the expected URL becomes `https://simania.co.il/book/<same id>`.
- `"fetchSimaniaPage requests the page with a browser User-Agent"`:
  - rename it to "… with the BookNook User-Agent";
  - the expected URL becomes `/book/<id>`;
  - replace `userAgent.startsWith("Mozilla/5.0")` with an assertion that the UA equals the shared BookNook constant.
- Report both changes in the final report.

## Change 2: `simania_page` body check (provider-cache.ts)

Today `passesBodyCheck` for host simania.co.il accepts MCP JSON only, so book pages are never cached.

- Add a group or case for GET `https://simania.co.il/book/<id>`. Store the response only when:
  - the status is 200;
  - at least one `<title>` element contains `סימניה`. A page has several `<title>` elements, because inline SVG icons carry their own `<title>`, e.g. a rating icon, so don't read only the first one;
  - no `<title>` element matches `/just a moment|attention required|access denied/i`.
- A 404 for a book page is a real answer and may be stored as empty, the way wiktionary 404 is.
- Everything else is rejected and not stored, as today.
- Detection must not rely on the string `challenge-platform`: normal Simania pages carry Cloudflare's passive `/cdn-cgi/challenge-platform/…` beacon.
- The MCP JSON check for `/api/mcp` is unchanged.

## Tests (new files; invented fixtures, stubbed fetch only)

`simania-page-ua.test.ts`:
- `fetchSimaniaPage` sends the BookNook UA.
- **No browser-like UA:** the sent UA matches none of `/Mozilla|Chrome|Safari|AppleWebKit|Gecko|Edg\//`.
- The URL is `/book/<id>`.
- `proposeLink` with its default `fetchPage` and a stubbed global fetch sends the BookNook UA. That covers the link-proposal path.

`provider-cache-simania-page.test.ts`:
- A book page (an invented head `<title>… | סימניה …</title>` followed by SVG `<title>` elements) is stored. Include a case where an SVG `<title>` comes first.
- A "Just a moment…" page is rejected.
- A 403 is rejected.
- A 404 is stored as empty.
- A normal page carrying the `challenge-platform` beacon string is still stored.
- MCP JSON behaviour is unchanged.

## Contract

Add a short **Simania book pages (S59)** paragraph:
- the honest UA, with no browser UA anywhere;
- the `/book/<id>` URL;
- the cache body check;
- a block or challenge is an error, never worked around.

# Acceptance criteria

1. No browser-like UA string remains anywhere in `scripts/`, `supabase/` or `public/`. Check with grep, and include the grep in the report.
2. Only the named existing assertions change. All other tests pass unedited.
3. The HARD RULE check exits 0, and all verification commands pass.
