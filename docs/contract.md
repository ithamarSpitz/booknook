# BookNook binding interface contract

This is the binding interface for sprint S1. SQL, JSON, and TypeScript names are identical unless a view-model table states otherwise. UUIDs are JSON strings and `timestamptz` values are ISO-8601 strings. All tables are in `public`.

## Shared values

| PostgreSQL / TypeScript type | Exact values |
|---|---|
| `shelf_kind` / `ShelfKind` | `reading`, `read`, `want`, `stopped`, `custom` |
| `resolve_status` / `ResolveStatus` | `pending`, `wikidata`, `nli`, `fuzzy`, `llm`, `not_found`, `hardcover`, `original_title`, `nli_author`, `omnibus`, `series`, `unlinked` |

`llm` is reserved and is never produced in this build. `hardcover` marks an English edition (below). `original_title` marks an edition linked by the off-cloud repair script (below). Simania display text is stored and returned unchanged; normalization is only for matching.

## Database rows

### `profiles`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `id` | `uuid` | no | PK; references `auth.users(id)` on delete cascade |
| `display_name` | `text` | no | `''` |
| `locale` | `text` | no | `'he'` |
| `created_at` | `timestamptz` | no | `now()` |
| `genre_shelf_count` | `smallint` | no | `10`; check `genre_shelf_count between 1 and 20` (S17) |

RLS permits select and update only where `id = auth.uid()`. Clients have column-level update grants only for `display_name` and `locale`; no client insert/delete or update of other columns.

`genre_shelf_count` gets no client update grant; it changes only through `set_genre_shelf_count`.

### `works`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `id` | `uuid` | no | PK; `gen_random_uuid()` |
| `hardcover_id` | `integer` | yes | unique |
| `original_title` | `text` | no | none |
| `original_authors` | `text[]` | no | `'{}'` |
| `similar_ids` | `integer[]` | no | `'{}'`; Hardcover `cached_similar_book_ids` |
| `tags` | `jsonb` | no | `'{}'`; Hardcover cached tags |
| `hardcover_cover_url` | `text` | yes | none |
| `refreshed_at` | `timestamptz` | yes | none |

Authenticated clients may select; only service-role Edge Functions write.

`tags` uses `CachedTags`: a category-keyed object whose arrays contain objects with a non-empty string `tag`, for example `{"Genre":[{"tag":"fantasy"}],"Mood":[{"tag":"reflective"}]}`. These are retained provider tag names, not inferred labels. At ingestion, accept only array-valued categories and object entries with a non-blank string `tag`; discard malformed entries and use `{}` for absent/null/non-object caches. Preserve valid tag strings unchanged; other provider metadata may be retained but never affects matching. For recommendations, extract only `Genre` and `Mood` entries, in that category order and then provider array order. Compare tag strings exactly (case-sensitive, no trimming, translation or normalization), irrespective of category; deduplicate by exact string. `shared_tags` is the candidate's extracted list filtered to names present in the union of its contributing seeds' extracted lists, preserving candidate order. Missing categories contribute no names.

### `editions`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `simania_id` | `integer` | no | PK |
| `work_id` | `uuid` | yes | references `works(id)`; indexed |
| `resolve_status` | `resolve_status` | no | `'pending'` |
| `resolved_at` | `timestamptz` | yes | none |
| `title` | `text` | no | none |
| `author` | `text` | yes | none |
| `translator` | `text` | yes | none |
| `publisher` | `text` | yes | none |
| `series` | `text` | yes | none |
| `category` | `text` | yes | none |
| `year` | `integer` | yes | none |
| `pages` | `integer` | yes | none |
| `description` | `text` | yes | none |
| `cover_url` | `text` | yes | none |
| `simania_rating` | `numeric(3,2)` | yes | none |
| `simania_rating_count` | `integer` | yes | none |
| `details_at` | `timestamptz` | yes | none |

Authenticated clients may select; only service-role Edge Functions write. Null `work_id` means unresolved or unavailable on Hardcover and never prevents shelving.

### Relink schema

`link_changes` is the append-only audit log written only by a live relink run. It records the edition (`simania_id`), nullable work IDs and required resolution statuses before and after the decision, an `action` of `link`, `unlink`, or `relink`, the required `rule`, optional `route`, JSON `evidence` (default `{}`), `matcher_version`, `run_id`, and creation time. Its identity `id` is the primary key and `run_id` is indexed. Updates and deletes are rejected. RLS is enabled with no client policies.

`work_match_state` stores one row per work: `work_id` (primary key, cascading from `works`), the latest `matcher_version`, and `matched_at`. RLS is enabled with no client policies. The `works` row itself is unchanged.

`relink_job` is a `NOLOGIN` database role; the operator creates or configures login credentials separately. It may select `works`, `editions`, `authors`, `author_names`, `link_changes`, and `work_match_state`; update only `editions.work_id`, `editions.resolve_status`, and `editions.resolved_at`; insert `link_changes`; and insert or update `work_match_state`. Its edition insert grant is limited to `simania_id`, `resolve_status`, `title`, `author`, `translator`, `publisher`, `series`, `category`, `year`, `pages`, `description`, `cover_url`, `simania_rating`, `simania_rating_count`, and `details_at`, with no insert grant on `work_id`; the role-specific insert policy requires `work_id is null`. It has identity-sequence usage and no access to reader library, recommendation, or profile tables. Every permitted table command has a policy scoped only to `relink_job`; the role does not bypass RLS. It has no `DELETE` privilege or delete policy on any table.

`unlinked` is set only by the relink job's unlink decision. `ensureResolved` never retries it. Only the relink job may move a work out of `unlinked`, and only from the shared decision under a newer matcher version. Dry runs write neither production rows nor `link_changes` rows.

**App readers.** `ensureResolved` and every other re-resolve path treat `unlinked` as final without work: no provider calls. `link-edition`, `match-by-author`, and `add-book` never assign a work to an edition whose status is `unlinked`; only the relink job may change such an edition. Cards, filters, and recommendations treat `unlinked` like an edition with null `work_id`: not pending, no raw status label, no special UI branch. Any unknown `resolve_status` string follows the same no-work branch.

### Relink job

`npm run relink:run` is dry by default. Dry mode opens production only through the read-only database helper and writes `plan.jsonl` (one strict before/after row per proposed catalog change), `skips.jsonl` (per-work skip detail), and `report.json` (counts grouped by rule, route, and action). It writes no production row, including `work_match_state` and `link_changes`. Before the `link_changes` migration, a dry run treats `work_match_state` as absent (every work is unchecked). Incremental runs reconsider a work when it has no state, has an older matcher version, or was last checked at least 30 days ago. Editions with status `unlinked` are reconsidered only under a newer matcher version.

Live mode requires the `link_changes` migration (`link_changes` and `work_match_state` present) and `--mode live`, `--dry-artifact`, `RELINK_MODE=live`, and the dedicated `RELINK_DB_USER` / `RELINK_DB_PASSWORD` credentials. The credentials and database host come from `BOOKNOOK_ENV_FILE`, with non-empty process environment values overriding the file values. When `HARDCOVER_API_KEY` is absent from the process environment, live mode loads it from `BOOKNOOK_ENV_FILE` before connecting, matching the key loading already performed by dry mode. `RELINK_MODE` comes only from the process environment, so the file cannot enable a live run. It never falls back to an administrator password and refuses the production administrator user. Before any write, it builds the complete plan and compares link and unlink action totals with the dry artifact for the same matcher version. A difference greater than 5%, or unlinks exceeding 1% of the current links, stops the run. For a proposal whose edition is not yet stored, the plan artifact carries the exact insertable edition fields and live apply first inserts it as `pending` with null `work_id`; the existing guarded update links it in the same transaction. Approved writes update the edition (an unlink sets `resolve_status = 'unlinked'`, never deletes it), append `link_changes` with the edition's prior `resolved_at` in evidence as `resolved_at_before` and `edition_inserted: true` for that new-edition path, and update `work_match_state` transactionally.

Only audit reasons named in the code constant `UNLINK_RULES` may unlink; the constant is empty by default. The run reserves a fixed Hardcover daily headroom selected by `--min-hardcover` (default 1500) and stops before the next work when the remaining quota is below it. Hardcover budget uses passive tracking from `x-ratelimit-daily-remaining` on real Hardcover responses during the run, a probe at start, at most one probe per 100 processed works when no response refreshed the estimate, and a probe immediately before each live write batch. Exit 2 means invalid flags or a live credential/mode refusal, 4 means Hardcover headroom, 6/7/8 are the rematch page stops, and 9 means the live brake rejected the plan.

Dry and live runs write `plan.jsonl`, `skips.jsonl`, and `report.json` locally. `skips.jsonl` holds one JSON line per processed work that produced no plan row (`work_id`, `reason`, `evidence`, `route`, `run_id`). A `provider_failure` skip has non-null evidence shaped as `{ failures: [{ provider, error }] }`, limited to five entries with each error limited to 200 characters. The relink-only forward Hebrew hint propagates Wikidata failures and records a swallowed Hardcover Hebrew-edition failure, so either failure produces `provider_failure`; the recommendations hint path retains its existing null-on-failure behavior. After the main pass, the planner waits 60 seconds and retries works that ended in `provider_failure` once, in original order and under the normal Hardcover budget checks, before finalizing either dry or live artifacts and before the live brake comparison. A retry replaces the work's earlier outcome, whether it recovers to a plan row or ends with another skip; a repeated provider failure retains the retry's detail. `report.json` includes `works_total`, `works_processed`, `stopped` (exit `4`, `6`, `7`, `8`, `9`, or `null` when the run completed without a stop), and `retried` with `attempted` and `recovered` counts.

`npm run relink:revert -- --run <run_id>` previews a whole run in reverse creation order. Each preview row shows the status that apply would set: `unlinked` for an edition inserted by the source run, and the recorded `status_before` otherwise. Adding `--apply` requires the same live-mode guard and resolves the dedicated credentials and database host from `BOOKNOOK_ENV_FILE` with non-empty process environment values overriding the file, while `RELINK_MODE` still comes only from the process environment. It restores every recorded `work_id_before`, `status_before`, and `resolved_at_before` exactly, falling back to the current time only for older audit evidence without the `resolved_at_before` key. The exception is an edition inserted by that relink run: revert keeps the row, clears `work_id`, sets status `unlinked`, restores the captured `resolved_at_before`, and records `edition_inserted_reverted: true`; it never deletes the orphan edition. Revert audit rows capture their own `resolved_at_before`, so reverting a revert is exact. Their rule is `revert:<run_id>`. There is no per-edition revert mode.

**English editions.** A book that is not on Simania can be shelved as its English Hardcover edition: an `editions` row with `simania_id = -hardcover_id` (always negative; Simania IDs are always positive), `work_id` set to that Hardcover work, `resolve_status = 'hardcover'` and `resolved_at` now. It never goes through the Hebrew resolution procedure, Wikidata, NLI or Simania. Its display fields come from the Hardcover book: `title` = Hardcover `title`; `author` = cached contributor names joined with `, ` (null if none); `publisher` = `default_physical_edition.publisher.name`; `year` = `release_year`; `pages` = `pages`, else `default_physical_edition.pages`; `description` = `description` as plain text (`<br>` and `</p>` become a newline, other tags are removed, HTML entities decoded, runs of more than two newlines collapsed, trimmed; null if empty); `cover_url` = `image.url`; `simania_rating` = `rating` rounded to 2 decimals (Hardcover and Simania both rate 0 to 5); `simania_rating_count` = `ratings_count`; `translator`, `series`, `category` null; `details_at` now. Refresh these fields from Hardcover when `details_at` is at least 30 days old. The work row is upserted exactly as the resolver upserts an accepted Hardcover book. Since the edition has the work's `work_id`, the shelf trigger's same-work rule already prevents shelving both a Hebrew and an English edition of one work.

### `shelves`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `id` | `uuid` | no | PK; `gen_random_uuid()` |
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade |
| `name` | `text` | no | none |
| `kind` | `shelf_kind` | no | `'custom'` |
| `position` | `integer` | no | none |
| `created_at` | `timestamptz` | no | `now()` |

`(user_id, position)` is unique, deferrable, initially deferred. `(user_id, kind)` is unique where `kind <> 'custom'`. RLS permits operations only where `user_id = auth.uid()`; direct client inserts must use `custom`. Client grants allow select, insert, and update of `name` only (custom shelves only); revoke table-level UPDATE and DELETE. Direct position updates and direct deletion, including custom shelves, are forbidden; use `move_shelf` and `delete_shelf` through the protected write mechanism below. A custom-shelf insert trigger takes the same per-user profile lock as the RPCs, then assigns the current shelf count to `NEW.position`, overriding the supplied position so creation appends without gaps. A `BEFORE UPDATE` trigger rejects changes to `id`, `user_id`, or `kind` with `22023`, for custom and built-in shelves alike. A `BEFORE DELETE` trigger rejects non-custom deletion with `22023` while the owning `auth.users` row exists; deletion cascading from removal of that user is allowed. Together with atomic creation of the four built-ins, these protections and the partial unique index guarantee exactly one shelf of each non-custom kind for each existing user. A built-in cannot become custom or be transferred to another user.

### `shelf_books`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade; PK part 1 |
| `simania_id` | `integer` | no | references `editions`; PK part 2 |
| `shelf_id` | `uuid` | no | references `shelves` on delete cascade |
| `position` | `integer` | no | none |
| `added_at` | `timestamptz` | no | `now()` |
| `finished_at` | `timestamptz` | yes | none |
| `rating` | `smallint` | yes | check 1 through 5; currently unused |

`(shelf_id, position)` is unique, deferrable, initially deferred. A check/trigger guarantees the shelf belongs to `user_id`. RLS permits operations only where `user_id = auth.uid()`. Revoke table-level `INSERT`, `UPDATE`, and `DELETE` from clients; grant only `SELECT` plus `INSERT (user_id, simania_id, shelf_id)`. Consequently a client cannot supply `position`, `added_at`, `finished_at`, or `rating`. Every insert passes through the authoritative `BEFORE INSERT` append/duplicate trigger specified under `add-book`: it assigns `position`, overwrites `added_at` with `now()`, sets `finished_at` to `now()` exactly when the initial target shelf is `read` and otherwise to null, and sets `rating` to null. These assignments also override values supplied by a privileged caller. Updates and deletes use the protected RPC write mechanism below: identity (`user_id`, `simania_id`) and `added_at` are immutable, movement uses `move_book`, removal uses `remove_book`, and the reader's own 1-5 rating uses `set_rating`. The PK ensures one row per edition/user; `add-book` separately enforces one non-null work per user. A duplicate created by later resolution is tolerated, but is still excluded from recommendations by work.

### `recommendations`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade; PK part 1 |
| `work_id` | `uuid` | no | references `works`; PK part 2 |
| `simania_id` | `integer` | yes | references `editions`; null is English-only; check `simania_id is null or simania_id > 0` (never an English edition) |
| `score` | `real` | no | none |
| `because` | `integer[]` | no | seed Simania IDs |
| `shared_tags` | `text[]` | no | `'{}'` |
| `dismissed` | `boolean` | no | `false` |
| `generated_at` | `timestamptz` | no | `now()` |

RLS permits select where `user_id = auth.uid()`. Revoke table-level `UPDATE` from clients and grant only `UPDATE (dismissed)` on their own rows; the service role performs all other writes. Dismissal is one-way: a `BEFORE UPDATE OF dismissed` trigger permits `false -> true`, `false -> false`, and `true -> true`, but rejects `true -> false` with `22023`, for clients and the service role alike. Dismissed works therefore remain stored and excluded permanently.

### `genre_recommendations`

Recommendation shelves by genre, shown below the reader's own shelves.

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade; PK part 1 |
| `work_id` | `uuid` | no | references `works`; PK part 2 (a work is on at most one genre shelf) |
| `genre_key` | `text` | no | genre key (see "Genre keys and names (S17)"); the migration fills existing rows with their `genre` value |
| `genre` | `text` | no | the genre's display name |
| `shelf_position` | `smallint` | no | 0-19, shelf order |
| `position` | `smallint` | no | 0-11, book order within the shelf |
| `simania_id` | `integer` | yes | references `editions`; null is English-only; check `simania_id is null or simania_id > 0` (never an English edition) |
| `score` | `real` | no | none |
| `because` | `integer[]` | no | `'{}'`; seed Simania IDs that contributed, highest contribution first, at most 10 |
| `generated_at` | `timestamptz` | no | `now()` |

RLS: a user may only `SELECT` own rows; clients get no write grants. Writes go only through `replace_genre_recommendations`.

### `dismissed_works`

Books the reader removed from the Recommendations page or from a genre shelf (S15). One row per reader and work, for both places.

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade; PK part 1 |
| `work_id` | `uuid` | no | references `works(id)` on delete cascade; PK part 2 |
| `kind` | `text` | no | check `kind in ('hide', 'not_my_type')` |
| `dismissed_at` | `timestamptz` | no | `now()` |

- `hide` ("הסר"): the work is never recommended again, and nothing else changes (weight 0).
- `not_my_type` ("לא הסגנון שלי"): the work is never recommended again, and it is a **negative seed** with weight 5 (see "Recommendation scoring" and "Books per genre").

RLS: a user may only `SELECT` own rows; clients get no write grants. Writes go only through two RPCs (security definer, `search_path = public`, execute granted only to `authenticated`, using `auth.uid()`; a null `auth.uid()` raises `42501`):
- `dismiss_work(p_work_id uuid, p_kind text) returns void`: `p_kind` not in the two kinds raises `22023`; a missing work raises `23503`. Upserts the row; dismissing an already dismissed work replaces its `kind` and `dismissed_at`. In the same transaction: sets this user's `recommendations.dismissed = true` for that work if a row exists, and deletes this user's `genre_recommendations` rows for that work.
- `restore_work(p_work_id uuid) returns void`: deletes this user's `dismissed_works` row and this user's `recommendations` row for that work (dismissed or not), so the next regeneration may recommend it again. Restoring a work that is not dismissed does nothing.
- `set_genre_preference(p_genre_key text, p_label text, p_state text) returns void` (S17): security definer, caller = `auth.uid()`, execute granted only to `authenticated`. `p_state` not in `auto`, `pinned`, `hidden`, or a blank `p_genre_key` or `p_label`, raises `22023`. `auto` deletes the caller's row for that key. `hidden` upserts the row with `pin_order` null. `pinned` upserts it; a genre that is already pinned keeps its `pin_order`, otherwise `pin_order` = the caller's current highest `pin_order` + 1 (0 when none). Pinning a 20th genre (19 already pinned) raises `22023`. Every write sets `label` and `updated_at`.
- `set_genre_shelf_count(p_count integer) returns void` (S17): security definer, caller = `auth.uid()`, execute granted only to `authenticated`. Outside 1-20 raises `22023`. Sets the caller's `profiles.genre_shelf_count`.

Migration backfill: every `recommendations` row with `dismissed = true` becomes a `dismissed_works` row with `kind = 'hide'` and `dismissed_at = generated_at` (skip conflicts). Clients lose the `UPDATE (dismissed)` grant on `recommendations`; the one-way `dismissed` trigger stays (`restore_work` deletes the row instead of flipping it). Dismissing goes only through `dismiss_work`.

### `genre_preferences`

The reader's choices for genre shelves (S17). A genre with no row is automatic.

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade; PK part 1 |
| `genre_key` | `text` | no | PK part 2; non-empty |
| `label` | `text` | no | display name when the choice was made; non-empty |
| `state` | `text` | no | check `state in ('pinned','hidden')` |
| `pin_order` | `integer` | yes | not null exactly when `state = 'pinned'` |
| `updated_at` | `timestamptz` | no | `now()` |

RLS: a user may only `SELECT` own rows. Clients get no write grants; writes go only through `set_genre_preference`.

### `reader_genres`

The genres the latest `recommendations` run found for this reader (S17), listed by the shelf settings page.

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `user_id` | `uuid` | no | references `auth.users(id)` on delete cascade; PK part 1 |
| `genre_key` | `text` | no | PK part 2 |
| `label` | `text` | no | display name |
| `seed_count` | `integer` | no | check `>= 0` |
| `candidate_count` | `integer` | no | check `>= 0` |
| `position` | `smallint` | no | 0-99 |
| `generated_at` | `timestamptz` | no | `now()` |

RLS: a user may only `SELECT` own rows; clients get no write grants. Writes go only through `replace_reader_genres`.

### `search_cache`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `query_norm` | `text` | no | PK |
| `results` | `jsonb` | no | serialized `SimaniaBook[]` |
| `fetched_at` | `timestamptz` | no | `now()` |

RLS has no client policies; service role only. Entries are fresh for 24 hours.

### `stock_cache`, `stock_lookups` and `stock_requests`

`stock_cache` stores the server-only result of an availability lookup: `key` (text primary key), `status` (`ok` or `unknown`), `places` (JSON array), optional `url` (text, used by e-vrit), and `fetched_at`. A TLV `ok` result is fresh for 6 hours, an e-vrit `ok` result for 24 hours, and every `unknown` result for 10 minutes.

`stock_lookups` is the server-only rate-limit log: identity `id`, required `user_id`, and `at` (default `now()`). `(user_id, at)` is indexed. Both tables have RLS enabled with no client policies or client privileges; only the service role has access.

`stock_requests` is the server-only queue of Haifa/Tirat and Simania-store lookups: identity `id`, `key`, `source` (`haifa-libraries`, `tirat-library`, or `simania-stores`), `simania_id`, `title`, optional `author`, `requested_at` (default `now()`), `claimed_at`, and `done_at`. `(key, requested_at)` is indexed. It has RLS enabled with access for the service role only, is part of the `supabase_realtime` publication, and is claimed through `claim_stock_request()`.

`store_catalogs` stores whole public store catalogs server-side: `source` (text primary key), `items` (JSON array, default `[]`), nullable `fetched_at`, and nullable `claimed_at`. RLS and revoked client privileges make it service-role only. `claim_store_catalog_refresh(source)` serializes refresh claims and admits one only for a missing or at-least-24-hour-old catalog whose previous claim is absent or at least 5 minutes old.

## Fix reports

`fix_status` / `FixStatus` has the exact values `new`, `explained`, `proposed`, `commented`, `approved`, `in_progress`, and `done`. `commented` means the reporter wrote after the latest proposal; the report is back with the team.

### `fix_reports`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `id` | `uuid` | no | PK; `gen_random_uuid()` |
| `user_id` | `uuid` | no | `auth.uid()`; references `auth.users(id)` on delete cascade |
| `kind` | `text` | no | `bug` or `suggestion` |
| `title` | `text` | no | trimmed length 1 through 120 |
| `status` | `fix_status` | no | `new` |
| `created_at` | `timestamptz` | no | `now()` |
| `updated_at` | `timestamptz` | no | `now()`; refreshed by every message |
| `last_operator_at` | `timestamptz` | yes | refreshed by every operator message |
| `user_seen_at` | `timestamptz` | yes | set through `mark_fix_report_seen` |

The index is `(user_id, updated_at desc)`. Authenticated readers may select their own reports and insert only their own initial `new` report with both operator/seen timestamps null. They cannot update or delete reports directly. The service role is the operator.

### `fix_messages`

| Column | SQL type | Null? | Default / constraint |
|---|---|---:|---|
| `id` | `uuid` | no | PK; `gen_random_uuid()` |
| `report_id` | `uuid` | no | references `fix_reports(id)` on delete cascade |
| `author` | `text` | no | `user` or `operator` |
| `kind` | `text` | no | `message`, `proposal`, `approval`, or `status`; default `message` |
| `body` | `text` | no | `''`; at most 4000 characters |
| `image_path` | `text` | yes | legacy single image: path inside the `fix-images` bucket; for multi-image messages it equals the first of `image_paths` |
| `image_paths` | `text[]` | yes | 1 to 5 paths inside the `fix-images` bucket, no null elements, each in the author's owner folder (S96) |
| `created_at` | `timestamptz` | no | `now()` |

Every message has a non-empty body, an `image_path` or `image_paths`. Readers show `image_paths` when it is set, otherwise `[image_path]` when that is set, so single-image rows keep working. The index is `(report_id, created_at)`. Authenticated readers may select messages belonging to their own reports and directly insert only `author = user`, `kind = message`; `image_path` and every element of `image_paths` must begin with their user ID and `/`. They cannot update or delete messages. Operator messages use the service role.

Both tables are published to `supabase_realtime` (migration `20261227000100`). RLS still applies to subscribers, so a reader receives only their own rows; the service role sees all.

Migration `20261227000500` also publishes `shelves`, `shelf_books`, `profiles` and `recommendations`, so six tables are published in total: `fix_reports`, `fix_messages`, `shelves`, `shelf_books`, `profiles`, `recommendations`. Clients subscribe with `filter: user_id=eq.<uid>` where the table has a `user_id` column, and `id=eq.<uid>` for `profiles`. RLS, policies, grants, columns and replica identity are unchanged.

### Fix report RPCs, storage, and route

