import postgres, { type Sql } from "npm:postgres@3.4.5";
import {
  auditLink,
  type Reason,
} from "../supabase/functions/_shared/match/audit.ts";
import { nameKey } from "../supabase/functions/_shared/authors.ts";
import {
  nliHebrew,
  nliOriginal,
  wikidataHebrewAuthors,
  wikidataHebrewAuthorStrict,
  wikidataHebrewLookup,
  wikidataOriginal,
  wikidataOriginals,
  wiktionaryGlosses,
} from "../supabase/functions/_shared/bridges.ts";
import {
  type ProviderFailure,
  resolveMatch,
} from "../supabase/functions/_shared/catalog.ts";
import {
  type HardcoverBook,
  hardcoverHebrewEdition,
} from "../supabase/functions/_shared/hardcover.ts";
import {
  matchWork,
  type MatchWorkDeps,
} from "../supabase/functions/_shared/match/match-work.ts";
import { MATCHER_VERSION } from "../supabase/functions/_shared/match/version.ts";
import type { EditionRow } from "../supabase/functions/_shared/types.ts";
import {
  bookDetails,
  fetchEditionDetails,
  searchBooks,
} from "../supabase/functions/_shared/simania.ts";
import { defaultHebrewHint } from "../supabase/functions/recommendations/index.ts";
import { matchHebrewBook, simaniaIdOf } from "../public/js/simania.js";
import { hebrewAuthorBySound } from "../supabase/functions/_shared/author-sound.ts";
import { sqlAuthorStore } from "./lib/author-store.ts";
import { pickByDictionary } from "./lib/dictionary.ts";
import { hardcoverDailyRemaining } from "./lib/hardcover-budget.ts";
import { openProdDb, prodDbConfig, readEnvFile } from "./lib/prod-db.ts";
import { confirmCandidate, findCandidates } from "./lib/rematch.ts";
import {
  createNliAuthorMemo,
  createPageProvider,
  DEFAULT_PAGE_CAP,
  fetchPageOriginal,
  PAGE_SPACING_MS,
} from "./lib/page-provider.ts";
import { fetchNliAuthor } from "./lib/nli-names.ts";
import { nliHebrewRecordCount } from "../supabase/functions/_shared/match/nli-names.ts";
import { statsSession } from "./lib/provider-stats.ts";
import { cachedFetch, isCachedFresh, newStats } from "./lib/provider-cache.ts";
import { cacheDir as resolveCacheDir, runsDir } from "./lib/run-dirs.ts";
import { simaniaPageUrl } from "./lib/simania-page.ts";
import { serviceCatalogDb } from "./recheck-links.ts";
import {
  brakeReason,
  buildRelinkPlan,
  createRelinkBudgetTracker,
  type RelinkBudgetTracker,
  type RelinkPlanResult,
  type RelinkPlanRow,
  type RelinkWork,
  UNLINK_RULES,
} from "./lib/relink-plan.ts";
import { classifyUrl } from "./lib/provider-stats.ts";
import {
  type HostLimitedFetchOptions,
  RETRY_WAIT_CALLBACK,
  throttledWikimediaFetch,
} from "./lib/provider-throttle.ts";

const USAGE =
  "Usage: relink:run [--mode dry|live] [--out <dir>] [--dry-artifact <path>] [--min-hardcover <n>] [--page-cap <n>] [--limit <n>] [--incremental|--no-incremental]";
export const EXIT_REFUSED = 2;
export const EXIT_BUDGET = 4;
export const EXIT_BRAKE = 9;

export type EnvReader = { get(name: string): string | undefined };

export type LiveCredentials = {
  user: string;
  password: string;
  host?: string;
};

export interface LiveCredentialDeps {
  env: EnvReader;
  readEnvFile: typeof readEnvFile;
  error: (message: string) => void;
}

export function resolveLiveCredentials(
  deps: LiveCredentialDeps,
): LiveCredentials | null {
  if (deps.env.get("RELINK_MODE") !== "live") {
    deps.error(
      "Live relink requires RELINK_MODE=live, RELINK_DB_USER and RELINK_DB_PASSWORD.",
    );
    return null;
  }

  const envUser = deps.env.get("RELINK_DB_USER")?.trim();
  const envPassword = deps.env.get("RELINK_DB_PASSWORD")?.trim();
  const envHost = deps.env.get("TORIMITOR_DB_HOST")?.trim();
  let fileValues: Record<string, string> = {};
  const envFile = deps.env.get("BOOKNOOK_ENV_FILE")?.trim();
  if ((!envUser || !envPassword || !envHost) && envFile) {
    try {
      fileValues = deps.readEnvFile(envFile);
    } catch {
      deps.error("BOOKNOOK_ENV_FILE could not be read.");
      return null;
    }
  }

  const user = envUser || fileValues.RELINK_DB_USER?.trim();
  const password = envPassword || fileValues.RELINK_DB_PASSWORD?.trim();
  const host = envHost || fileValues.TORIMITOR_DB_HOST?.trim();
  if (!user || !password || user === prodDbConfig().user) {
    deps.error(
      "Live relink requires dedicated RELINK_DB_USER and RELINK_DB_PASSWORD credentials.",
    );
    return null;
  }
  return host ? { user, password, host } : { user, password };
}

