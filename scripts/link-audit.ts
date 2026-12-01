import type { Sql } from "npm:postgres@3.4.5";
import {
  nliOriginal,
  wikidataOriginal,
} from "../supabase/functions/_shared/bridges.ts";
import {
  type AuthorStore,
  nameKey,
} from "../supabase/functions/_shared/authors.ts";
import { sqlAuthorStore } from "./lib/author-store.ts";
import {
  type AuditBridge,
  auditLink,
  type InfoFlag,
  type Reason,
} from "./lib/link-audit.ts";
import { openProdDb } from "./lib/prod-db.ts";
import { cachedFetch } from "./lib/provider-cache.ts";
import { cacheDir } from "./lib/run-dirs.ts";
import { applyCliProviderPolicy } from "./rematch-cached.ts";

const USAGE =
  "Usage: link-audit.ts --out <file> [--cache-dir <dir> | --no-cache] [--runs-dir <dir>]";

export interface LinkedEdition {
  work_id: string;
  original_title: string;
  original_authors: string[];
  simania_id: number;
  title: string;
  author: string | null;
}

export function loadLinks(sql: Sql): Promise<LinkedEdition[]> {
  return sql<LinkedEdition[]>`
    select w.id as work_id, w.original_title, w.original_authors,
      e.simania_id, e.title, e.author
    from public.editions as e
    join public.works as w on w.id = e.work_id
    where e.simania_id > 0 and e.work_id is not null
    order by e.simania_id
  `;
}

export async function loadSiblingTitles(
  sql: Sql,
  englishAuthor: string,
  workTitle: string,
): Promise<string[]> {
  const rows = await sql<{ original_title: string }[]>`
    select original_title from public.works
    where ${englishAuthor} = any(original_authors)
      and original_title <> ${workTitle}
    order by original_title
    limit 200
  `;
  return rows.map((row) => row.original_title);
}

interface Providers {
  nliOriginal: (title: string, author: string) => Promise<AuditBridge | null>;
  wikidataOriginal: (title: string) => Promise<{ title: string } | null>;
}

export interface RunDeps {
  openProdDb: typeof openProdDb;
  loadLinks: typeof loadLinks;
  loadSiblingTitles: typeof loadSiblingTitles;
  authorStore: (sql: Sql) => AuthorStore;
  providers?: Providers;
  resolveCacheDir: (
    args: string[],
    env: { get(name: string): string | undefined },
  ) => string | null;
  writeOutput: (path: string, contents: string) => Promise<void>;
  log: (message: string) => void;
  error: (message: string) => void;
}

async function writeOutput(path: string, contents: string): Promise<void> {
  const normalized = path.replace(/\\/g, "/");
  const slash = normalized.lastIndexOf("/");
  if (slash > 0) {
    await Deno.mkdir(normalized.slice(0, slash), { recursive: true });
  }
  await Deno.writeTextFile(path, contents);
}

export const runDefaults: RunDeps = {
  openProdDb,
  loadLinks,
  loadSiblingTitles,
  authorStore: (sql) => sqlAuthorStore(sql),
  providers: undefined,
  resolveCacheDir: () => null,
  writeOutput,
  log: console.log,
  error: console.error,
};

function parseArgs(args: string[]): { out: string } | null {
  let out: string | undefined;
  let cache = false;
  let noCache = false;
  let runs = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--out" && out === undefined && args[i + 1]) out = args[++i];
    else if (arg === "--cache-dir" && !cache && args[i + 1]) {
      cache = true;
      i++;
    } else if (arg === "--no-cache" && !noCache) noCache = true;
    else if (arg === "--runs-dir" && !runs && args[i + 1]) {
      runs = true;
      i++;
    } else return null;
  }
  return out && !(cache && noCache) ? { out } : null;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const COUNTED_REASONS = [
  "non_hebrew_edition",
  "author_mismatch",
  "adaptation_marker",
  "title_differ",
  "no_original",
] as const satisfies readonly Reason[];