| RPC | Typed arguments | Behavior |
|---|---|---|
| `create_fix_report` | `p_kind text`, `p_title text`, `p_body text`, `p_image_path text = null`, `p_image_paths text[] = null` | Atomically creates the caller's report and first user message, returning the report UUID. Every path in both arguments must start with the caller's user ID and `/` (`22023 invalid fix image path`); more than 5 in `p_image_paths` is `22023 too many fix images`. Both columns are stored; `image_path` falls back to the first of `p_image_paths`. |
| `approve_fix_proposal` | `p_report_id uuid` | Owner-only and valid only at `proposed` (refused at `commented`); changes status to `approved` and appends an approval message whose body is exactly `אישרתי את ההצעה`. |
| `mark_fix_report_seen` | `p_report_id uuid` | Owner-only; sets `user_seen_at` to now. |

All three RPCs are security-definer with an empty search path, atomic, and executable only by `authenticated`. The private Storage bucket is `fix-images`, limited to PNG, JPEG, and WebP files up to 5 MiB. Object paths are `<user_id>/<report_id>/<uuid>.<ext>`; authenticated readers may insert and select only objects whose first folder is their own user ID. The service role may upload operator images into that same folder.

The status flow is `new` → `explained` or `proposed` → `approved` → `in_progress` → `done`. An explained report may also continue through a later proposal. The insert trigger on `fix_messages` sets a `proposed` report to `commented` when a `user` message of kind `message` arrives; other statuses are unchanged, and a later operator proposal sets `proposed` again. Status belongs to the report chat, not an individual message. The web route is `#fix` (`ROUTES.FIX`), and `FIX_BUCKET` is `fix-images`.

## Trigger

`handle_new_user() returns trigger` runs after insert on `auth.users`. It creates a profile, taking a non-empty `raw_user_meta_data->>'display_name'` or else the email local part, with locale `he`. It creates exactly these zero-based shelves:

| Position | Name | Kind |
|---:|---|---|
| 0 | קורא עכשיו | `reading` |
| 1 | קראתי | `read` |
| 2 | רוצה לקרוא | `want` |
| 3 | הפסקתי | `stopped` |

It returns `new`. It is security-definer with a fixed safe search path; failure aborts user creation atomically.

## RPCs

The four library RPCs below are `security invoker`, use `auth.uid()`, are atomic, and return SQL `void` (JSON `null`). Positions are zero-based; out-of-range positions are rejected, not clamped. Ownership failures do not disclose another user's rows. Before reading positions or changing library rows, each RPC locks the caller's `profiles` row with `SELECT ... FOR UPDATE`. The insert trigger described under `add-book` takes this same per-user lock before duplicate checks and position allocation. Locks last until transaction end; use READ COMMITTED and read positions in a separate statement after obtaining the lock so a waiter sees the preceding commit.

**Protected writes with invoker RPCs.** RLS ownership policies do not themselves authorize direct writes: the table/column grants above also apply. Keep the four public RPCs security-invoker wrappers; each delegates to a corresponding security-definer helper in a private schema that is not exposed by PostgREST. Each helper has the same arguments and result as its wrapper and implements the entire corresponding operation below, including authentication, ownership checks, profile locking, bounds, renumbering, and timestamp rules. Use a fixed safe search path and schema-qualified relations. Revoke helper execution from PUBLIC and anon; grant authenticated only the schema USAGE and helper EXECUTE needed by the invoker wrappers. Even a direct SQL invocation of a helper must enforce every rule; accept no caller-supplied user ID, arbitrary SQL, or bypass flag. The helper's owner has the required table privileges; if it bypasses RLS, explicit `auth.uid()` predicates on every affected user row remain mandatory. Do not grant clients table UPDATE/DELETE merely to make invoker RPCs work, and do not rely on a client-settable session variable to authorize writes. This preserves caller ownership while preventing direct REST/SQL mutations from bypassing the RPC algorithms. Only account-deletion cascades may remove library rows without these algorithms.

**Position bounds.** Compute counts after acquiring the profile lock and validating ownership, before mutation. Reject null or out-of-range positions with `22023`; parameters are SQL integers. For a cross-shelf `move_book`, let `N` be the target's current book count: valid positions are `0..N` inclusive, and `N` appends (an empty target accepts only `0`). For a same-shelf move, let `M` be its count including the moved book: remove that book conceptually first, then insert at a final index in `0..M-1` inclusive; `M-1` appends after the remaining books, and `M` is invalid. For `move_shelf`, let `S` be the caller's shelf count including the moved shelf: valid final indices are `0..S-1` inclusive, after conceptual removal; `S` is invalid. A move to the existing index preserves order. Preserve the relative order of all other rows and finish with contiguous positions starting at zero. For example, a target with three books accepts cross-shelf index `3`, but a same-shelf move among three books accepts at most `2`; four shelves accept at most `3`.

| RPC | Typed arguments | Behavior |
|---|---|---|
| `move_book` | `p_simania_id integer`, `p_to_shelf uuid`, `p_to_position integer` | Requires caller-owned book and target shelf. Closes the source gap, opens the target slot, and leaves both shelves contiguous. Same-shelf moves are stable. Sets `finished_at = now()` only the first time the book reaches `read`; never clears/overwrites it. |
| `move_shelf` | `p_shelf_id uuid`, `p_to_position integer` | Moves a caller-owned shelf and makes that user's positions contiguous. |
| `delete_shelf` | `p_shelf_id uuid` | Custom only. Appends its books in existing order after the caller's last `want` book, deletes it, and closes the shelf gap. |
| `remove_book` | `p_simania_id integer` | Deletes the caller's row and closes its old shelf gap; catalog rows remain. |
| `set_rating` | `p_simania_id integer, p_rating smallint` | Sets the caller's 1-5 rating for a shelved book on any shelf; null clears it. Recommendations weight seeds by it: 3-5 on any shelf, 2.5 when unrated on `read` (internal only), otherwise not a seed. |

The TS interfaces `MoveBookArgs`, `MoveShelfArgs`, `DeleteShelfArgs`, and `RemoveBookArgs` use those exact parameter keys. Their corresponding result types are `MoveBookResult`, `MoveShelfResult`, `DeleteShelfResult`, and `RemoveBookResult`, each exactly `null`. Errors: unauthenticated `42501`; an absent row and a row not owned by the caller both produce `P0002` with the same message; invalid position or non-custom deletion `22023`; constraint conflict `23505`/`23514`. An RPC must apply the ownership predicate in its lookup and must not perform a separate existence check that could distinguish those two `P0002` cases.

```json
{"rpc":"move_book","args":{"p_simania_id":1234,"p_to_shelf":"7d94c068-7489-4aea-9e13-78c1113df4f7","p_to_position":0},"result":null}
```

### Service-only genre recommendation replacement

`replace_genre_recommendations(p_user_id uuid, p_rows jsonb) returns void`: transactional, security-invoker, execute granted only to service_role (revoked from PUBLIC, anon, authenticated). `p_rows` is an array of at most 240 `GenreRecommendationReplacement` objects (`work_id`, `genre_key` non-empty string, `genre` non-empty, `shelf_position` 0-19, `position` 0-11, nullable positive `simania_id`, finite `score`, optional `because`, an array of at most 10 distinct non-zero integers, stored as `{}` when absent); work IDs distinct; a non-null edition must belong to its work; at most 12 rows per `genre_key`. An unknown or missing key in the object still raises `22023`, as for the other fields. Invalid payloads raise `22023`, missing references `23503`. Lock the user's `profiles` row first (same lock order as the other RPCs), delete all of this user's rows, insert the payload except works now on this user's shelves, with one `clock_timestamp()` as `generated_at`. Empty input clears the user's rows.

### Service-only reader genre replacement

`replace_reader_genres(p_user_id uuid, p_rows jsonb) returns void` (S17): transactional, security-invoker, execute granted only to service_role. `p_rows` is an array of at most 100 objects with exactly `genre_key` (non-empty string), `label` (non-empty string), `seed_count` and `candidate_count` (integers `>= 0`), `position` (integer 0-99, unique). A bad payload raises `22023` and changes nothing; an unknown profile raises `23503`. Deletes all of that user's `reader_genres` rows and inserts the new ones with one shared `generated_at`.

### Service-only recommendation replacement

`replace_recommendations(p_user_id uuid, p_rows jsonb) returns setof public.recommendations` is a single transactional, security-invoker RPC called only by the recommendations Edge Function using its service client after JWT verification. Revoke execution from PUBLIC, anon and authenticated; grant only to service_role. `p_user_id` must be the verified caller's ID, never a request-body value. `p_rows` is an array of at most 20 `RecommendationReplacement` objects, each containing exactly `work_id`, nullable `simania_id`, finite `score`, `because` (integer array), and `shared_tags` (string array). Work IDs must be distinct; a non-null edition must belong to that work. Invalid payloads raise `22023`, missing user/catalog references `23503`; failure rolls back the entire operation.

First lock `public.profiles` for `p_user_id` with `SELECT ... FOR UPDATE`; a missing profile raises `23503`. This is the same per-user lock and the same lock order used by `add-book`: profile first, recommendations second. After obtaining it, acquire `LOCK TABLE public.recommendations IN SHARE ROW EXCLUSIVE MODE` before reading or writing recommendations. The profile lock serializes the final shelf recheck with additions; the table lock serializes replacement transactions and direct dismissals. Committed shelves and dismissals at lock acquisition are therefore observed.

Within this transaction, capture one `clock_timestamp()` value, re-read the user's shelved work IDs only after both locks are held, retain all dismissed rows, delete this user's non-dismissed rows, and insert the payload excluding any retained dismissed work and any work now on this user's shelves. Set `dismissed = false` and the captured `generated_at` on every inserted row. Return only inserted rows ordered by score descending, then joined `works.hardcover_id` ascending. Empty input clears non-dismissed rows and returns `[]`. Concurrent generations replace whole sets in lock order, never partial or mixed sets. The `add-book` insertion path deletes a matching non-dismissed recommendation while it holds the same profile lock, so either transaction order preserves the shelf-exclusion invariant: replacement after addition sees the shelf, and addition after replacement removes the row. The function maps returned rows to cards; it must not separately delete/upsert via REST or return the unfiltered payload. Locks are held only during this short database operation, never during provider requests.

Types: `ReplaceRecommendationsArgs` and `ReplaceRecommendationsResult` (`RecommendationRow[]`). Example: `{"rpc":"replace_recommendations","args":{"p_user_id":"7d94c068-7489-4aea-9e13-78c1113df4f7","p_rows":[]},"result":[]}`. This service-only RPC is intentionally absent from the browser's `RPCS` constants.

## Edge Functions

All accept `POST` JSON plus bearer JWT and return JSON with CORS headers; `OPTIONS` is preflight. Success is `200`. Errors are `{"error":"message"}`: malformed/invalid body `400`, missing/invalid JWT `401`, unsupported method `405`, unexpected/configuration failure `500`, and upstream failure `502`. Shared provider timeout is 12 seconds; Hardcover GraphQL uses 18 seconds. Secrets are never returned.

### Large ID lists (S20)

Every Edge Function query that filters a column by a list of values (PostgREST `in`) sends at most 100 values per request, through the shared helper `selectInChunks` in `supabase/functions/_shared/chunked.ts`. The helper splits the list, runs the chunks at most 4 at a time, and concatenates their rows. Any chunk error fails the whole lookup, exactly like a single failed query today. Callers that relied on one query keep their behavior: the same rows, in any order, with no duplicates for distinct input values.

Measured 2026-11-19: one reader's `recommendations` call (about 250 rated books, so thousands of similar-book Hardcover IDs) answered `500` in 1.6 s with "error sending request ... /rest/v1/works?select=*&hardcover_id=in.(...)": the URL was too long. Her recommendations and genre shelves had not been regenerated since 2026-11-10.

### Simania runs in the browser

Simania's Cloudflare answers `403` to Edge Function (data-center) IPs and allows CORS from any origin, so **no Edge Function calls Simania**; `public/js/simania.js` calls the MCP endpoint from the reader's browser. Search is browser-only: trim the query; under 2 characters returns `[]` without a call; otherwise call `books_search` once with `limit: 8, offset: 0` and keep the real `SimaniaBook` fields. A Simania failure is shown as an error in the search panel. `search_cache` is no longer written (the `search-books` function was removed).

Functions that need edition data take an optional `simania` field `{"details": <raw books_get_details object>, "rating": <raw books_get_rating object or null>}` that the browser fetched just before the call. The server trusts it (about 10 invited users) and maps it with the same field rules as before. Wherever this contract says "call Simania `books_get_details` and `books_get_rating`", read: use the supplied `simania` field; when it is absent, try Simania directly (works only off-cloud), and when that fails keep an existing cached row unchanged instead of failing.

### `search-english`

Request `SearchEnglishRequest`: `{"query":"spin robert charles wilson"}`. Response `SearchEnglishResponse`: `{"books":[{"hardcover_id":383752,"title":"Spin","author":"Robert Charles Wilson","year":2005,"cover_url":"https://..."}]}`. Trim the query; under 2 characters returns `{"books":[]}` without a call. Otherwise one Hardcover Book search (`per_page=8`) and one batch read of the returned IDs, returned in search order; `author` is the cached contributor names joined with `, ` or null. Hardcover failure is `502`. Requires a signed-in user.

### `add-book`

An English edition: request `{"hardcover_id":383752,"shelf_id":"..."}` (no `simania`). Exactly one of `simania_id` or `hardcover_id` (positive integers) is required (`400`). Create or refresh the English edition `-hardcover_id` as described under `editions` (unknown Hardcover ID is `404`, Hardcover failure `502`), then insert into `shelf_books` exactly as for a Simania edition, with the same `409` duplicate rules; the response is the same `AddBookResponse` with `resolve_status` `hardcover`.

A Simania edition: request `AddBookRequest`: `{"simania_id":1234,"shelf_id":"7d94c068-7489-4aea-9e13-78c1113df4f7","simania":{"details":{"title":"ספר"},"rating":null}}` (the browser always sends `simania`). Response is `AddBookResponse`:

```json
{"book":{"simania_id":1234,"work_id":null,"resolve_status":"not_found","title":"ספר","author":null,"translator":null,"publisher":null,"series":null,"category":null,"year":null,"pages":null,"description":null,"cover_url":null,"simania_rating":null,"simania_rating_count":null,"shelf_id":"7d94c068-7489-4aea-9e13-78c1113df4f7","shelf_name":"רוצה לקרוא","shelf_kind":"want","position":3,"added_at":"2026-10-25T10:00:00Z","finished_at":null,"rating":null},"resolve_status":"not_found"}
```

Require caller-owned shelf. If edition is absent or `details_at` is at least 30 days old, call Simania `books_get_details` and `books_get_rating`, upsert every edition display/rating field, and set `details_at` now.

Resolve when `pending`, or `not_found` at least 14 days old, using the following bounded deterministic procedure. All similarities below are the normalized word-set Dice value: normalize with NFKD, strip U+0300--U+036F combining marks, lowercase, remove one leading English `the`, `a`, or `an`, replace non-letter/digit runs with one space, trim, then compute `2 * |intersection| / (|left set| + |right set|)`; an empty set scores zero. Equal-score ties retain provider order unless a numeric-ID tie-break is stated.

0. **Match title.** Every step below uses the edition's *match title*: the Simania title with trailing edition labels removed, repeatedly: a final parenthesized part `( ... )` and a final bracketed part `[ ... ]` (live cases: `חפצים חדים (2015)`, `ההיסטוריה הסודית [מהדורת מודן - 2015]`, `הנסיכה הקסומה [מהדורת 2018]`, `מחר ועוד מחר ועוד מחר [עטיפה חדשה]`, `עין החתול [מהדורת 2011]`), then trimmed. If that leaves nothing, use the trimmed Simania title. The stored display title never changes.

   **Edition labels (S26).** `matchTitle` also removes a trailing ` - ` or ` – ` segment (a hyphen or en dash with a space on each side) when that segment contains `מהדורה`, `מהדורת`, `עטיפת`, `כריכה`, `הדפסה` or `כרכים`. This repeats together with the `[...]` and `(...)` rules above, until nothing changes. It never returns an empty string. Examples: `התלקחות - משחקי הרעב 2 - כריכה קשה` becomes `התלקחות - משחקי הרעב 2`; `אידיוט - כרכים א'-ב' [מהדורת 1993]` becomes `אידיוט`; `יומני רובורצח - כרך 1` is unchanged. Live cases: `בורות - מהדורת 2003` (Holes) now resolves through `בורות`.

   **Collapsed spaces (S33).** `matchTitle` also turns every run of whitespace inside the title into one space, before any bridge or search uses it. Live case: Simania 229293 `עולם חדש  מופלא` (two spaces) found nothing on Wikidata and fell to the fuzzy step, which proposed a Hebrew-titled duplicate with 0 readers; `עולם חדש מופלא` finds `Brave New World`.

   **Prefix-only matches are weak (S33).** A match is *prefix-only* when the bridge title's similarity to the book's full title is below 0.9, but its similarity to the part before the first colon is at least 0.9. When the Wikidata step's match is prefix-only, the NLI step also runs. If the NLI step finds a match that is not prefix-only, that match wins, with status `nli`. Otherwise the Wikidata match stays. A non-prefix-only Wikidata match is unchanged: the NLI step does not run. Live case: Simania 957695 `המצפן הזהוב` gives `Northern Lights` from Wikidata, and the author retry matches `Northern Lights: Bolvangar` (2 readers) only before the colon; NLI gives `Golden Compass`, which finds 355708 `The Golden Compass` (4049 readers).

   **Box sets (S31).** An edition is a box set when its match title contains one of the words `מארז`, `טרילוגיית`, `טרילוגיה`, `ערכת` or `סט`, as a whole word (bounded by start, end, space, `-`, `–`, `(`, `)`, `[` or `]`).
   - For a box set, the bridges run on the **box core**: the match title with those words and the words `מלא`, `דיגיטלי` and `דיגיטלית` removed. Then split it on ` - ` and ` – `, keep the longest part, and trim it.
   - The Hardcover match for a box set tries, in order, `"<bridge title> Trilogy"`, `"<bridge title> Collection"` and `"<bridge title> Box Set"`. It accepts the first book whose title contains `Trilogy`, `Collection`, `Box Set`, `Boxed Set` or `Omnibus` (case-insensitive) and that has author evidence. Title Dice is computed with those words removed from both sides.
   - A box set is never linked to a book without such a word. With no accepted book, it is `not_found`.
   - The direct fuzzy fallback does not run for box sets.
   - Measured on prod 2026-11-21: 980165 `טרילוגיית משחקי הרעב` (a shelved box set) was linked to 88639 `The Hunger Games` (book 1); it now gives 593165 `The Hunger Games Trilogy`. 1020813 `מארז דיגיטלי – מורשת הותורן` was linked to 428546 `The Inheritance Games` (book 1); it now gives 677935 `The Inheritance Games Collection`. Hardcover's `compilation` flag is unreliable (88639 has `compilation: true`), so it is not used.

1. **Wikidata bridge.** Make one Hebrew `wbsearchentities` item search with `limit=8`, but inspect at most the first 6 results in provider order. Fetch each entity until one qualifies. Reject an entity whose P31 is film (`Q11424`), audio book (`Q24856`), television series (`Q5398426`), book series (`Q277759`), television program (`Q7058673`), or video game (`Q7889`). Accept its type as a written work only when P31 includes book (`Q571`), novel (`Q8261`), literary work (`Q7725634`), written work (`Q47461344`), science-fiction book (`Q49084`), or short story (`Q25379`), or it has a P50 author claim. Use its English label, falling back to the search-result label; skip a blank title or a title whose normalized form equals the Hebrew input. Fetch only the first P50 author's English label. This bridge is at most 8 Wikidata requests: one search, six entity reads, and one author read.

   **Series entities (S32).** Also reject an entity whose P31 includes literary or novel series (`Q1667921`), literary trilogy (`Q13593966`), book series (`Q277759`) or series of creative works (`Q7725310`), even when it has a P50 author. Measured on prod 2026-11-21 (`recheck:links` dry run): `משחקי הכס` bridged to Q45875 `A Song of Ice and Fire` and `המצפן הזהוב` to Q129240 `His Dark Materials` (also `Q13593966`); both have `Q1667921` and a P50 author, so they passed and led to `The World of Ice and Fire` and the `His Dark Materials` box. The current links (`A Game of Thrones`, `Northern Lights`) are right.
2. **NLI fallback bridge.** If Wikidata yields no accepted Hardcover work, search NLI SRU with `maximumRecords=25`. When the Simania author is non-empty, first search `alma.title all "<title>" AND alma.creator all "<surname>"`, where `<surname>` is the last whitespace-separated word of the first author (the text before the first comma) with `"` and `\` removed; a plain title search can return hundreds of unrelated archive records, so the right book is not in the first 25 (live case: "הדירה בפריז" returns 316 records by title, 1 with the author). If that search yields no accepted record, or the author is empty, make the plain `alma.title all "<title>"` search. Apply the record rules below to each search's results. For each MARC record, form its Hebrew title from 245 subfields a/b/n/p, creators from 100 and 700 subfields a/d, and original-title candidates in source order from 240 a/n/p, 130 a/n/p, then 765 t. Clean an original candidate by removing a trailing `/ Hebrew`, `/ עברית`, punctuation, and whitespace; take the first non-empty candidate whose normalized value differs from that record's title. Keep only records with Hebrew-title Dice at least `0.78`. Rank by `Hebrew-title Dice * 3 + maximum creator Dice * 2` (the creator term is zero without an author hint), descending, and use the top record's original title and first creator.

   **NLI title page verso (S27).** When parsing an NLI record, add original-title candidates after the 240, 130 and 765 candidates only when the record's 041 field has a subfield `h` whose value is not `heb`. Each additional candidate is a 246 field whose subfield `i` starts with `Title page verso` and whose subfield `a` has a Latin letter and no Hebrew letter. Its title is subfield `a` with trailing spaces, `:`, `/`, `;`, `,` and `.` removed. Subfield `b` of that same 246 supplies `verso author` when it has a Latin letter and no Hebrew letter: use the text before the first `;`, with the same trailing characters removed. The other record rules are unchanged: the candidate must differ from the record's title, and the same Dice thresholds and ranking apply. These rules apply wherever the add-book NLI record rules are used, including the recommendation `nliHebrew` step. Author hints for the NLI Hardcover match are tried in this order: the catalog hint, the chosen record's `verso author`, the Wikidata author bridge, then the NLI creator. Examples: Simania 1530 has `041 $h eng` and `Secrets : Jacqueline Wilson`, producing the bridge `Secrets` with `verso author` `Jacqueline Wilson`; Simania 1529 has `Sleepovers : Jacqueline Wilson ; illustrations, Nick Sharratt.`, producing `Sleepovers` with `Jacqueline Wilson`; Simania 1729 has no 041 `h`, so it produces no candidate; a record with `041 $h heb` also produces no candidate.

   **NLI main title (S28).** In the add-book NLI record rules, a record's Hebrew-title Dice is the maximum of the Dice against the full 245 title (subfields a/b/n/p, as above), 245 subfield `a` alone, and each 246 subfield `a` that has a Hebrew letter. For the latter two forms, remove trailing spaces, `:`, `/`, `;`, `,` and `.` before scoring. The `0.78` threshold, ranking and all other rules are unchanged; the ranking uses this maximum as its title term. This does not change `nliHebrew`, which scores original titles rather than Hebrew titles. Examples: Simania 996119 `טואיצ'י שלי` produces `Jungle - to the edge`; Simania 958612 `מדהימות` produces `Flawless`; Simania 975634 `הולכת רחוק` produces `Wild`.

   **Series prefix (S30).** When the NLI bridge finds no original title for the match title, and the edition's trimmed `series` is non-empty, and the match title starts with that series followed by ` - ` or ` – `, run the NLI bridge once more with the rest of the title, trimmed. Skip this when the rest is empty or matches `/^(כרך|ספר|חלק)\s*\S+$/`. Example: `הגן הכימי - הקמילה` with series `הגן הכימי ` retries with `הקמילה`. `יומני רובורצח - כרך 1` never retries.