export interface RelinkOptions {
  mode: "dry" | "live";
  out: string | null;
  dryArtifact: string | null;
  minHardcover: number;
  pageCap: number | null;
  limit: number | null;
  incremental: boolean;
}

const DRY_WIKIMEDIA_THROTTLE_OPTIONS: HostLimitedFetchOptions = {
  maxRetryAfterS: 600,
  queueTimeoutMs: 15 * 60 * 1000,
};

export function relinkWikimediaThrottleOptions(
  mode: RelinkOptions["mode"],
): HostLimitedFetchOptions | undefined {
  return mode === "dry" ? { ...DRY_WIKIMEDIA_THROTTLE_OPTIONS } : undefined;
}

export interface Artifact {
  rows: RelinkPlanRow[];
  matcherVersion: number | null;
}

export interface RunDeps {
  env: EnvReader;
  setEnv: (name: string, value: string) => void;
  now: () => Date;
  runId: () => string;
  openProdDb: typeof openProdDb;
  readEnvFile: typeof readEnvFile;
  connectLive: (credentials: LiveCredentials) => Promise<Sql>;
  loadWorks: (
    sql: Sql,
    limit: number | null,
    mode: "dry" | "live",
  ) => Promise<RelinkWork[]>;
  matchWork: typeof matchWork;
  matchDeps?: (
    sql: Sql,
    work: RelinkWork,
    options: RelinkOptions,
  ) => Promise<Omit<MatchWorkDeps, "work">>;
  audit: (
    sql: Sql,
    work: RelinkWork,
    edition: EditionRow,
  ) => Promise<
    {
      reasons: Awaited<ReturnType<typeof auditLink>>["reasons"];
      evidence?: Record<string, unknown>;
    }
  >;
  hardcoverRemaining?: () => Promise<number | null>;
  hardcoverBudgetTracker?: RelinkBudgetTracker;
  sleep: (milliseconds: number) => Promise<void>;
  writeArtifacts: (dir: string, result: RelinkPlanResult) => Promise<void>;
  readArtifact: (path: string) => Promise<Artifact>;
  applyRow: (sql: Sql, row: RelinkPlanRow, matchedAt: Date) => Promise<void>;
  applyState: (
    sql: Sql,
    workId: string,
    matcherVersion: number,
    matchedAt: Date,
  ) => Promise<void>;
  unlinkRules: readonly Reason[];
  log: (message: string) => void;
  error: (message: string) => void;
}

export function loadLiveHardcoverKey(
  deps: Pick<
    RunDeps,
    "env" | "setEnv" | "readEnvFile" | "error"
  >,
): boolean {
  if (deps.env.get("HARDCOVER_API_KEY")?.trim()) return true;

  const envFile = deps.env.get("BOOKNOOK_ENV_FILE")?.trim();
  let key: string | undefined;
  if (envFile) {
    try {
      key = deps.readEnvFile(envFile).HARDCOVER_API_KEY?.trim();
    } catch {
      // Report the same missing-key error whether the file is absent or unreadable.
    }
  }
  if (!key) {
    deps.error("HARDCOVER_API_KEY is missing from BOOKNOOK_ENV_FILE.");
    return false;
  }
  deps.setEnv("HARDCOVER_API_KEY", key);
  return true;
}

