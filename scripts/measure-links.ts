import { setProviderRetry } from "../supabase/functions/_shared/utils.ts";
import { setProviderRetry as setSimaniaRetry } from "../public/js/simania.js";
import type { Sql } from "npm:postgres@3.4.5";
import {
  nliOriginal,
  wikidataHebrewAuthors,
  wikidataHebrewAuthorStrict,
  wikidataOriginal,
} from "../supabase/functions/_shared/bridges.ts";
import {
  bookDetails,
  searchBooks,
  type SimaniaBook,
  type SimaniaBookDetails,
} from "../supabase/functions/_shared/simania.ts";
import {
  hebrewAuthorBySound,
  sameAuthor,
} from "../supabase/functions/_shared/author-sound.ts";
import { normalize, similarity } from "../supabase/functions/_shared/utils.ts";
import { authorAgreesWithWork, titleMatches } from "./lib/rematch.ts";
import { pickUnknownAuthors, resolveHebrewNames } from "./lib/hebrew-names.ts";
import { sqlAuthorStore } from "./lib/author-store.ts";
import {
  type AuthorStore,
  nameKey,
} from "../supabase/functions/_shared/authors.ts";
import { inUseBySource, inUseWorkIds, openProdDb } from "./lib/prod-db.ts";
import {
  cachedFetch,
  type CacheStats,
  isCachedFresh,
  newStats,
} from "./lib/provider-cache.ts";
import { cacheDir as resolveCliCacheDir } from "./lib/run-dirs.ts";
import { statsSession } from "./lib/provider-stats.ts";
import { throttledWikimediaFetch } from "./lib/provider-throttle.ts";
import { newRunId, openRunOut, readResume } from "./lib/run-out.ts";
import { historyRecorder } from "./lib/run-history.ts";
import { matcherVersion } from "./lib/matcher-version.ts";
import { runsDir } from "./lib/run-dirs.ts";
import {
  fetchSimaniaPage,
  pageOriginal,
  simaniaPageUrl,
} from "./lib/simania-page.ts";
import { type TitleContext, titleVerdict } from "./lib/title-rules.ts";
import {
  fetchNliAuthor,
  nameGuardOk,
  sameAuthorSkeleton,
} from "./lib/nli-names.ts";

export interface InUseWork {
  id: string;
  original_title: string;
  original_authors: string[];
  has_hebrew: boolean;
  simania_id: number | null;
  sources?: string[] | null;
}

/** Simania answered with a block or challenge page: the run must stop. */
export class PageBlockedError extends Error {
  constructor(readonly simaniaId: number, readonly reason: string) {
    super(`simania_page_blocked: ${reason}`);
  }
}

/** The page-fetch hard cap was exceeded: the run must stop. */
export class PageCapError extends Error {
  constructor(readonly cap: number) {
    super(`page cap ${cap} exceeded`);
  }
}

/** A Simania book page answered 5xx: a server error, not a block. */
export class PageServerError extends Error {
  constructor(readonly simaniaId: number, readonly status: number) {
    super(`simania_page_error: HTTP ${status}`);
  }
}

/** Too many page 5xx (3 consecutive, or more than 1% overall): the run must stop. */
export class PageErrorsError extends Error {
  constructor(
    readonly consecutive: number,
    readonly pageErrors: number,
    readonly pageFetches: number,
  ) {
    super("simania_page_errors");
  }
}

export const EXIT_PAGE_BLOCKED = 3;
export const EXIT_PAGE_CAP = 4;
export const EXIT_PAGE_ERRORS = 5;
const PAGE_ERRORS_CONSECUTIVE_MAX = 3;
const PAGE_ERRORS_RATE_MIN_FETCHES = 100;
const PAGE_ERRORS_RATE_MAX = 0.01;
const DEFAULT_PAGE_CAP = 3000;
const PAGE_SPACING_MS = 1000;
/**
 * Gate 1, 2026-12-01: 95% upper bound of the false-"none" rate on
 * 708 known-translated authors. Re-measure whenever the gate reruns.
 */
export const NO_HEBREW_EDITIONS_FALSE_NONE = 0.0276;
const CHALLENGE_TITLE =
  /just a moment|attention required|captcha|challenge|access denied|are you human|verify you are|cloudflare|blocked/i;

/**
 * A 200 page is a block when none of its `<title>` elements (SVG icons add
 * several) contains the site name, or any of them is a challenge title.
 */
export function blockReason(html: string): string | null {
  const titles = [...html.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)]
    .map((match) => match[1].trim());
  const challenge = titles.find((title) => CHALLENGE_TITLE.test(title));
  if (challenge !== undefined) return `challenge title: ${challenge}`;
  if (!titles.some((title) => title.includes("סימניה"))) {
    return "no site title";
  }
  return null;
}

/** Page original of a Simania book: null for 404, throws PageBlockedError on a block. */
export async function fetchPageOriginal(
  id: number,
): Promise<{ title: string } | null> {
  let html: string;
  try {
    html = await fetchSimaniaPage(id);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/returned HTTP 404$/.test(message)) return null;
    const status = /returned HTTP (\d+)$/.exec(message);
    if (status && /^5\d\d$/.test(status[1])) {
      throw new PageServerError(id, Number(status[1]));
    }
    if (status) {
      throw new PageBlockedError(id, message);
    }
    throw error;
  }
  const reason = blockReason(html);
  if (reason !== null) throw new PageBlockedError(id, reason);
  const original = pageOriginal(html);
  return original ? { title: original.title } : null;
}

export interface MeasureProviders {
  /** Third bridge: the original title shown on the Simania book page. */
  pageOriginal?: (simaniaId: number) => Promise<{ title: string } | null>;
  hebrewAuthor?: (englishName: string) => Promise<string | null>;
  /** All Hebrew names of an English author; takes precedence over `hebrewAuthor`. */
  hebrewNames?: (englishName: string) => Promise<string[]>;
  /** NLI Hebrew records and derived Hebrew author-name variants. */
  nliAuthor?: (
    englishName: string,
  ) => Promise<{ records: number; names: string[] }>;
  searchBooks: (
    query: string,
    limit: number,
    offset: number,
  ) => Promise<SimaniaBook[]>;
  nliOriginal: (
    hebrewTitle: string,
    hebrewAuthor: string,
  ) => Promise<{ title: string } | null>;
  wikidataOriginal: (
    hebrewTitle: string,
  ) => Promise<{ title: string } | null>;
  siblingTitles?: (
    englishAuthor: string,
    workTitle: string,
  ) => Promise<string[]>;
}

