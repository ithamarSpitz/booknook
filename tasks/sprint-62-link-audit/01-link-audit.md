---
id: S62-T1
stage: 1
model_class: hard_worker
timeout_minutes: 60
review: true
allow_protected: true
depends_on: []
allowed_paths:
  - scripts/lib/link-audit.ts
  - scripts/link-audit.ts
  - tests/functions/link-audit.test.ts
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

Some existing links (`public.editions.work_id` → `public.works`) are wrong in ways the title rules can't see:
- A same-title book by **another author** is linked to the work. It passes the title rules `exact`.
- An **adaptation** work (graphic novel) is linked to the original novel's Hebrew edition. It passes `subtitle_only` / `similar`.
- A **non-Hebrew** Simania edition is linked through the fuzzy route.

The Gate 1 side findings show all three (`runs/nli-gate1/link-findings.md`).

This task adds a **read-only audit**: a pure classifier plus a CLI that reads every link and writes a **suspect list to a file**. It changes no data and no matching rule.

Operator decisions (2026-12-01), quoted:
- "Author check: the NLI `100 $9=heb` heading of the linked edition against ALL of the work's `original_authors`, using the skeleton, plus the current title rules."
- "Output: a suspect list in runs/ only. Any unlink goes to the user as a decision."
- On the adaptation markers: "a generic list ("graphic novel", "adaptation", "adapted", "manga", "comic") makes a match not subtitle_only. Run the blast first."

## The blast (run by the planner before staging) and why this task changes no title rule

The blast is `runs/s62-blast/` (read-only, cache-only, over all 1235 current links and 1481 bridge originals).
- **Scale:** only 4 of 3047 works carry a marker. Exactly **1 link** is `subtitle_only` with a marker on one side, from 2 sources (NLI and WD). None of the S60/S61 new missed has a marker.
- **Not subtitle_only doesn't change any result:** that link's similarity is 0.667, so `titleVerdict` would still say `agree` (rule `similar`).
- **A block conflicts with an existing approved test:** `title-rules.test.ts` → "extension strips whole format tails repeatedly before the plural exemption" asserts that `"<X> Graphic Novel"` is **not** blocked against `"<X>"` (S55c treats "graphic novel" as a format tail).

So under the standing rule, this task does **not** touch `title-rules.ts`. The marker is an **audit flag** only (rule 3 below). Changing the matching rule stays a separate operator decision.

## HARD RULE (acceptance criterion)

No specific book may appear in code, tests or config:
- no real titles (English or Hebrew);
- no Simania or Hardcover ids;
- no author names;
- no allow-lists or deny-lists.

The marker words are a generic format vocabulary, not a book list. Fixtures are invented. `python3 /home/ubuntu/operator/s55-check-diff.py` must exit 0.

**Standing rule:** If the spec conflicts with an existing test, STOP and report. Don't change rules to make a test pass.

## The classifier (`scripts/lib/link-audit.ts`, pure)

`auditLink(input): { suspect: boolean; reasons: Reason[]; heading: string | null; heading_source: "nli" | "simania" | null }`

`input` holds:
- the work's `original_title` and `original_authors` (**all** of them);
- the edition's Hebrew `title` and `author` (Simania);
- the bridge answers `nli` (`{ title, author, versoAuthor? } | null`, the `Bridge` from `nliOriginal`) and `wd` (`{ title } | null`);
- `storeNames: Record<englishAuthor, string[]>`, the Hebrew names the author store has for each original author (may be empty).