function positiveInteger(raw: string | undefined): number | null {
  if (!raw || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function parseArgs(args: string[]): RelinkOptions | null {
  const options: RelinkOptions = {
    mode: "dry",
    out: null,
    dryArtifact: null,
    minHardcover: 1500,
    pageCap: null,
    limit: null,
    incremental: true,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--mode" && (args[i + 1] === "dry" || args[i + 1] === "live")) {
      options.mode = args[++i] as "dry" | "live";
    } else if (arg === "--out" && args[i + 1]) options.out = args[++i];
    else if (arg === "--dry-artifact" && args[i + 1]) {
      options.dryArtifact = args[++i];
    } else if (arg === "--min-hardcover") {
      const value = positiveInteger(args[++i]);
      if (value === null) return null;
      options.minHardcover = value;
    } else if (arg === "--page-cap") {
      const value = positiveInteger(args[++i]);
      if (value === null) return null;
      options.pageCap = value;
    } else if (arg === "--limit") {
      const value = positiveInteger(args[++i]);
      if (value === null) return null;
      options.limit = value;
    } else if (arg === "--incremental") options.incremental = true;
    else if (arg === "--no-incremental") options.incremental = false;
    else return null;
  }
  if (options.mode === "live" && options.dryArtifact === null) return null;
  return options;
}

function pgErrorCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null) return null;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : null;
}

export async function loadWorks(
  sql: Sql,
  limit: number | null,
  mode: "dry" | "live" = "live",
): Promise<RelinkWork[]> {
  const works = await sql<Array<Omit<RelinkWork, "editions" | "match_state">>>`
    select w.id, w.hardcover_id, w.original_title, w.original_authors
    from public.works as w
    where w.hardcover_id is not null
    order by w.id
    limit ${limit}
  `;
  const editions = await sql<EditionRow[]>`
    select e.* from public.editions as e
    where e.simania_id > 0
    order by e.simania_id
  `;
  let states: Array<
    { work_id: string; matcher_version: number; matched_at: string }
  > = [];
  let matchStateAbsent = false;
  try {
    states = await sql<
      Array<{ work_id: string; matcher_version: number; matched_at: string }>
    >`
      select work_id, matcher_version, matched_at from public.work_match_state
    `;
  } catch (error) {
    if (mode === "dry" && pgErrorCode(error) === "42P01") {
      matchStateAbsent = true;
    } else {
      throw error;
    }
  }
  const byWork = new Map<string, EditionRow[]>();
  for (const edition of editions) {
    if (edition.work_id === null) continue;
    const list = byWork.get(edition.work_id) ?? [];
    list.push(edition);
    byWork.set(edition.work_id, list);
  }
  const byState = new Map(states.map((state) => [state.work_id, state]));
  const loaded = works.map((work) => ({
    ...work,
    editions: byWork.get(work.id) ?? [],
    match_state: byState.get(work.id) ?? null,
  }));
  Object.defineProperty(loaded, "currentLinks", {
    value: editions.filter((edition) => edition.work_id !== null).length,
    enumerable: false,
  });
  if (matchStateAbsent) {
    Object.defineProperty(loaded, "matchStateAbsent", {
      value: true,
      enumerable: false,
    });
  }
  return loaded;
}

export async function assertLiveMigrationReady(sql: Sql): Promise<void> {
  if (typeof (sql as unknown) !== "function") return;
  const rows = await sql<
    Array<{ link_changes: string | null; work_match_state: string | null }>
  >`
    select
      to_regclass('public.link_changes')::text as link_changes,
      to_regclass('public.work_match_state')::text as work_match_state
  `;
  const row = rows[0];
  if (!row?.link_changes || !row?.work_match_state) {
    const error = new Error("live relink requires the link_changes migration");
    (error as { exitCode?: number }).exitCode = EXIT_REFUSED;
    throw error;
  }
}

function toEditionRow(raw: Record<string, unknown>): EditionRow {
  const numberOrNull = (value: unknown) => {
    const number = Number(value);
    return value === null || value === undefined || !Number.isFinite(number)
      ? null
      : number;
  };
  return {
    simania_id: Number(raw.simania_id ?? raw.id),
    work_id: null,
    resolve_status: "pending",
    resolved_at: null,
    title: String(raw.title ?? ""),
    author: raw.author == null ? null : String(raw.author),
    translator: raw.translator == null ? null : String(raw.translator),
    publisher: raw.publisher == null ? null : String(raw.publisher),
    series: raw.series == null ? null : String(raw.series),
    category: raw.category == null ? null : String(raw.category),
    year: numberOrNull(raw.year),
    pages: numberOrNull(raw.pages),
    description: raw.description == null ? null : String(raw.description),
    cover_url: raw.cover_url == null ? null : String(raw.cover_url),
    simania_rating: numberOrNull(raw.simania_rating),
    simania_rating_count: numberOrNull(raw.simania_rating_count),
    details_at: raw.details_at == null ? null : String(raw.details_at),
  };
}

interface DefaultMatchSession {
  page: ReturnType<typeof createPageProvider>;
  nliAuthor: ReturnType<typeof createNliAuthorMemo>;
  nliHebrewRecords: (name: string) => Promise<number>;
}

