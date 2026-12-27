---
id: S98-T1
stage: 1
model_class: worker
timeout_minutes: 35
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - supabase/migrations/20261227000500_live_publication.sql
  - supabase/tests/20_live_publication.sql
  - docs/contract.md
context:
  - contract
  - architecture.testing
environment: null
verification:
  - npm run check:contract
  - python3 /home/ubuntu/operator/s55-check-diff.py
---

# Goal

The app shows stale data until it is reloaded. An installed PWA has no reload, so added books and new fix-page messages never appear. Stage 1 of the fix: push the reader's own library rows through Supabase Realtime, the same way S94 did for the fix tables.

Operator request (2026-12-27, from the user), quoted: "(1) Realtime subscriptions in the client for the user's own data (the library/shelf tables and fix_reports/fix_messages; add tables to the supabase_realtime publication as needed, RLS unchanged), with re-render on change."

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles;
- no ids;
- no author names;
- no allow-lists or deny-lists.

`python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## Change

1. **`supabase/migrations/20261227000500_live_publication.sql`:** an idempotent `do $$ … $$` block in the style of `20261227000100_fix_realtime.sql`. It adds `public.shelves`, `public.shelf_books`, `public.profiles` and `public.recommendations` to `supabase_realtime`, each only if it isn't there yet. Create the publication if it is missing.
   - **No RLS, policy, grant, column or replica-identity changes.** Readers keep receiving only rows their existing select policies allow.
2. **`supabase/tests/20_live_publication.sql`** (pgTAP, same style as `17_fix_realtime.sql`):
   - all four tables plus `fix_reports` and `fix_messages` are in the publication;
   - RLS is still enabled on the four tables;
   - running the migration body a second time doesn't error.
3. **`docs/contract.md`:** in the realtime section that S94 added, list the six published tables and say that clients subscribe with `filter: user_id=eq.<uid>` where the table has `user_id` (`profiles`: `id=eq.<uid>`), and that RLS is unchanged.

# Acceptance criteria

1. As above.
2. The HARD RULE check exits 0, and all verification commands pass.
3. **Post-merge, by the planner:** `supabase migration up --local` and `supabase test db` pass.

## Roadmap

S98-T2 (stage 2) builds the client: subscriptions, refetch on resume, pull-to-refresh, and a new-version banner.
