---
id: S96-T1
stage: 1
model_class: hard_worker
timeout_minutes: 70
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261227000400_fix_multi_images.sql
  - supabase/tests/19_fix_multi_images.sql
  - docs/contract.md
  - public/js/fix.js
  - public/css/fix.css
  - scripts/fix-reports.ts
  - scripts/lib/fix-reports.ts
  - tests/web/fix-multi.test.mjs
  - tests/functions/fix-reports-multi.test.ts
context:
  - contract
  - architecture.frontend
  - architecture.testing
environment: null
verification:
  - npm run test:web
  - npm run check:functions
  - npm run test:functions
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Fix-page messages, from either side, take several images instead of one. This covers the new-report form and every chat message.

User request (2026-12-27, relayed by the operator), quoted: "fix-page messages (the new-report form and every chat message, from either side) should take several images, not just 1. Up to 5 per message, with the same type and size limits per image as now. Show them as a thumbnail row and tap to view full size. Existing single-image rows must keep working. fix-reports.ts reply/message/propose should accept --image more than once. Storage policies stay owner-folder only. Tests, local screenshots at 390 px, then push-ready."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Other rules:**
- **Storage:** policies (`fix_images_*` on `storage.objects`) and the bucket limits (5 MB; png/jpeg/webp) stay unchanged.
- **Unchanged:** no other table, RPC or policy changes beyond those listed below.
- **Tests:** never call Supabase or the network.

## Change

1. **Migration `20261227000400_fix_multi_images.sql`:**
   - **Column:** `alter table public.fix_messages add column image_paths text[]`. It's nullable, and the legacy `image_path` column stays.
     - Add a check `image_paths is null or (cardinality(image_paths) between 1 and 5 and array_position(image_paths, null) is null)`.
     - Replace the body-or-image check, keeping it equivalent for old rows: `body <> '' or image_path is not null or image_paths is not null`. Find the existing constraint's name in `pg_constraint`, drop it, and add the new one.
   - **Policy:** replace `fix_messages_insert_own_user_message` with the same rule. In addition, every element of `image_paths` must start with `auth.uid()::text || '/'`. Use `not exists (select 1 from unnest(image_paths) p where left(p, …) <> …)`.
   - **`create_fix_report`:** drop it and recreate it with `(p_kind text, p_title text, p_body text, p_image_path text default null, p_image_paths text[] default null)`.
     - Same checks, applied to every path in both arguments. More than 5 → `22023 'too many fix images'`.
     - Insert both columns.
     - Re-apply the same grants and revokes as the original.
   - `approve_fix_proposal`, `mark_fix_report_seen` and the touch trigger are unchanged.

2. **pgTAP `supabase/tests/19_fix_multi_images.sql`:**
   - **User insert:**
     - 3 own-folder paths → ok;
     - 6 paths → rejected;
     - one path in another user's folder → rejected.
   - **Legacy row:** a message with only `image_path` still inserts and reads.
   - **`create_fix_report` with `p_image_paths`:**
     - 2 paths → stored;
     - 6 paths → error.
   - **Unchanged:** the storage policies (by name), and RLS is still enabled.

3. **`docs/contract.md` "Fix reports":** document `image_paths` (1–5, owner folder) and the legacy `image_path`. Readers use `image_paths` if it's set, otherwise `[image_path]`.

4. **`scripts/lib/fix-reports.ts`:**
   - `postMessage`, `postReply` and `postProposal` accept `imageFiles?: string | string[]`, with at most 5. Each file is checked as now (type and ≤5 MB), and the whole call is validated before any request. Upload each to `<user_id>/<report_id>/<uuid>.<ext>`.
   - **The inserted row:**
     - `image_paths` = all paths;
     - `image_path` = the first path, so older readers still show one image.
   - **`postProposal`:** needs ≥1 image.
   - **`downloadImages`:** saves every path from `image_paths`, or `image_path` if that's all there is.
   - Existing single-image behaviour and its tests are unchanged.

5. **`scripts/fix-reports.ts`:**
   - `--image` may repeat, up to 5; more → usage error, exit 1;
   - `show` lists every image path;
   - update the header usage text.

6. **`public/js/fix.js`:**
   - **File input:** the form and composer file inputs get `multiple`, keeping the S92 Hebrew picker. The name span shows the file name for 1 file, or `"<n> תמונות נבחרו"` for more. **הסרה** clears all.
     - Export `filesLabel(files)`; the existing `fileLabel(file)` is unchanged.
     - Export `validateImages(files)`: ≤5, and each passes the existing per-file type and size rules. Hebrew errors.
     - `validateFixForm` keeps its current signature and behaviour for a single `file`. Add an optional `files` field that runs `validateImages`.
   - **Submit and send:**
     - upload each file to `imagePath(...)`;
     - create the report via `create_fix_report` with `p_image_paths`, or insert the message with `image_paths`;
     - set `image_path` to the first path as well.
   - **Chat rendering:**
     - images = `image_paths` if set, else `[image_path]` if set;
     - a row of square thumbnails (signed URLs, 60 min, as now), wrapping at 390 px.
     - **Tap a thumbnail:** opens a full-size viewer overlay on the fix screen with the signed URL, a close ✕, Esc and backdrop-click to close, and prev/next when there's more than one image. No new routes.
   - **Styles:** `fix.css` for the thumbnail row and viewer, from existing tokens.

## Tests

`tests/web/fix-multi.test.mjs` (fake ctx as in `tests/web/fix.test.mjs`):
1. `validateImages`: 0 ok, 5 ok, 6 → error, a bad type → error, >5 MB → error.
2. `filesLabel` for 0, 1 and 3 files.
3. **Submit with 3 files:** 3 storage uploads under `<uid>/…`, and the RPC gets `p_image_paths` with 3 paths.
4. **Chat:**
   - a message with 3 `image_paths` renders 3 thumbnails;
   - a legacy message with only `image_path` renders 1;
   - clicking a thumbnail opens the viewer, and next/close work.

`tests/functions/fix-reports-multi.test.ts` (fake fetch):
1. `postMessage` with 3 images → 3 uploads, then one insert with `image_paths` (3) and `image_path` = the first.
2. 6 images → error with no request; one bad file among 3 → error with no request.
3. The CLI parses repeated `--image`. `propose` with 2 images works; 6 → exit 1.
4. `downloadImages` saves all `image_paths`, and handles legacy `image_path`.

All existing tests pass unedited (including `fix.test.mjs`, `fix-nits.test.mjs`, `fix-answered.test.mjs` and `fix-reports-cli*.test.ts`).

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** local stack, `migration up` + `supabase test db`. Then 390 px screenshots:
   - the form with 3 images chosen;
   - a chat with a 3-image user message and a 2-image operator proposal (via the CLI);
   - the viewer open;
   - an old single-image message.