async function defaultMatchDeps(
  sql: Sql,
  work: RelinkWork,
  session: DefaultMatchSession,
): Promise<Omit<MatchWorkDeps, "work">> {
  const linkedRows = await sql<{ simania_id: number }[]>`
    select simania_id from public.editions where simania_id > 0 and work_id is not null
  `;
  const linkedSimaniaIds = new Set(
    linkedRows.map((row) => Number(row.simania_id)),
  );
  const store = sqlAuthorStore(sql);
  const hebrewNames = async (target: RelinkWork): Promise<string[]> => {
    const author = target.original_authors?.[0]?.trim() ?? "";
    if (!author) return [];
    const names = new Set<string>();
    const stored = await store.find("en", nameKey(author));
    for (const row of stored?.names ?? []) {
      if (row.lang === "he") names.add(row.name);
    }
    const strict = await wikidataHebrewAuthorStrict(author);
    if (strict) names.add(strict);
    for (
      const name of (await wikidataHebrewAuthors([author])).get(author) ?? []
    ) names.add(name);
    if (names.size === 0) {
      const sound = await hebrewAuthorBySound(author, searchBooks);
      if (sound) names.add(sound);
    }
    return [...names];
  };
  const originals = async (
    title: string,
    author: string,
  ): Promise<string[]> => {
    const found = new Set((await wikidataOriginals([title])).get(title) ?? []);
    const nli = await nliOriginal(title, author);
    if (nli?.title) found.add(nli.title);
    return [...found];
  };
  const failures: ProviderFailure[] = [];
  const search = {
    hebrewHint: (target: RelinkWork) =>
      relinkHebrewHint({
        id: target.hardcover_id,
        title: target.original_title,
        cached_contributors: (target.original_authors ?? []).map((name) => ({
          author: { name },
        })),
      }, failures),
    matchHebrewBook: async (title: string, author: string) =>
      simaniaIdOf(await matchHebrewBook(title, author)) ?? null,
    hebrewNames,
    searchBooks,
    originals,
    linkedSimaniaIds,
    siblingTitles: async (author: string, title: string) => {
      const rows = await sql<{ original_title: string }[]>`
        select original_title from public.works
        where ${author} = any(original_authors) and original_title <> ${title}
        order by original_title limit 200
      `;
      return rows.map((row) => row.original_title);
    },
  };
  const pageBridgedBooks = new Set<number>();
  return {
    failures,
    failureCapture: "matcher",
    search,
    findCandidates,
    confirmCandidate,
    loadEdition: async (simaniaId) => {
      const rows = await sql<
        EditionRow[]
      >`select * from public.editions where simania_id = ${simaniaId}`;
      return rows[0] ?? null;
    },
    fetchEdition: async (simaniaId) =>
      toEditionRow(await fetchEditionDetails(simaniaId)),
    loadLinkedWork: async (simaniaId) => {
      const rows = await sql<
        Array<
          {
            hardcover_id: number;
            original_title: string;
            original_authors: string[] | null;
          }
        >
      >`
        select w.hardcover_id, w.original_title, w.original_authors
        from public.editions e join public.works w on w.id = e.work_id
        where e.simania_id = ${simaniaId}
      `;
      return rows[0] ?? null;
    },
    knownHebrewNames: async (authors) => {
      const names: string[] = [];
      for (const author of authors) {
        const found = await store.find("en", nameKey(author));
        for (const row of found?.names ?? []) {
          if (row.lang === "he" && !names.includes(row.name)) {
            names.push(row.name);
          }
        }
      }
      return names;
    },
    resolveMatch: (edition) => resolveMatch(serviceCatalogDb(sql), edition),
    pickByDictionary,
    wiktionaryGlosses,
    nliOriginal,
    pageBridgedBooks,
    measure: {
      searchBooks,
      nliOriginal,
      wikidataOriginal,
      translatorOf: async (id) =>
        String((await bookDetails(id))?.translator ?? "").trim() || null,
      pageOriginal: async (id) => {
        const answer = await session.page.provider(id);
        if (answer?.title) pageBridgedBooks.add(id);
        return answer;
      },
      nliAuthor: session.nliAuthor,
      nliHebrewRecords: session.nliHebrewRecords,
      siblingTitles: search.siblingTitles,
      hebrewNames: async (name) =>
        hebrewNames({ ...work, original_authors: [name] }),
    },
  };
}