export async function main(
  args: string[] = Deno.args,
  overrides: Partial<RunDeps> = {},
): Promise<number> {
  const options = parseArgs(args);
  const deps = { ...runDefaults, ...overrides };
  if (!options || !deps.providers) {
    deps.error(USAGE);
    return 2;
  }

  const originalFetch = globalThis.fetch;
  const resolvedCache = deps.resolveCacheDir(args, Deno.env);
  if (resolvedCache) {
    globalThis.fetch = cachedFetch(originalFetch, { dir: resolvedCache });
  }
  let sql: Sql | null = null;
  try {
    sql = await deps.openProdDb({ readOnly: true });
    const links = await deps.loadLinks(sql);
    const store = deps.authorStore(sql);
    const stored = new Map<string, string[]>();
    for (
      const author of new Set(links.flatMap((link) => link.original_authors))
    ) {
      const clean = String(author ?? "").trim();
      if (!clean || stored.has(clean)) continue;
      const found = await store.find("en", nameKey(clean));
      stored.set(
        clean,
        (found?.names ?? []).filter((row) => row.lang === "he").map((row) =>
          row.name
        ),
      );
    }

    const counts = Object.fromEntries(
      COUNTED_REASONS.map((reason) => [reason, 0]),
    ) as Record<(typeof COUNTED_REASONS)[number], number>;
    const infoCounts: Record<InfoFlag, number> = {
      nli_record_author_differs: 0,
      title_unknown: 0,
    };
    let suspects = 0;
    let failed = 0;
    const lines: string[] = [];
    for (const link of links) {
      let nli: AuditBridge | null = null;
      let wd: { title: string } | null = null;
      let providerFailure: string | null = null;
      try {
        nli = await deps.providers.nliOriginal(link.title, link.author ?? "");
        wd = await deps.providers.wikidataOriginal(link.title);
      } catch (error) {
        providerFailure = message(error);
      }
      const base = {
        work_id: link.work_id,
        original_title: link.original_title,
        original_authors: link.original_authors,
        simania_id: link.simania_id,
        title: link.title,
        author: link.author,
        nli,
        wd,
      };
      if (providerFailure !== null) {
        failed++;
        lines.push(JSON.stringify({
          ...base,
          suspect: false,
          heading: null,
          heading_source: null,
          reasons: [],
          failed: providerFailure,
        }));
        continue;
      }
      const storeNames = Object.fromEntries(
        link.original_authors.map((
          author,
        ) => [author.trim(), stored.get(author.trim()) ?? []]),
      );
      const englishAuthor = link.original_authors?.[0]?.trim() ?? "";
      const siblingTitles = englishAuthor &&
          /\s(?:and|&|\+)\s/i.test(link.original_title)
        ? await deps.loadSiblingTitles(
          sql,
          englishAuthor,
          link.original_title,
        )
        : [];
      const result = auditLink({
        work: link,
        edition: link,
        nli,
        wd,
        storeNames,
        siblingTitles,
      });
      if (result.suspect) suspects++;
      for (const reason of result.reasons) {
        if (reason in counts) {
          counts[reason as (typeof COUNTED_REASONS)[number]]++;
        } else if (
          reason === "nli_record_author_differs" || reason === "title_unknown"
        ) {
          infoCounts[reason]++;
        }
      }
      lines.push(JSON.stringify({ ...base, ...result }));
    }
    await deps.writeOutput(
      options.out,
      lines.length ? `${lines.join("\n")}\n` : "",
    );
    deps.log(
      JSON.stringify({ ...counts, suspects, failed, links: links.length }),
    );
    deps.log(JSON.stringify({ info: infoCounts }));
    return 0;
  } finally {
    globalThis.fetch = originalFetch;
    await sql?.end();
  }
}

if (import.meta.main) {
  applyCliProviderPolicy();
  try {
    Deno.exit(
      await main(Deno.args, {
        providers: { nliOriginal, wikidataOriginal },
        resolveCacheDir: (args, env) => cacheDir(args, env),
      }),
    );
  } catch (error) {
    console.error(message(error));
    Deno.exit(1);
  }
}