3. **Hardcover match.** Author hint for the NLI bridge: NLI creators are Hebrew, which never matches Hardcover contributor names. Before the NLI Hardcover match, use the first available hint in this order: the catalog hint; the chosen record's `verso author`; the Wikidata author bridge; the NLI creator. The catalog hint is the first `original_authors` entry of a work linked to any other edition whose `author` equals this edition's Simania author exactly (non-empty, `work_id` not null; take the most recently resolved one). The Wikidata author bridge is a Hebrew `wbsearchentities` search (`language=he`, `limit=5`) for the Simania author, using the English label of the first human (P31 `Q5`) result whose Hebrew label has Dice at least `0.8` with the author. (Live case: "Paris apartment" has four Hardcover books titled The Paris Apartment; the hint "Lucy Foley", learned from "רשימת המוזמנים" by the same Simania author, picks Lucy Foley's.) For each bridge result, make one Hardcover Book search with `per_page=8`, discard non-numeric IDs, fetch all returned books in one batch, and rank them by `title Dice * 3 + author boost + popularity`, descending, then Hardcover ID ascending. The author boost is exactly `2` when the hint is non-empty and any cached contributor name has Dice greater than `0.45`, otherwise `0`. Popularity is `log10(1 + max(users_read_count, 0)) / 20`. Accept only the first ranked book, and only when its title Dice is at least `0.50`. **Ambiguity:** when the top book got no author boost and another returned book with a different first contributor has the same title Dice, the match is ambiguous: accept nothing (never pick by popularity; live case: NLI gives "Aurora" for "כיבוי אורות" by דיוויד קופ, and Hardcover's top "Aurora" is Kim Stanley Robinson's, while David Koepp's is 559469).

   **Hardcover author retry (S30).** Only in the Wikidata and NLI bridge matches, never in the direct fuzzy fallback: when the match returns no book and the author hint has a Latin letter, make one more match. Its search query is `"<English title> <author hint>"`, and acceptance requires author evidence: a contributor whose Dice with the hint is greater than `0.45`. In this retry only, a book's title Dice is the maximum of the Dice against its full Hardcover title and against the trimmed part before the first `:`. Ranking, the `0.5` title threshold and the tie rule are otherwise unchanged. Examples: Wild gives Hardcover 52808; Night School gives 61420.

   **No box set for a single book (S32).** Unless the match is a box-set match (`boxTitle`), drop books whose title contains `Trilogy`, `Collection`, `Box Set`, `Boxed Set` or `Omnibus` (case-insensitive, whole words), unless the query title itself contains that word. Live case: for `המעון של מיס פרגרין לילדים משונים` the match proposed 609447 `Miss Peregrine's Peculiar Children Boxed Set: 3 Novels`.

   **Companion books (S32).** Drop books whose title contains any of these, unless the query title itself contains it (case-insensitive, whole words): `The Art of`, `The World of`, `Companion`, `Summary`, `Study Guide`, `Reader's Guide`, `Analysis`, `Coloring Book`, `Workbook`, `Untold History`. Live case: 609448 `The Art of Miss Peregrine's Home for Peculiar Children`.

   Both S32 drops apply before ranking, in every pass, and in `verify:fallback`.

   **Hardcover alternative titles (S30).** In the retry search only (extended to every match by **Alternative titles in every match (S31).**), request `results` together with `ids`. A book's title Dice is the maximum over: its full title; the part of the title before the first `:`; each entry in its search document's `alternative_titles`. The author evidence rule and everything else are unchanged. Example: Simania 985271 `הסיפור של מי שברחו ושל מי שנשארו` is bridged by NLI to the Italian `Storia di chi fugge e di chi resta`, and the Wikidata author is `Elena Ferrante`; the search `Storia di chi fugge e di chi resta Elena Ferrante` returns one book, 101133 `Those Who Leave and Those Who Stay`, whose `alternative_titles` contain the Italian title (the English title alone scores below `0.5`). The result is 101133.

   **Alternative titles in every match (S31).** Every Hardcover search requests `ids` and `results` in the same single request. A book's title Dice is the maximum of the Dice against its title, its title before the first `:`, and each of its search document's `alternative_titles`. This extends "**Hardcover alternative titles (S30).**" to all matches, including `verify:fallback`. Ranking, thresholds and the tie rule are unchanged. Measured on prod 2026-11-21: 16301 `האדם המורד` was linked to Hardcover 1851773 `La révolte: La peste, Les Justes, L'homme révolté` (1 reader). The search `L'Homme révolté` returns 488917 `The Rebel` by Albert Camus (407 readers) first; its `alternative_titles` contain `L'Homme révolté`, but its title does not. Example: `L'Homme révolté` by Albert Camus gives 488917.

   **Hebrew author sound (S30).** Only in the NLI bridge match, when no Latin hint was found (no catalog hint, `verso author` or Wikidata author), the hint remains the NLI creator, as before. In addition, a book gets the author boost when `nameSoundScore(<Simania author>, <its contributor names>)` is at least `0.6`. The first match and the S30 retry both use this rule. The retry runs only when the hint has a Latin letter, so it does not run in this case. Examples: Survive gives Alex Morel's 105197; Regeneration gives Pat Barker's 435858.

   **Search-only ranking (S34).** Hardcover matching builds each candidate from the search `results` documents. The title is `title`, contributors come from `contributions[].author.name` in order, and readers come from `users_read_count`. `image` and `slug` are copied over. It does not call `books(where …)` while matching, so a Hardcover match costs one request instead of two. If the response has no documents for its IDs, matching falls back to the details request for those IDs, as before. Ranking, thresholds, author evidence and the tie rule are unchanged. Measured on prod 2026-11-21: `resolveMatch` ran on 150 used links with the details call and with books built only from the search documents; all 149 that completed gave the same book and status (1 failed on a provider in the details run).

   **Details only for a new work (S34).** When the resolver writes a work for a match built from search documents, it first fetches that one book's details with one `books(where id in [id])` request and writes those fields (similar IDs, tags, cover). If that request fails, it counts as a provider failure: the edition stays `pending` and no work is written. `verify:fallback` and the `recheck:links` dry run never fetch details.

   **Recheck fetches details before a relink (S35).** Before `recheck:links --apply` writes a relink whose book was built from search documents, it fetches that book's details with one `books(where id in [id])` request, and writes those. If that request fails or returns nothing, the relink is skipped and counted in `skipped`. The edition keeps its current link.