export async function relinkHebrewHint(
  book: HardcoverBook,
  failures: ProviderFailure[],
  bridges: {
    wikidataHebrewLookup: typeof wikidataHebrewLookup;
    nliHebrew: typeof nliHebrew;
    hardcoverHebrewEdition: typeof hardcoverHebrewEdition;
  } = { wikidataHebrewLookup, nliHebrew, hardcoverHebrewEdition },
) {
  return await defaultHebrewHint(book, {
    wikidataHebrew: (title, author = "") =>
      bridges.wikidataHebrewLookup(title, author),
    nliHebrew: bridges.nliHebrew,
    hardcoverHebrewEdition: async (workId) => {
      try {
        return await bridges.hardcoverHebrewEdition(workId);
      } catch (error) {
        failures.push({
          provider: "hardcover",
          error: String((error as Error)?.message ?? error).slice(0, 200),
        });
        throw error;
      }
    },
  });
}

async function connectLive(
  credentials: LiveCredentials,
): Promise<Sql> {
  return postgres({
    ...prodDbConfig(
      credentials.host?.trim() || Deno.env.get("TORIMITOR_DB_HOST")?.trim(),
    ),
    user: credentials.user,
    password: credentials.password,
    ssl: "require",
    max: 1,
    connect_timeout: 15,
  });
}

const HARDCOVER_DAILY_REMAINING_HEADER = "x-ratelimit-daily-remaining";

export function wrapFetchForHardcoverBudget(
  fetchImpl: typeof fetch,
  tracker: RelinkBudgetTracker,
): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const response = await fetchImpl(input, init);
    if (classifyUrl(input) === "hardcover") {
      const raw = response.headers.get(HARDCOVER_DAILY_REMAINING_HEADER);
      if (raw !== null && /^-?\d+$/.test(raw.trim())) {
        const remaining = Number(raw);
        if (Number.isSafeInteger(remaining)) {
          tracker.noteHardcoverHeader(remaining);
        }
      }
    }
    return response;
  }) as typeof fetch;
}

function logLongWikimediaWaits(
  fetchImpl: typeof fetch,
  error: (message: string) => void,
): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const initRecord = init as Record<string | symbol, unknown> | undefined;
    const outerCallback = initRecord?.[RETRY_WAIT_CALLBACK] as
      | ((seconds: number) => void)
      | undefined;
    const patchedInit = Object.assign({}, init, {
      [RETRY_WAIT_CALLBACK]: (seconds: number) => {
        outerCallback?.(seconds);
        if (seconds > 60) {
          error(JSON.stringify({ host: url.hostname, seconds }));
        }
      },
    });
    return fetchImpl(input, patchedInit);
  }) as typeof fetch;
}

const WIKIDATA_BODY_RETRY_CODES = new Set(["maxlag", "ratelimited"]);
const WIKIDATA_BODY_MAX_RETRIES = 5;
const WIKIDATA_BODY_DEFAULT_WAIT_S = 15;
const WIKIDATA_BODY_MAX_WAIT_S = 600;

function wikidataBodyWaitSeconds(
  response: Response,
  lag: unknown,
  now: () => number,
): number {
  const retryAfter = response.headers.get("retry-after")?.trim();
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date) && date > now()) {
      return Math.ceil((date - now()) / 1000);
    }
  }
  const lagSeconds = Number(lag);
  return Number.isFinite(lagSeconds) && lagSeconds > 0
    ? lagSeconds
    : WIKIDATA_BODY_DEFAULT_WAIT_S;
}

export function relinkWikidataBodyRetry(
  mode: RelinkOptions["mode"],
  fetchImpl: typeof fetch,
  sleep: (milliseconds: number) => Promise<void>,
  now: () => number = Date.now,
  error: (message: string) => void = console.error,
): typeof fetch {
  if (mode === "live") return fetchImpl;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== "www.wikidata.org" || url.pathname !== "/w/api.php") {
      return fetchImpl(input, init);
    }

    for (let attempt = 0;; attempt++) {
      const response = await fetchImpl(input, init);
      if (response.status !== 200) return response;
      let body: unknown;
      try {
        body = await response.clone().json();
      } catch {
        return response;
      }
      const wikidataError = body && typeof body === "object" &&
          !Array.isArray(body)
        ? (body as { error?: unknown }).error
        : undefined;
      const code = wikidataError && typeof wikidataError === "object" &&
          !Array.isArray(wikidataError)
        ? (wikidataError as { code?: unknown }).code
        : undefined;
      if (typeof code !== "string" || !WIKIDATA_BODY_RETRY_CODES.has(code)) {
        return response;
      }
      if (attempt >= WIKIDATA_BODY_MAX_RETRIES) return response;

      const lag = (wikidataError as { lag?: unknown }).lag;
      const seconds = Math.min(
        WIKIDATA_BODY_MAX_WAIT_S,
        wikidataBodyWaitSeconds(response, lag, now),
      );
      error(JSON.stringify({ host: url.hostname, code, seconds }));
      await response.body?.cancel();
      await sleep(seconds * 1000);
    }
  }) as typeof fetch;
}

