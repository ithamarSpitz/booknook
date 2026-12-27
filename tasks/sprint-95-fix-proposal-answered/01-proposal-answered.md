---
id: S95-T1
stage: 1
model_class: worker
timeout_minutes: 50
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261227000200_fix_status_commented.sql
  - supabase/migrations/20261227000300_fix_proposal_answered.sql
  - supabase/tests/18_fix_proposal_answered.sql
  - docs/contract.md
  - public/js/fix.js
  - public/css/fix.css
  - scripts/lib/fix-reports.ts
  - tests/web/fix-answered.test.mjs
  - tests/functions/fix-reports-answered.test.ts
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

Bug in the fix page. A reporter commented on a proposal, and the **אישור** / **הערה** buttons still showed, so the chat kept looking like it was waiting for them.

Operator request (2026-12-27), quoted: "once the reporter sends any message after a proposal, that proposal counts as answered. Hide the buttons, and move the status to a "comment received / back with team" state, so it never looks like it's waiting for them. Show the buttons again only on a newer proposal."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

**Other rules:**
- No report id or any specific row in code, tests or migrations. The backfill is a rule over all rows.
- RLS, policies, grants and storage policies are unchanged.
- Tests never call Supabase or the network.

## Change

1. **`20261227000200_fix_status_commented.sql`:**
   - `alter type public.fix_status add value if not exists 'commented' after 'proposed';`
   - Only this, in its own file, so the new value is committed before it's used.

2. **`20261227000300_fix_proposal_answered.sql`:**
   - `create or replace` `public.touch_fix_report_from_message()`:
     - keep its current behaviour (`updated_at`, `last_operator_at` for operator messages);
     - in addition, when `new.author = 'user'` and `new.kind = 'message'`, set `status = 'commented'` if the report's status is `proposed`.
     - Keep the same signature and `security definer`, `search_path ''`, revokes and trigger.
   - **Backfill (generic rule):** for every report with `status = 'proposed'` whose latest `kind='message'` user message is later than its latest `kind='proposal'` operator message, set `status = 'commented'`. Don't touch other columns.
   - `approve_fix_proposal` is unchanged. It still requires `proposed`, so it's refused on `commented`.

3. **pgTAP `supabase/tests/18_fix_proposal_answered.sql`** (style of `16_fix_reports.sql`):
   - The enum has `commented`.
   - **Reporter message on a proposed report:** create a report, insert an operator proposal (status `proposed`), then a user message → status `commented`.
   - **Approve after that:** `approve_fix_proposal` is refused.
   - **Newer proposal:** a newer operator proposal, setting status `proposed` as the CLI does → approve works again.
   - **User message on other statuses:** on `explained` (or another non-`proposed` status), status is unchanged.
   - `last_operator_at` behaviour is unchanged.

4. **`docs/contract.md` "Fix reports":** add `commented` to the exact value list. Document the trigger rule and that approve needs `proposed`.

5. **`scripts/lib/fix-reports.ts`:**
   - add `commented` to `FIX_STATUSES`;
   - `STATUS_LABELS.commented = "התקבלה הערה"`;
   - `ALLOWED_TRANSITIONS.commented = ["proposed", "explained", "in_progress", "done"]`.
   - Existing transitions are unchanged.

6. **`public/js/fix.js`:**
   - `STATUS_LABELS.commented = "התקבלה הערה, אצל הצוות"`;
   - `canApprove` stays `status === 'proposed'`, so the buttons hide on `commented`.
   - **After the reader sends a message:** the chat reloads the report, or sets status locally to `commented` when it was `proposed`, so the buttons disappear at once without leaving the chat.
   - `fix.css` gets a neutral chip colour for `.fix-status-commented`, from existing tokens.

## Tests

`tests/web/fix-answered.test.mjs` (fake ctx as in `tests/web/fix.test.mjs`):
1. `statusLabel('commented')` is the Hebrew label; `canApprove({status:'commented'})` is false.
2. A chat on a `proposed` report shows אישור/הערה. After the reader sends a message (the fake insert succeeds, and the reloaded report is `commented`), the buttons are gone and the status label is the new one.
3. A `commented` report with a later operator proposal reloaded as `proposed` shows the buttons again.

`tests/functions/fix-reports-answered.test.ts`:
1. `setStatus` from `commented` to `proposed`/`explained`/`in_progress`/`done` is allowed; `commented` → `new` is refused without `--force`.
2. `postProposal` on a `commented` report sets `proposed`.

All existing tests pass unedited. `tests/web/fix.test.mjs` checks only the 6 original labels, so it's unaffected.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** local stack with `migration up` and `supabase test db`. Then a 390 px screenshot sequence:
   - a proposal with buttons;
   - after a reader comment, no buttons and the new status;
   - after a newer proposal, the buttons are back.
