---
id: S90-T3
stage: 2
model_class: worker
timeout_minutes: 50
review: true
allow_protected: false
depends_on:
  - S90-T1
allowed_paths:
  - scripts/fix-reports.ts
  - scripts/lib/fix-reports.ts
  - tests/functions/fix-reports-cli.test.ts
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Give the operator a CLI for the fix page (schema from S90-T1; see the "Fix reports" section of `docs/contract.md`).

User request (2026-12-25, relayed by the operator), quoted:
- "Operator CLI scripts (service key from env, never printed): list new reports and download screenshots; post a reply; post a proposal with an image; set the status."
- "Operator CLI: also read and post messages in one chat."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Other rules:**
- Tests never call Supabase or any network; inject `fetch`.
- The service key is read from env only and is never printed, logged or written to a file, including in error messages.

## Change

1. **`scripts/lib/fix-reports.ts`:** pure, injectable functions over `fetch` against PostgREST and the Storage REST API.
   - **Config:** `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`, read from `Deno.env`. If they're absent, read them from the file named by `BOOKNOOK_ENV_FILE` (same parsing as `scripts/lib/prod-db.ts` `readEnvFile`).
   - **Errors:** a missing value gives the message "SUPABASE_SERVICE_ROLE_KEY is missing" without the value. Every thrown error is passed through a `redact(message, secret)` that replaces the key.
   - **Functions:**
     - `listReports({status?})`: rows plus message count, newest first.
     - `readChat(reportId)`: report plus messages in time order.
     - `downloadImages(reportId, dir)`: saves every message image to `<dir>/<reportId>/<file>` and returns the paths.
     - `postMessage(reportId, text, imageFile?)`:
       - uploads the image to `fix-images` at `<user_id>/<report_id>/<uuid>.<ext>` (png/jpeg/webp only, ≤5 MB);
       - inserts `author 'operator', kind 'message'`.
     - `postReply(reportId, text, imageFile?)`: `postMessage`, then status `explained` if the status is `new`.
     - `postProposal(reportId, text, imageFile)`: the image is required. Inserts `kind 'proposal'`, then status `proposed`.
     - `setStatus(reportId, status)`:
       - validates the status against the `fix_status` values;
       - allowed transitions: `new→explained|proposed`, `explained→proposed|in_progress|done`, `proposed→explained|in_progress`, `approved→in_progress|done`, `in_progress→done|proposed`;
       - anything else is refused unless `--force` is given;
       - inserts a `kind 'status'` operator message with the Hebrew status label as its body.

2. **`scripts/fix-reports.ts`:** the CLI. Subcommands:
   - `list [--status new]`
   - `show <id> [--download <dir>]`
   - `reply <id> --text "…" [--image f]`
   - `message <id> --text "…" [--image f]`
   - `propose <id> --text "…" --image f`
   - `status <id> <status> [--force]`

   Output is readable text, or JSON with `--json`. Exit 0 on success, 1 on a usage error, 2 on an API error. Add an npm script only if `package.json` is in scope; it isn't, so document the usage in the file header:
   `deno run --allow-net --allow-env --allow-read --allow-write scripts/fix-reports.ts …`

## Tests (`tests/functions/fix-reports-cli.test.ts`, fake fetch)

1. `list` and `show` build the right PostgREST URLs and headers (`apikey`, `Authorization: Bearer`). The test asserts the key appears only in headers, never in the URL, and never in any captured stdout or stderr.
2. `downloadImages` writes the files to the given dir (use a temp dir).
3. `postMessage` with an image: one Storage upload to `<user_id>/<report_id>/…`, then one insert with `author 'operator'`.
4. `postReply` on `new` → status `explained`; on `proposed` → no status change.
5. `postProposal` without an image → error, and no request is made.
6. `setStatus`: an allowed transition works; a refused one fails without `--force`; an unknown status fails.
7. A missing key → the error names the variable but not any value. An API error containing the key → redacted.
8. All existing tests pass unedited.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