export function artifactFiles(
  result: RelinkPlanResult,
): { "plan.jsonl": string; "report.json": string; "skips.jsonl": string } {
  const jsonl = result.rows.map((row) => JSON.stringify(row)).join("\n");
  const skips = result.skips.map((row) => JSON.stringify(row)).join("\n");
  return {
    "plan.jsonl": jsonl ? `${jsonl}\n` : "",
    "skips.jsonl": skips ? `${skips}\n` : "",
    "report.json": `${JSON.stringify(result.report, null, 2)}\n`,
  };
}

async function writeArtifacts(
  dir: string,
  result: RelinkPlanResult,
): Promise<void> {
  await Deno.mkdir(dir, { recursive: true });
  const files = artifactFiles(result);
  await Deno.writeTextFile(`${dir}/plan.jsonl`, files["plan.jsonl"]);
  await Deno.writeTextFile(`${dir}/skips.jsonl`, files["skips.jsonl"]);
  await Deno.writeTextFile(`${dir}/report.json`, files["report.json"]);
}

async function readArtifact(path: string): Promise<Artifact> {
  const text = await Deno.readTextFile(path);
  const rows = text.split(/\r?\n/).filter(Boolean).map((line) =>
    JSON.parse(line) as RelinkPlanRow
  );
  let matcherVersion = rows[0]?.matcher_version ?? null;
  if (matcherVersion === null) {
    const slash = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
    const reportPath = `${slash < 0 ? "." : path.slice(0, slash)}/report.json`;
    try {
      const report = JSON.parse(await Deno.readTextFile(reportPath)) as {
        matcher_version?: unknown;
      };
      if (Number.isInteger(report.matcher_version)) {
        matcherVersion = Number(report.matcher_version);
      }
    } catch {
      // The brake below rejects an artifact whose version cannot be established.
    }
  }
  return { rows, matcherVersion };
}

export async function applyRow(
  sql: Sql,
  row: RelinkPlanRow,
  matchedAt: Date,
): Promise<void> {
  await sql.begin(async (tx) => {
    if (row.existed === false) {
      if (!row.edition) {
        throw new Error(`missing edition for relink row ${row.simania_id}`);
      }
      const edition = row.edition;
      await tx`
        insert into public.editions (
          simania_id, resolve_status, title, author, translator, publisher,
          series, category, year, pages, description, cover_url,
          simania_rating, simania_rating_count, details_at
        ) values (
          ${edition.simania_id}, 'pending', ${edition.title}, ${edition.author},
          ${edition.translator}, ${edition.publisher}, ${edition.series},
          ${edition.category}, ${edition.year}, ${edition.pages},
          ${edition.description}, ${edition.cover_url},
          ${edition.simania_rating}, ${edition.simania_rating_count},
          ${edition.details_at}
        )
        on conflict (simania_id) do nothing
      `;
    }
    const updated = await tx<
      Array<{ resolved_at_before: string | Date | null }>
    >`
      update public.editions as e set work_id = ${row.work_id_after},
        resolve_status = ${row.status_after}, resolved_at = ${matchedAt}
      from (
        select simania_id, resolved_at from public.editions
        where simania_id = ${row.simania_id}
      ) as old
      where e.simania_id = old.simania_id
        and e.work_id is not distinct from ${row.work_id_before}
        and e.resolve_status = ${row.status_before}
      returning old.resolved_at as resolved_at_before
    `;
    if (updated.count !== 1) {
      throw new Error(`stale relink row for edition ${row.simania_id}`);
    }
    const resolvedAtBefore = updated[0]?.resolved_at_before;
    const evidence = {
      ...row.evidence,
      ...(row.existed === false ? { edition_inserted: true } : {}),
      resolved_at_before: resolvedAtBefore instanceof Date
        ? resolvedAtBefore.toISOString()
        : typeof resolvedAtBefore === "string"
        ? resolvedAtBefore
        : null,
    };
    await tx`
      insert into public.link_changes (
        simania_id, work_id_before, work_id_after, status_before, status_after,
        action, rule, route, evidence, matcher_version, run_id
      ) values (
        ${row.simania_id}, ${row.work_id_before}, ${row.work_id_after},
        ${row.status_before}, ${row.status_after}, ${row.action}, ${row.rule},
        ${row.route}, ${
      tx.json(evidence as never)
    }, ${row.matcher_version}, ${row.run_id}
      )
    `;
    const stateWork = row.work_id_after ?? row.work_id_before;
    if (stateWork) {
      await tx`
      insert into public.work_match_state (work_id, matcher_version, matched_at)
      values (${stateWork}, ${row.matcher_version}, ${matchedAt})
      on conflict (work_id) do update set
        matcher_version = excluded.matcher_version, matched_at = excluded.matched_at
    `;
    }
  });
}

