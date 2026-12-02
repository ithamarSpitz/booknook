import { fetchSimaniaPage, pageOriginal } from "./simania-page.ts";

export const PAGE_ERRORS_CONSECUTIVE_MAX = 3;
export const PAGE_ERRORS_RATE_MIN_FETCHES = 100;
export const PAGE_ERRORS_RATE_MAX = 0.01;
export const DEFAULT_PAGE_CAP = 3000;
export const PAGE_SPACING_MS = 1000;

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

export interface PageProviderStats {
  page_fetches: number;
  page_calls: number;
  page_errors: number;
}

export interface PageProviderOptions {
  rawPage: (id: number) => Promise<{ title: string } | null>;
  pageCached: (id: number) => Promise<boolean>;
  pageCap: number;
  spacingMs: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  warn: (message: string) => void;
}

/** Build the run-scoped, live-fetch-limited Simania page provider. */
export function createPageProvider({
  rawPage,
  pageCached,
  pageCap,
  spacingMs,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  warn,
}: PageProviderOptions): {
  provider: (id: number) => Promise<{ title: string } | null>;
  stats: () => PageProviderStats;
} {
  let pageFetches = 0;
  let pageCalls = 0;
  let lastPageStart = 0;
  let pageErrors = 0;
  let consecutivePageErrors = 0;
  const pageMemo = new Map<number, Promise<{ title: string } | null>>();

  const provider = (id: number) => {
    pageCalls++;
    const hit = pageMemo.get(id);
    if (hit) return hit;
    const run = async (): Promise<{ title: string } | null> => {
      const cached = await pageCached(id);
      if (!cached) {
        if (pageFetches >= pageCap) throw new PageCapError(pageCap);
        pageFetches++;
        const wait = lastPageStart + spacingMs - now();
        if (wait > 0) await sleep(wait);
        lastPageStart = now();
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
        warn(JSON.stringify({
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
  };

  return {
    provider,
    stats: () => ({
      page_fetches: pageFetches,
      page_calls: pageCalls,
      page_errors: pageErrors,
    }),
  };
}

export interface NliAuthorAnswer {
  records: number;
  names: string[];
}

/** Build a run-scoped NLI author lookup memo. */
export function createNliAuthorMemo(
  nliAuthor: (englishName: string) => Promise<NliAuthorAnswer>,
): (englishName: string) => Promise<NliAuthorAnswer> {
  const memo = new Map<string, Promise<NliAuthorAnswer>>();
  return (name) => {
    const found = memo.get(name);
    if (found) return found;
    const pending = nliAuthor(name);
    memo.set(name, pending);
    pending.catch(() => memo.delete(name));
    return pending;
  };
}