export type EvidenceClass =
  | "missed"
  | "failed"
  | "no_english_author"
  | "no_hebrew_author"
  | "no_hebrew_editions"
  | "no_author_books"
  | "catalog_truncated"
  | "unbridged_books"
  | "catalog_checked";

export interface WorkDecision {
  missed: boolean;
  failed: boolean;
  class: EvidenceClass;
  /** Only set when asked for with `withBook`. */
  book?: { simania_id: number; title: string };
  /** Only set when asked for with `withName`: the name the book was found under. */
  hebrewName?: string;
}

export interface WikidataWorkEntity {
  id: string;
  hebrewLabel: string | null;
}

export type UnlinkedWorkClass =
  | EvidenceClass
  | "hebrew_label_unconfirmed"
  | "duplicate_work"
  | "linked_other_work";

export interface EditionWork {
  id: string;
  original_title: string;
  original_authors: string[];
}

export interface UnlinkedWorkDecision {
  class: UnlinkedWorkClass;
  via?: "existing" | "wikidata_he";
  hebrewLabel?: string;
  /** Only set with `withName`, on an `existing`-route decision. */
  hebrewName?: string;
}

export interface UnlinkedEvidenceProviders extends MeasureProviders {
  wikidataWork: (
    work: Pick<InUseWork, "original_title" | "original_authors">,
  ) => Promise<WikidataWorkEntity | null>;
  /** The work a Simania edition is linked to, or null when unlinked. */
  editionWork?: (simaniaId: number) => Promise<EditionWork | null>;
}

export interface WrongLinkProviders {
  bookDetails: (simaniaId: number) => Promise<SimaniaBookDetails | null>;
  nliOriginal: (
    hebrewTitle: string,
    hebrewAuthor: string,
  ) => Promise<{ title: string } | null>;
}

export interface WrongLinkDecision {
  result: "agree" | "differ" | "unknown";
  nliTitle: string | null;
}

export interface UnlinkedHebrewEdition {
  simania_id: number;
  title: string;
  author: string | null;
}

export interface HebrewMeasureProviders {
  nliOriginal: (
    hebrewTitle: string,
    hebrewAuthor: string,
  ) => Promise<{ title: string } | null>;
  wikidataOriginal: (
    hebrewTitle: string,
  ) => Promise<{ title: string } | null>;
  bookDetails: (simaniaId: number) => Promise<SimaniaBookDetails | null>;
}

export type HebrewEditionKind =
  | "translation_with_original"
  | "translated_no_original"
  | "provider_failure"
  | "no_evidence";

const HEBREW = /[\u0590-\u05ff]/;
const WIKIDATA_API = "https://www.wikidata.org/w/api.php";

type WikidataEntity = {
  labels?: Record<string, { value?: string }>;
  descriptions?: Record<string, { value?: string }>;
  claims?: Record<
    string,
    Array<{ mainsnak?: { datavalue?: { value?: { id?: string } } } }>
  >;
};

async function wikidataJson(
  params: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  const url = new URL(WIKIDATA_API);
  for (
    const [key, value] of Object.entries({
      ...params,
      format: "json",
      origin: "*",
    })
  ) url.searchParams.set(key, value);
  const response = await fetchImpl(url);
  if (!response.ok) {
    throw new Error(`Wikidata returned HTTP ${response.status}.`);
  }
  const value = await response.json();
  if (!value || typeof value !== "object" || "error" in value) {
    throw new Error("Wikidata returned an invalid response.");
  }
  return value as Record<string, unknown>;
}

function normalizedWords(value: string): string[] {
  return value.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase()
    .match(/[a-z0-9]+/g) ?? [];
}

function authorEvidenceAgrees(evidence: string, authors: string[]): boolean {
  const words = new Set(normalizedWords(evidence));
  return authors.some((author) => {
    if (sameAuthor(evidence, author)) return true;
    const surname = normalizedWords(author).at(-1);
    return Boolean(surname && words.has(surname));
  });
}

/** Find the first title-search entity supported by description or P50 author. */
export async function findWikidataWork(
  work: Pick<InUseWork, "original_title" | "original_authors">,
  fetchImpl: typeof fetch = fetch,
): Promise<WikidataWorkEntity | null> {
  const searchBody = await wikidataJson({
    action: "wbsearchentities",
    search: work.original_title,
    language: "en",
    uselang: "en",
    type: "item",
    limit: "10",
  }, fetchImpl);
  const search = Array.isArray(searchBody.search)
    ? searchBody.search as Array<{ id?: unknown }>
    : [];
  const ids = search.map((item) => String(item.id ?? "")).filter(Boolean);
  if (!ids.length) return null;

  const entityBody = await wikidataJson({
    action: "wbgetentities",
    ids: ids.join("|"),
    props: "labels|descriptions|claims",
    languages: "he|en",
  }, fetchImpl);
  const entities = (entityBody.entities ?? {}) as Record<
    string,
    WikidataEntity
  >;
  const authorIds = [
    ...new Set(
      ids.flatMap((id) =>
        (entities[id]?.claims?.P50 ?? []).map((claim) =>
          claim.mainsnak?.datavalue?.value?.id ?? ""
        ).filter(Boolean)
      ),
    ),
  ];
  let authorEntities: Record<string, WikidataEntity> = {};
  if (authorIds.length) {
    const authorBody = await wikidataJson({
      action: "wbgetentities",
      ids: authorIds.join("|"),
      props: "labels|descriptions|claims",
      languages: "en",
    }, fetchImpl);
    authorEntities = (authorBody.entities ?? {}) as Record<
      string,
      WikidataEntity
    >;
  }

  const authors = work.original_authors ?? [];
  for (const id of ids) {
    const entity = entities[id];
    if (!entity) continue;
    const description = entity.descriptions?.en?.value ?? "";
    const p50Labels = (entity.claims?.P50 ?? []).map((claim) => {
      const authorId = claim.mainsnak?.datavalue?.value?.id ?? "";
      return authorEntities[authorId]?.labels?.en?.value ?? "";
    });
    if (
      !authorEvidenceAgrees(description, authors) &&
      !p50Labels.some((label) => authorEvidenceAgrees(label, authors))
    ) continue;
    return {
      id,
      hebrewLabel: entity.labels?.he?.value?.trim() || null,
    };
  }
  return null;
}