export async function applyState(
  sql: Sql,
  workId: string,
  matcherVersion: number,
  matchedAt: Date,
): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`
      insert into public.work_match_state (work_id, matcher_version, matched_at)
      values (${workId}, ${matcherVersion}, ${matchedAt})
      on conflict (work_id) do update set
        matcher_version = excluded.matcher_version, matched_at = excluded.matched_at
    `;
  });
}

export const runDefaults: RunDeps = {
  env: Deno.env,
  setEnv: (name, value) => Deno.env.set(name, value),
  now: () => new Date(),
  runId: () => crypto.randomUUID(),
  openProdDb,
  readEnvFile,
  connectLive,
  loadWorks,
  matchWork,
  audit: async (sql, work, edition) => {
    const store = sqlAuthorStore(sql);
    const storeNames: Record<string, string[]> = {};
    for (const author of work.original_authors ?? []) {
      const found = await store.find("en", nameKey(author));
      storeNames[author] = (found?.names ?? []).filter((row) =>
        row.lang === "he"
      ).map((row) => row.name);
    }
    const first = work.original_authors?.[0]?.trim() ?? "";
    const siblings = first && /\s(?:and|&|\+)\s/i.test(work.original_title)
      ? await sql<{ original_title: string }[]>`
        select original_title from public.works
        where ${first} = any(original_authors) and original_title <> ${work.original_title}
        order by original_title limit 200
      `
      : [];
    const nli = await nliOriginal(edition.title, edition.author ?? "");
    const wd = await wikidataOriginal(edition.title);
    const result = auditLink({
      work: {
        original_title: work.original_title,
        original_authors: work.original_authors ?? [],
      },
      edition,
      nli,
      wd,
      storeNames,
      siblingTitles: siblings.map((row) => row.original_title),
    });
    return {
      reasons: result.reasons,
      evidence: {
        heading: result.heading,
        heading_source: result.heading_source,
      },
    };
  },
  hardcoverRemaining: () => hardcoverDailyRemaining(),
  writeArtifacts,
  readArtifact,
  applyRow,
  applyState,
  sleep: (milliseconds) =>
    new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
  unlinkRules: UNLINK_RULES,
  log: console.log,
  error: console.error,
};

