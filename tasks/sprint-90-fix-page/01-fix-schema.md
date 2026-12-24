---
id: S90-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261225000100_fix_reports.sql
  - supabase/tests/16_fix_reports.sql
  - tests/functions/fix-schema-static.test.ts
  - docs/contract.md
  - supabase/functions/_shared/types.ts
  - public/js/contract.js
context:
  - contract
  - architecture.data_model
  - architecture.testing
environment: null
verification:
  - npm run check:functions
  - npm run test:functions
  - npm run test:web
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

Add the database side of a new "fix page" (תיקונים ושיפורים). A signed-in reader opens a report: a bug report or an edit suggestion. Each report is its own chat with the operator. Messages go both ways, any number of them, and any message from either side may carry one image. The status sits on the chat.

User request (2026-12-25, relayed by the operator), quoted:
- "A signed-in user sends a bug report or edit suggestion: text plus an optional screenshot (private Supabase Storage bucket, RLS: owner and service only)."
- "Each report shows a thread with status: new → explained (our reply with why and what we can do) or proposed (mockup image plus text, with Approve / Comment buttons) → approved → in progress → done."
- "A badge appears when a reply or proposal is waiting. No email."
- Addition: "each report is its own chat. Messages go both ways, any number, with an optional image on any message from either side. Status sits on the chat."

This task covers only the schema, storage, RPCs, contract entries and tests. Two later tasks, which depend on this one, add the page (S90-T2) and the operator CLI (S90-T3).

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Other rules:**
- Don't edit `docs/assignment.md`, `ARCHITECTURE.md`, `docs/architecture/**`, `design/**` or `prototype/**`.
- Don't run `supabase start`/`stop`/`db reset`/`test db`. Docker isn't available on this VM; the pgTAP file runs in CI's `test-db` job.

## Change

### Migration `supabase/migrations/20261225000100_fix_reports.sql`

1. **Type:** `create type public.fix_status as enum ('new','explained','proposed','approved','in_progress','done');`

2. **Table `public.fix_reports`:**
   - `id uuid primary key default gen_random_uuid()`;
   - `user_id uuid not null default auth.uid() references auth.users(id) on delete cascade`;
   - `kind text not null check (kind in ('bug','suggestion'))`;
   - `title text not null check (char_length(btrim(title)) between 1 and 120)`;
   - `status public.fix_status not null default 'new'`;
   - `created_at timestamptz not null default now()`, `updated_at timestamptz not null default now()`;
   - `last_operator_at timestamptz` (null until the operator writes);
   - `user_seen_at timestamptz`.
   - Index on `(user_id, updated_at desc)`.

3. **Table `public.fix_messages`:**
   - `id uuid primary key default gen_random_uuid()`;
   - `report_id uuid not null references public.fix_reports(id) on delete cascade`;
   - `author text not null check (author in ('user','operator'))`;
   - `kind text not null default 'message' check (kind in ('message','proposal','approval','status'))`;
   - `body text not null default '' check (char_length(body) <= 4000)`;
   - `image_path text` (a path inside the `fix-images` bucket);
   - `created_at timestamptz not null default now()`.
   - Check: `body <> '' or image_path is not null`.
   - Index on `(report_id, created_at)`.

4. **Trigger `after insert on fix_messages`** (security definer, `set search_path = ''`): sets the parent report's `updated_at = now()`. If `author = 'operator'`, it also sets `last_operator_at = now()`.

5. **RLS** is enabled on both tables. Policies for `authenticated` only:
   - **fix_reports:**
     - select where `user_id = auth.uid()`;
     - insert with check `user_id = auth.uid() and status = 'new' and last_operator_at is null and user_seen_at is null`;
     - **no update or delete policy.**
   - **fix_messages:**
     - select where the parent report's `user_id = auth.uid()`;
     - insert with check: the parent report is owned by `auth.uid()`, `author = 'user'`, `kind = 'message'`, and `image_path` is null or starts with `auth.uid()::text || '/'`;
     - no update or delete.
   - No grants to `anon`.
   - `service_role` keeps its default bypass (it's the operator CLI's key).

6. **RPCs** (security definer, `set search_path = ''`, granted to `authenticated` only, revoked from public/anon):
   - `create_fix_report(p_kind text, p_title text, p_body text, p_image_path text default null) returns uuid`:
     - inserts the report and its first user message in one transaction;
     - the image path must be null or start with `auth.uid()::text || '/'`;
     - returns the report id.
   - `approve_fix_proposal(p_report_id uuid) returns void`:
     - only the owner, and only when `status = 'proposed'`; otherwise raises;
     - sets `status = 'approved'` and inserts a message with `author 'user'`, `kind 'approval'` and the fixed Hebrew body `'אישרתי את ההצעה'`.
   - `mark_fix_report_seen(p_report_id uuid) returns void`: owner only; sets `user_seen_at = now()`.

7. **Storage bucket `fix-images`:**
   - `insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values ('fix-images','fix-images', false, 5242880, array['image/png','image/jpeg','image/webp']) on conflict (id) do nothing;`
   - Policies on `storage.objects` for `authenticated`: select and insert where `bucket_id = 'fix-images' and (storage.foldername(name))[1] = auth.uid()::text`. No update or delete.
   - Operator images are uploaded by service_role into the same `<user_id>/<report_id>/…` folder, so the owner can read them.
   - No public access and no anon policy.

### Contract

- **`docs/contract.md`:** add a "Fix reports" section covering:
  - the two tables and the enum;
  - the three RPCs and their params;
  - the bucket and its path rule `<user_id>/<report_id>/<uuid>.<ext>`;
  - the status flow;
  - the route `#fix`.
- **`supabase/functions/_shared/types.ts`:** export `FixStatus`, `FixReportRow`, `FixMessageRow`.
- **`public/js/contract.js`:**
  - add `ROUTES.FIX: "#fix"`;
  - add `RPCS.CREATE_FIX_REPORT` (`p_kind`, `p_title`, `p_body`, `p_image_path`), `RPCS.APPROVE_FIX_PROPOSAL` (`p_report_id`) and `RPCS.MARK_FIX_REPORT_SEEN` (`p_report_id`);
  - add `FIX_BUCKET: "fix-images"`.
  - Keep everything else unchanged.

## Tests

1. **`supabase/tests/16_fix_reports.sql`** (pgTAP, begin…rollback, same style as `14_link_changes.sql`; it runs in CI). Create two auth users, then:
   - user A can create a report through the RPC and read it;
   - user B can't read A's report or messages;
   - anon can't select either table;
   - A can't update `status` directly;
   - A can't insert an operator message;
   - A can't insert a message whose `image_path` points to B's folder;
   - `approve_fix_proposal` raises unless the status is `proposed`, and works when it is;
   - an operator message insert (as postgres / service) sets `last_operator_at`;
   - `mark_fix_report_seen` sets `user_seen_at` only for the owner;
   - the bucket exists and isn't public.
2. **`tests/functions/fix-schema-static.test.ts`** (Deno, reads the SQL files as text) asserts:
   - RLS is enabled on both tables;
   - there's no `update`/`delete` policy for authenticated on either table;
   - no grant to anon;
   - every function is `security definer` with `set search_path = ''`;
   - the bucket is inserted with `public` false.
3. All existing tests pass unedited. `npm run check:contract` passes.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. The migration is additive only: no change to existing tables, policies or functions.