4. **Direct fuzzy fallback.** If neither bridge produces an accepted work, perform exactly one more Hardcover match using the match title and Simania author as the title and author hint. This path accepts a book only with author evidence: one of its contributor names has Dice greater than `0.45` with the Simania author (live case: "נערה בנוף" by ג'ונתן לת'ם was linked to Hardcover's Hebrew-titled "נערה, מופרעת" by Susanna Kaysen with no author evidence). An acceptance by this direct path is the only path that produces `resolve_status = 'fuzzy'`.

An accepted Wikidata or NLI bridge stores that respective lowercase status; the direct path stores `fuzzy`. Upsert the accepted Hardcover record as the work and set `resolved_at` now. With no accepted result store null `work_id`, `not_found`, and current `resolved_at`. A complete attempt makes at most 22 provider requests: 8 Wikidata, 4 NLI, and at most five two-request Hardcover matches (a bridge match plus retry for Wikidata and NLI, and the fuzzy match), plus at most two catalog reads for the author hint. No LLM call is made. A bridge or resolution-provider failure (network error, timeout, or a non-2xx answer after one retry on 429/5xx) is treated as that path missing and never prevents shelving. If no path is accepted and any provider request failed, keep `pending` with null `resolved_at` instead of storing `not_found`, so a later request retries; `not_found` means every provider answered. Provider requests send a descriptive `User-Agent`.

Before insert, return `409` if the exact edition is already shelved, or if another shelved edition has the same non-null `work_id`. Its body carries `error: "Book is already on a shelf."` and `existing: { simania_id, shelf_id }`; `existing` is the user's exact stored edition and shelf, including a different edition of the same work, or `null` if that user-scoped lookup fails. The authoritative duplicate check and append execute together in a `shelf_books` `BEFORE INSERT` trigger whose function is `SECURITY DEFINER` with a fixed safe `search_path`; execution is available only through the trigger, not granted as a client-callable function. First lock the user's `profiles` row with `SELECT ... FOR UPDATE`, using the same lock as the library RPCs and recommendation replacement. Then validate the owned target shelf against `auth.uid()`, lock the referenced `editions` row while reading its `work_id`, and check for the same edition or another edition of that non-null work on any of this user's shelves. Raise `23505` with constraint diagnostic `shelf_books_pkey` for the same edition, or `shelf_books_user_work_key` for the same work. Under the per-user lock, compute `max(position)+1` in the target shelf (0 if empty) and assign it to `NEW.position`, overriding any caller-supplied position. Thus two different books added concurrently both succeed in successive positions; two editions of one work serialize and one conflicts. On every insert, overwrite `added_at` with now, overwrite `finished_at` with now when the target shelf is `read` and with null otherwise, and overwrite `rating` with null; no supplied value survives. After validation, delete the caller's non-dismissed recommendation whose `work_id` equals the inserted edition's non-null `work_id`; this occurs in the same transaction and after the profile lock, so rollback restores the recommendation if insertion fails. Never delete dismissed rows. The trigger runs only on insertion; duplicates caused by later edition resolution remain tolerated. Map only those two named duplicate violations (or the equivalent precheck) to `409`; other `23505` errors are unexpected `500`, not duplicate-book conflicts. Unknown Simania ID or missing/non-owned shelf is `404`; required Simania detail failure is `502`.

The browser never renders that `409` as an error toast. When `existing` identifies another shelf it opens a dialog with exactly two actions: reveal that copy on its shelf (navigate, scroll it into view and briefly highlight it), or move that exact copy to the attempted shelf with optimistic rollback. If it already identifies the attempted shelf, the browser quietly reveals it without opening the dialog. When `existing` is `null`, the browser reloads once and attempts a local edition/work lookup; if it still cannot locate the copy it shows only the quiet duplicate line.

### `where-to-get`

Request `WhereToGetRequest`: `{"simania_id":1234,"source":"tlv-libraries"}`. `source` may be `tlv-libraries`, `goldmund`, `evrit`, `haifa-libraries`, `tirat-library`, `simania-stores`, or `booksefer`; omitting it means `tlv-libraries`, and any other value returns 400. The server reads the edition title and author; free-text search input is never accepted. Response `WhereToGetResponse` has `source`, `status` (`ok`, `unknown`, or, for the queued sources below, `pending`), `places`, and an optional `url` used only by e-vrit:

```json
{"source":"tlv-libraries","status":"ok","places":[{"id":"tlv-ZZ","code":"ZZ","name":"ספרייה לדוגמה","type":"library","address":"רחוב לדוגמה 1, תל אביב","phone":null,"website":"https://example.test/library","lat":32.1,"lng":34.8}]}
```

The function checks the Tel Aviv–Yafo municipal library catalog on demand. A confirmed response, including an empty `places` array, is `ok`; every timeout, non-2xx response, malformed response, or other upstream error is `unknown` with no places, never a 5xx. The guest token is reused in module memory for 30 minutes. Token and search requests share one 3-second budget and send the documented BookNook user agent.

Results are cached by edition: `ok` for 6 hours and `unknown` for 10 minutes. Fresh cache hits do not consume rate limit. Before an upstream lookup, a user may have at most 20 lookup rows in 10 minutes and the service at most 30 in one minute; a rejected lookup returns `unknown`, makes no upstream request, and is not cached.

For `evrit`, the function sends `POST https://www.e-vrit.co.il/api/search` on demand with the cleaned edition title, the same documented BookNook user agent, and one 3-second request-and-body budget. It accepts only a matching product URL on the e-vrit HTTPS host. The response is `{"source":"evrit","status":"ok","places":[],"url":"https://www.e-vrit.co.il/product/1000/"}`; a confirmed response without a matching product has `url: null`. A non-2xx response, malformed response, timeout, or request failure is `unknown` with `url: null`. Results are cached by edition: `ok` for 24 hours and `unknown` for 10 minutes. A fresh hit does not count against the lookup limit; a miss uses the same admission limit as TLV, and rejection makes no upstream call and is not cached.

For `goldmund`, the function reads the store's public catalog file at `https://files.goldmundbooks.com/catalog.json`, sending the documented BookNook user agent with an 8-second request-and-body budget. It never makes a per-book upstream request and never counts against the lookup limit. The whole catalog is refreshed at most daily through a five-minute serialized claim; malformed or undersized files and other refresh failures preserve the old catalog. A usable, even stale, catalog returns `{"source":"goldmund","status":"ok","places":[]}` or the single Goldmund store in `places` when the title and author match. With no usable catalog it returns `unknown` with no places. Parsed items are retained in module memory by `fetched_at` so warm requests do not repeatedly read the full catalog row.

For `haifa-libraries`, `tirat-library`, and `simania-stores` the function never calls the catalogs or Simania: they block Supabase server IPs. Lookups go through a queue:

1. The cache key is `haifa:<simania_id>`, `tirat:<simania_id>`, or `simstores:<simania_id>`. A fresh `stock_cache` row is returned: `ok` for 6 hours, `unknown` for 10 minutes. Cache hits do not count against the lookup limit.
2. Otherwise, if an unfinished `stock_requests` row for the key is less than 2 minutes old, the response is `pending`. Nothing is inserted and nothing counts against the limit.
3. Otherwise the request passes the same admission limit as TLV. A rejection returns `unknown`, uncached. An admitted request inserts a `stock_requests` row and returns `{"source":"haifa-libraries","status":"pending","places":[]}`. A database failure returns `unknown`.

Requests older than 1 day are deleted opportunistically.

The stock worker (`scripts/stock-worker.ts`, runbook `docs/stock-worker.md`) runs on the operator's VM in Israel and opens only outbound connections to Supabase. It hears about new rows over Realtime and also checks on start and every 30 seconds. It claims requests through the service-only `claim_stock_request()` RPC (oldest first; unfinished and under 2 minutes old; a claim is retried after 1 minute) and looks them up in one lane per source, Haifa, Tirat, and `simania-stores` in parallel with at most one in-flight lookup per source. For `simania-stores`, the worker reads the Simania book page and keeps only the configured store sellers that are in stock and active; private sellers are never shown, and each place's `website` is the Simania book page. It looks each one up with an honest user agent and a pause between catalog requests, writes the result (`ok` or `unknown`) to `stock_cache`, and sets `done_at`.

For `booksefer`, the function searches Booksefer on demand (`booksefer:<simania_id>`), with TTLs of 6 hours for `ok` and 10 minutes for `unknown`, and admission through `acquire_stock_lookup` (a rejection returns `unknown`, uncached). Each matching in-stock place's `website` is the item page.

On `pending`, the client asks again until it gets `ok` or `unknown`, and gives up after about 12 seconds (S112-T3); it then shows "לא הצלחנו לבדוק כרגע" for those rows only. The card and the other sources are never blocked.

### `book-details`

Request `BookDetailsRequest`: `{"simania_id":1234}`, optionally with `simania` as for `add-book`. A `BookDetailsResponse` example is:

```json
{"book":{"simania_id":1234,"work_id":null,"resolve_status":"pending","title":"ספר","author":null,"translator":null,"publisher":null,"series":null,"category":null,"year":null,"pages":null,"description":null,"cover_url":null,"simania_rating":null,"simania_rating_count":null,"shelf_id":null,"shelf_name":null,"shelf_kind":null,"position":null,"added_at":null,"finished_at":null,"rating":null}}
```

Perform the same 30-day detail/rating refresh (for a negative `simania_id`, the English edition, refresh from Hardcover and never call Simania or the resolver; `simania_id` may be negative here). If the edition is still `pending` (an earlier resolution hit a provider failure), also run the resolution procedure above. Never shelve. Fill shelf fields for the caller if shelved, otherwise set them all null. Unknown ID is `404`; Simania failure is `502`.

**Bare editions (browser).** Edge Functions cannot reach Simania, so an edition first stored by `match-by-author` as a candidate has only `simania_id`, `title` and `author` (`details_at` null). Measured 2026-11-05: 10 linked positive editions, one of them on a genre shelf (1024882 הסוד של עוזרת הבית: an English cover on the tile, no cover, rating or description in the card). When the recommendation or genre book card (`openRecommendationCard`) loads a positive `simania_id` and the returned book has `cover_url`, `description` and `simania_rating` all null, the browser fetches the Simania payload itself (`fetchSimaniaPayload`), calls `book-details` again with `{ simania_id, simania }`, and shows that result. If either step fails, it keeps the first result silently. It does this at most once per card open.

### `recommendations`

Request `RecommendationsRequest` is `{}` (unknown fields ignored). Response `RecommendationsResponse`:

```json
{"recommendations":[{"work_id":"78e9c71d-d6f2-4ea4-bcbb-42e4ec9300cf","simania_id":null,"title":"Piranesi","author":"Susanna Clarke","cover_url":"https://...","score":1.75,"because":[1234,5678],"because_titles":["ספר א","ספר ב"],"shared_tags":["fantasy"],"dismissed":false,"generated_at":"2026-10-25T10:00:00Z","english_only":true,"can_add":false}]}
```

Seeds are the caller's books with non-null work and a positive weight: the reader's rating when it is 3-5 (any shelf), 2.5 for an unrated book on `read`, otherwise 0 (not a seed). There is no seed cap. Order seeds by weight descending, then `finished_at desc nulls last`, `added_at desc`, and Simania ID tie-break; this order also orders `because`. Zero seeds calls `replace_recommendations` with an empty array and returns `{"recommendations":[]}` with status `200`.

For each seed inspect only its first 40 `similar_ids`. At zero-based rank `r`, add `weight * (1 - r/40)` to candidate score. Sum across seeds and deduplicate contributing seed IDs. Sort score descending then Hardcover ID ascending. Exclude works of every caller book on every shelf, plus every work in the caller's `dismissed_works` (both kinds).

**Negative seeds (S15).** Every `dismissed_works` row of the caller with `kind = 'not_my_type'` whose work has `similar_ids` is a negative seed with weight `NOT_MY_TYPE_WEIGHT = 5`. For each, at zero-based rank `r` in its first 40 `similar_ids`, subtract `5 * (1 - r/40)` from that candidate's score. Negative seeds never add to `because` or `shared_tags`, and a candidate reached only by negative seeds is not a candidate. After all seeds, drop every candidate whose score is `<= 0`. Example: a candidate at rank 4 (closeness 0.9) of a 5-star seed, a 4-star seed and a not-my-type book scores `0.9*5 + 0.9*4 - 0.9*5 = 3.6`. Null-work shelf books cannot seed and exclude only that edition until resolved.

Fetch missing candidate IDs from Hardcover in batches of at most 50; discard IDs not returned by Hardcover and upsert the rest. Localize candidates in score/Hardcover-ID order. First reuse the linked edition having the lowest `simania_id`, if one exists. Otherwise use this bounded procedure (normalization and Dice are exactly as defined for `add-book`):

1. **Wikidata bridge.** Make one English `wbsearchentities` item search with `limit=10`. Score all returned results as `title Dice * 3 + author-description boost`, where the boost is exactly `2` only when the normalized non-empty author hint is a substring of the normalized search-result description. Sort descending, retaining provider order on a tie, and inspect at most the first 4. Fetch each entity, applying the same written-work/rejected-type filters listed for `add-book`; choose the first with a non-empty Hebrew label. Use the first P50 author's Hebrew label, falling back to its English label. This is at most 6 Wikidata requests: one search, four entity reads, and one author read.
2. **Simania match.** Search once for `"<Hebrew title> <Hebrew author>"` with `limit=6, offset=0`; only when that returns zero results, search the title alone once with the same limit. Do not combine the two result sets. Rank the at-most-6 results as `title Dice * 3 + author Dice * 2` when the bridge supplied an author, otherwise title only; retain provider order on a tie. Accept the top result only when its title Dice is at least `0.45`.

**Simania match rules (S29).** In recommendation step 2 (`matchHebrewBook` in `public/js/simania.js`), hint words are the letter and digit runs of the hint title after removing Hebrew points. When the hint has at least 2 words, the bridge supplied an author, the result's author Dice with that author is at least `0.6`, and every hint word appears among the result title's words, the result's title score is `max(title Dice, 0.85)`; otherwise its title score is the title Dice. The rank score remains `title score * 3 + author Dice * 2`, and the `0.45` acceptance threshold applies to the title score. After rank score, ties are broken in this exact order: (1) the old score, `title Dice * 3 + author Dice * 2`; (2) title Dice against the result title after repeatedly removing trailing `[...]` and `(...)` labels, without ever reducing the title to empty; (3) provider order. When the hint title has exactly one word, search `"<Hebrew title> <Hebrew author>"` and also the title alone, each with `limit=6`, then rank their union with the first search's results first and duplicates by Simania ID dropped; this is still at most 2 Simania searches. Nothing else changes: localization still runs only for English-only cards, and `link-edition` never relinks an edition that already has a `work_id`, so these rules cannot unlink or relink a linked book. The replay test uses `tests/web/fixtures/match-replay.jsonl`, copied from `tasks/sprint-29-match-rules/reference/match-replay.jsonl`: for every case whose `current` pick is in `linked`, the new pick must equal `current`; for every case with empty `linked`, the new pick must equal `current`, except Catching Fire (`hardcover_id` 175780), which must pick Simania 982600. Thus Catching Fire's hint `משחקי הרעב - התלקחות` picks 982600.

3. **NLI fallback.** If the Wikidata bridge is absent or its Simania search is not accepted, make exactly three NLI SRU searches in this order: `uniform_title`, `title`, `all_for_ui`, each with `maximumRecords=25`. Parse fields as in the `add-book` NLI rule and deduplicate records by normalized title plus normalized first creator, keeping the first. Keep only records with at least one Hebrew character in the title. For each, `original score` is the maximum Dice between the Hardcover title and its cleaned 240/130/765 originals; `author score` is the maximum creator Dice, or zero without an author hint. Keep original scores at least `0.72`, rank by `original score * 4 + author score * 2` descending while retaining discovery order on a tie, and use the top record's title and first creator for the Simania match in step 2.

**Wikidata Hebrew title (reverse direction).** In the English `wbsearchentities` search, a result that is an edition item (it has P629 "edition or translation of") stands for its work: follow the first P629 and use that work entity (Wikidata often lists edition items of a book above the work item; live case: "Spin" by Robert Charles Wilson, whose work Q2301398 has the Hebrew label "סחרור"). When the work has P50 authors and the Hardcover author is non-empty, accept the work only if one of the first two P50 authors' English labels has Dice greater than `0.45` with the Hardcover author. Remove a trailing Wikipedia disambiguation in parentheses from the Hebrew label (for example `האזור המת (ספר)` becomes `האזור המת`).

**Hebrew author name.** Every English-only card carries `hebrew_author`: the Hebrew name of the work's first Hardcover author, from (1) the catalog: the Simania `author` of the most recently resolved edition linked to a work whose first `original_authors` entry equals that author (normalized), else (2) Wikidata: an English item search for the author name (`limit=5`), the first result whose label has Dice `1` with the name, that is a human (P31 `Q5`) and has a Hebrew label; else null. Cache per author within one run.

**Step 2 runs in the browser.** The function performs steps 1 and 3 only as far as finding a Hebrew title: the Wikidata Hebrew label and author, or, only when Wikidata yields none, the top NLI record. It returns that as the card's `hebrew_hint` `{"source":"wikidata"|"nli"|"hardcover","title":"...","author":"..."|null}` and the card stays English-only. The browser (`localizeRecommendations` in `public/js/recs.js`, at most 3 cards at a time) runs step 2 against Simania, fetches an accepted and verified result's details and rating, and calls `link-edition`. If the title match returns no book, it next runs the omnibus path below. If no title or omnibus book is linked and `hebrew_author` is set, the browser runs the author path: it searches Simania once for the first and last word of `hebrew_author` (`limit: 50`), keeps results with Hebrew titles whose author has Dice at least `0.6` with `hebrew_author` (spelling varies, for example `צ'ארלס` and `צ'רלס`), takes at most 8, and calls `match-by-author`; on a match it fetches that edition's details and rating and calls `link-edition` with `source` equal to the returned `resolve_status` (`fuzzy` is sent as `nli`). A miss or any failure leaves the card English-only. Thus a candidate without a cached edition makes at most 12 server bridge requests (6 Wikidata, 6 NLI) and the browser at most 6 Simania searches plus 2 detail reads. Run at most 5 candidate localizations concurrently, begin no more than the first 40 candidates, and stop scheduling when 20 cards have been accepted or retained as English-only. Every attempted candidate yields a card: if localization is not accepted it uses the English-only fallback, so the ordinary result reaches `min(20, candidate count, 40)` cards. Provider request loops may not exceed these bounds.

**Box-set hints (S31).** When the card's English title has none of the English box words above (`Trilogy`, `Collection`, `Box Set`, `Boxed Set`, `Omnibus`, case-insensitive):
- the browser removes the Hebrew box words (`מארז`, `טרילוגיית`, `טרילוגיה`, `ערכת`, `סט`) from the hint title before searching (`טרילוגיית משחקי הרעב` becomes `משחקי הרעב`);
- `matchHebrewBook` ignores results whose title has a Hebrew box word when the hint title has none.

Wikidata's Hebrew label for `The Hunger Games` is `טרילוגיית משחקי הרעב`, so without this the hint for book 1 names the box set (Simania 980165). Over the 249 S29 replay cases this changes only `The Hunger Games` (`hardcover_id` 88639), whose current pick is the box set 980165.

**NLI alternate hint (S31).** When the hint comes from Wikidata, the function also runs the NLI Hebrew lookup. When it gives a different title (after normalization), the hint carries it as `alternate`. When the browser's step 2 match finds no book for the hint title, it tries `alternate` once, with the same verification, and links with `source` `nli`.
- Live case: Pet Sematary. The Wikidata hint `בית קברות לחיות` finds only a DVD. NLI gives the edition title `בית כברות לחיות`, which is Simania 994102.
- This adds at most 3 NLI requests per English-only candidate: a candidate without a cached edition makes at most 12 server bridge requests (6 Wikidata, 6 NLI), and the browser at most 6 Simania searches plus 2 detail reads. The `alternate` attempt is a second title match and uses at most 2 Simania searches (one-word title), so the 4 searches above become 6. These are the bounds stated above.

**Hardcover Hebrew edition hint (S36).** When the Wikidata and NLI hints are both empty, the recommendation hint uses a Hebrew-language Hardcover edition of the book: `editions` where `book_id` equals the book and `language.code2` is `he`, with the most `users_count` (ties: lowest edition id). The hint is `{ "source": "hardcover", "title": "...", "author": null }`.
- It is one Hardcover request per book that needs it. A failure means no hint.
- The browser treats `hardcover` hints like the others. A link made from one sends `source` `hardcover` to `link-edition`, which accepts it and stores `resolve_status` `hardcover`.
- Measured on prod 2026-11-21: for 68 English-only used works, one `editions(where: {book_id in …, language.code2 = "he"})` request found Hebrew editions for 2: 325603 `Thinner` → `רזה`, and 381739 `Insomnia` → `נדודי שינה`. Wikidata and NLI give no Hebrew title for either; Simania has both, by the same author.

**Title-match verification.** A Simania book found by the title match is linked only when verified, in this order: (1) `hebrew_author` is set and the Simania book's author has Dice at least `0.6` with it; (2) the Simania book's author sounds like one of the card's English authors, with `nameSoundScore(simaniaAuthor, englishAuthors) >= 0.8`, where `englishAuthors` is the card's `author` split on `,` and trimmed, with empty parts dropped; or (3) `match-by-author` called with that single book as the only candidate returns it. The sound check runs after the `hebrew_author` Dice check and before `match-by-author`; when it passes, no `match-by-author` call is made, and `resolve_status` is `nli` when `hebrew_hint.source` is `nli`, otherwise `wikidata`. Otherwise the title match counts as a miss (live case: the NLI Hebrew hint for Kim Stanley Robinson's "Aurora" is David Koepp's "כיבוי אורות", whose original title is also "Aurora"). Measured 2026-11-20: Don Quixote (Miguel de Cervantes Saavedra, Roberto González Echevarría) has the hint `דון קישוט` and no `hebrew_author`; Simania 64376, `דון קישוט איש למנשא` by `מיגל דה סרוואנטס`, has sound score `0.86` and was rejected because `match-by-author` needs the server to resolve that edition back to English, while Wikidata and NLI do not know it. Still not verified by the sound check: Aurora (Kim Stanley Robinson), whose hint finds `כיבוי אורות` by David Koepp, and Shades of Grey (Jasper Fforde), whose hint finds `חמישים גוונים של אפור` by E. L. James; their authors do not sound alike. Self-healing and every Hebrew resolution step skip negative (English) edition IDs, and the browser never calls Simania for them.

**Omnibus volumes (S30).** The browser runs this only when the step 2 title match returned no book, not when a book failed verification, and only when the hint has a title. It makes one Simania search for the hint title alone with `limit=6`, then runs `matchOmnibus(hint title, results)` from `public/js/simania.js`. That function splits each result's `subtitle` on ` | ` only when the split has at least 2 non-empty parts. A result counts when one part, after the file's normalization, has `similarity` at least `0.9` with the hint title. It returns the result only when exactly one result counts; otherwise it returns null. The returned book is linked only when its author agrees: `similarity(hebrew_author, author) >= 0.6` when `hebrew_author` is set, otherwise `nameSoundScore(author, English authors) >= 0.8`. Then the existing author guard and `link-edition` run as for any match, with `source` `omnibus`. Example: All Systems Red links to Simania 1026206, `יומני רובורצח - כרך 1`, whose subtitle is `כשל מערכות | התנייה מלאכותית`; `nameSoundScore("מרתה וולס", ["Martha Wells"])` is `1`. Volume 2 (1027891) is not linked by this rule. Over the 249 S29 replay cases, `matchOmnibus` returns a book only for All Systems Red.

**Hebrew points (S25).** Every Hebrew text comparison ignores Hebrew points and cantillation marks: characters U+0591 through U+05C7 are removed, except U+05BE (maqaf), which becomes a space. This happens before `normalize` and `similarity` in the browser (`public/js/simania.js`) and server (`supabase/functions/_shared/utils.ts`), and before the name skeletons of `nameSoundScore` in the browser (`public/js/names.js`) and server (`supabase/functions/_shared/names.ts`). It therefore also applies to `titleMatch`, `mainTitle`, and the candidate rules, on both sides. Measured 2026-11-20: Simania 1027689 is titled `אִינְטֶרְמֶצּוֹ` (Sally Rooney, Intermezzo). `similarity("אינטרמצו", "אִינְטֶרְמֶצּוֹ")` was `0`, because each point became a space; the hint `אינטרמצו` and rule A's candidate both missed it. Stored and displayed titles do not change.

**Self-healing resolution.** Before selecting seeds, the `recommendations` function resolves at most 2 of the caller's shelved editions that have null `work_id` and are `pending` or `not_found` at least 14 days old (most recently added first), with the same procedure, sequentially, and starts no new one after 20 seconds. A failure never fails the request. The library is then loaded, so newly linked books seed and are excluded at once.

**Linking a localized edition** is done by `link-edition` (below), not by this function, after the browser's step 2 accepts a Simania result. Fetch its Simania details and rating when the `editions` row is absent or its `details_at` is at least 30 days old; insert or update all edition display/rating columns and set `details_at` to now. If the row's `work_id` is null and its `resolve_status` is not `unlinked`, set `work_id` to the candidate work, `resolve_status` to `wikidata` or `nli` according to the bridge that supplied the accepted Hebrew title, or to `omnibus` when the omnibus path supplied the result, and `resolved_at` to now. If it already links to that candidate work, retain the link; if it links to a different work, treat this candidate as a localization miss (English-only) and never relink the edition. A required detail-fetch failure for a new row is also a miss. Only after this succeeds may the `simania_id` be written to the caller's recommendation row, which guarantees every non-null recommendation `simania_id` references an edition belonging to its `work_id`. The `recommendations` function itself only sends a non-null `simania_id` to `replace_recommendations` for a positive-ID (Simania) edition already linked to the work; an English edition (negative ID) of the work is never used, and such a work is English-only (null).

Localization misses remain English-only: null Simania ID, title/authors/cover from the work, dismiss allowed, add-to-shelf forbidden. Localized cards use edition display data. `shared_tags` includes only actual candidate Hardcover tags also present on a contributing seed. `because_titles` looks up exact edition titles in `because` order; explanations never invent tags. Call `replace_recommendations` once with the completed candidates to preserve dismissed rows and atomically replace only non-dismissed rows, using one generation timestamp; build the response from its returned rows. Hardcover failure is `502`; individual bridge failure counts as a localization miss.

### Genre recommendation shelves

Computed in the same `recommendations` run, after the ordinary cards, and stored with `replace_genre_recommendations`; the response body does not change.

1. **Genre keys and names (S17).** Genres come from the work's Hardcover `Genre` tags (its first 12; was 8). There is no fixed list of shelves. In `supabase/functions/_shared/genres.ts`:
   - **Normalize** each tag: remove every `"`, `[`, `]` and `\`, replace `-` and `_` with a space, collapse spaces, trim, lower-case. Skip empty results.
   - **Noise** (never a genre): the exact normalized tags `general`, `fiction`, `genre fiction`, `novel`, `novels`, `adult`, `adult fiction`, `literary collections`, `authors`, `audiobook`, `audiobooks`, `ebook`, `ebooks`, `english fiction`, `american fiction`, `british fiction`, `english`, `spanish`, `hebrew`, `french`, `german`, `book club`, `did not finish`, `dnf`, `owned`, `kindle`; and any normalized tag that contains `tbr`, `to read`, `favorite`, `favourite` or `read in`, or that is only digits.
   - **Groups.** A fixed alias table maps known normalized tags to a Hebrew genre name. The Hebrew name is that genre's key and its display name. The table (aliases in normalized form):
     `מדע בדיוני`: science fiction, sci fi, space, aliens, cyberpunk, space opera, hard science fiction · `פנטזיה`: fantasy, epic fantasy, high fantasy, urban fantasy, dark fantasy · `דיסטופיה`: dystopian, dystopia, post apocalyptic, apocalyptic · `מותחנים`: thriller, thrillers, thriller & suspense, suspense, psychological thriller, domestic thriller, legal thriller, espionage, spy · `מתח ובלש`: mystery, crime, murder, detective, mystery & detective, mystery thriller, mystery/thriller, detective and mystery stories, police, police procedural, cozy mystery, crime fiction, noir · `רומנטיקה`: romance, contemporary romance, historical romance · `ספרות יפה`: literary fiction, literary, literature & fiction, literature · `קלאסיקות`: classics · `רומן היסטורי`: historical fiction, historical · `אימה`: horror · `הרפתקאות`: adventure, action & adventure, action · `נוער`: young adult, young adult fiction, teen & young adult, teen, ya · `ריאליזם מאגי`: magical realism · `מלחמה`: war, military fiction · `היסטוריה`: history · `ביוגרפיה וממואר`: biography, biography & autobiography, memoir, autobiography · `קומיקס`: comics, graphic novels, comics & graphic novels · `הומור`: humor, humour, comedy · `עיון`: nonfiction, non fiction · `פילוסופיה`: philosophy · `פסיכולוגיה`: psychology · `מדע`: science, popular science · `ילדים`: children, childrens, juvenile fiction, juvenile nonfiction, middle grade, children's stories, children's literature, picture books · `שירה`: poetry · `סיפורים קצרים`: short stories, short story collections, anthologies · `פוליטיקה`: politics, political science · `מסעות`: travel · `דת ורוחניות`: religion, spirituality, christianity, judaism · `התבגרות`: coming of age · `על-טבעי`: paranormal, supernatural, ghosts, vampires · `מסע בזמן`: time travel · `קומדיה רומנטית`: romantic comedy, rom com · `סאטירה`: satire · `להט"ב`: lgbtq, lgbt, queer, lgbtqia+, lgbtq+ · `ספרות עכשווית`: contemporary, contemporary fiction, realistic fiction · `ספרות נשים`: women's fiction, women · `משפחה`: family, family life, family & relationships · `חברות`: friendship · `ספרות פסיכולוגית`: psychological · `דרמה`: drama · `ספרות ספקולטיבית`: speculative fiction · `פשע אמיתי`: true crime · `מיתולוגיה`: mythology · `אגדות`: fairy tales · `מסות`: essays · `ביקורת ספרות`: literary criticism · `עסקים וכלכלה`: business, economics · `עזרה עצמית`: self help · `פמיניזם`: feminism · `מערבונים`: western, westerns · `סטימפאנק`: steampunk · `LitRPG`: litrpg, gamelit.
   - **Compound tags.** A normalized tag that is not an alias and contains ` & ` or `/` is split on those; when every trimmed part is an alias, the tag gives each part's genre (for example `science fiction & fantasy` gives `מדע בדיוני` and `פנטזיה`). Otherwise the whole tag is handled as below.
   - **Other tags** (not noise, not an alias): the genre key is `en:` + the normalized tag, and its display name is the tag with only the quote/bracket/backslash removal and trimming applied, from the first genre seed (in seed order) whose work carries it, else from the first loaded candidate work that carries it (lowest `hardcover_id`).
   - A work's genres are the distinct keys its tags give, in tag order.
   - Existing rows: Hebrew keys equal the old Hebrew shelf names, so old `genre_recommendations` rows keep matching.
2. **Genre seeds.** The ordinary seeds with their weights, plus every book on the caller's `reading` shelf that is not already a seed, with weight `2.5` (so a genre appears as soon as the reader starts reading in it). Only books with a `work_id`.
3. **Qualifying genres.** For each genre key: `evidence` = sum of the weights of genre seeds whose work has it; `count` = number of such seeds. A genre qualifies when `count >= 2`. Order by evidence descending, then count descending, then display name (Hebrew collation); these are the **automatic** genres. Step 3a decides which genres become shelves.

3a. **Shelf plan (S17).** Read the caller's `profiles.genre_shelf_count` (N, default 10) and `genre_preferences`.
   - Hidden genres never get a shelf.
   - **Pinned** genres come first, by `pin_order`, at most N − 1 of them (so at least one slot stays automatic). A pinned genre is a shelf even when it does not qualify. Its candidates come from **all** genre seeds (not only the seeds that have the genre), filtered to works with that genre, scored as in step 4. It keeps any number of books from 1 to 12; with 0 books it gets no rows.
   - Then the **automatic** genres (step 3 order), skipping hidden and pinned ones; each needs at least 4 books (step 4), and a genre with fewer is dropped so the next one may take its place. Stop when there are N shelves in total.
   - Shelf positions follow this order, from 0.
4. **Books per genre.** Candidates are the first 40 `similar_ids` of that genre's seeds, scored `weight * (1 - rank/40)` summed across those seeds. Keep only candidate works that are in `works` and have that genre (load missing candidate works from Hardcover in batches of 50, at most 200 new works per run in total across all planned genres, highest-scored first). Subtract the negative seeds exactly as in the ordinary scoring (only from candidates that a genre seed reached; drop scores `<= 0`). Exclude works on any of the caller's shelves, every work in the caller's `dismissed_works`, and works already placed on an earlier (higher-ordered) genre shelf. Negative seeds do not change which genres qualify (steps 2-3). Order by score descending, then `hardcover_id` ascending; take up to 12; the minimum is in step 3a. Each book's `because` lists the `simania_id` of each genre seed that contributed to its score (the seed's shelved edition), highest contribution first (ties: lower `simania_id`), at most 10.
5. **Edition.** For each book, `simania_id` is the caller's ordinary recommendation's `simania_id` for that work if any, else the most recently resolved positive-ID edition linked to the work, else null (English-only). No bridge or Simania calls are made for genre shelves.
6. **Failure.** Any failure while computing or storing genre shelves is logged and ignored; it never fails the ordinary recommendations response.

7. **Reader genres (S17).** In the same run, after the shelves, compute every genre key found on the works of the genre seeds or on the loaded candidate works (the first 40 `similar_ids` of every genre seed that are in `works`). For each: `seed_count` = genre seeds whose work has it, `candidate_count` = such candidate works, minus works on the caller's shelves or in `dismissed_works`. Keep keys with `seed_count >= 1` or `candidate_count >= 3`. Order by seed evidence (step 3) descending, then `candidate_count` descending, then display name; keep the first 100; store them with `replace_reader_genres`. A failure here is logged and ignored, like step 6.

**Reading them (browser).** The library screen loads the caller's `genre_recommendations` once when the screen mounts (with each row's work and edition fields) and renders them below the reader's own shelves. Each shelf carries its `genre_key`. After the stored shelves, every pinned genre (from `genre_preferences`) that has no stored rows gets an empty shelf under its `label`. It never re-renders them while mounted: no spinner, no live replacement (except the in-place tile update in "Localizing them" below). New rows written by a background regeneration appear on the next mount or page load. A genre shelf's book opens the book card (Simania edition by `simania_id`; English-only by `book-details` with `simania_id = -hardcover_id`), and the card offers adding it to one of the reader's shelves (`add-book` with `simania_id`, or `hardcover_id` for English-only). The card shows the same reason line as a recommendation card (`buildReasonLine(because_titles, [])`).

**Stale stored editions (S68).** Stored `recommendations` and `genre_recommendations` rows keep the `simania_id` from generation time; the readers do not write, delete or refresh them. At read time the browser loads each joined edition's current `work_id` and shows the Hebrew edition only while it still matches the row's `work_id`. Otherwise the mapped card is the same English-only shape as a stored row with `simania_id === null` (`english_only: true`, `simania_id` null, work display fields; open/add/localize use that shape) until the next regeneration.

**Genre shelves skip shelved works (S31).** When the browser loads genre shelves, it drops rows whose `work_id` is the `work_id` of any edition on the reader's shelves. Live case: a shelved edition was linked to its work after the genre rows were stored, and the same work then showed on a genre shelf. If that read fails, all rows are kept.

**Removing a recommended book (browser, S15).** A book card opened from the Recommendations page or from a genre shelf shows two buttons instead of "לא מעניין אותי": **"הסר"** (`dismiss_work` with `hide`) and **"לא הסגנון שלי"** (`not_my_type`). Both are also shown for English-only cards. While the call runs, both are disabled. On success the card closes, a toast says "הספר הוסר" or "הספר הוסר, ונמליץ פחות על ספרים דומים", and the book leaves the list or shelf at once (the genre shelf drops its tile in place, as after an add; the Recommendations page drops the item). On failure both buttons re-enable and a toast shows the error. Books on the reader's own shelves keep a single remove button, which reads "הסר" since S16 (see "Book card layout (S16)").

**Refresh after removing or restoring (S16).** A successful `dismiss_work` (either kind) or `restore_work` asks for a background regeneration, exactly like a shelf change: `public/js/events.js` gains `RECS_INPUTS_CHANGED = "booknook:recs-inputs-changed"` and `notifyRecsInputsChanged()`, and `main.js` calls `recsRefresh.request()` on it. The existing debounce merges quick consecutive removals into one call. It does not repaint the library shelves (that is `SHELVES_CHANGED`, which stays as is). A failed call asks for nothing.

**Failed regeneration (browser, S20).** The background refresher (`public/js/recs-refresh.js`) remembers whether its last run failed: any error from the `recommendations` call or from localization. It exposes `failed()`, which is true after a failed run and false after a successful one; it starts false. Subscribers are notified of this state change as of a `busy` change. While `failed()` is true and no run is in progress, the Recommendations page (`#recs`) and the shelf settings page (`#genres`) show one status line at the top: "העדכון האחרון של ההמלצות נכשל. ננסה שוב בשינוי הבא." (`role="status"`). The console warning stays.

**Hiding a genre shelf (browser, S17).** Every genre shelf's header (`.shelf-head`) has a small secondary button "הסתר מדף". It calls `set_genre_preference(genre_key, genre, 'hidden')`. While the call runs the button is disabled. On success the shelf section leaves the screen at once, a toast says "המדף הוסתר. אפשר להחזיר אותו בהגדרות מדפי ההמלצות", and `notifyRecsInputsChanged()` is called. On failure the button re-enables and a toast shows the error. A pinned genre's header also shows the label "נעוץ". A pinned shelf with fewer than 4 books (including an empty one) shows the note "אין עדיין מספיק ספרים במדף הזה. דרגו ספרים מהז'אנר הזה כדי לקבל עוד" under its books.

**Recommendation shelf settings page (#genres, S17).** A menu (hamburger) item "הגדרות מדפי המלצות", after "ספרים שהסרתי". The page title is the same text. Loading and error states as on the other screens. The page burger shows on this screen like on the others.
1. **Number of shelves:** a select with 1-20, showing `profiles.genre_shelf_count`. A change calls `set_genre_shelf_count`.
2. **Genre list:** one row per genre in the union of the caller's `reader_genres` (in `position` order) and `genre_preferences` rows whose key is not in `reader_genres` (after them, by `label`). Each row shows the display name, the line "{seed_count} ספרים שלך · {candidate_count} ספרים מתאימים" (only for `reader_genres` rows), the tag "מוצג עכשיו" when that key has `genre_recommendations` rows, and a three-option control: "אוטומטי", "תמיד להציג", "לא להציג", showing the current state (no row = אוטומטי). A choice calls `set_genre_preference(genre_key, label, 'auto' | 'pinned' | 'hidden')`.
3. While the caller has N − 1 pinned genres (N = shelf count), "תמיד להציג" is disabled on the rows that are not pinned, and the note "אפשר לנעוץ עד {N − 1} מדפים, כדי שיישאר מקום לז'אנר חדש" shows above the list. When more than N − 1 are pinned (after lowering N), the same note says only the first N − 1 pins are shown.
4. Every successful change shows a toast "נשמר. המדפים יתעדכנו בעוד רגע" and calls `notifyRecsInputsChanged()`. A failed change restores the previous value and shows the error in a toast.
5. Empty state, when the union is empty: "דרגו כמה ספרים כדי שנמצא ז'אנרים בשבילכם".
6. The new shelves show on the library screen on its next mount, as with any regeneration.

**Book card layout (S16).** The same order for every card (library book, recommendation, genre shelf book), following common book-site cards: identity and ratings first, then what you can do, then the long text.
1. Cover, shelf tag, title, author.
2. Simania rating (`.bk-rating`), then the reader's own stars (`.bk-my-rating`, library books only).
3. `.bk-actions`, directly below the ratings, in this order:
   - the recommendation reason line (`.bk-rec-reason`, recommendation and genre cards only);
   - the shelf selector (`.bk-move`: "העבר למדף" for a library book, the recommendation label for a recommended one), full width up to 320px;
   - the English-only note (`.bk-rec-note`, English-only cards only);
   - a `.bk-buttons` row holding the remove buttons side by side (wrapping on narrow screens, 8px gap): "הסר" alone for a library book; "הסר" and "לא הסגנון שלי" for a recommended book. They are secondary buttons: smaller than today (about 14px text, 8px by 14px padding), same colors.
4. "על הספר" heading and the description (`.bk-desc`).
5. The details list (`.bk-meta`: translator, publisher, year, pages, series), now below the description.

The library book's remove button reads "הסר" (was "הסר מהספרייה"), the same text as on recommendations. The behavior is unchanged.

**Removed books page (`#removed`, S15).** A menu (hamburger) item "ספרים שהסרתי", after "המלצות בשבילי". The page lists the caller's `dismissed_works`, newest first: cover, title, author, and a label "הוסר" or "לא הסגנון שלי". Display data: the work's Hebrew edition when one exists in `editions` (lowest `simania_id` with that `work_id`; its title, author and cover), otherwise the work's `original_title`, first of `original_authors` and `hardcover_cover_url`. Each row has a "החזר" button that calls `restore_work`; on success the row leaves the list and a toast says "הספר יחזור להמלצות בפעם הבאה שהן יתעדכנו". Empty state: "לא הסרת ספרים". Loading and error states as on the other screens. The page burger shows on this screen like on the others.

**Localizing them (browser).** Measured 2026-11-05: 46 of one reader's 60 genre books were English-only, and the recommendations page's localization finds Hebrew editions for most such books (Eleanor Oliphant, Lessons in Chemistry, The Ballad of Songbirds and Snakes, Cell). After the genre shelves render, the library screen localizes English-only genre books in the background: shelf order, then position, at most 12 per mount, 2 at a time. It skips works tried on this device in the last 14 days (a `localStorage` map of work ID to time; a storage failure means nothing is skipped). For each book it calls `genre-hint` and then runs the same procedure as `localizeRecommendations` (title path, then author path with `match-by-author`, then `link-edition`). A linked book's tile is updated in place with the Hebrew title, author and cover (the only in-place change to genre tiles while mounted), and opening it then behaves as a Simania edition. Failures are silent. It stops when the screen unmounts.

### `genre-hint`

Request `GenreHintRequest`: `{"work_id":"..."}`. Response `GenreHintResponse`: `{"work_id":"...","hebrew_hint":{"title":"...","author":"..."}|null,"hebrew_author":"..."|null}`, computed exactly as the `recommendations` function computes `hebrew_hint` and `hebrew_author` for an English-only card (the same `defaultHebrewHint` and `hebrewAuthorFor`, positive-ID editions only). JWT required; the caller must have a `genre_recommendations` row for `work_id` (`404`); bad body `400`; a provider failure gives nulls, not an error. Nothing is written.

### Catalog fallback for English-only books (`hebrew-candidates`)

Measured 2026-11-07, both readers: of 55 English-only books, 23 had a Hebrew edition on Simania that the title and author paths missed. A deterministic probe recovered 21 of them, with no wrong links. It searched NLI by the author's Latin authority name and then found the Hebrew title on Simania. Expected links (the `verify:fallback` cases):

| English (Hardcover) | Simania | rule |
|---|---|---|
| Before We Were Strangers | 990620 | A |
| Better Than the Movies | 1008203 | A |
| From Lukov with Love | 1005485 | A |
| The Cheat Sheet (Sarah Adams) | 1010339 | A |
| To Hate Adam Connor | 989571 | A (NLI spells "Conor") |
| Little Bear | 3659 | A |
| Behind Closed Doors (B.A. Paris) | 986532 | A |
| Hidden Pictures | 1007788 | A |
| Lexicon (Max Barry) | 973447 | A |
| The Invisible Life of Addie LaRue | 1005442 | A (Simania author "ו.א. שוואב") |
| The Kind Worth Killing | 984972 | A |
| The Last Thing He Told Me | 1004977 | A |
| The Overnight Guest | 1024242 | A |
| The Woman in Cabin 10 | 990033 | A |
| The Women (Kristin Hannah) | 1011037 | A |
| Snow Crash | 977074 | B |
| Anxious People | 1003668 | D (NLI original "Folk med Ångest") |
| A Canticle for Leibowitz | 42259 or 1025481 | E (Simania title "הימנון ללייבוביץ [מהדורת 2003]") |
| Girl in Landscape | 34027 | G |
| Small Island (Andrea Levy) | 97143 | G |
| Never Lie (Freida McFadden) | 1029088 | G |
| Don Quixote (Miguel de Cervantes Saavedra) | 183461 | F (Simania year 0; S19) |

Must not link: Aurora (Kim Stanley Robinson) to 1013521 כיבוי אורות (David Koepp); Behind Closed Doors to 220768 (an Israeli book by another author); Pretty Girls (Karin Slaughter) to 41212 הנקודה העיוורת (it is Blindsighted); The Only One Left (Riley Sager) to 1028558 רכבת הנקמה (it is With a Vengeance); The Lathe of Heaven and Watchers to anything by rule G; Regeneration (Pat Barker) to 844 דרך הרפאים (it is The Ghost Road). The Folk of the Faraway Tree (Enid Blyton) to 103718 הרפתקאות ג'ימי ילד הקרקס; North Woods (Daniel Mason) to 223491 ארץ רחוקה (S18; NLI has no Hebrew edition of either, checked 2026-11-19). Blue Exorcist (Kazue Kato) to 2970 מגרש השדים (The Exorcist; S21). Fiesta a medianoche (Pedro Mañas, David Sierra Listón) to 60087 בחצות הלילה by ג'קלין ווילסטון (S22). The two wrong links were made in production on 2026-11-07 by the first rule G (it matched "Julia"/"Atlanta" and "Took"/"Kit") and were undone with `unlink:fallback`. Rule G v2 (S13) was probed over all 61 English-only books on 2026-11-07 and made 20 links, all correct (`tasks/sprint-13-fallback-g/`). Known misses, left English-only: Grass (20895, no Simania description) and Stories of Your Life and Others (42098, no character names). The working probes are in `tasks/sprint-12-fallback/reference/`, a read-only reference that the implementation follows; where they differ from this section, this section wins.

**It is a fallback only.** It runs for a card only after the title path and the author path (`match-by-author`) have both missed, and only while the card is still English-only. It never touches a card that has a `simania_id`. It links only through `link-edition`, so an edition already linked to a different work is never relinked (`409`, a miss).

**Shared helpers (pure, deterministic).**
- `mainTitle(t)`: remove `[...]` tags, cut at the first `:` or `(`, collapse spaces, trim.
- `titleMatch(a, b)`: `similarity(mainTitle(a), mainTitle(b)) >= 0.8`, or character-bigram Dice of the two `normalize`d main titles `>= 0.85`.
- `authorAgrees(hebrewAuthor, simaniaAuthor, englishAuthor)`: `similarity(hebrewAuthor, simaniaAuthor) >= 0.5`, or `nameSoundScore(simaniaAuthor, [englishAuthor]) >= 0.7`, or (when `hebrewAuthor` is non-empty) the last word of the two `normalize`d Hebrew names is equal.
- `soundAgrees(simaniaAuthor, englishAuthor)`: `nameSoundScore(simaniaAuthor, [englishAuthor]) >= 0.7`.
- `nameHits(englishNames, hebrewDescription)`: the English names for which some Hebrew description token has `nameSoundScore(token, [name]) >= 0.85`. Tokenizing first turns `׳` (U+05F3), `’` and a backtick into `'`, and `״` (U+05F4) into `"`. A token is a run of Hebrew letters and those two marks; marks at its ends are trimmed, and it needs at least 3 Hebrew letters. Each token is also tried without one leading `ו ה ב ל מ ש כ` when longer than 3. Live case: "טרישה ואית׳ן" must hit both Tricia and Ethan.
- Edge Functions cannot import `public/js` (deploy bundles only `supabase/functions`), so there are two copies:
  - Server: `supabase/functions/_shared/names.ts` (`nameSoundScore`, moved from `scripts/lib/names.ts`, which now re-exports it) and `_shared/fallback-match.ts` (`mainTitle`, `titleMatch`).
  - Browser: `public/js/names.js` and `public/js/hebrew-fallback.js` (all five helpers).
  - A parity test (`tests/functions/fallback-parity.test.ts`) runs both copies on the same fixed cases and requires identical results.

**Name sound fixes (S21).** `nameSoundScore` (the same algorithm in `public/js/names.js` and `supabase/functions/_shared/names.ts`) must score these pairs of the same person at least 0.6: ג'ו היל / Joe Hill; ג'וג'ו מויס / Jojo Moyes; רוברט מ. פירסיג / Robert M. Pirsig; רואלד דאל / Roald Dahl; אלדוס האקסלי / Aldous Huxley; פאולו קואלו / Paulo Coelho; אן פאצ'ט / Ann Patchett; צ'אק פלאניוק / Chuck Palahniuk; ג'ורג' אורוול / George Orwell; הרוקי מורקמי / Haruki Murakami; אליסון נואל / Alyson Noël; ניקולה יון / Nicola Yoon. It must score these pairs of different people at most 0.3: וויליאם פיטר בלאטי / Kazue Kato; מילן קונדרה / Louis Sachar; ד'ר ד.אשבל / David Mitchell; ליאת רוטנר / Fanny Blake; אריקה לאונרד ג'יימס / Jasper Fforde; אשכר ארבליך-בריפמן / Boualem Sansal; ג'קלין ווילסטון / Pedro Mañas. All the pairs already in the name-sound tests keep their expected side. Measured 2026-11-19: ג'ו היל / Joe Hill scored 0.00, the same as וויליאם פיטר בלאטי / Kazue Kato.

**`hebrew-candidates` (Edge Function, server side; NLI, Wikidata and Hardcover answer from Supabase).**
- Request `HebrewCandidatesRequest` `{"work_id":"..."}`. Response `HebrewCandidatesResponse` `{"work_id":"...","candidates":[{"title":"...","author":"..."|null,"rule":"A"|"B"|"C"|"D"|"E"|"F"|"G"}],"english_names":["..."],"original_year":1987|null}`. `original_year` (S18) is the work's Hardcover `release_year`, taken from the same single Hardcover request that gives the description; null when Hardcover has none or the request fails. Both the handler and the operator scripts compute it with the shared `originalYearOf(book)` in `supabase/functions/_shared/hebrew-candidates.ts` (S19): the book's `release_year` when it is a positive integer, otherwise null.
- JWT is required. The caller must have a non-dismissed recommendation or a `genre_recommendations` row for `work_id` (`404`). Bad body `400`. A provider failure leaves that rule's candidates out, not an error. Nothing is written.
- From the work: English title `t` = `original_title`, English author `a` = `original_authors[0]`.
- NLI records: one SRU query `alma.creator all "<last>, <first>"`, built from `a` (drop a final `Jr`/`Jr.`; last word, comma, first word), `maximumRecords=100`, read page by page with `startRecord` 1, 101 and 201 (S18), stopping after a page with fewer than 100 records, so at most 300 records. Measured 2026-11-19: NLI has 110 records for Enid Blyton, 131 for Stephen King and 176 for Agatha Christie, so one page missed their later records. Also one query `alma.creator all "<last>, <first>" AND alma.uniform_title all "<mainTitle(t)>"`. Keep records whose 245 title has a Hebrew letter. Hebrew title = 245 before ` / `, without `[...]`, trailing punctuation trimmed. Hebrew author = 100 `a` without dates or a role word, reordered from `Last, First` to `First Last`. Original = 240 without a trailing `. Hebrew`.
- Candidates, in this order, without duplicates, at most 8:
  - **A.** Records whose original passes `titleMatch(original, t)`.
  - **B.** Records with no original whose Hebrew title has `nameSoundScore(hebrewTitle, [mainTitle(t)]) >= 0.7` (S23; was 0.85). Measured 2026-11-20: 85002 שאטר איילנד scored 0.73 against Shutter Island and fell to rule G, so it was never linked. The browser still requires `titleMatch` and `authorAgrees` on the Simania result.
  - **D.** Records whose original passes `titleMatch` with one of the work's original-language titles on Wikidata: the item found by `wbsearchentities` for `mainTitle(t)` whose `P50` author's English label agrees with `a` (`similarity >= 0.5` or the same last word); its `P1476` values and its non-Hebrew labels.
  - **C.** Records whose Hebrew title passes `titleMatch` with `wikidataHebrew(t, a)`.
  - **E.** `nliHebrew(t, a)`'s title, with `author` null.
  - **F.** `wikidataHebrew(t, a)`'s title, with `author` null, when C found no record.
  - **G.** Records with no original (not already listed). `english_names` holds the capitalized words of length ≥ 5 (S18; was 3) in the Hardcover `description` that are not the first word of a sentence. It leaves out a fixed stop list, the words of `t`, and the words of `a`. The stop list covers articles, pronouns, months and number words, common English words (at least the list in `tasks/sprint-13-fallback-g/reference-rule-g.probe.ts`, `COMMON`, for example "Took", "Hope", "End", "Provided", "Called", "Choice"), demonyms ("American", "British", "Western") and review sources ("New York Times", "Newsday", "Washington Post", "Amazon", "Kirkus", "Goodreads", "Publishers Weekly"). Compare case-insensitively.
  - Measured 2026-11-19 (S18): short names sound-match ordinary Hebrew words. The Folk of the Faraway Tree (Enid Blyton) hit 103718 הרפתקאות ג'ימי ילד הקרקס only through "Beth" and "Wood". North Woods (Daniel Mason) hit 223491 ארץ רחוקה (his 2008 novel A Far Country) through "Poe", "Thoreau", "Choice" and "Chicago", which are authors and a city named in the blurb. The first is stopped by the length rule; the second by the year guard below.
  - NLI 100 author: only subfield `a` is used, and any word with a Latin letter is dropped. Live case: one record came back as "ריילי heb PreferredLanguageHeading סאגר".
- Bounds: at most 4 NLI (3 creator pages and the uniform-title query), 4 Wikidata and 1 Hardcover requests per call, within 25 seconds. A Wikidata `429` is retried once after 2 seconds; the retry does not count toward the 4. Measured: a bulk run lost Anxious People (rule D) to Wikidata `429`.

**Author guard (browser, S21).** Before any `link-edition` call from `localizeRecommendations`, from the title path, the author path or the fallback, the browser checks `authorGuardRejects(simaniaAuthor, englishAuthors, hebrewAuthor)` from `public/js/hebrew-fallback.js`:
- `englishAuthors` is the card's English author split on commas;
- `hebrewAuthor` is the card's `hebrew_author` or empty.

It rejects, and the card stays English-only with no link and no error, exactly when all of these hold:
- `simaniaAuthor` contains a Hebrew letter;
- `nameSoundScore(simaniaAuthor, englishAuthors) < 0.3`;
- not (`hebrewAuthor` is non-empty and `similarity(hebrewAuthor, simaniaAuthor) >= 0.5`).

An empty or Latin-script Simania author is never rejected. Measured 2026-11-19: Blue Exorcist (Kazue Kato) was linked by the title path to 2970 מגרש השדים by וויליאם פיטר בלאטי (The Exorcist).

**Guard precision (S22).** `authorGuardRejects` also never rejects when:
- **No English author:** `englishAuthors` has no non-empty entry.
- **Hebrew-original book:** every non-empty English author contains a Hebrew letter. This covers Hebrew-original works whose `original_authors` are Hebrew.

The audit's row filter uses the same rules. `nameSoundScore` must also score these same-person pairs at least 0.6:
- אלוין ברוקס וייט / E.B. White. An initial matches a full first or middle name that starts with that sound; "E.B." stands for Elwyn Brooks.
- יו האווי / Hugh Howey. A silent "gh" counts as nothing.
- ג'יי. קיי. רולינג / J.K. Rowling.

It must score ג'קלין ווילסטון / David Sierra Listón at most 0.3 (Jacqueline Wilson; a wrong link to Fiesta a medianoche). All S21 pairs and existing name-sound tests keep their side. Measured 2026-11-20: of 499 linked editions, the S21 guard flagged 19. 14 were wrong links and 5 were correct: Charlotte's Web, Wool, טווס בחדר מדרגות, Zen and the Art of Motorcycle Maintenance (no English author), How to Change Your Mind (no English author).

**Resolver author guard (S23).** `ensureResolved` in `supabase/functions/_shared/catalog.ts` checks every Hardcover match from the wikidata, nli and fuzzy paths with `authorGuardRejects(edition.author, matchAuthors, "")`. `matchAuthors` are the match's contributor names. The server copy of the guard is `authorGuardRejects` in `supabase/functions/_shared/fallback-match.ts`, the same rules as the browser copy, including S22's when present. A rejected match counts as no match for that path, and the resolver tries the next path. A rejection is not a provider failure, so it never makes the status `pending`. Measured 2026-11-20: after 15 wrong links were unlinked, the refresh re-made 9 of them through this resolver. One was 972426 דברי by לורי האלס אנדרסון (Speak) linked to Dream of the Red Chamber (Cao Xueqin), from a Wikidata lookup by Hebrew title only.

**Browser decision (`localizeFallback` in `public/js/recs.js`).** It runs after the existing paths miss, for every English-only card, including ones with no `hebrew_hint` or `hebrew_author`.
1. Call `hebrew-candidates`.
2. For rules A-D (and C), in order, for each candidate: `searchBooks` for `"<mainTitle(title)> <author>"`, then for `mainTitle(title)` alone (limit 10). Take the first positive-ID result with `titleMatch(candidate.title, result.title)` and `authorAgrees(candidate.author ?? "", result.author, englishAuthor)`. The first rule tier that yields a result decides. If that tier yields two different Simania IDs, stop with no link.
3. Rules E and F: the same search, but the result must pass `titleMatch` and `soundAgrees`.
3a. **Year guard (S18).** For rules E, F and G only: when `original_year` is a number, skip every Simania result or found edition whose `year` is a positive number below `original_year − 1` (S19: Simania uses 0 for an unknown year, so 0, negative and missing years never trigger the guard; measured 2026-11-19: 183461 דון קישוט has year 0). A translation cannot come out before its original; the one-year margin allows for date differences. For rule G, a skipped edition is not a found edition: it gives no hits, does not count against another edition, and its details are not read. Rules A-D are unchanged, because their title evidence is strong and an old reissue year on Hardcover must not drop them.
4. Rule G: find each G candidate on Simania as in step 2 (at most 6), and read the details `description` of each found edition.
   - A hit is **distinctive** when that English name does not also hit another found edition's description.
   - The edition with the most distinctive hits wins only if it has at least 2 distinctive hits and every other found edition has no hits at all (not even shared ones). Same-author series books share characters, so any hit on another edition means no link.
   - Live cases:
     - Pretty Girls: Julia hits two Slaughter books, so only Atlanta is distinctive → no link.
     - The Lathe of Heaven: Orr and Haber hit three Le Guin books → no link.
     - Never Lie: Tricia and Ethan → link 1029088.
     - Regeneration (Pat Barker): 844 דרך הרפאים (The Ghost Road, book 3) has Kemp and Sunday distinctive, but 145387 התחדשות and 1059 עולם אחר also have hits (Siegfried, Sassoon, Peter) → no link. Measured 2026-11-07 in the S13 population review, before any apply.
5. On a decision, fetch the payload and call `link-edition` with `source: "nli_author"`. Any miss, tie, failure or `409` leaves the card English-only.
- Bounds per card: at most 12 Simania searches and 6 detail reads.

**Population review.** `npm run verify:fallback -- --population` runs the fallback decision read-only for every English-only recommendation and genre row of every reader (`openProdDb({ readOnly: true })`). It prints one JSON line per book (`title`, `author`, readers, decided `simania_id`, Hebrew title, `rule`, and for rule G the distinctive and all hits of each edition), then the totals. It writes nothing. In this review and in every mode below, a Wikidata `429` that remains after the function's own retry makes the script wait 30 seconds and run that book again, up to 3 times (S18). A book that still fails is printed with `errors`, as before. In every mode the script passes `original_year` (from `originalYearOf` on the Hardcover book it already loads) to `localizeFallback`, exactly as the browser gets it from `hebrew-candidates`, so the year guard runs in the review (S19; before, it was missing and the review could not see the guard). The operator reviews this list before any `refresh:all -- --apply`.

**No-regression tools (S18).**
- `npm run verify:fallback -- --replay-linked` runs the same read-only fallback decision for every work that has a linked positive-ID edition and is on any reader's shelf, recommendation or genre row. Each work is treated as if it were English-only; nothing is written. It prints one JSON line per work: `hardcover_id`, `title`, `author`, the current linked `simania_id` values and their `resolve_status`, the decided `simania_id`, `rule`, rule G evidence and `errors`. Then it prints the totals: works, decided, `same_as_linked`, `different_from_linked`, none, and errors.
- `npm run verify:fallback -- --compare <before.jsonl> <after.jsonl>` reads two outputs of the same mode (lines that are not JSON objects are ignored, for example tool install messages), matched by `hardcover_id` for replay output and by `title` + `author` for population output. It prints every book whose decided `simania_id` or `rule` changed, as one JSON line `{ key, before, after }`. Books with `errors` in either file are listed separately as `unverified`. Then it prints the counts. It exits `1` when a book changed from deciding an ID that equals its current link (replay) or that the operator marked correct to deciding something else or nothing. Otherwise it exits `0`. The marks come from an optional `--keep <file>`: one key per line.
- Operator rule for S18 and later fallback changes: run `--population` and `--replay-linked` on the code before the change and on the code after it, then `--compare` each pair. No `refresh:all -- --apply` until every changed book is reviewed, and every book that was decided correctly before is still decided the same way.

**Hardcover budget (S27).** Before any other work, `refresh:all` and `verify:fallback -- --population` or `verify:fallback -- --replay-linked` make one Hardcover GraphQL request `{ me { id } }` with the operator's `HARDCOVER_API_KEY`. On any response status, including `429`, they read the `x-ratelimit-daily-remaining` response header and print `{ "hardcover_daily_remaining": n }`, where the value is `null` if the key, header or request is missing. When `n` is a number below `--min-hardcover <n>` (default `1500`), they print a one-line reason and exit `4` without opening the database; `--force-hardcover` skips only this stop. `--compare` makes no request. The key is never printed.

**`resolve_status` gains `nli_author`** (linked by this fallback). `link-edition` accepts `source` `nli_author`. **`npm run unlink:fallback`** (`scripts/unlink-fallback.ts`, off-cloud, dry-run by default) lists every edition with `resolve_status = 'nli_author'`: `simania_id`, Hebrew title, work `hardcover_id` and English title. With `--apply` it sets `work_id = null`, `resolve_status = 'pending'` and `resolved_at = null`, and nulls `simania_id` on the recommendation and genre rows that point to those editions, in one transaction. With `--apply --simania <id>` it does the same for one edition.

**Link audit (S62).** The link audit is read-only. It reports `non_hebrew_edition`, `author_mismatch`, `adaptation_marker`, and `title_differ`; `no_original` is informational, not a suspect by itself. NLI first-creator headings in "Last, First, dates" form are normalised to "First Last" (niqqud, parenthetical alternates and date-only comma parts removed) before display and matching; the displayed `heading` is normalised Hebrew from NLI when present, else normalised Simania author. Author agreement: at least one Hebrew heading (NLI or Simania) must match some `original_authors` entry — Latin authors via sound, store skeleton or verso name; Hebrew authors via skeleton equality. When Simania agrees but normalised NLI does not, per-link `reasons` includes `nli_record_author_differs` (info, not suspect) and the NLI bridge title is skipped for title comparison. `title_differ` applies only when some checked bridge original yields `differ` and none yields `agree`; when every checked verdict is `unknown`, per-link `reasons` includes `title_unknown` (info, not suspect). Stdout prints the reason summary line then a second line `{"info":{"nli_record_author_differs":n,"title_unknown":n}}`. Per-link JSON keeps the prior fields (normalised `heading` and reason values may change). The audit writes per-link results only to the requested output file (apart from the provider response cache) and never changes a link. Any unlink remains a user decision.

**`npm run audit:authors`** (`scripts/audit-authors.ts`, read-only, S21) lists every linked positive-ID edition that is on any reader's shelf, recommendation or genre row and that `authorGuardRejects(edition.author, work.original_authors, "")` would reject. One JSON line per edition: `simania_id`, Hebrew title and author, `resolve_status`, work `hardcover_id`, English title and authors, and the best `nameSoundScore`. Then the totals. It writes nothing. The operator reviews this list. Repairs need the operator's OK, one by one: `npm run unlink:fallback -- --apply --simania <id> --any-status` unlinks one edition whatever its `resolve_status` (S21; without `--any-status`, `--simania` still accepts only `nli_author`). With `--all` it checks every linked positive-ID edition, not only those used by a reader (S22). The output format is the same, and `totals` gains `"scope": "all"` or `"scope": "used"`.

### `match-by-author`

Request `MatchByAuthorRequest`: `{"work_id":"...","candidates":[{"simania_id":97171,"title":"סחרור","author":"רוברט צ'רלס וילסון"}]}`; at most 8 candidates (`400` otherwise). Response `MatchByAuthorResponse`: `{"simania_id":97171,"resolve_status":"wikidata"}` or `{"simania_id":null,"resolve_status":null}`.

The caller must have a non-dismissed recommendation or a `genre_recommendations` row for `work_id` (`404`). Read the work's `hardcover_id`. For each candidate in order: if an `editions` row exists and is linked, compare its work; otherwise insert a minimal `pending` edition row (`simania_id`, `title`, `author`; other display fields null, `details_at` null) when absent and resolve it with the resolution procedure above. Accept the first candidate whose linked work has exactly the recommended `hardcover_id`. Resolve sequentially and start no new candidate after 25 seconds. Candidates that resolve to other works stay linked to those works (useful catalog data). Never link an edition to a work its own resolution did not produce. Provider failures leave that candidate `pending` and are not an error.

### Operator scripts: catalog audit and link repair (off-cloud)

Two scripts run from an operator machine, never from an Edge Function or the browser. They read production with the database password from `BOOKNOOK_ENV_FILE` (`TORIMITOR_DB_PASSWORD`; host `aws-1-eu-central-1.pooler.supabase.com:5432`, user `postgres.zheosjpootcwvuazwjzh`, database `postgres`) and `HARDCOVER_API_KEY` from the same file. Secrets are never printed. Off-cloud they may call Simania directly, including the public book page `https://simania.co.il/book/<id>`; browsers cannot read it (no CORS).

Read-only runs (`openProdDb({ readOnly: true })`) re-assert `default_transaction_read_only = on` before every executed query (the pooler ignores startup parameters), verify it at open, through reported parameters and every 200 queries, abort when it is off, and send a keepalive every 20 s. The read-only role's lowest permitted `idle_in_transaction_session_timeout` is 60 s, and the keepalive must stay well below it.

**Verify cases (S57).** `verify:fallback` (case mode, no flags) and `verify:localization` read their real-book cases from `${BOOKNOOK_VERIFY_CASES_DIR}/fallback.json` and `localization.json`, a directory outside the repository (`scripts/lib/verify-cases.ts`). `fallback.json`: `{ expected: [{title, author, expected: number[]}], guard: [{title, author, forbidden: number}], no_decision: [{title, author}], optional: [{title, author, allowed: number}] }`. `localization.json`: `{ cases: [{hardcoverId, label, expectedSimania: number|null, seed: string|null}], seeds: { <name>: { <table>: row[] } } }`; `seed` names an entry in `seeds` (the resolved table object for `FakeDb`) or is `null` for an empty database. The file is read only in the case modes; `--compare`, `--population`, `--replay-linked` and the budget stop never need it. If the variable or file is missing, the script prints one line naming `BOOKNOOK_VERIFY_CASES_DIR` and exits `2`. A wrong shape names the first offending path. No file contents are ever printed.

**Reader role (S56).** Read-only runs use `BOOKNOOK_READER_USER` / `BOOKNOOK_READER_PASSWORD` (from `BOOKNOOK_ENV_FILE`) when both are set and non-empty; `--apply` runs (`readOnly: false`) always use the admin credentials. Without reader credentials a read-only run falls back to the admin connection with the per-query guard and writes one stderr line per process (`prod-db: no reader credentials, using admin with read-only guard`); with `BOOKNOOK_REQUIRE_READER=1` it fails with `reader credentials required (BOOKNOOK_REQUIRE_READER=1)` instead. After the open-time checks, a reader connection verifies that `current_user` equals the role part of the reader user (the text before the first `.`) and that the role has no insert/update/delete privilege on `public.works`; otherwise it closes the connection and throws `prod DB reader check failed`. The role has SELECT plus BYPASSRLS on public and no write privileges, and is read-only by default at role level. No error or log line carries a password.

**Simania book pages (S59).** Requests use the honest `BookNook/0.1 (personal Hebrew reading list)` User-Agent, never a browser User-Agent, and the canonical URL `https://simania.co.il/book/<id>`. The response cache stores a 200 only when at least one `<title>` contains `סימניה` and no `<title>` reports a block or challenge; a 404 is stored as empty. A blocked or challenged response is an error and is never worked around.

**Original title from the Simania page.** `pageOriginalTitle(html)`: the Latin original title Simania shows for a translated edition, or null. Sources in order: the JSON-LD `alternativeHeadline` value; else the first element rendered with `"style":{"direction":"ltr"}` right after the Hebrew title (in the page's escaped React payload, `\"direction\":\"ltr\"},\"children\":\"<text>\"`). Unescape, trim, then cut a trailing ` + <companion title>` part. Return null when the value has no Latin letter or contains Hebrew letters. Hebrew originals (no such element) return null.

`pageOriginal(html)`: `{ title, author } | null` from the same value. After the companion cut: when the value contains ` / `, the part after the last ` / ` is the `author` (trimmed; null unless it has a Latin letter and no Hebrew or digit) and the part before it is the title; else `author` is null. Then cut a trailing series parenthetical `(… #<digits>)` (for example `Fifty Shades of Grey (Fifty Shades, #1)` → `Fifty Shades of Grey`) and trim. `pageOriginalTitle(html)` is `pageOriginal(html)?.title ?? null`. Measured 2026-11-05: `Educated / Tara Westover` (997264), `The Midnight Library / Matt Haig` (1002037).

**Name sound score.** `nameSoundScore(hebrewName, latinNames)`: deterministic 0..1 score that a Hebrew-script name and a Latin-script name are the same person. Build a consonant skeleton for each: Hebrew letters map to Latin consonants (`ב`→b, `ג`→g, `ג'`→j, `ד`→d, `ו`→v, `ז`→z, `ח`→h, `ט`→t, `כ ך ק`→k, `ל`→l, `מ ם`→m, `נ ן`→n, `ס ש`→s, `צ ץ`→s, `צ'`→ch, `פ ף`→p, `ר`→r, `ת`→t; `א ה ע י` and geresh drop); Latin names are lower-cased with `ph`→f, `th`→t, `ch`→k, `sh`→s, `ck`→k, `c` before `e i y`→s, vowels and `y` dropped. Then both skeletons map letters to sound classes (`b p f v w`→p, `g k c q x j`→k, `d t`→t, `s z`→s, `h`, `l`, `m`, `n`, `r` keep their own class), collapse repeated letters, and compare with letter-bigram Dice. The score is the maximum over `latinNames`. Measured on production's 138 linked editions: at `0.5`, 112 true pairs pass and 5 of 136 wrong pairs pass, so the score is only ever used together with an exact title match, never alone.

**Link proposal** for one positive edition (the same rules whether it is unlinked or a suspected wrong link): read `pageOriginal`; none → no proposal (`reason: "no_original_title"`). English author: the page `author` when present (Wikidata is then not called), else `wikidataEnglishAuthor(edition.author)`. Search Hardcover with the original title and keep candidates whose title score is at least `0.9`; the title score is the higher of the Dice with the full candidate title and with its main title (the part before the first `: `, so `Educated: A Memoir` scores as `Educated`). With an English author, accept the single best candidate whose authors match it (`similarity > 0.45`). Without one, accept a candidate only if exactly one candidate has `nameSoundScore(edition.author, its authors) >= 0.5`; zero or several → no proposal (`reason: "no_author_match"` / `"ambiguous"`). Provider failure → no proposal (`reason: "provider_error"`).

**`npm run audit:catalog`** (`scripts/audit-catalog.ts`): read-only (the session sets `default_transaction_read_only = on`). Prints three sections, and with `--json` one JSON object `{english_only_with_hebrew, author_mismatches, unlinked}`:
1. `english_only_with_hebrew`: non-dismissed recommendations with null `simania_id` for which the browser author path (`searchByAuthor` + `matchHebrewBook` + `verifyTitleMatch` from `public/js`, as in the localization gate) finds a Hebrew Simania edition: user display name, `hardcover_id`, English title, proposed `simania_id` and Hebrew title.
2. `author_mismatches`: linked positive editions whose `author` does not match the work. An edition is cleared (not flagged) by the first check that holds, in this order: (a) `similarity(edition.author, a)` > `0.45` for some `a` in `work.original_authors` (same-script names, for example `Lena Dunham`, or a Hebrew original whose work lists the Hebrew name); (b) `nameSoundScore(edition.author, work.original_authors) >= 0.5`; (c) `wikidataEnglishAuthor(edition.author)` matches one of `work.original_authors` (`similarity > 0.45`); (d) the link proposal for the edition is `ok` with the same `hardcover_id` as the current work (independent confirmation from the Simania page). Otherwise it is flagged, with its link proposal attached (`proposal`, as in `unlinked`). Prints `simania_id`, Hebrew title and author, `hardcover_id`, English title and authors, and the proposal or its reason. `findAuthorMismatches(editions, deps)` is the exported function that computes this section, used by `repair:links` too.
3. `unlinked`: shelved positive editions with null `work_id`, each with its link proposal or reason.
Exit `0` after printing (findings are a report, not a failure); exit `2` on a database or provider failure that prevented a section.

**`npm run report:omnibus`** (`scripts/report-omnibus.ts`, S30): read-only. It prints one JSON line per edition with `resolve_status` `omnibus`, ordered by `resolved_at`. Each line has `simania_id`, `title`, `author`, `series`, `work_id`, `hardcover_id`, `original_title`, `original_authors` and `resolved_at` (edition columns plus the linked work's columns). Then it prints `{ "total": n }`. The operator reviews every line after each refresh.

**`npm run repair:links`** (`scripts/repair-links.ts`): computes the `unlinked` proposals; dry-run by default (prints what it would change). With `--apply`, for each proposal in one transaction per edition: upsert the Hardcover work exactly as the resolver does, then set `work_id`, `resolve_status = 'original_title'`, `resolved_at = now()` only where `work_id` is still null. It never changes recommendations or shelves.

Relinks: it also plans a relink for each `author_mismatches` entry whose proposal is `ok` and whose proposed `hardcover_id` differs from the current work's (dry-run prints `relink`, `simania_id`, Hebrew title, from `hardcover_id`/title, to `hardcover_id`/title, evidence). With `--apply`, in one transaction per edition: upsert the proposed work as above, then set `work_id`, `resolve_status = 'original_title'`, `resolved_at = now()` only where `work_id` still equals the old work's id (0 rows → `skipped`). Mismatches without such a proposal are only reported. The old work row is left in place. Recommendations are not edited: the next recommendations run already drops works that are on the reader's shelves.

`resolve_status` gains the value `original_title` (linked by the repair script from Simania's original title).

**`npm run refresh:all`** (`scripts/refresh-all.ts`): after a deploy, brings every reader's recommendations and genre shelves up to date before anyone opens the app, doing exactly what that reader's browser would do.
- **Credentials.** The service-role and anon keys come at runtime from the Supabase CLI already signed in on the operator machine (`npx supabase projects api-keys --project-ref zheosjpootcwvuazwjzh -o json`). They are held in memory only, never printed, logged or written. The URL is `https://zheosjpootcwvuazwjzh.supabase.co`.
- **Acting as a reader.** For each reader (`auth.admin.listUsers`, joined to `profiles`), get a session the way an emailed magic link would: `auth.admin.generateLink({ type: "magiclink", email })`, which sends no email, then `auth.verifyOtp({ type: "magiclink", token_hash })` with the anon key. Use that access token for the function calls below. It is never printed. Readers are processed sequentially.
- **Steps per reader, in order:**
  1. `POST recommendations` (the normal full run, including genre shelves).
  2. `localizeRecommendations` (from `public/js/recs.js`) over that response's English-only cards, concurrency `--concurrency N`.
  3. Process the English-only `genre_recommendations` rows `--concurrency N` at a time, each still running `genre-hint` and then `localizeRecommendations` on that book. There is no 12-book cap and no device memory.
  4. For each positive edition on that reader's recommendation, genre or shelf rows with `details_at` null, and each of the reader's positive editions whose `resolve_status` is `pending` (S26; `book-details` already runs the resolution for a pending edition): `fetchSimaniaPayload` from this machine, then `book-details { simania_id, simania }`.
  5. Print per reader: English-only cards before and after, genre English-only before and after, books linked, and editions filled.
- **Speed (S24).**
  - **Concurrency.** `--concurrency N` is an integer from 1 to 8; the default is 4. Any other value exits `2` before any network call. Results never depend on N. The per-reader totals and the set of `link-edition` calls are the same as with N = 1, except where two books of one reader link the same Simania edition (then which one gets the `409` can depend on timing).
  - **Simania.** The run has one Simania throttle, shared by every reader and every concurrent book: at least 1,000 ms between the starts of any two Simania requests. This replaces the per-reader throttle. Step 4 (editions without details) goes through the same throttle.
  - **Skip cache.** `--skip-cache <file>` is optional. Without it nothing is cached and the run behaves as before.
    - The file is JSON: `{ "code": "<hash>", "entries": { "<work_id>": "<ISO time checked>" } }`.
    - `code` is the SHA-256 hex digest of the contents of every `.js` file under `public/js` and every `.ts` file under `supabase/functions`, sorted by path, each path followed by its contents.
    - Before step 2, an English-only card or genre row is skipped if its `work_id` is in `entries`, the file's `code` equals the current hash, and the time is less than 7 days old. A skipped genre row makes no `genre-hint` call.
    - A book is added with the current time only when it was checked, made no failure, and was not linked. Linked books and failed books are never added.
    - If `code` differs from the current hash, all entries are dropped.
    - A missing file is an empty cache. A file that is not valid JSON exits `2` before any network call.
    - The file is written once at the end of the run, also after a failure that stops the run.
    - Each reader summary adds `skipped`: the number of skipped cards and genre rows.
  - **Dry run.** These flags do not change the dry run.
- **Errors.** A failure on one book is counted and skipped. A failure to get credentials or a session stops with exit `2`, naming the step but no secret.
- **Dry run.** The default is a dry run: it gets the keys, lists the readers and prints the "before" counts, read-only, with no sessions and no function calls. `--apply` runs the steps.
- **Failure details (S21).** Every failed book is printed as one JSON line `{ "failed": { "title", "step", "function", "status", "message" } }`: `step` is recommendations, localize, genre-hint or details; `status` is the HTTP status or null; `message` is cut to 200 characters with any token-like string (`eyJ…`) replaced by `[redacted]`. Per-reader totals are as before.

**`npm run requeue:not-found`** (`scripts/requeue-not-found.ts`, S26): puts unresolved editions back in the resolver queue.
- It lists every positive-ID edition with `resolve_status` `not_found` and `work_id` null that is on any reader's shelf, recommendation or genre row.
- The default is a dry run with a read-only connection. It prints one JSON line per edition (`simania_id`, `title`, `author`), then `{ "total": n }`.
- `--apply` sets those editions to `resolve_status` `pending` and `resolved_at` null, and prints the same lines and `{ "requeued": n }`. It changes nothing else.
- The operator runs it after a resolver change is deployed, then runs `refresh:all -- --apply`.
- `--simania <id>` selects that edition when it has `resolve_status` `not_found` and null `work_id`, even when no shelf, recommendation or genre row references it. Without `--simania`, the referenced-edition selection above is unchanged.

**`npm run series:links`** (`scripts/series-links.ts`, S30): links unresolved series editions by their series position. Dry run by default, `--apply` to write, `--simania <id>` for one edition. It holds no book-, series- or author-specific constants. Example: `השביעיה הסודית` #3, #4, #6, #14; edition #4 is linked to a Hardcover book whose `book_series` row has `position` 4 in Hardcover series 10178.
- **Targets.** Positive editions with `resolve_status` `not_found`, `work_id` null and a non-empty `series`, which a shelf, recommendation or genre row references. With `--simania`, only that one, referenced or not.
- **Target number.** The Simania `seriesNumber` from `bookDetails`. It must be a positive integer string, else the target is skipped with reason `no_number`.
- **Anchors.** Linked positive editions whose trimmed `series` equals the target's and whose author agrees with the target's: equal after removing Hebrew points and parentheses, or `similarity >= 0.6`. Each needs an integer `seriesNumber` from `bookDetails`. For each anchor, read its work's `book_series` rows (`book_series(where:{book_id:{_eq:<id>}}){ position series_id }`).
- **The Hardcover series.** A Hardcover series `S` is accepted when at least one anchor has a row in `S` whose `position` equals its Simania number, and no anchor has a row in `S` with a different position (reason `anchor_disagrees`). More than one accepted series gives reason `ambiguous_series`; none gives `no_anchor`.
- **The book.** Read the books at position `M` (the target's number) in `S` (`book_series(where:{series_id:{_eq:<id>}, position:{_eq:<n>}}){ book_id book { id title slug users_read_count compilation cached_contributors cached_similar_book_ids cached_tags image { url } } }`). One position can hold several books: several editions of one title, and sometimes a wrong one (position 14 has `Look Out, Secret Seven` with 26 readers and `The Secret Seven` with 1). Drop compilations and books with no contributor whose name has Dice greater than `0.45` with some anchor work's `original_authors`. Then take the book with the most `users_read_count`. Accept it only when it has at least `5`, and at least 3 times the readers of every remaining book whose title has Dice below `0.8` with its title. Otherwise the reason is `ambiguous_book` or `no_book`.
- **Output.** One JSON line per target: `simania_id`, `title`, `series`, `number`, `anchors` (`simania_id`, `number`, `position`), `series_id`, then `proposal` (`hardcover_id`, `title`, `users_read_count`) or `reason`. Then `{ "proposals": n, "skipped": n }`.
- **`--apply`.** In one transaction per proposal: upsert the work as `repair:links` does, then set `work_id`, `resolve_status = 'series'` and `resolved_at = now()` only where `work_id` is still null. Then print `{ "linked": n }`.
- **Hardcover budget.** It runs the same Hardcover budget check as `refresh:all` (`--min-hardcover`, default `1500`; `--force-hardcover`; exit `4`). It makes requests one at a time.
- **Review.** The operator reviews every proposal before `--apply`. As with `report:omnibus`, `series` links can be listed by status.

**`npm run recheck:links`** (`scripts/recheck-links.ts`, S31): rechecks existing automatic links with the current resolver rules. It holds no book-, series- or author-specific constants.
- **Scope.** Positive editions with `work_id` set and `resolve_status` `wikidata`, `nli` or `fuzzy`, whose work is used (shelf, recommendation or genre row). With `--all`, every such edition. With `--simania <id>`, one edition.
- **Check.** For each edition, run the resolver's decision (`resolveMatch`, below) without writing.
  - When it accepts a Hardcover book whose ID differs from the current work's `hardcover_id`, print a `relink` line: `simania_id`, `title`, from `hardcover_id`/`original_title`, to `hardcover_id`/`title`, new `status`.
  - When it accepts nothing for a box set, print an `unlink` line.
  - Otherwise print nothing for the edition.
  - Then print `{ "checked": n, "relinks": n, "unlinks": n }`.
- **`--apply`.** Relink through `repair:links`' relink transaction, with the new status, only where `work_id` still equals the old work's ID. An unlink sets `work_id` null, `resolve_status` `not_found` and `resolved_at` now, only where `work_id` still equals the old ID. It prints `{ "relinked": n, "unlinked": n, "skipped": n }`.
- **Hardcover budget.** The same check as `refresh:all` (`--min-hardcover`, default `1500`; `--force-hardcover`; exit `4`). Requests are sequential.
- **Review.** The operator reviews every line before `--apply`.
- **Recheck retries provider failures (S33).** After the main pass, every edition skipped with `provider_failure` is rechecked once more, one at a time, with a pause of at least 2 seconds before each one. Only editions that fail again print `skipped: "provider_failure"`. The summary line adds `retried` (the number rechecked again). Measured 2026-11-21: 19 and then 37 of 331 editions were skipped in two full dry runs; each succeeds when rechecked alone.
- **`resolveMatch(edition, providers)`.** Exported from the resolver: the full Wikidata → NLI → fuzzy decision with no database write. It returns `{ book, status }` or `null`, with the same provider-failure behavior. `ensureResolved` uses it.

### `link-edition`

Request `LinkEditionRequest`: `{"work_id":"78e9c71d-d6f2-4ea4-bcbb-42e4ec9300cf","simania_id":1234,"source":"wikidata","simania":{"details":{"title":"ספר"},"rating":null}}`. Response `LinkEditionResponse`: `{"work_id":"78e9c71d-...","simania_id":1234,"title":"ספר","author":null,"cover_url":null}`; the browser applies it to the card, which becomes `english_only: false, can_add: true`.

`source` must be `wikidata`, `nli`, `nli_author`, `omnibus` or `hardcover`, and `simania` is required (`400` otherwise). Store `source` as the edition's `resolve_status`, including `nli_author` and `omnibus`. The caller must have a non-dismissed recommendation row or a `genre_recommendations` row for `work_id` (`404` otherwise). Everything below that names the caller's recommendation row applies equally to the caller's genre row for `work_id`: on success, each of the two rows that exists gets the `simania_id` (or is deleted under the "already on your shelves" rule). Store the edition from `simania` with the 30-day rule, then apply the linking rules above: claim the row only while `work_id` is null and `resolve_status` is not `unlinked` (conditional update), keep an existing link to the same work with its metadata, and answer `409` when the edition is linked to a different work (never relink). On success, if the linked edition, or any edition of `work_id`, is on one of the caller's shelves, delete the caller's non-dismissed recommendation row for `work_id` and answer `409` with `{"error":"Already on your shelves."}` (a book the reader owns must never be recommended back); otherwise set the caller's recommendation `simania_id` with the service client.

**Same-book duplicate works (S36).** Hardcover has duplicate book entries, so one edition can belong to another work that is the same book as the requested work. When the edition already belongs to another work, `link-edition` compares the two works. They are *the same book* when their titles are equal after `normalize` and after dropping everything from the first colon, and their first `original_authors` entries have `similarity` of at least `0.85`.
- For the same book, the request succeeds as if linked. The edition keeps its current work and is never reassigned. The caller's recommendation rows (and genre rows) for the requested work get this `simania_id`, and the shelf checks run as above. They also count the other work's editions as siblings of `work_id`, so a book already shelved still returns `409` "Already on your shelves.".
- For different books, the request still answers `409` "Edition belongs to another work".
- Measured on prod 2026-11-21: work 62743 `The Strange Case of Dr. Jekyll and Mr. Hyde` (Robert Louis Stevenson, 0 readers) was recommended, while its Hebrew edition 32314 is linked to work 2332122, which has the same title and author (1822 readers). `link-edition` returned `409` and the card stayed English-only. `How to Change Your Mind` failed the same way.

**Initials in name sound (S37).** `nameSoundScore` (browser `public/js/names.js` and server `supabase/functions/_shared/names.ts`) also scores each Latin name with its single-letter initials removed. An initial is a token of one Latin letter, optionally followed by `.`. The result is the higher of the two scores. A name made only of initials is not changed. Every pair in the existing name-sound tests keeps its expected side.
- Measured on prod 2026-11-21: `nameSoundScore("שרי טפר", ["Sheri S. Tepper"])` was 0.67, while `"Sheri Tepper"` scores 1.00. The middle initial blocked the match.

**Batched Wikidata lookups (S37).** Two server helpers in `supabase/functions/_shared/bridges.ts`, used by operator jobs. Each sends one SPARQL POST to `https://query.wikidata.org/sparql` per chunk of at most 100 inputs.
- `wikidataHebrewAuthors(names)`: English name (an exact `rdfs:label` or `skos:altLabel` in `en`) → Hebrew `rdfs:label`s of items that are an instance of human (Q5).
- `wikidataOriginals(hebrewTitles)`: Hebrew `rdfs:label` → English labels of that item, or of the work it is an edition of (P629). Only items whose type is one of the bridge's existing `WORK_TYPES` count.
- A non-OK response or a response that isn't JSON throws `ProviderError`. It never returns an empty answer.
- Measured on prod 2026-11-21: one request answered 120 English author names in 1.7 s (66 agreeing with the per-name lookup, 4 more, 1 fewer, 0 different). One request mapped 20 Hebrew titles to the same original titles as the per-title lookup, or found ones that the rate-limited per-title lookups missed.

**Rematch cached works (S37).** Operator job `npm run rematch:cached`, a dry run unless `--apply`. It covers every cached work with no linked Hebrew edition.
- **Candidates.**
  - **Forward:** the recommendation hint (`defaultHebrewHint`) followed by the browser's `matchHebrewBook`.
  - **Reverse,** only when forward gives nothing: the author's Hebrew names, then the author's Simania books, then their original titles.
    - The Hebrew names come from existing links: an edition's `author` paired with its work's first original author, kept when `nameSoundScore >= 0.8`. If there are none, they come from `wikidataHebrewAuthors`.
    - Original titles come from `wikidataOriginals` plus `nliOriginal`. A candidate needs an original title with `similarity >= 0.72` to the work's title, also comparing both titles with any `(...)`, anything after a `:`, and a leading `The` removed.
- **Confirmation.** A candidate is accepted only when the existing `resolveMatch` on that Hebrew edition returns the same work: the same Hardcover id, or `sameBook` (S36).
  - A candidate already linked to another work is skipped.
  - A provider failure skips the work. It is never treated as "no match".
- `--apply` links each accepted edition with the `resolveMatch` status. It creates the edition row from Simania details when it doesn't exist, and fetches Hardcover details first for search-document books (S35).
- Measured on prod 2026-11-21: 2,826 cached works, 2,297 with no linked Hebrew edition. Most were matched before later fixes and never retried, because `refresh:all` only handles books in current use. Of 300 random English-only works checked independently, 48 have Hebrew translations, and the current hint and match steps find 37 of them.

**Rematch apply from a dry run (S38).** A saved dry run can be applied without repeating the searches and confirmations.
- A `rematch:cached` proposal line also has `book_id`, the Hardcover id of the confirmed book.
- At startup, a failed `wikidataHebrewAuthors` is retried up to 2 more times, 30 seconds apart, before exit 3.
- `rematch:cached -- --from <file> [--apply]` links the proposals in a saved dry-run output without searching or confirming again:
  - It reads the JSON lines that have `proposal.book_id` and ignores all other lines.
  - An edition that is linked to a work by now is skipped as `linked_elsewhere`.
  - The Hardcover books are fetched with `hardcoverBooks` in chunks of at most 50 ids, so one request covers 50 proposals. A missing book is skipped as `details_failure`.
  - A missing edition row is created from Simania details, as in S37.
  - The link uses the saved `status`.
  - Without `--apply`, it only prints what it would link.
  - `--from` can't be combined with `--hardcover-id`, `--offset`, or `--limit`.

**Duplicate targets (S55c).** `duplicate_target` means that at least two distinct Hardcover works in one run propose the same Simania edition. A dry run still emits every proposal line, then emits one `skipped: "duplicate_target"` line per member with `duplicate_of` listing the other Hardcover ids. When duplicates exist, the summary adds `duplicate_targets`, sorted by `simania_id`, whose entries contain the sorted `hardcover_ids`; with none, the field is omitted. Direct `--apply` uses two phases: it resolves all works without database writes, drops every member of every duplicate group, and applies the remaining proposals. Applying `--from` likewise counts the whole saved file before its proposal loop and skips every member of a duplicate group. There is no tie-breaking: no proposal of a duplicated target is ever auto-linked, on any route.

**Authors table (S39).** One table of author names, so every author lookup reads it before asking Wikidata.
- **Storage.** `authors` holds one row per person. `author_names` holds each spelling: `lang` (`en` or `he`), `name`, a `name_key` that is unique per `lang`, and `source` (`link` or `wikidata`). Both tables are server-only (RLS on, no policies).
- **Linked pairs.** A linked edition gives the pair (edition `author`, the work's first original author). The pair is stored only when `nameSoundScore(he, [en]) >= 0.8`. Names that meet an existing author join it, and two authors that one pair connects are merged.
- **Lookups.** English→Hebrew (recommendation hints) and Hebrew→English (the resolve author hint) read the table first, and call Wikidata only for a name the table doesn't have.
  - A Wikidata answer is stored with `source` `wikidata`. A successful "no name" answer is stored as `wikidata_checked_at` on the author, and is retried after 30 days.
  - A Wikidata failure is never stored.
- **Writing to the table.** A successful `link-edition` records its pair, and so does the operator `applyRepair`. `npm run authors:seed` fills the table from the existing links.
- `rematch:cached` takes its Hebrew names from the table.
- Measured on prod 2026-11-21: `hebrewAuthorFor` took the first linked edition's `author` for an English author without checking it. In 3 of 333 linked English authors that was another person: a translator (`גדעון טיקוצקי` for Antoine de Saint-Exupéry) or a co-author (`הולי ג'קסון` for Alice Feeney, `טרי פראצ'ט` for Neil Gaiman). A Wikidata error was cached as "no Hebrew name", and Wikidata rate-limits per client (HTTP 429), so books were missed for that reason alone.

**Rematch author agreement (S40).** A `rematch:cached` proposal also requires the Hebrew edition's author to agree with the work's authors. For some spelling variant `v` of the edition author, either `nameSoundScore(v, original_authors) >= 0.7`, or `similarity(v, h) >= 0.6` for an authors-table Hebrew name `h` of one of the work's authors. The variants are the name with every `(...)` group removed, and the name with every `word (alt)` replaced by `alt`. This rule applies in normal runs and in `--from` mode. A failure is skipped as `author_mismatch` and is never linked.

**Author name comparison (S41).** `sameAuthor(hebrewName, englishName)` in `supabase/functions/_shared/author-sound.ts` is true when the two names are the same person by sound: the surname and first name must both match; when both names spell out middle names, every English middle name must be present; and English initials before the surname (for example, `A.D. Miller`) require initials on the Hebrew side. The exact scoring is defined in S41-T2. It is a pure function with no network calls. **Rematch author agreement (S40).** also passes when `sameAuthor` is true for some edition-author variant and some English author.

**Author by sound (S41).** When an English author has no Hebrew name in the authors table and Wikidata has none, the operator scripts (`rematch:cached`) may look it up on Simania by sound. Generate likely Hebrew spellings of the name, search Simania with them, and keep only book authors for which `sameAuthor` is true. The spelling used on the most books wins. A found name is stored in `author_names` with source `sound`, and `authors.sound_checked_at` records the check; it is rechecked after 30 days. Edge Functions never run this lookup because of its cost (up to 26 Simania searches); they read the stored names like any other.

**Dictionary contradictions (S41).** A dictionary pick (`pickByDictionary`) requires all of the following, and the best score must still be unique:
- **English side >= 0.67:** the share of English content words covered by the Hebrew title's glosses (today's score).
- **Hebrew side >= 0.67:** the share of Hebrew content words whose glosses cover some English content word.
- **No contradicted Hebrew word.** A Hebrew word is contradicted when it has glosses but none of them covers an English content word. A word with no glosses is unknown, not contradicted.

Measured on 2026-11-21:
- **Name comparison and sound lookup:** 99 authors with known Hebrew spellings, 80 found with 0 wrong people. Without the first-name rule, Veronica Roth matched `בריאן רוט` and Liane Moriarty matched `ג׳קלין מוריארטי`.
- **Dictionary:** on 22 real pairs, today's rule accepted all 9 wrong ones (`מאדים הירוק` for *Red Mars*, Princess Diaries sequels for *The Princess Diaries*). The new rule accepts 5 of the 13 right ones and 0 wrong.

**Rematch Hebrew editions (S42).** `rematch:cached -- --hebrew` is a dry run over cached Hebrew editions with `simania_id > 0` and null `work_id`, ordered by `simania_id`. It accepts optional `--offset`, `--limit`, `--min-hardcover`, and `--force-hardcover`. For each edition it runs the current `resolveMatch`; when that finds a book and the edition author agrees with the book's authors under the S40 rule, including its S41 addition, it prints a proposal in the normal `rematch:cached` proposal format with `via: "hebrew"`. It never links editions. Apply its saved proposals through the existing `--from <file> --apply` flow, which checks author agreement again. `--hebrew` cannot be combined with `--apply`, `--from`, or `--hardcover-id`.

Measured on 2026-11-21: 176 cached Hebrew editions had no work. An independent check using the Simania translator or NLI original title confirmed 123 as translations. On 20 of those, the current resolver found 9 books, all correct.

**Provider failure detail (S43).** Every `rematch:cached` skip line with `"skipped":"provider_failure"` also has `"failures":[{"provider":"<name>","error":"<message>"}]`, with one entry per failed call. `provider` is one of `hardcover`, `simania`, `wikidata`, `nli`, `wiktionary`, `sound`, or `db`. `error` is the error message, cut to 200 characters.

**English original mismatch (S43).** Before `rematch:cached` prints a proposal, or links one with `--from … --apply`, it asks NLI for the original title of the Simania book (`nliOriginal(hebrew title, hebrew author)`). It rejects the proposal with the skip reason `nli_english_mismatch` when all three of these hold:
1. The NLI title contains an English function word (`of`, `the`, `and`, `to`, `in`, `on`, `with`, `for`, `a`, `an`) as a whole word.
2. Its similarity to the work's title is below `0.6`. Similarity is the max of `similarity(a, b)` and `similarity` of both titles with any parenthesized part, anything after a colon, and a leading `The` removed.
3. It does not contain every word of the work's title. A word here means lowercased, accents removed, longer than 2 letters, and not `the` or `and`.

If NLI returns nothing or fails, the proposal is not rejected.

Measured on 2026-11-22, on 30 proposals where NLI's original disagreed with the match:
- The rule rejects 2 of the 3 wrong ones.
- It rejects 0 of the 27 correct ones.

**Link measurement (S43).** `npm run measure:links` is read-only. It never writes to the database and makes no Hardcover requests. It prints one JSON line:
- In-use works are those in `recommendations`, `genre_recommendations` or on a shelf.
- The missed-translation count is in-use works with no linked Hebrew edition for which an independent check (NLI or Wikidata original of a Simania book by the same author) finds a Hebrew translation.
- With `--wrong <n>`, it also prints a sample of `n` linked in-use works, each checked through NLI's original title as `agree`, `differ` or `unknown`.

**Measure all cached (S44).** `measure:links -- --all` switches the population to every row in `public.works`; an unlinked work has no edition with `simania_id > 0`, and each unlinked work gets the same check as an in-use work. `--sample <n>` is allowed only with `--all`; it checks every k-th unlinked work in `works.id` order, where k is the unlinked count divided by n, rounded down and at least 1, stopping after n checks. The JSON reports `all_works`, `unlinked`, `sampled`, `missed_in_sample`, `failed`, `missed_estimate`, `missed_rate`, and `missed_titles`; `missed_estimate` is `round(missed_in_sample * unlinked / sampled)` and `missed_rate` is `missed_estimate / all_works`. `--hebrew` and `--wrong` may be combined with `--all`.

**Unconfirmed unlinked works (S44).** Every checked unlinked work has exactly one class. The existing independent check still gives `missed`. Otherwise, search Wikidata for the English title and accept an entity only when its English description or a P50 author's English label agrees with the cached author by `sameAuthor` or surname. An accepted entity with a Hebrew label is searched on Simania with both `'` and `׳`: a result whose author passes the rematch author check gives `missed` with `via: "wikidata_he"`; no agreeing result gives `hebrew_label_unconfirmed`. No accepted entity or no Hebrew label gives `no_evidence`; any provider failure gives `failed`. The JSON reports `missed`, `hebrew_label_unconfirmed`, `no_evidence`, `failed`, `missed_rate_low` (`missed / population`), `missed_rate_high` (`(missed + hebrew_label_unconfirmed + failed) / population`), and `hebrew_label_titles`; population is in-use works normally and all works with `--all`. With `--sample`, all four class counts are estimated as `round(class_count_in_sample * unlinked / sampled)`, like `missed_estimate`; title lists remain the checked sample's observed titles.

**Hebrew direction (S45).** `rematch:cached --hebrew --explain` adds an `explain` object to every Hebrew skip line. It has `translator`; `original` as `{title, source}`; `english_author` as `{name, source}`; `hardcover_queries`, with at most 6 entries each shaped `{query, results, best_title, best_score}`; and `stop`, which is one of `no_original`, `no_english_author`, `no_hardcover_result`, `title_below_threshold`, `author_mismatch`, or `guard_rejected`. Without `--explain`, the output is unchanged. When `resolveMatch` finds nothing, `--hebrew` tries the dictionary title (Hebrew to English) as one more source, with the same author agreement and the S43 `nli_english_mismatch` guard; a proposal from this step has `via: "hebrew_dictionary"`. The 2026-11-22 study measured `editions: 136`, `found: 9`, `right: 0`, `wrong: 0`, and `unknown: 9`; `wrong / found` was `0 / 9 = 0`, below `0.05`.

**Author books path (S46).** In `rematch:cached`, the same check that `measure:links` uses to count a missed translation (`decideMissedTranslation` in `scripts/measure-links.ts`) is one more English-side source. It runs only after the current sources give no proposal: list the unlinked Simania books by the Hebrew author, bridge each one back through NLI or Wikidata, and propose a book with `via: "author_books"` when its original matches the English title at `>= 0.6` with the strip. The proposal still passes the author agreement and the S43 guard. Measured on 2026-11-23, `measure:links --all --sample 400` found 22 confirmed missed translations in its sample that the rematch had not linked, an estimated 97 of 2,971 works.

**Provider throttle (S46).** Every Hardcover API call from the scripts goes through one shared limiter: at most 1 request per second; on HTTP 429, wait for `Retry-After`, or 15 seconds when it is absent; retry up to 5 times. Every Wikimedia call goes through `throttledWikimediaFetch`. Measured on 2026-11-23, all 69 provider failures in `--hebrew` were rate limits: 81 Hardcover 429 errors and 10 Wikidata 429 errors.

**Guard on Hebrew side (S46).** The S43 guard does not apply to `--hebrew` proposals only if it rejected more right pairs than wrong pairs on the Hebrew side (`right > wrong`); otherwise it stays. Study A measured `checked: 35`, `right: 0`, `wrong: 34`, and `unknown: 1`. Since `0 > 34` is false, the guard stays for `--hebrew` proposals.

**Hebrew dictionary step (S46).** When `resolveMatch` finds nothing, `--hebrew` tries the dictionary title through Hardcover with the author agreement only if a study finds `right >= 3` and `wrong / (right + wrong) < 0.05`; proposals from this step use `via: "hebrew_dictionary"`. Otherwise there is no such step. Study B measured `editions: 136`, `checked: 38`, `right: 0`, `wrong: 35`, and `unknown: 3`; `wrong / (right + wrong)` was `35 / 35 = 1`, so there is no dictionary step.

**Sound lookup input (S49).** `hebrewAuthorBySound` never sends an empty or missing query. A name whose surname has no Latin letters (so no Hebrew spellings) returns `null` without any search. It never throws on its input.

**Failure accounting (S49).** Every `rematch:cached` line with `"skipped":"provider_failure"` has at least one entry in `failures`. A step that marks the work failed always records `{provider, error}` for that work, including steps after the candidate search (for example the `author_books` checks).

**Provider retry (S49).** In the operator scripts (`rematch:cached`, `measure:links`), an idempotent provider request (Wikidata API and SPARQL, NLI, Wiktionary, Simania search and book details) that times out or gets HTTP 5xx is retried once, with a timeout of 25 s, after a 1 s pause. HTTP 429 handling stays as it is. Hardcover is not retried by this rule. Edge functions keep today's behavior: the retry is off unless a script turns it on.

**Response cache (S49).** With `--cache-dir <dir>`, the operator scripts keep successful responses (HTTP 2xx, plus Wiktionary 404) of the idempotent providers in the retry rule on disk, keyed by method, URL and request body, for 7 days. A cached answer is used instead of a request. Hardcover, the database and quota checks are never cached. Without the flag, nothing changes.

**Work concurrency (S49).** `rematch:cached --concurrency <n>` (1 to 4, default 1) processes up to n works at once. Every provider host still gets at most one request in flight, with a minimum gap between request starts: Wikimedia 300 ms, Hardcover 1000 ms, Simania 250 ms, NLI 250 ms. Output lines are printed in work order and are byte-identical to `--concurrency 1` for the same provider answers. The Hardcover budget floor still stops the run.

**Run health (S49).** `npm run check:run-health -- <file>` reads a `rematch:cached` or `measure:links` output and exits non-zero when more than half of the checked works or editions are provider failures, when any recorded failure is HTTP 403 from Simania, or when the file has no summary line. The `rematch-measure.yml` jobs run it on each output, so an unusable run is red.

**Run health formats (S50).** `check:run-health` accepts all three output formats: `rematch:cached` (a `works` summary), `measure:links --all --sample` (`sampled` / `failed_in_sample`), and the default in-use `measure:links` (`unlinked_in_use` / `failed`). It is unhealthy when failures are more than half of the checked works.

**End-of-run recheck (S50).** Before printing its summary, `rematch:cached` (English and `--hebrew`) and `measure:links` run every work or edition that ended as a provider failure once more, one at a time, with the same cache. The second result replaces the first. The summary adds `rechecked: N`.

**Rematch covers the measurement (S50).** In the English pass, when a work has no proposal and no provider failure, `rematch:cached` always runs `decideMissedTranslation`, whether or not the candidate search listed books by the author. When it finds a book, that becomes the `author_books` proposal, or a skip with its reason (`author_mismatch`, `nli_english_mismatch`, `linked_elsewhere`).

**Duplicate works (S50).** When the Hebrew edition found for a work is already linked to another work with the same normalized original title and an agreeing author, the cases are:
- `rematch:cached` skips it as `linked_elsewhere` with `duplicate_of: <hardcover_id>`;
- `measure:links` classes it `duplicate_work`, counts it in `missed`, and lists it in `duplicate_titles`;
- an edition linked to a work that does **not** match is classed `linked_other_work`, counted as unknown, and listed in `linked_other_titles`, because it may be a wrong link.

**Evidence classes (S50).** `measure:links` splits the works that are neither missed nor failed by how far the independent check got:
- `no_english_author`;
- `no_hebrew_author`;
- `no_hebrew_editions`: either all existing Hebrew-name sources returned no names, the optional NLI author lookup returned zero Hebrew records, and the English author name passed the NLI name guard; or, as a fallback only when the existing result would be `no_author_books`, the English name passes that guard, its NLI author lookup has zero Hebrew records, and an NLI Hebrew-language lookup has zero records for every resolved Hebrew name. This fallback never overrides an existing result. On 300 seeded linked works, the latter test falsely settled 1 (0.33%);
- `no_author_books`: the Simania author listing was empty;
- `catalog_truncated`: the author listing hit its page cap;
- `unbridged_books`: at least one listed book got no original from any source (NLI, Wikidata, or the Simania page, S59) and remains unexplained. An unbridged book is excluded as a Hebrew original only when its Simania details have no translator and its title contains none of `מארז`, `כרכים`, `כרך`, `טרילוגיה`, `סדרה`, `קובץ`, or `אוסף`; a set or collection can be a translation without translator metadata. The work leaves this class only when every unbridged book is excluded (a bridged book to a different work is already explained). A missing provider or a details error does not exclude the book. On 300 seeded linked works treated as unlinked, this rule falsely settled 0.33%; the total including the baseline was 1.67% (at most 2%).
- `catalog_checked`: every unlinked book of the author was bridged by at least one source and none matches.

**Simania page original, third bridge (S59).** In `decideMissedTranslation`, a book that has neither an NLI nor a Wikidata original may get a third original from its Simania book page, through the optional provider `MeasureProviders.pageOriginal(simaniaId)`. Order: NLI, Wikidata, then the page, and the page is called only when the first two gave nothing, once per book. A page original matches only through the same `titleMatches` rules as the other two. Without the provider, behaviour is unchanged.
- **CLI-only wiring.** `cliOverrides()` supplies `pageOriginal` (`fetchSimaniaPage` with the honest user agent, then `pageOriginal`; 404 gives null). It is never a `runDefaults` value, so tests cannot reach the network. Page fetches go through the throttled, cached client, with a page-only minimum spacing of 1000 ms (`pageSpacingMs`); the global throttle table is unchanged.
- **Cache isolation.** The test path (`runDefaults`) never resolves the default runs cache; only the CLI entry does, via `cliOverrides()`.
- **Page errors.** A Simania book page answers one of three ways. A 404 is an empty page (no original). A 5xx is a `page_error`: the book stays unbridged for this run, one stderr line `{"warn":"simania_page_error","simania_id":<id>,"status":<status>}` is logged, the work is not `failed`, and nothing is retried. Everything else is a block: any other non-2xx (including 403 and 429), a 200 whose `<title>` elements include none containing `סימניה`, or any challenge title.
- **Block stop.** A block is not a per-work `failed`: the run stops at once, exits 3, logs `{"error":"simania_page_blocked", ...}`, writes no summary, and nothing retries.
- **Page-error stop.** The run stops with exit 5 and `{"error":"simania_page_errors","consecutive":n,"page_errors":n,"page_fetches":n}`, with no summary, when 3 consecutive page fetches were 5xx, or when `page_errors` is more than 1% of `page_fetches` (checked only from 100 page fetches on). A successful page fetch resets the consecutive count.
- **Page cap.** `--page-cap <n>` (default 3000) stops the run cleanly with exit 4 and `{"error":"page_cap_reached", ...}` when another **live** page fetch would exceed it. Spacing and the cap apply only to live fetches. A cache-fresh page (`isCachedFresh` on the book URL) costs nothing against either, and a repeat `simania_id` in one run is served from a per-run memo. The summary reports `page_fetches` (live), `page_calls` (all, including cache and memo), and `page_errors` when the provider is set.

Only `catalog_checked` and `no_english_author` count as fine. The output keeps `missed_rate_low` and `missed_rate_high`, and adds `missed_rate_strict_high`, which also counts every other evidence class as unknown except that `no_hebrew_editions` contributes its measured false-none error term instead of a full unknown. `hebrew_label_titles` lists only works whose class is the Hebrew-label one.

**Bounded provider waits (S51).** No provider wait in the operator scripts is unbounded:
- a 429 `Retry-After` wait is capped at 60 s;
- a 429 that asks for more than 60 s, or that remains after the retries, is returned to the caller as the 429 response, so the caller records a provider failure;
- no queued request waits for its host slot for more than 5 minutes; past that it fails with `host queue timeout`.

Measured on 2026-11-26 (local DB copy, `rematch:cached --concurrency 4 --cache-dir`), two full English passes hung. The S49 pass finished 4 works in its last 2 hours, at 450 of 1,767. The S50 pass, at 94 output lines, had no new requests and no new cache entries for over 25 minutes with the CPU idle. The work holding the ordered output finished in under 2 minutes when run alone. The cause: the per-host limiter waited for whatever `Retry-After` a 429 said, with no upper bound, while holding that host's queue.

**Work deadline (S51).** `rematch:cached --work-timeout <seconds>` (default 600) bounds each work in the English loop and each edition in `--hebrew`:
- a work that runs longer ends as `provider_failure` with `failures: [{provider: "deadline", error: "<seconds> s; pending: <hosts>"}]`, where `<hosts>` lists the host groups with requests still in flight or queued;
- the run continues, and the end-of-run recheck (S50) runs such works once more under the same deadline;
- output order stays deterministic.

**Sound lookup fail-fast (S51).** In `hebrewAuthorBySound`, the first failed Simania search (timeout, 5xx, network error) stops the lookup and throws. It doesn't run the remaining queries of its plan.

**Provider stats (S54).** At the end of every run, `rematch:cached` and `measure:links` print one stderr line `{"providers":{"<group>":{"requests":n,"ms":n,"queue_ms":n,"ok":n,"s4xx":n,"s429":n,"s5xx":n,"errors":n,"cache_hits":n,"stalled":n}}}`. The groups are `hardcover`, `wdqs`, `wikimedia`, `simania`, `nli` and `other`. `requests` and `ms` count network requests only: wall time from the request being queued (including the throttle wait) to the response headers. `queue_ms` is the summed time requests waited in the throttle before dispatch. `cache_hits` counts answers served from the cache. `stalled` counts calls still open after 60 s; each also logs one stderr line `{"stalled":{"group":"<group>","url":"<origin+path>","open_s":n}}`. The guard only observes. These S54 rules apply to the operator scripts only (`rematch:cached`, `measure:links` and the new scripts named here). Edge functions and `public/` do not change.

**Streaming output and resume (S54).** `--out <file>` appends one JSONL line per finished work or edition as soon as it finishes, with an added `"index"` field (its position in the selected list) and `"run_id"`. The file is flushed after every line, so a kill loses at most the works in flight. `--resume <file>` reads an earlier `--out` file of the same mode, takes `run_id` from it, skips the indices that have a final line, and appends to the same file. A line is final unless its reason is a timing class. Stdout keeps today's ordered output and summary. The end-of-run recheck (S50) runs the held works with the same `--concurrency` pool, not one at a time. Its lines replace the first ones, in `--out` as a new line with `"recheck":true`.

**Response cache v2 (S54).** The cache is on by default at `<runs dir>/cache`. `--cache-dir <dir>` moves it and `--no-cache` turns it off.
- **Hardcover:** POST requests to `api.hardcover.app` are cached, keyed by method, URL and body (never headers, so the API key never enters a key or a file). The quota check is never cached.
- **Body checks:** an answer is stored only if it passes its provider's body check:
  - Simania MCP: JSON-RPC with `result` and no `error`, and `result.isError` not true;
  - Wikidata API and SPARQL: JSON without `error`;
  - NLI SRU: XML with `searchRetrieveResponse` and no `diagnostics`;
  - Wiktionary: 200 JSON or 404;
  - Hardcover: 200 JSON without `errors`.
- **Expiry and versioning:** a non-empty answer is kept 30 days and an empty one (no results, Wiktionary 404) 7 days. Failures are never stored. Entries carry `"v":2`, and an entry with another version is a miss.
- **Stats:** the stats count hits, misses, stored and rejected per provider group.
- **Freshness probe:** `isCachedFresh(url, options)` is read-only: it never writes, deletes or bumps stats. It returns true exactly when `cachedFetch` would serve a GET of `url` with no body from cache, using the same key and TTL rules as `cachedFetch`.

**Matcher version (S54).** `matcherVersion()` is the first 12 hex digits of the SHA-256 of the contents of `scripts/rematch-cached.ts`, `scripts/measure-links.ts`, every `scripts/lib/*.ts` and every `supabase/functions/_shared/*.ts`. Files are taken in sorted path order, each prefixed with its repo-relative path with `/` separators, with CRLF normalized to LF. It is the same on Windows and Linux for the same checkout.

**Run history (S54).** The runs directory is `--runs-dir <dir>`, else the env var `BOOKNOOK_RUNS_DIR`, else `runs/` at the repo root. `runs/` is gitignored, and paths are built so they work on Windows.
- `runs.jsonl` gets one line per run: `run_id`, `mode` (`english` / `hebrew` / `measure`), `started_at`, `finished_at`, `matcher_version`, the arguments (no secrets), the summary and the provider stats.
- `history.jsonl` gets one line per final work or edition result: `run_id`, `run_at`, `mode`, `matcher_version`, `key` (`work_id`, or `simania_id` for `--hebrew`), `result` (`proposal` or the skip reason), `evidence` (English, when known), `timing` (boolean), `rechecked` (boolean), `title` / `author` when known, and for `--hebrew` `has_translator` (the edition's `translator` is non-empty).
- A dry run writes history. `--from` / `--apply` runs do not change it. Nothing is written to the database.

**Timing classes (S54).** `provider_failure` (including `provider: "deadline"`) is a timing class. Its outcome depends on host load, not on the book. History records it with `"timing":true`. It is never counted as fine, as `no_evidence` or as an evidence class. Every other skip reason is a final, deterministic result for the same provider answers and the same matcher version.

**English evidence (S54).** In the English pass, a work with no proposal and no provider failure gets `"evidence"` on its skip line, with the same classes as **Evidence classes (S50)**, from the same `decideMissedTranslation` call that **Rematch covers the measurement (S50)** already makes. With that field, a full English pass gives the evidence split without a separate `measure:links --all --sample` run.

**Stuck report (S54).** `npm run report:stuck` reads the history only (no network, no database). For each key, it uses the latest result per mode. It prints JSON:
- counts of unresolved keys by reason and evidence;
- age buckets (`<1d`, `1-7d`, `7-14d`, `14-30d`, `>30d`) from `first_seen` (the first `run_at` in history with a non-proposal result) and from `last_run`;
- the number of runs each key stayed unresolved; Hebrew keys split by `has_translator`: editions without a translator form their own group `no_translator_recorded`, which is never counted as fine or resolved (often a Hebrew original, but a missing field proves nothing);
- the top N (`--top`, default 30) longest-stuck keys, with title and author when the history line carries them.

**Incremental runs (S54).** `--incremental` selects, before `--offset` / `--limit`, only the works or editions of the mode whose latest history line:
- is missing;
- is a timing class;
- has a different matcher version;
- or is older than `--max-age-days` (default 30).

`--in-use` (English only) keeps only works with a non-dismissed `recommendations` row or a `genre_recommendations` row, the same population as `fallbackPopulationRows` in `scripts/lib/prod-db.ts`; it combines with `--incremental`. It prints `{"incremental":{"selected":n,"total":n,"why":{"new":n,"timing":n,"matcher":n,"age":n}}}` to stderr. Without the flag, nothing changes.

**Bench (S54).** `npm run bench:rematch -- --limit <n> (default 50)` runs the English dry run twice in-process on the first n works, with one cache:
- Run 1 may use the network. A work that ended in a timing class in run 1 stopped its lookup early, so part of it was never cached. Run 2 therefore skips those works (via `loadWorks`) and must be served from the cache only for the rest.
- It prints the wall time, provider stats and cache stats for each run, plus `network_in_run2` (total provider requests in run 2), `network_clean_in_run1` (requests for works that were clean in run 1; here equal to the total, because run 2 only runs clean works), `network_after_run1_failure` (informational; always 0, because those works are not run in run 2) and `run1_timing_ids` (the excluded work ids).
- It exits 1 unless `network_clean_in_run1` is 0, `differing` is empty, `compared > 0`, both runs exit 0, and both runs give identical lines for every work whose result is not a timing class.
- It never accepts `--apply` or `--from`.

**Shared matcher (A1).** Production and operator scripts share one matcher implementation under `supabase/functions/_shared/match/` (title rules, NLI names and skeleton, Simania page bridge, author agreement, link audit classifier, missed-translation decision). Scripts keep thin re-exports at their historical paths (`scripts/lib/title-rules.ts`, `nli-names.ts`, `simania-page.ts`, `page-provider.ts`, `rematch.ts`, `link-audit.ts`, and the exports in `scripts/measure-links.ts`) so existing imports stay stable. `MATCHER_VERSION` in `supabase/functions/_shared/match/version.ts` is bumped when a rule sprint changes matcher behaviour; the shared-prefix omnibus rule is matcher version 2. Nothing else under `supabase/functions/_shared/` imports `match/` until A2.

**Rematch per-work decision (A1).** `matchWork(deps): Promise<MatchResult>` in `supabase/functions/_shared/match/match-work.ts` is the single implementation of one English rematch work's decision: candidate routes, dictionary, `author_books`, author agreement, `nli_english_mismatch`, and skip-reason priority. `scripts/rematch-cached.ts` calls it from `processWork`; later relink and add-book call the same module. `MatchResult` carries `proposal` (`simania_id`, `edition`, `existed`, `via`, `status`, `book`), `skipped` (today's reason values), optional `evidence`, `failures`, optional `duplicateOf` on `linked_elsewhere`, and `route` for reporting: `"forward" | "reverse" | "dictionary"`, or `{ via: "author_books", source: "page" | "nli" | "names" }` where `source` is the bridge or name list that produced the hit (`page` when the Simania page original matched, `nli` when NLI author names drove the search, otherwise `names`). `route` is not written to today's `rematch:cached` JSON lines. `duplicateTargets` / `duplicateSimaniaIds` in `supabase/functions/_shared/match/duplicates.ts` are the run-level duplicate guard over proposal targets.

**Title rules (S55).** The canonical module is `supabase/functions/_shared/match/title-rules.ts` (re-exported from `scripts/lib/title-rules.ts`). It is pure, deterministic (no I/O) and decides whether an English work title and a candidate original title name the same single work. Shared fixtures: `tests/functions/fixtures/title-rules-cases.ts`.

```ts
type TitleVerdict = "agree" | "differ" | "unknown";
type TitleRule = "exact" | "subtitle_only" | "adaptation" | "numeral" | "omnibus" | "companion" | "shared_prefix" | "extension" | "shared_suffix" | "not_english" | "similar" | "dissimilar";
interface TitleContext { siblingTitles?: string[] }  // original_title of other works by the same author
titleNumbers(title): number[]            // sorted, unique
looksEnglish(title): boolean
titleBlock(work, candidate, ctx?): TitleRule | null   // adaptation, numeral, omnibus, companion, shared_prefix, extension, shared_suffix, in that order
sameOrSubtitle(work, candidate): "exact" | "subtitle_only" | null
titleVerdict(work, candidate, ctx?): { verdict, rule, score }
```

Decision order of `titleVerdict` (the first step that fires wins):
1. `sameOrSubtitle` gives `agree` (`exact` or `subtitle_only`). For this rule only, a `?` or `!` followed by whitespace and then a letter is also a main/subtitle boundary; the punctuation stays with the main part. A terminal `?` or `!`, or one followed by a non-letter, is not a boundary. A subtitle-only tail carries no companion phrase, omnibus marker or one-sided adaptation marker. After dropping the leading separator, a tail whose lowercased words start with `with`, `and`, `&` (read as `and`) or `plus` and contain at least one more word is an added-works tail, not a subtitle; `and other` is exempt. A series-position number may be its only extra content, with or without a marker word (`Book One`, `Volume 2`, `#3`, `Part Two`), when the other title has no number. A descriptor subtitle with an equal main is also accepted when it starts with `a` or `an`, has a companion phrase but is not about the main title, and carries no omnibus marker, adaptation word or number. Finally, `<series words> <digit or roman numeral>: <title>` agrees with `<title>` when neither `<title>` carries a number.
2. `titleBlock` gives `differ`, in order: adaptation, numeral, omnibus, companion, shared_prefix, extension, shared_suffix:
   - `adaptation`: a tail after the first title separator contains the whole-word marker `graphic novel`, `manga`, `comic` or `comics`, while the other complete title has no adaptation marker.
   - `numeral`: the titles carry conflicting numbers (digits, pure numeric ordinals such as `21st`, roman numerals, English number words next to a marker word, Hebrew ordinals, Hebrew letter numerals). Digit runs inside mixed letter-digit tokens do not count. In the same script, numbers conflict when both titles carry numbers and their sets differ, or when exactly one title carries numbers and at least one is in its main part (before the first `:`, `,`, ` - `, ` – ` or `(`). A number found only in one title's tail is a series-position marker and does not conflict with a title that has no number. A series-position digit or roman numeral immediately before `:` is likewise treated as subtitle context when the text after `:` equals the unnumbered title and neither carries another number. Across scripts it is a conflict only when both sides carry numbers and the sets differ.
   - `omnibus`: the work title is a box set, omnibus, trilogy, collection, complete series or a "books N-M" range, or it splits on "and" / "&" / "+" into parts that each match a sibling title. An omnibus only matches the same omnibus. Without sibling titles, the sibling rule never fires. The split rule (S55c) works without siblings:
     1. Split the work title at the leftmost " & ", " / ", " + " or " and " (case-insensitive) into exactly two parts.
     2. For " / " or " & ", each part needs >= 1 significant word. For " and " or " + ", one part needs >= 2 significant words and the other >= 1. A significant word is a normalised word longer than 2 characters, other than "the" and "and".
     3. The candidate agrees with a part when `sameOrSubtitle(part, candidate)` is not null, or `max(similarity(part, candidate), similarity(main(part), main(candidate))) >= 0.6`.
     4. The candidate agrees with the whole when `sameOrSubtitle(work, candidate)` is not null, or every significant word of both parts appears in the candidate.
     5. The rule returns `omnibus` when the candidate agrees with exactly one part and does not agree with the whole. For a strong ` / ` or ` & ` separator, it also returns `omnibus` when the candidate agrees with both parts, the first part has at least one significant word, the second has at least two, the parts share a word prefix, and some part has significant words beyond that prefix of which none appear in the candidate. This catches a first work bundled with a shared-prefix sequel while leaving weak separators unchanged.
     A conjunction after the first subtitle separator is not an omnibus split when the two main titles are equal. Known trade-off: a series name alone against "<series name> and the <title>" is blocked (safe direction).
   - `companion`: one title has a companion phrase that the other lacks. The phrases are exactly "history of", "companion to", "guide to", "making of", "art of" and "notes on" (case-insensitive whole words, without a leading "The"). A phrase on both sides does not count. Overlap gate: the rule fires only when every significant word of the phrase-free side appears among the words of the phrase side (the companion is about that title). It does not fire for an equal-main descriptor subtitle whose tail starts with `a` or `an` and is not about the main title.
   - `shared_prefix`: the titles share two or more leading words and both remainders are non-empty but dissimilar (similarity < 0.6), as with sibling stories or books of one series. Apostrophes are removed before words are compared. Remainders that are identical after lowercasing and stripping one trailing "s" are equal (no conflict). The `shared_suffix` spelling-variant exemption also applies to the remainders. **Language gate (S65):** build a second word list per title with the same tokenisation as normalised words but NFC (diacritics kept, no combining-mark strip), lower-cased, with the same leading-article drop and apostrophe removal. When both lists match the normalised word counts, take the differing remainders after the shared prefix. If exactly one remainder contains a non-ASCII Latin letter (`/[À-ɏḀ-ỿ]/`), the rule does not fire (the verdict may fall through to `not_english` or a later step).
   - `extension`: neither title contains a separator (`:`, `,`, `(`, ` - ` or ` – `), and the candidate's normalised words start with all the work's normalised words in order, followed by at least one extra word. Strip format tails repeatedly from the end of the extra words as whole words: "a novel", "novel", "illustrated", "edition", "unabridged", "complete". Match longer phrases before their single-word suffixes. If nothing remains, there is no conflict. If what remains is exactly "and other <word>" and that word ends in "s", there is also no conflict: the edition contains the work. Otherwise return `extension`. This is one-directional; a shorter candidate never fires it. Known trade-off: an original recorded in a longer form without a separator is blocked (safe direction).
   - `shared_suffix`: the normalised titles share k >= 2 identical trailing words, with k smaller than both word counts. The heads before that suffix must differ after lowercasing, joining and stripping one trailing "s", and their similarity must be < 0.6. Spelling-variant exemption: when the heads have the same word count and each differing word pair has both words >= 4 letters and Levenshtein distance <= 2, there is no conflict. Equal word pairs require no spelling check. **Language gate (S65):** the same diacritic-preserving word lists and non-ASCII Latin test apply to the heads before the shared suffix; when exactly one head matches, the rule does not fire.
3. A candidate that does not look English (non-Latin script, or no English function word) gives `unknown` (`not_english`). A single English word that is not an exact match is therefore `unknown` by design.
4. Otherwise `agree` (`similar`) when the score is >= 0.6 or every significant work word appears in the candidate, else `differ` (`dissimilar`). `score` is 1 for `exact` / `subtitle_only` and 0 for a block or unknown.

`titleMatches`, `decideMissedTranslation`, `decideWrongLink` and `nliEnglishMismatch` all use these rules (wired in S55-T2 and S55-T3). Callers that match titles use: blocked, then no match; else `sameOrSubtitle`, then match; else their own similarity threshold.

The `measure:links --wrong` summary keeps `n`, `agree`, `differ`, `unknown` and `differ_titles`, and also reports `wrong_link_unknown` (the `unknown` count), `wrong_rate_low` (`differ / n`) and `wrong_rate_high` (`(differ + unknown) / n`). Rates are rounded to four decimals and are zero when `n` is zero.

New skip reason `dictionary_unconfirmed` (S55-T3): a dictionary-only proposal is kept only when the NLI original of the edition is `exact` or `subtitle_only` against the work title. Otherwise the work is skipped with this reason. It is final (not a timing class) and is never counted as a fix.

No specific book may appear in code, tests, fixtures, config or the database: no real title, id or author name, and no allow-list or deny-list. Every rule is a general class, and fixtures use invented values.

**Dictionary last resort (S39).** Applies only in `rematch:cached`, and only for a work where every other step gave no proposal and no provider failed.
- **Scoring.** The candidates are the author's unlinked Hebrew books that the reverse step listed. Each candidate title is scored by Wiktionary glosses of its Hebrew words (`en.wiktionary.org/api/rest_v1/page/definition/<word>`, Hebrew sections only). Each word is also tried without a leading `ה ו ב ל מ ש כ` and without a plural suffix. The score is the share of the English title's content words that appear in the glosses.
- **Accepting.** A book is proposed only when its score is `>= 0.5` and strictly higher than every other candidate's. It gets `via` `dictionary` and the new `resolve_status` `dictionary`, linked to the work itself.
- A Wiktionary failure counts as a provider failure.
- Measured on prod 2026-11-21: tested on 10 English-only works with known Hebrew editions that no bridge finds, each work's title ranked against that author's unlinked Hebrew books. 5 were linked correctly (`עשב` Grass, `רזה` Thinner, `נערי ניקל` The Nickel Boys, `נערת הקפיץ` The Windup Girl, `האזור המת` The Dead Zone), 0 wrong, 5 got no link.

## View models

### `BookCard`

No external-site URL is included.

| Field | Type | Exact source |
|---|---|---|
| `simania_id` | `number` | `editions.simania_id` (negative for an English edition) |
| `english_edition` | `boolean` | `simania_id < 0` |
| `work_id` | `string \| null` | `editions.work_id` |
| `resolve_status` | `ResolveStatus` | `editions.resolve_status` |
| `title` | `string` | `editions.title` |
| `author` | `string \| null` | `editions.author` |
| `translator` | `string \| null` | `editions.translator` |
| `publisher` | `string \| null` | `editions.publisher` |
| `series` | `string \| null` | `editions.series` |
| `category` | `string \| null` | `editions.category` |
| `year` | `number \| null` | `editions.year` |
| `pages` | `number \| null` | `editions.pages` |
| `description` | `string \| null` | `editions.description` |
| `cover_url` | `string \| null` | `editions.cover_url` |
| `simania_rating` | `number \| null` | numeric `editions.simania_rating` serialized as number |
| `simania_rating_count` | `number \| null` | `editions.simania_rating_count` |
| `shelf_id` | `string \| null` | caller's `shelf_books.shelf_id`, else null |
| `shelf_name` | `string \| null` | joined `shelves.name`, else null |
| `shelf_kind` | `ShelfKind \| null` | joined `shelves.kind`, else null |
| `position` | `number \| null` | caller's `shelf_books.position`, else null |
| `added_at` | `string \| null` | caller's `shelf_books.added_at`, else null |
| `finished_at` | `string \| null` | caller's `shelf_books.finished_at`, else null |
| `rating` | `number \| null` | caller's `shelf_books.rating`, else null; unused by scoring. On the reader's own shelves, a tile with a non-null rating shows it as a row of 5 small stars just above the cover (in the row's top padding, as wide as the cover, `rating` filled from the right); an unrated tile shows nothing |

### `GenreShelf` and `GenreBook`

`GenreShelf` is `{ genre_key, genre, pinned, books }` ordered by `shelf_position` (`pinned` is true when the caller's `genre_preferences` pins that key; an empty pinned shelf from "Reading them" has `books: []`); `books` ordered by `position`. `GenreBook`: `work_id`; `hardcover_id` = `works.hardcover_id`; `simania_id` = stored `genre_recommendations.simania_id`, except null when the joined edition has a `work_id` key whose value differs from the row's `work_id` (stale snapshot after relink; the stored row is unchanged); `title` = edition title, else `works.original_title`; `author` = edition author, else `works.original_authors` joined with `, ` (null if empty); `cover_url` = edition cover, else `works.hardcover_cover_url`; `english_only` = `simania_id === null`; when the pairing is stale, title, author and cover use the work fields as for English-only; when the edition object has no `work_id` key the row renders as before; `because` = `genre_recommendations.because`; `because_titles` = the exact edition title for each `because` ID, same order, unknown IDs skipped (the same lookup as `RecommendationCard.because_titles`).

### `RecommendationCard`

| Field | Type | Exact source / computation |
|---|---|---|
| `work_id` | `string` | `recommendations.work_id` |
| `hardcover_id` | `number` | `works.hardcover_id` |
| `simania_id` | `number \| null` | `recommendations.simania_id`, except null when the joined edition has a `work_id` key whose value differs from the row's `work_id` (stale snapshot after relink; the stored row is unchanged) |
| `title` | `string` | edition title; English-only `works.original_title` |
| `author` | `string \| null` | edition author; English-only authors joined with `, `, null if empty |
| `cover_url` | `string \| null` | edition cover; English-only `works.hardcover_cover_url` |
| `score` | `number` | `recommendations.score` |
| `because` | `number[]` | `recommendations.because` |
| `because_titles` | `string[]` | exact edition title for each `because` ID, same order |
| `shared_tags` | `string[]` | `recommendations.shared_tags` |
| `dismissed` | `boolean` | `recommendations.dismissed` |
| `generated_at` | `string` | `recommendations.generated_at` |
| `english_only` | `boolean` | `simania_id === null` (including after a stale pairing is mapped to null) |
| `can_add` | `boolean` | always `true`: a card with `simania_id` is added with that edition; an English-only card is added as its English edition with `add-book { hardcover_id }` |
| `hebrew_hint` | `HebrewHint \| null` | English-only cards only: the bridge's Hebrew title for the browser's Simania match; not stored |
| `hebrew_author` | `string \| null` | English-only cards only: the author's Hebrew name for the browser's Simania author search; not stored |

## Web modules and ownership

Each native screen module exports `mount(root, ctx)`, with an `HTMLElement` root and `{ api, data, router, card }`. It renders inside root, installs only its listeners, and may return cleanup; the router calls cleanup before another route. Pure ordering/mapping/debounce helpers are named exports with no DOM access at import.

Routes are exactly `#library`, `#recs`, `#removed`, `#genres`, `#search`, `#settings`, `#invite`, `#fix`, `#login`. Empty/unknown authenticated routes redirect to library; unauthenticated routes redirect to login. `public/js/contract.js` owns `SHELF_KINDS`, function names, routes, and RPC names/parameter names.

| Lane | Exclusive files after shell creation |
|---|---|
| S1-T4 shell/library/card | `index.html`, `css/base.css`, shared CSS stubs, `assets/**`, `js/config.js`, `api.js`, `data.js`, `router.js`, `library.js`, `card.js`, `main.js`; creates later JS stubs only |
| S1-T6 login/settings | `js/auth.js`, `settings.js`, `css/auth.css`, `settings.css` |
| S1-T7 recommendations | `js/recs.js`, `css/recs.css` |
| S1-T8 add/search | `js/add-book.js`, `css/add-book.css` |
| S1-T9 first-run/PWA | `js/first-run.js`, `css/first-run.css`, `manifest.webmanifest`, `icons/**` |

Feature lanes do not edit shared routing, data access, `index.html`, or other lanes' files. UI is RTL Hebrew, supports keyboard/touch, has loading/error states, rolls back failed optimistic writes, and respects reduced motion.

**Swipe to close the book card (phone only).** At the phone layout (`max-width: 640px`, where the card is a bottom sheet) with touch input: when the card is scrolled to its top and a touch starts on the card and moves downward, the sheet follows the finger. On release, it closes through the card's normal close if the drag passed 90px or was a quick flick (at least 0.5 px/ms over at least 30px); otherwise it springs back. A drag that starts while the card is scrolled down just scrolls, as now. Taps, the shelf select, star ratings and horizontal moves are unaffected. There is no swipe on wider layouts or with a mouse. With reduced motion, the spring-back and close are immediate.

**Hebrew author names (S57p).** `scripts/lib/hebrew-names.ts` is the single implementation of how an English author's Hebrew names are resolved, with no I/O of its own (everything comes in through its deps). `pickUnknownAuthors` chooses the authors that need Wikidata: no author row, a row whose `wikidata_checked_at` is older than 30 days, or a never-checked row without a Hebrew name. `resolveHebrewNames(name, deps)` returns, in order: the DB Hebrew names (non-`wikidata` sources first); then the strict Wikidata label (`strictLabel`, when provided); then this run's Wikidata batch answers, de-duplicated with them; and only if all are still empty, `soundNames`. An empty name gives `[]`. `rematch:cached` and `measure:links` both use this module (wiring `wikidataHebrewAuthorStrict` at the CLI entrypoint). `wikidataHebrewAuthors` checks that each matched person is a writer (`wdt:P106/wdt:P279* wd:Q36180` or `wd:Q482980` or `wd:Q214917`, a `wdt:P800` notable work whose direct `wdt:P31` is in `WORK_TYPES`, or being the `wdt:P50` author of an item whose direct `wdt:P31` is in `WORK_TYPES`), keeping persons with no `P106` at all and dropping rows where `writer` is `"false"`. The authored-item arm deliberately uses direct `wdt:P31`: a live probe of 100 names produced identical verdicts to `wdt:P31/wdt:P279*`, while taking 6.6 seconds instead of 44.4 seconds.

**Measure parity (S57p).** `measure:links` counts unlinked works the way the rematch finds them. Names: `MeasureProviders.hebrewNames` takes precedence over `hebrewAuthor` (a non-empty answer becomes `[answer]`, null becomes `[]`); by default `main` builds `hebrewNames` from `scripts/lib/hebrew-names.ts` (the same module rematch uses), in this order: stored names, strict Wikidata, batched Wikidata, then sound. Only when that resolved list is still empty may the optional NLI author source run. With names, `decideMissedTranslation` scans each name in order (same `authorQuery`, 300-offset paging and `truncated` logic, book filter `similarity(name, book.author) >= 0.6 || sameAuthorSkeleton(name, book.author)`) and unions the books by `simania_id`; a book keeps the first name it was found under, and that name goes to `nliOriginal`. The default name resolver uses a read-only `sqlAuthorStore` whose write methods are no-ops, one `wikidataHebrewAuthors` batch for the unknown first authors of the checked works, `hebrewAuthorBySound` for sound, and a per-run memo. Measure never writes to the database. Acceptance of a bridged original is `titleMatches` from `scripts/lib/rematch.ts` (`titleBlock`, then `sameOrSubtitle`, then similarity `>= 0.72` on the full or stripped titles), not the earlier 0.6 check. The `wikidata_he` route and the `wikidataOriginal` bridge are measure-only, pending a precision review. With the opt-in `withName`, a missed decision (and an `existing`-route `classifyUnlinkedWork` decision) carries `hebrewName`, and `main` adds `hebrew_name` to the per-work output line when present; without it every shape is unchanged.

**NLI author names (S61).** The optional CLI-only NLI lookup queries `alma.creator all "<clean English name>" AND alma.language==heb`. It derives a Hebrew name only from translated records with a Hebrew `100` heading: one record is sufficient; otherwise the most frequent heading must have at least a 60% majority; the heading must have at least `min(2, English word count)` words and pass the sound check. It then produces up to eight stable one- and two-step plene/defective spelling variants. The existing sources (stored, strict Wikidata, batched Wikidata, sound) always run first, and NLI runs only if they all return no name. The English name guard rejects initials and the suffixes `Jr.`, `Sr.`, `II`, and `III` before a zero-record answer can become `no_hebrew_editions`. If every full-name query for NLI-derived variants accepts zero books, each variant gets one surname-only query (its last word), using the same paging and truncation rules and accepting only `sameAuthorSkeleton(fullName, book.author)`; a truncating fallback can never be `catalog_checked`. Provider errors are always `failed`, never a negative. `missed_rate_low` and `missed_rate_high` are unchanged. The strict headline is `missed_rate_strict_high = (the previous strict numerator + NO_HEBREW_EDITIONS_FALSE_NONE * no_hebrew_editions) / population`, rounded as before, where `NO_HEBREW_EDITIONS_FALSE_NONE = 0.0276`. The factor is the 2026-12-01 Gate 1 95% upper bound of the measured false-"none" rate on 708 known-translated authors and must be re-measured whenever that gate reruns. Pseudonyms are a known residual covered by this error term.

**Stripped-initials NLI-zero evidence (S87).** This is fallback only in the no-name branch: no Hebrew author name was resolved, the English NLI lookup returned no derived names and zero Hebrew-language records, and `nameGuardOk` failed. `stripNameInitials` splits on whitespace, trims leading/trailing commas and semicolons from tokens, removes dotted initials, single letters and the case-insensitive suffixes `jr`, `sr`, `ii`, `iii` (with optional final period), and joins the remaining tokens with single spaces. If non-empty and different from the cleaned English query, the stripped name gets at most one additional query through the existing memoised NLI author provider. Zero records settles `no_hebrew_editions`; an empty or unchanged query, positive records, or a thrown fallback lookup keeps `no_hebrew_author` without marking the work failed. This optional lookup is an exception to the provider-error behavior above. It never overrides or reorders an existing result, and never uses returned names to create links or proposals. The names path, guarded zero-record rule, S86 `no_author_books` fallback, evidence order, sound checks and matcher version stay unchanged. Planner validation on 2026-12-08 found 0/55 false negatives among linked authors failing `nameGuardOk`: all 55 stripped queries returned records.

**Shared measure providers (S64).** The page provider and the NLI author memo live in `scripts/lib/page-provider.ts` and are shared with `rematch:cached`.

**Rematch page and NLI bridges (S64).** `rematch:cached` reuses measure's two extra providers for its `author_books` route, CLI-only (`cliOverrides()` supplies `pageOriginal` and `nliAuthor`; `runDefaults` never does, so tests never reach the network). The Simania page original is the third bridge through `createPageProvider` (live-fetch cap `--page-cap <n>`, default 3000, 1000 ms spacing, per-run memo, cached pages free and counted only when a cache dir is resolved); NLI author names run through `createNliAuthorMemo` only after every other name source is empty. `decideMissedTranslation` gets the full `hebrewNames` list, as measure does. The author check is unchanged (`authorAgreesWithWork`); when the names came from NLI, the Hebrew names searched (`names`, `nliDerived: true` on a `withBook` decision) are added to the known names for that check. A page block, cap or 5xx streak stops the run with no retry, in `--apply` before any later work is applied: the run record gets `stopped: "simania_page_blocked" | "page_cap_reached" | "simania_page_errors"` plus `last_index`, the measure error line is logged, and the exit code is `6`, `7` or `8`. With the deps set, the summary adds `page_fetches`, `page_calls`, `page_errors` and `nli_author_calls`. Without them every result is unchanged.

**Rematch author_books after dictionary (S65).** An unconfirmed dictionary pick no longer blocks the `author_books` step: `decideMissedTranslation` still runs when there is no proposal, no provider failure and no `linked_elsewhere`, even if the dictionary route left an unconfirmed candidate. The dictionary pick stays unapplied (never becomes a proposal). Skip reason `dictionary_unconfirmed` still outranks `author_mismatch` when `author_books` also finds nothing. `measure:links` and `decideMissedTranslation`'s return shape are unchanged.

**Rematch skeleton author on searched names (S65).** In the `author_books` author check only, after the usual `authorAgreesWithWork` rule (including S64 NLI-derived names in `knownNames`), the edition author also passes when some `authorVariants` of the edition author is skeleton-equal (`sameAuthorSkeleton`, S61 fold) to a name in the union of (a) every Hebrew name list returned by the `hebrewNames` wrapper rematch passes into `decideMissedTranslation` for that work, recorded as the step runs, and (b) `decision.names` when `decision.nliDerived` is true. Forward, reverse and dictionary author checks are unchanged. Rematch wraps only the providers it passes into `decideMissedTranslation`; `measure:links` does not record searched names.