export async function main(
  args: string[] = Deno.args,
  overrides: Partial<RunDeps> = {},
): Promise<number> {
  const options = parseArgs(args);
  const deps = { ...runDefaults, ...overrides };
  const hasCompleteEnvDeps = overrides.env === undefined ||
    overrides.setEnv !== undefined;
  if (!options) {
    deps.error(USAGE);
    return EXIT_REFUSED;
  }
  let credentials: LiveCredentials | null = null;
  if (options.mode === "live") {
    credentials = resolveLiveCredentials(deps);
    if (!credentials) return EXIT_REFUSED;
    if (hasCompleteEnvDeps && !loadLiveHardcoverKey(deps)) return EXIT_REFUSED;
  }

  const now = deps.now();
  const runId = deps.runId();
  const out = options.out ?? `${runsDir([], deps.env)}/relink/${runId}`;
  let sql: Sql | null = null;
  const originalFetch = globalThis.fetch;
  const providerSession = statsSession();
  const providerCacheDir = resolveCacheDir([], deps.env);
  const cacheStats = newStats();
  const throttleOptions = relinkWikimediaThrottleOptions(options.mode);
  const budgetTracker = deps.hardcoverBudgetTracker ??
    (deps.hardcoverRemaining !== undefined
      ? createRelinkBudgetTracker(
        options.minHardcover,
        deps.hardcoverRemaining,
      )
      : null);
  let wrappedFetch = providerSession.wrap(
    relinkWikidataBodyRetry(
      options.mode,
      logLongWikimediaWaits(
        throttledWikimediaFetch(
          originalFetch,
          deps.sleep,
          Date.now,
          throttleOptions,
        ),
        deps.error,
      ),
      deps.sleep,
      Date.now,
      deps.error,
    ),
    providerCacheDir
      ? (inner) =>
        cachedFetch(inner, { dir: providerCacheDir, stats: cacheStats })
      : undefined,
  );
  if (budgetTracker) {
    wrappedFetch = wrapFetchForHardcoverBudget(wrappedFetch, budgetTracker);
  }
  globalThis.fetch = wrappedFetch;
  try {
    sql = options.mode === "dry"
      ? await deps.openProdDb({ readOnly: true })
      : await deps.connectLive(credentials!);
    if (options.mode === "live") {
      await assertLiveMigrationReady(sql);
    }
    const works = await deps.loadWorks(sql, options.limit, options.mode);
    const matchStateAbsent = (
      works as RelinkWork[] & { matchStateAbsent?: boolean }
    ).matchStateAbsent === true;
    const defaultSession: DefaultMatchSession = {
      page: createPageProvider({
        rawPage: fetchPageOriginal,
        pageCached: providerCacheDir
          ? (id) => isCachedFresh(simaniaPageUrl(id), { dir: providerCacheDir })
          : () => Promise.resolve(false),
        pageCap: options.pageCap ?? DEFAULT_PAGE_CAP,
        spacingMs: PAGE_SPACING_MS,
        warn: deps.error,
      }),
      nliAuthor: createNliAuthorMemo(fetchNliAuthor),
      nliHebrewRecords: (() => {
        const memo = new Map<string, Promise<number>>();
        return (name: string) => {
          const found = memo.get(name);
          if (found) return found;
          const pending = nliHebrewRecordCount(name);
          memo.set(name, pending);
          pending.catch(() => memo.delete(name));
          return pending;
        };
      })(),
    };
    const result = await buildRelinkPlan(works, {
      matcherVersion: MATCHER_VERSION,
      runId,
      now,
      incremental: options.incremental,
      unlinkRules: deps.unlinkRules,
      minHardcover: options.minHardcover,
      currentLinks:
        (works as RelinkWork[] & { currentLinks?: number }).currentLinks,
      budget: budgetTracker
        ? {
          beforeWork: () => budgetTracker.beforeWork(),
          recordWorkProcessed: () => budgetTracker.recordWorkProcessed(),
        }
        : undefined,
      match: async (work) => {
        const assembled = deps.matchDeps
          ? await deps.matchDeps(sql!, work, options)
          : await defaultMatchDeps(sql!, work, defaultSession);
        return await deps.matchWork({ work, ...assembled });
      },
      audit: (work, edition) => deps.audit(sql!, work, edition),
      providerStats: () => ({
        providers: providerSession.stats,
        cache: cacheStats,
        page: defaultSession.page.stats(),
      }),
      sleep: deps.sleep,
    });
    const artifactResult = matchStateAbsent
      ? {
        ...result,
        report: { ...result.report, match_state: "absent" as const },
      }
      : result;
    await deps.writeArtifacts(out, artifactResult);
    if (result.stopped !== null) return result.stopped;
    if (options.mode === "dry") return 0;

    const dry = await deps.readArtifact(options.dryArtifact!);
    const reason = dry.matcherVersion === MATCHER_VERSION
      ? brakeReason(
        result.rows,
        dry.rows,
        MATCHER_VERSION,
        result.report.current_links,
      )
      : "matcher_version";
    if (reason) {
      deps.error(JSON.stringify({ brake: reason }));
      const braked = {
        ...artifactResult,
        report: { ...artifactResult.report, stopped: EXIT_BRAKE },
        stopped: EXIT_BRAKE,
      };
      await deps.writeArtifacts(out, braked);
      return EXIT_BRAKE;
    }
    if (budgetTracker) {
      await budgetTracker.probeBeforeLiveWrites();
    }
    const stateWritten = new Set<string>();
    for (const row of result.rows) {
      await deps.applyRow(sql, row, now);
      const workId = row.work_id_after ?? row.work_id_before;
      if (workId) stateWritten.add(workId);
    }
    for (const workId of result.processed_work_ids) {
      if (!stateWritten.has(workId)) {
        await deps.applyState(sql, workId, MATCHER_VERSION, now);
      }
    }
    return 0;
  } catch (error) {
    deps.error(error instanceof Error ? error.message : String(error));
    const exitCode = (error as { exitCode?: unknown })?.exitCode;
    if (exitCode === EXIT_REFUSED) return EXIT_REFUSED;
    if (exitCode === 6 || exitCode === 7 || exitCode === 8) return exitCode;
    const name = (error as { name?: unknown })?.name;
    if (name === "PageBlockedError") return 6;
    if (name === "PageCapError") return 7;
    if (name === "PageErrorsError") return 8;
    return 1;
  } finally {
    globalThis.fetch = originalFetch;
    if (sql) await sql.end().catch(() => undefined);
  }
}

if (import.meta.main) Deno.exit(await main());