Reasons, all deterministic:
1. **`non_hebrew_edition`:** the edition's `title` **and** `author` contain no Hebrew letter.
2. **`author_mismatch`:** a Hebrew heading exists and **no** original author agrees with it.
   - **The heading:** `nli.author` when it contains a Hebrew letter (the NLI record's first creator). Otherwise the edition's Simania `author`, when that is Hebrew. Otherwise there's no heading and no author verdict.
   - **An original author `a` agrees** when any of these holds:
     - `soundAgrees(heading, a)` (from `scripts/lib/nli-names.ts`);
     - `sameAuthorSkeleton(heading, n)` for some `n` in `storeNames[a]`;
     - `nli.versoAuthor` is present and `sameLatinName(versoAuthor, a)`: the last words are equal after lower-casing and diacritic removal, and so are the first words when both have ≥ 2 words.
   - Empty or blank original authors are skipped. If there are none, there's no author verdict.
3. **`adaptation_marker`:** the marker regex `\b(graphic\s+novel|adaptation|adapted|manga|comics?)\b` (case-insensitive) matches the work's `original_title` but **no** bridge original, or the other way round.
4. **`title_differ`:** at least one bridge original (NLI or WD) exists, and **none** gets `titleVerdict(work.original_title, original, ctx).verdict === "agree"`, with `ctx` as measure builds it.
   - With no bridge original, the info flag is **`no_original`**. That isn't a suspect by itself.

`suspect` is true when any of reasons 1–4 holds.

## The CLI (`scripts/link-audit.ts`)

- **Run:** `deno run … scripts/link-audit.ts --out <file> [--cache-dir <dir> | --no-cache] [--runs-dir <dir>]`.
  - Read the DB only through `openProdDb({ readOnly: true })`.
  - Load every link, the editions with `simania_id > 0` and a `work_id`, with their works.
  - Read `storeNames` through `sqlAuthorStore(sql).find` (reads only).
- **Providers:** `nliOriginal(edition.title, edition.author)` and `wikidataOriginal(edition.title)` (bridges.ts).
  - They go through the same throttled client and provider cache as measure: `applyCliProviderPolicy`, and `cachedFetch` with the runs cache by default.
  - No Simania page fetches.
  - A provider error marks that link `failed`, with the error message. It's never a suspect and never a pass.
- **Output:**
  - one JSON line per link to `--out`: work id and title, all authors, simania_id, Hebrew title and author, the bridge originals, the heading and its source, and `reasons`;
  - a final summary to stdout: counts per reason, suspects, failed and links.
- **Exit:** 0 on completion.
- **No writes:** nothing to the DB, no proposal file, no `--apply`. Only the `--out` file and the provider cache are written.
- **Wiring for tests:** `main(args, deps)` takes injectable deps, the same pattern as measure. The default providers are wired at the CLI entry only, so no test can reach the network or the real runs cache.

## Tests (`tests/functions/link-audit.test.ts`; invented fixtures, stubbed deps only)

- **Author:**
  - An invented Hebrew heading that sounds like the second of three Latin authors → agrees. This is the author-order case: all authors count.
  - An unrelated invented heading → `author_mismatch`.
  - A `storeNames` skeleton match (plene vs defective) → agrees.
  - A `versoAuthor` match → agrees.
  - With no Hebrew heading from either source → no author verdict.
- **Non-Hebrew:** a Latin-only edition title and author → `non_hebrew_edition`.
- **Marker:**
  - An invented work `"<X>: The Graphic Novel"` with original `"<X>"` → `adaptation_marker`.
  - The same marker on both sides → no flag.
  - A work without a marker → no flag.
- **Title:** an invented differing original → `title_differ`. No originals → `no_original`, not suspect.
- **CLI:**
  - Stubbed DB rows and providers → the out lines and summary counts.
  - A provider throw → `failed`, not suspect.
  - No DB write function is ever called.
  - The default deps include no network provider and no real cache dir.

All existing tests pass unedited.

## Contract

Add a short **Link audit (S62)** paragraph:
- read-only;
- the four reasons and the heading source order;
- output to a file only;
- any unlink is a user decision.

# Acceptance criteria

1. The audit is read-only and the classifier is as specified. No title rule or matching code changes.
2. All existing tests pass unedited. The HARD RULE check exits 0, and all verification commands pass.
3. Post-merge, run by the planner: the audit over all links into `runs/s62/`. The report gives:
   - counts per reason;
   - the 5 Gate 1 link findings as a sanity check. Expected: DeMott **not** an author suspect, because all authors count; Nesti `adaptation_marker`; Okorafor and Brooke `author_mismatch`; Burke `non_hebrew_edition`.
   - a manually checked sample of the suspects;
   - the suspect list for the user's decision.