function simaniaId(book: SimaniaBook): number | null {
  const value = Number(book.id ?? book.bookId);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** Select an evenly spaced, deterministic sample from works ordered by id. */
export function sampleLinkedWorks<T>(works: readonly T[], n: number): T[] {
  if (n <= 0 || works.length === 0) return [];
  const step = Math.max(1, Math.floor(works.length / n));
  const sample: T[] = [];
  for (
    let index = 0;
    index < works.length && sample.length < n;
    index += step
  ) {
    sample.push(works[index]);
  }
  return sample;
}

/** Check one linked Hebrew edition against its work through NLI. */
export async function decideWrongLink(
  work: Pick<InUseWork, "original_title" | "simania_id">,
  providers: WrongLinkProviders,
): Promise<WrongLinkDecision> {
  if (!work.simania_id || work.simania_id <= 0) {
    return { result: "unknown", nliTitle: null };
  }
  try {
    const details = await providers.bookDetails(work.simania_id);
    const hebrewTitle = typeof details?.title === "string"
      ? details.title.trim()
      : "";
    const hebrewAuthor = typeof details?.author === "string"
      ? details.author.trim()
      : "";
    if (!hebrewTitle) return { result: "unknown", nliTitle: null };

    const original = await providers.nliOriginal(hebrewTitle, hebrewAuthor);
    const nliTitle = original?.title?.trim() ?? "";
    if (!nliTitle) return { result: "unknown", nliTitle: null };
    const verdict = titleVerdict(work.original_title, nliTitle);
    return {
      result: verdict.verdict,
      nliTitle,
    };
  } catch {
    return { result: "unknown", nliTitle: null };
  }
}

/** Independently classify one unlinked cached Hebrew edition. */
export async function decideHebrewEdition(
  edition: UnlinkedHebrewEdition,
  providers: HebrewMeasureProviders,
): Promise<HebrewEditionKind> {
  let original: string | null = null;
  let wikidataTitle: string | null = null;
  let translator = "";
  let failed = false;
  try {
    original = (await providers.nliOriginal(
      edition.title,
      edition.author ?? "",
    ))?.title ?? null;
  } catch {
    failed = true;
  }
  try {
    wikidataTitle = (await providers.wikidataOriginal(edition.title))?.title ??
      null;
  } catch {
    failed = true;
  }
  try {
    translator = String(
      (await providers.bookDetails(edition.simania_id))?.translator ?? "",
    ).trim();
  } catch {
    failed = true;
  }

  original ??= wikidataTitle;
  const latinOriginal = original && /[A-Za-z]/.test(original) &&
    !HEBREW.test(original);
  if (latinOriginal) return "translation_with_original";
  if (translator) return "translated_no_original";
  if (failed) return "provider_failure";
  return "no_evidence";
}

function authorQuery(author: string): string {
  const words = author.trim().split(/\s+/).filter(Boolean);
  return words.length <= 1 ? (words[0] ?? "") : `${words[0]} ${words.at(-1)}`;
}

/**
 * Independently decide whether an in-use work has a missed Hebrew translation.
 * Provider failures are deliberately not treated as a negative measurement.
 */
export async function decideMissedTranslation(
  work: Pick<InUseWork, "original_title" | "original_authors">,
  linkedSimaniaIds: ReadonlySet<number>,
  providers: MeasureProviders,
  options: { withBook?: boolean; withName?: boolean } = {},
): Promise<WorkDecision> {
  try {
    const englishAuthor = work.original_authors?.[0]?.trim() ?? "";
    if (!englishAuthor) {
      return { missed: false, failed: false, class: "no_english_author" };
    }
    let names: string[];
    if (providers.hebrewNames) {
      names = await providers.hebrewNames(englishAuthor);
    } else if (providers.hebrewAuthor) {
      const answer = await providers.hebrewAuthor(englishAuthor);
      names = answer ? [answer] : [];
    } else names = [];
    let nliDerived = false;
    if (names.length === 0 && providers.nliAuthor) {
      const nli = await providers.nliAuthor(englishAuthor);
      if (nli.names.length > 0) {
        names = nli.names;
        nliDerived = true;
      } else if (nli.records === 0 && nameGuardOk(englishAuthor)) {
        return { missed: false, failed: false, class: "no_hebrew_editions" };
      }
    }
    if (names.length === 0) {
      return { missed: false, failed: false, class: "no_hebrew_author" };
    }
    const ctx: TitleContext = {};
    if (
      providers.siblingTitles &&
      /\s(?:and|&|\+)\s/i.test(work.original_title)
    ) {
      ctx.siblingTitles = await providers.siblingTitles(
        englishAuthor,
        work.original_title,
      );
    }

    // Union over all names; a book keeps the first name it was found under.
    const books = new Map<number, { title: string; name: string }>();
    let listed = 0;
    let truncated = false;
    for (const name of names) {
      const query = authorQuery(name);
      for (let offset = 0; offset < 300; offset += 50) {
        const page = await providers.searchBooks(query, 50, offset);
        listed += page.length;
        for (const book of page) {
          const id = simaniaId(book);
          if (
            id !== null && !linkedSimaniaIds.has(id) &&
            HEBREW.test(book.title) &&
            (similarity(name, book.author ?? "") >= 0.6 ||
              sameAuthorSkeleton(name, book.author ?? "")) &&
            !books.has(id)
          ) {
            books.set(id, { title: book.title, name });
          }
        }
        if (page.length < 50) break;
        if (offset + 50 >= 300) truncated = true;
      }
    }

    // NLI only: a surname query recovers catalogs that do not index the full
    // name. It is safe only with the full-name skeleton filter.
    if (nliDerived && books.size === 0) {
      for (const name of names) {
        const query = name.trim().split(/\s+/u).filter(Boolean).at(-1) ?? "";
        if (!query) continue;
        for (let offset = 0; offset < 300; offset += 50) {
          const page = await providers.searchBooks(query, 50, offset);
          listed += page.length;
          for (const book of page) {
            const id = simaniaId(book);
            if (
              id !== null && !linkedSimaniaIds.has(id) &&
              HEBREW.test(book.title) &&
              sameAuthorSkeleton(name, book.author ?? "") && !books.has(id)
            ) {
              books.set(id, { title: book.title, name });
            }
          }
          if (page.length < 50) break;
          if (offset + 50 >= 300) truncated = true;
        }
      }
    }

    let unbridged = false;
    for (const [bookId, { title, name }] of books) {
      const [nli, wikidata] = await Promise.all([
        providers.nliOriginal(title, name),
        providers.wikidataOriginal(title),
      ]);
      let page: string | undefined;
      if (!nli?.title && !wikidata?.title && providers.pageOriginal) {
        page = (await providers.pageOriginal(bookId))?.title;
      }
      for (const original of [nli?.title, wikidata?.title, page]) {
        if (!original) continue;
        if (titleMatches(work.original_title, original, ctx)) {
          return {
            missed: true,
            failed: false,
            class: "missed",
            ...(options.withBook
              ? { book: { simania_id: bookId, title } }
              : {}),
            ...(options.withName ? { hebrewName: name } : {}),
          };
        }
      }
      if (!nli?.title && !wikidata?.title && !page) unbridged = true;
    }
    const evidence: EvidenceClass = truncated
      ? "catalog_truncated"
      : unbridged
      ? "unbridged_books"
      : listed === 0
      ? "no_author_books"
      : "catalog_checked";
    return { missed: false, failed: false, class: evidence };
  } catch (error) {
    if (
      error instanceof PageBlockedError || error instanceof PageCapError ||
      error instanceof PageErrorsError
    ) {
      throw error;
    }
    return { missed: false, failed: true, class: "failed" };
  }
}

function apostropheVariants(title: string): string[] {
  const ascii = title.replace(/[׳’]/g, "'");
  return [...new Set([ascii, ascii.replace(/'/g, "׳")])];
}

function sameWork(
  work: Pick<InUseWork, "original_title" | "original_authors">,
  other: EditionWork,
): boolean {
  if (normalize(work.original_title) !== normalize(other.original_title)) {
    return false;
  }
  const authors = work.original_authors ?? [];
  const otherAuthors = other.original_authors ?? [];
  return otherAuthors.some((name) => authorEvidenceAgrees(name, authors));
}

/** Decide whether the books found for a work are free, duplicates or linked elsewhere. */
async function judgeFoundBooks(
  work: Pick<InUseWork, "original_title" | "original_authors"> & {
    id?: string;
  },
  ids: number[],
  providers: UnlinkedEvidenceProviders,
): Promise<"missed" | "duplicate_work" | "linked_other_work"> {
  if (!providers.editionWork) return "missed";
  let other: EditionWork | null = null;
  for (const id of ids) {
    const linked = await providers.editionWork(id);
    if (!linked || (work.id !== undefined && linked.id === work.id)) {
      return "missed";
    }
    other ??= linked;
  }
  if (!other) return "missed";
  return sameWork(work, other) ? "duplicate_work" : "linked_other_work";
}

/** Give one checked unlinked work exactly one class. */
export async function classifyUnlinkedWork(
  work: Pick<InUseWork, "original_title" | "original_authors"> & {
    id?: string;
  },
  linkedSimaniaIds: ReadonlySet<number>,
  providers: UnlinkedEvidenceProviders,
  options: { withName?: boolean } = {},
): Promise<UnlinkedWorkDecision> {
  const existing = await decideMissedTranslation(
    work,
    linkedSimaniaIds,
    providers,
    { withBook: true, withName: options.withName },
  );
  if (existing.missed) {
    try {
      const found = await judgeFoundBooks(
        work,
        [existing.book!.simania_id],
        providers,
      );
      return {
        class: found,
        via: "existing",
        ...(existing.hebrewName !== undefined
          ? { hebrewName: existing.hebrewName }
          : {}),
      };
    } catch {
      return { class: "failed" };
    }
  }
  if (existing.failed) return { class: "failed" };

  try {
    const entity = await providers.wikidataWork(work);
    const hebrewLabel = entity?.hebrewLabel?.trim() ?? "";
    if (!entity || !hebrewLabel) return { class: existing.class };

    const books: SimaniaBook[] = [];
    for (const query of apostropheVariants(hebrewLabel)) {
      books.push(...await providers.searchBooks(query, 50, 0));
    }
    const authors = work.original_authors ?? [];
    const confirmed = books.filter((book) =>
      authorAgreesWithWork(String(book.author ?? ""), authors, [])
    );
    if (!confirmed.length) {
      return { class: "hebrew_label_unconfirmed", hebrewLabel };
    }
    const ids = [
      ...new Set(
        confirmed.map(simaniaId).filter((id): id is number => id !== null),
      ),
    ];
    return {
      class: await judgeFoundBooks(work, ids, providers),
      via: "wikidata_he",
      hebrewLabel,
    };
  } catch {
    return { class: "failed" };
  }
}

export function loadInUseWorks(sql: Sql): Promise<InUseWork[]> {
  return sql<InUseWork[]>`
    select w.id, w.original_title, w.original_authors,
      exists (
        select 1 from public.editions as e
        where e.work_id = w.id and e.simania_id > 0
      ) as has_hebrew,
      (
        select min(e.simania_id) from public.editions as e
        where e.work_id = w.id and e.simania_id > 0
      ) as simania_id,
      (
        select array_agg(distinct used.source)
        from (${inUseWorkIds(sql)}) as used
        where used.work_id = w.id
      ) as sources
    from public.works as w
    where w.id in (select work_id from (${inUseWorkIds(sql)}) as in_use)
    order by w.id
  `;
}

export function loadAllWorks(sql: Sql): Promise<InUseWork[]> {
  return sql<InUseWork[]>`
    select w.id, w.original_title, w.original_authors,
      exists (
        select 1 from public.editions as e
        where e.work_id = w.id and e.simania_id > 0
      ) as has_hebrew,
      (
        select min(e.simania_id) from public.editions as e
        where e.work_id = w.id and e.simania_id > 0
      ) as simania_id
    from public.works as w
    order by w.id
  `;
}

export async function loadEditionWork(
  sql: Sql,
  simaniaId: number,
): Promise<EditionWork | null> {
  const [row] = await sql<EditionWork[]>`
    select w.id, w.original_title, w.original_authors
    from public.editions as e
    inner join public.works as w on w.id = e.work_id
    where e.simania_id = ${simaniaId}
  `;
  return row ?? null;
}

async function loadSiblingTitles(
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

async function loadLinkedSimaniaIds(sql: Sql): Promise<Set<number>> {
  const rows = await sql<{ simania_id: number }[]>`
    select simania_id from public.editions
    where simania_id > 0 and work_id is not null
  `;
  return new Set(rows.map((row) => Number(row.simania_id)));
}

function loadUnlinkedHebrewEditions(
  sql: Sql,
): Promise<UnlinkedHebrewEdition[]> {
  return sql<UnlinkedHebrewEdition[]>`
    select simania_id, title, author
    from public.editions
    where simania_id > 0 and work_id is null
    order by simania_id
  `;
}

async function countLinkedHebrewEditions(sql: Sql): Promise<number> {
  const [row] = await sql<{ count: string }[]>`
    select count(*)::text as count
    from public.editions
    where simania_id > 0 and work_id is not null
  `;
  return Number(row?.count ?? 0);
}

export { throttledWikimediaFetch };

export interface RunDeps {
  openProdDb: typeof openProdDb;
  loadInUseWorks: typeof loadInUseWorks;
  loadAllWorks: typeof loadAllWorks;
  loadLinkedSimaniaIds: typeof loadLinkedSimaniaIds;
  loadEditionWork: typeof loadEditionWork;
  loadSiblingTitles: typeof loadSiblingTitles;
  providers: UnlinkedEvidenceProviders;
  wrongLinkProviders: WrongLinkProviders;
  hebrewProviders: HebrewMeasureProviders;
  authorStore: (sql: Sql) => AuthorStore;
  wikidataHebrewAuthors: (names: string[]) => Promise<Map<string, string[]>>;
  strictLabel?: (englishName: string) => Promise<string | null>;
  /** Raw NLI author lookup (CLI only); main adds a per-run name memo. */
  nliAuthor?: (
    englishName: string,
  ) => Promise<{ records: number; names: string[] }>;
  resolveCacheDir: (
    args: string[],
    env: { get(name: string): string | undefined },
  ) => string | null;
  /** Raw page bridge (CLI only); main adds spacing, the cap and the count. */
  pageOriginal?: (simaniaId: number) => Promise<{ title: string } | null>;
  /** When true, the on-disk cache already has this page; spacing and the cap do not apply. */
  pageCached?: (simaniaId: number) => Promise<boolean>;
  /** Minimum gap between page fetch starts. */
  pageSpacingMs: number;
  hebrewAuthorBySound: (englishName: string) => Promise<string | null>;
  now: () => Date;
  log: (message: string) => void;
  error: (message: string) => void;
}

export const runDefaults: RunDeps = {
  openProdDb,
  loadInUseWorks,
  loadAllWorks,
  loadLinkedSimaniaIds,
  loadEditionWork,
  loadSiblingTitles,
  providers: {
    searchBooks,
    nliOriginal,
    wikidataOriginal,
    wikidataWork: findWikidataWork,
  },
  wrongLinkProviders: { bookDetails, nliOriginal },
  hebrewProviders: { bookDetails, nliOriginal, wikidataOriginal },
  authorStore: (sql) => sqlAuthorStore(sql),
  wikidataHebrewAuthors,
  strictLabel: undefined,
  resolveCacheDir: (args) => {
    if (args.includes("--no-cache")) return null;
    const index = args.indexOf("--cache-dir");
    const dir = index >= 0 ? args[index + 1] : undefined;
    return dir === undefined || dir === "" ? null : dir;
  },
  pageOriginal: undefined,
  pageSpacingMs: PAGE_SPACING_MS,
  hebrewAuthorBySound: (englishName) =>
    hebrewAuthorBySound(englishName, searchBooks),
  now: () => new Date(),
  log: console.log,
  error: console.error,
};

interface MeasureArgs {
  wrong: number | undefined;
  hebrew: boolean;
  all: boolean;
  sample: number | undefined;
  cacheDir: string | undefined;
  out: string | undefined;
  resume: string | undefined;
  pageCap: number;
}

function parseArgs(args: string[]): MeasureArgs | null {
  let wrong: number | undefined;
  let hebrew = false;
  let all = false;
  let sample: number | undefined;
  let cacheDir: string | undefined;
  let out: string | undefined;
  let resume: string | undefined;
  let pageCap: number | undefined;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--hebrew" && !hebrew) {
      hebrew = true;
      continue;
    }
    if (
      args[index] === "--wrong" && wrong === undefined &&
      /^[1-9]\d*$/.test(args[index + 1] ?? "")
    ) {
      const value = Number(args[++index]);
      if (!Number.isSafeInteger(value)) return null;
      wrong = value;
      continue;
    }
    if (
      args[index] === "--cache-dir" && cacheDir === undefined &&
      (args[index + 1] ?? "") !== ""
    ) {
      cacheDir = args[++index];
      continue;
    }
    if (
      args[index] === "--page-cap" && pageCap === undefined &&
      /^[1-9]\d*$/.test(args[index + 1] ?? "")
    ) {
      const value = Number(args[++index]);
      if (!Number.isSafeInteger(value)) return null;
      pageCap = value;
      continue;
    }
    if (args[index] === "--no-cache") continue;
    if (args[index] === "--runs-dir" && (args[index + 1] ?? "") !== "") {
      index++;
      continue;
    }
    if (
      (args[index] === "--out" || args[index] === "--resume") &&
      (args[index + 1] ?? "") !== ""
    ) {
      if (args[index] === "--out" && out === undefined) {
        out = args[++index];
        continue;
      }
      if (args[index] === "--resume" && resume === undefined) {
        resume = args[++index];
        continue;
      }
      return null;
    }
    if (args[index] === "--all" && !all) {
      all = true;
      continue;
    }
    if (
      args[index] === "--sample" && sample === undefined &&
      /^[1-9]\d*$/.test(args[index + 1] ?? "")
    ) {
      const value = Number(args[++index]);
      if (!Number.isSafeInteger(value)) return null;
      sample = value;
      continue;
    }
    return null;
  }
  if (sample !== undefined && !all) return null;
  if (out !== undefined && resume !== undefined && out !== resume) return null;
  // Streaming and resume cover the work classification only.
  if ((out !== undefined || resume !== undefined) && (hebrew || wrong)) {
    return null;
  }
  return {
    wrong,
    hebrew,
    all,
    sample,
    cacheDir,
    out,
    resume,
    pageCap: pageCap ?? DEFAULT_PAGE_CAP,
  };
}

/**
 * Hebrew names from the shared module. The store is read-only: every write is
 * a no-op, so measure never writes to the database.
 */
async function defaultHebrewNames(
  sql: Sql,
  works: readonly Pick<InUseWork, "original_authors">[],
  deps: Pick<
    RunDeps,
    | "authorStore"
    | "wikidataHebrewAuthors"
    | "strictLabel"
    | "hebrewAuthorBySound"
    | "now"
  >,
): Promise<(englishName: string) => Promise<string[]>> {
  const base = deps.authorStore(sql);
  const store: AuthorStore = {
    ...base,
    create: () => Promise.resolve(crypto.randomUUID()),
    addNames: () => Promise.resolve(),
    merge: () => Promise.resolve(),
    markWikidataChecked: () => Promise.resolve(),
    markSoundChecked: () => Promise.resolve(),
  };
  const firsts = works
    .map((work) => work.original_authors?.[0]?.trim() ?? "")
    .filter((name) => nameKey(name));
  const { unknown } = await pickUnknownAuthors(firsts, store, deps.now);
  let answers = new Map<string, string[]>();
  let batchError: unknown = null;
  if (unknown.length > 0) {
    try {
      answers = await deps.wikidataHebrewAuthors(unknown);
    } catch (error) {
      batchError = error;
    }
  }
  const memo = new Map<string, Promise<string[]>>();
  return (englishName) => {
    let hit = memo.get(englishName);
    if (!hit) {
      hit = resolveHebrewNames(englishName, {
        store,
        soundStore: store,
        strictLabel: deps.strictLabel,
        wikidataAnswers: (name) => {
          if (batchError !== null && unknown.includes(name)) throw batchError;
          return answers.get(name);
        },
        sound: deps.hebrewAuthorBySound,
        now: deps.now,
      });
      memo.set(englishName, hit);
      hit.catch(() => memo.delete(englishName));
    }
    return hit;
  };
}

export async function main(
  argsOrOverrides: string[] | Partial<RunDeps> = Deno.args,
  overrides: Partial<RunDeps> = {},
): Promise<number> {
  const args = Array.isArray(argsOrOverrides) ? argsOrOverrides : Deno.args;
  const suppliedOverrides = Array.isArray(argsOrOverrides)
    ? overrides
    : argsOrOverrides;
  const requested = parseArgs(args);
  const deps = { ...runDefaults, ...suppliedOverrides };
  if (requested === null) {
    deps.error(
      "Usage: measure-links.ts [--all [--sample <positive integer>]] [--hebrew] [--wrong <positive integer>] [--cache-dir <dir>] [--no-cache] [--page-cap <positive integer>] [--runs-dir <dir>] [--out <file> | --resume <file>]",
    );
    return 2;
  }
  const mode = requested.all ? "measure-links-all" : "measure-links";
  let finalIndices = new Set<number>();
  let resumeRunId: string | undefined;
  if (requested.resume !== undefined) {
    try {
      const state = readResume(requested.resume);
      if (state.mode !== "" && state.mode !== mode) throw new Error("mode");
      finalIndices = state.finalIndices;
      resumeRunId = state.run_id;
    } catch {
      deps.error(
        "Usage: --resume needs an earlier --out file of the same mode",
      );
      return 2;
    }
  }
  const outPath = requested.resume ?? requested.out;
  const runId = resumeRunId ?? newRunId();
  const startedAt = new Date().toISOString();
  const runOut = outPath !== undefined
    ? openRunOut(outPath, { runId, mode })
    : null;
  const history = historyRecorder(runsDir(args, Deno.env), {
    runId,
    mode: "measure",
    startedAt,
    matcherVersion: () => matcherVersion(),
  });
  const originalFetch = globalThis.fetch;
  const cacheStats: CacheStats = newStats();
  const session = statsSession();
  const cacheDir = deps.resolveCacheDir(args, Deno.env);
  globalThis.fetch = session.wrap(
    throttledWikimediaFetch(originalFetch),
    cacheDir
      ? (inner) => cachedFetch(inner, { dir: cacheDir, stats: cacheStats })
      : undefined,
  );
  let sql: Sql | null = null;
  try {
    sql = await deps.openProdDb({ readOnly: true });
    const [works, linked] = await Promise.all([
      requested.all ? deps.loadAllWorks(sql) : deps.loadInUseWorks(sql),
      deps.loadLinkedSimaniaIds(sql),
    ]);
    const unlinked = works.filter((work) => !work.has_hebrew);
    const checkedUnlinked = requested.sample === undefined
      ? unlinked
      : sampleLinkedWorks(unlinked, requested.sample);
    const measureProviders: UnlinkedEvidenceProviders = {
      ...deps.providers,
      ...(deps.providers.hebrewNames || deps.providers.hebrewAuthor ? {} : {
        hebrewNames: await defaultHebrewNames(sql, checkedUnlinked, deps),
      }),
      siblingTitles: deps.providers.siblingTitles ??
        ((author, title) => deps.loadSiblingTitles(sql!, author, title)),
    };
    if (deps.nliAuthor && !measureProviders.nliAuthor) {
      const nliAuthorMemo = new Map<
        string,
        Promise<{ records: number; names: string[] }>
      >();
      measureProviders.nliAuthor = (name) => {
        const found = nliAuthorMemo.get(name);
        if (found) return found;
        const pending = deps.nliAuthor!(name);
        nliAuthorMemo.set(name, pending);
        pending.catch(() => nliAuthorMemo.delete(name));
        return pending;
      };
    }
    let pageFetches = 0;
    let pageCalls = 0;
    let lastPageStart = 0;
    let pageErrors = 0;
    let consecutivePageErrors = 0;
    const rawPage = deps.pageOriginal;
    const pageCached = deps.pageCached ??
      (cacheDir
        ? (id: number) => isCachedFresh(simaniaPageUrl(id), { dir: cacheDir })
        : () => Promise.resolve(false));
    const pageMemo = new Map<number, Promise<{ title: string } | null>>();
    const pageProvider = rawPage
      ? (id: number) => {
        pageCalls++;
        const hit = pageMemo.get(id);
        if (hit) return hit;
        const run = async (): Promise<{ title: string } | null> => {
          const cached = await pageCached(id);
          if (!cached) {
            if (pageFetches >= requested.pageCap) {
              throw new PageCapError(requested.pageCap);
            }
            pageFetches++;
            const wait = lastPageStart + deps.pageSpacingMs - Date.now();
            if (wait > 0) await new Promise((r) => setTimeout(r, wait));
            lastPageStart = Date.now();
          }
          try {
            const original = await rawPage(id);
            if (!cached) consecutivePageErrors = 0;
            return original;
          } catch (error) {
            pageMemo.delete(id);
            if (!(error instanceof PageServerError)) throw error;
            pageErrors++;
            consecutivePageErrors++;
            deps.error(JSON.stringify({
              warn: "simania_page_error",
              simania_id: error.simaniaId,
              status: error.status,
            }));
            if (
              consecutivePageErrors >= PAGE_ERRORS_CONSECUTIVE_MAX ||
              (pageFetches >= PAGE_ERRORS_RATE_MIN_FETCHES &&
                pageErrors / pageFetches > PAGE_ERRORS_RATE_MAX)
            ) {
              throw new PageErrorsError(
                consecutivePageErrors,
                pageErrors,
                pageFetches,
              );
            }
            return null;
          }
        };
        const promise = run();
        pageMemo.set(id, promise);
        promise.catch(() => pageMemo.delete(id));
        return promise;
      }
      : undefined;
    const providers: UnlinkedEvidenceProviders = {
      editionWork: (id) => deps.loadEditionWork(sql!, id),
      ...measureProviders,
      ...(pageProvider ? { pageOriginal: pageProvider } : {}),
    };
    const results: (UnlinkedWorkDecision | undefined)[] = [];
    const workLine = (index: number, decision: UnlinkedWorkDecision) => [
      JSON.stringify({
        title: checkedUnlinked[index].original_title,
        class: decision.class,
        ...(decision.hebrewName !== undefined
          ? { hebrew_name: decision.hebrewName }
          : {}),
      }),
    ];
    const record = (
      index: number,
      decision: UnlinkedWorkDecision,
      rechecked: boolean,
    ) => {
      const work = checkedUnlinked[index];
      history.add(work.id, { result: decision.class }, {
        title: work.original_title,
        author: work.original_authors?.[0],
        rechecked,
      });
    };
    let resumed = 0;
    // Deliberately sequential: providers and the Wikimedia throttle get one work at a time.
    for (let index = 0; index < checkedUnlinked.length; index++) {
      if (finalIndices.has(index)) {
        resumed++;
        results.push(undefined);
        continue;
      }
      const decision = await classifyUnlinkedWork(
        checkedUnlinked[index],
        linked,
        providers,
        { withName: true },
      );
      results.push(decision);
      runOut?.write(index, workLine(index, decision));
      // A failed work is written once, after its recheck.
      if (decision.class !== "failed") record(index, decision, false);
    }
    // End-of-run recheck: failed works run once more, one at a time.
    let rechecked = 0;
    for (let index = 0; index < results.length; index++) {
      if (results[index]?.class !== "failed") continue;
      rechecked++;
      const decision = await classifyUnlinkedWork(
        checkedUnlinked[index],
        linked,
        providers,
        { withName: true },
      );
      results[index] = decision;
      runOut?.write(index, workLine(index, decision), true);
      record(index, decision, true);
    }
    const classCounts: Record<UnlinkedWorkClass, number> = {
      missed: 0,
      failed: 0,
      no_english_author: 0,
      no_hebrew_author: 0,
      no_hebrew_editions: 0,
      no_author_books: 0,
      catalog_truncated: 0,
      unbridged_books: 0,
      catalog_checked: 0,
      hebrew_label_unconfirmed: 0,
      duplicate_work: 0,
      linked_other_work: 0,
    };
    const missedTitles: string[] = [];
    const duplicateTitles: string[] = [];
    const linkedOtherTitles: string[] = [];
    const hebrewLabelTitles: string[] = [];
    results.forEach((decision, index) => {
      if (!decision) return;
      const title = checkedUnlinked[index].original_title;
      classCounts[decision.class]++;
      if (decision.class === "missed") missedTitles.push(title);
      if (decision.class === "duplicate_work") duplicateTitles.push(title);
      if (decision.class === "linked_other_work") {
        linkedOtherTitles.push(title);
      }
      if (
        decision.class === "hebrew_label_unconfirmed" && decision.hebrewLabel
      ) {
        hebrewLabelTitles.push(decision.hebrewLabel);
      }
    });
    let wrongSample: Record<string, unknown> | undefined;
    if (requested.wrong !== undefined) {
      const linkedWorks = works.filter((work) => work.simania_id !== null);
      const sample = sampleLinkedWorks(linkedWorks, requested.wrong);
      let agree = 0;
      let differ = 0;
      let unknown = 0;
      const differTitles: [string, string][] = [];
      for (const work of sample) {
        const decision = await decideWrongLink(work, deps.wrongLinkProviders);
        if (decision.result === "agree") agree++;
        else if (decision.result === "differ") {
          differ++;
          differTitles.push([work.original_title, decision.nliTitle!]);
        } else unknown++;
      }
      wrongSample = {
        n: sample.length,
        agree,
        differ,
        unknown,
        wrong_link_unknown: unknown,
        wrong_rate_low: sample.length
          ? Number((differ / sample.length).toFixed(4))
          : 0,
        wrong_rate_high: sample.length
          ? Number(((differ + unknown) / sample.length).toFixed(4))
          : 0,
        differ_titles: differTitles,
      };
    }
    let hebrew: Record<string, number> | undefined;
    if (requested.hebrew) {
      const [editions, linkedEditions] = await Promise.all([
        loadUnlinkedHebrewEditions(sql),
        countLinkedHebrewEditions(sql),
      ]);
      const counts: Record<HebrewEditionKind, number> = {
        translation_with_original: 0,
        translated_no_original: 0,
        no_evidence: 0,
        provider_failure: 0,
      };
      // Deliberately sequential: Wikimedia calls share the global throttle.
      const kinds: HebrewEditionKind[] = [];
      for (const edition of editions) {
        kinds.push(await decideHebrewEdition(edition, deps.hebrewProviders));
      }
      for (let index = 0; index < kinds.length; index++) {
        if (kinds[index] !== "provider_failure") continue;
        rechecked++;
        kinds[index] = await decideHebrewEdition(
          editions[index],
          deps.hebrewProviders,
        );
      }
      for (const kind of kinds) counts[kind]++;
      hebrew = {
        unlinked_editions: editions.length,
        ...counts,
        linked_editions: linkedEditions,
      };
    }
    // Only this invocation's works count.
    const sampled = checkedUnlinked.length - resumed;
    const scaled = (count: number) =>
      requested.sample !== undefined && sampled
        ? Math.round(count * unlinked.length / sampled)
        : count;
    const scaledClasses = Object.fromEntries(
      Object.entries(classCounts).map(([key, count]) => [key, scaled(count)]),
    ) as Record<UnlinkedWorkClass, number>;
    const counts = {
      // Duplicates count as missed.
      missed: scaledClasses.missed + scaledClasses.duplicate_work,
      hebrew_label_unconfirmed: scaledClasses.hebrew_label_unconfirmed,
      // Everything else that is neither missed, label-only, failed nor linked elsewhere.
      no_evidence: scaledClasses.no_english_author +
        scaledClasses.no_hebrew_author + scaledClasses.no_author_books +
        scaledClasses.catalog_truncated + scaledClasses.unbridged_books +
        scaledClasses.catalog_checked,
      failed: scaledClasses.failed,
    };
    const rate = (count: number) =>
      works.length ? Number((count / works.length).toFixed(4)) : 0;
    const missedRateLow = rate(counts.missed);
    const missedRateHigh = rate(
      counts.missed + counts.hebrew_label_unconfirmed + counts.failed,
    );
    const missedRateStrictHigh = rate(
      counts.missed + counts.hebrew_label_unconfirmed + counts.failed +
        scaledClasses.linked_other_work + scaledClasses.no_hebrew_author +
        scaledClasses.no_author_books + scaledClasses.catalog_truncated +
        scaledClasses.unbridged_books +
        NO_HEBREW_EDITIONS_FALSE_NONE *
          scaledClasses.no_hebrew_editions,
    );
    const classification = {
      ...counts,
      catalog_checked: scaledClasses.catalog_checked,
      no_english_author: scaledClasses.no_english_author,
      no_hebrew_author: scaledClasses.no_hebrew_author,
      ...(measureProviders.nliAuthor
        ? { no_hebrew_editions: scaledClasses.no_hebrew_editions }
        : {}),
      no_author_books: scaledClasses.no_author_books,
      catalog_truncated: scaledClasses.catalog_truncated,
      unbridged_books: scaledClasses.unbridged_books,
      duplicate_work: scaledClasses.duplicate_work,
      linked_other_work: scaledClasses.linked_other_work,
      missed_rate_low: missedRateLow,
      missed_rate_high: missedRateHigh,
      missed_rate_strict_high: missedRateStrictHigh,
      hebrew_label_titles: hebrewLabelTitles,
      duplicate_titles: duplicateTitles,
      linked_other_titles: linkedOtherTitles,
      rechecked,
      ...(requested.resume !== undefined ? { resumed } : {}),
    };
    const measurement = requested.all
      ? (() => {
        return {
          all_works: works.length,
          unlinked: unlinked.length,
          sampled,
          missed_in_sample: classCounts.missed + classCounts.duplicate_work,
          failed_in_sample: classCounts.failed,
          missed_estimate: counts.missed,
          missed_rate: missedRateLow,
          missed_titles: missedTitles,
          ...classification,
        };
      })()
      : {
        in_use_works: works.length,
        unlinked_in_use: unlinked.length,
        missed_rate: missedRateLow,
        missed_titles: missedTitles,
        ...classification,
      };
    const summary = {
      ...measurement,
      ...(pageProvider
        ? {
          page_fetches: pageFetches,
          page_calls: pageCalls,
          page_errors: pageErrors,
        }
        : {}),
      ...(requested.all ? {} : { in_use_by_source: inUseBySource(works) }),
      ...(wrongSample ? { wrong_sample: wrongSample } : {}),
      ...(hebrew ? { hebrew } : {}),
    };
    deps.log(JSON.stringify(summary));
    history.finish({
      args,
      summary,
      providers: JSON.parse(session.line()).providers,
    });
    return 0;
  } catch (error) {
    // A block or the cap stops the run: no retry, no summary.
    if (error instanceof PageBlockedError) {
      deps.error(JSON.stringify({
        error: "simania_page_blocked",
        simania_id: error.simaniaId,
        reason: error.reason,
      }));
      return EXIT_PAGE_BLOCKED;
    }
    if (error instanceof PageCapError) {
      deps.error(JSON.stringify({
        error: "page_cap_reached",
        page_cap: error.cap,
      }));
      return EXIT_PAGE_CAP;
    }
    if (error instanceof PageErrorsError) {
      deps.error(JSON.stringify({
        error: "simania_page_errors",
        consecutive: error.consecutive,
        page_errors: error.pageErrors,
        page_fetches: error.pageFetches,
      }));
      return EXIT_PAGE_ERRORS;
    }
    throw error;
  } finally {
    runOut?.close();
    await sql?.end();
    globalThis.fetch = originalFetch;
    if (cacheDir) {
      console.error(JSON.stringify({ cache: cacheStats }));
    }
    console.error(session.line());
  }
}

/** Overrides used only when invoked as a CLI entrypoint. */
export function cliOverrides(): Partial<RunDeps> {
  return {
    strictLabel: wikidataHebrewAuthorStrict,
    resolveCacheDir: resolveCliCacheDir,
    pageOriginal: fetchPageOriginal,
    nliAuthor: (name) => fetchNliAuthor(name),
  };
}

if (import.meta.main) {
  try {
    const policy = { timeoutMs: 25000, pauseMs: 1000 };
    setProviderRetry(policy);
    setSimaniaRetry(policy);
    Deno.exit(await main(Deno.args, cliOverrides()));
  } catch (error) {
    console.error(
      error instanceof Error ? error.message : "Link measurement failed.",
    );
    Deno.exit(1);
  }
}
