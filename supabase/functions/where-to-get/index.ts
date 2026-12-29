import { requireUser, serviceClient } from "../_shared/db.ts";
import {
  authorSearchWord,
  bookTitleForSearch,
  inStockCodes,
  placesFor,
} from "../_shared/stock.ts";
import { lookupBooksefer } from "../_shared/booksefer.ts";
import { lookupEvrit, STOCK_USER_AGENT } from "../_shared/evrit.ts";
import {
  GOLDMUND_CATALOG_URL,
  goldmundPlaces,
  parseGoldmundCatalog,
} from "../_shared/goldmund.ts";
import type {
  StockPlace,
  WhereToGetRequest,
  WhereToGetResponse,
} from "../_shared/types.ts";
import {
  body,
  errorResponse,
  fetchTimeout,
  HttpError,
  json,
  options,
} from "../_shared/utils.ts";

const HOST = "https://tlv-libraries.primo.exlibrisgroup.com";
const INSTITUTION = "972SZA_INST";
const VIEW = "972SZA_INST:972SZA";
const USER_AGENT = STOCK_USER_AGENT;
const OK_TTL_MS = 6 * 60 * 60 * 1000;
const LIBRARY_OK_TTL_MS = 60 * 60 * 1000;
const EVRIT_OK_TTL_MS = 24 * 60 * 60 * 1000;
const UNKNOWN_TTL_MS = 10 * 60 * 1000;
const CATALOG_TTL_MS = 24 * 60 * 60 * 1000;
const TOKEN_TTL_MS = 30 * 60 * 1000;
const LOOKUP_TIMEOUT_MS = 3000;
const CATALOG_TIMEOUT_MS = 8000;
const PENDING_TTL_MS = 2 * 60 * 1000;

type Book = { title: string; author: string | null };
type LookupResult = { status: "ok" | "unknown"; places: StockPlace[] };
type StockSource = WhereToGetResponse["source"];
type QueuedSource = "haifa-libraries" | "tirat-library" | "simania-stores";
type Fetcher = typeof fetch;
type Database = ReturnType<typeof serviceClient>;
type CatalogItems = Array<[string, string]>;

const tokenCache = new WeakMap<Fetcher, { token: string; expiresAt: number }>();
let lastCleanupAt = Number.NEGATIVE_INFINITY;
let goldmundMemory: { fetchedAt: string; items: CatalogItems } | null = null;

async function timedFetch(
  fetcher: Fetcher,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  if (timeoutMs <= 0) throw new DOMException("Lookup timed out", "AbortError");
  if (fetcher === globalThis.fetch) {
    return await fetchTimeout(url, init, timeoutMs);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetcher(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A field query returns only the book's own records; a free-text query is ranked
 * differently between requests and can return none of them.
 */
function searchQuery(book: Book): string {
  // Commas and semicolons separate Primo query clauses.
  const clean = (value: string) => value.replace(/[,;]/g, " ");
  const title = `title,contains,${clean(bookTitleForSearch(book.title))},AND`;
  const author = clean(authorSearchWord(book.author));
  return author ? `${title};creator,contains,${author},AND` : title;
}

class UpstreamStatusError extends Error {
  constructor(readonly status: number) {
    super(`TLV libraries returned ${status}.`);
  }
}

/** Reads the body as JSON under the same deadline as the request itself. */
async function responseJson(
  response: Response,
  deadlineAt: number,
): Promise<unknown> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new UpstreamStatusError(response.status);
  }
  if (!response.body) throw new Error("Empty upstream response.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new DOMException("Lookup timed out", "AbortError")),
      Math.max(0, deadlineAt - performance.now()),
    );
  });
  try {
    for (;;) {
      const { done, value } = await Promise.race([reader.read(), expired]);
      if (done) break;
      chunks.push(value);
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
  const bytes = new Uint8Array(
    chunks.reduce((total, chunk) => total + chunk.length, 0),
  );
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export async function lookupTlvLibraries(
  book: Book,
  fetcher: Fetcher = globalThis.fetch,
  timeoutMs = LOOKUP_TIMEOUT_MS,
  now: () => number = Date.now,
): Promise<LookupResult> {
  const deadlineAt = performance.now() + timeoutMs;
  const remaining = () => deadlineAt - performance.now();
  try {
    let cached = tokenCache.get(fetcher);
    if (!cached || cached.expiresAt <= now()) {
      const guestUrl = new URL(
        `/primaws/rest/pub/institution/${INSTITUTION}/guestJwt`,
        HOST,
      );
      guestUrl.searchParams.set("isGuest", "true");
      guestUrl.searchParams.set("lang", "he");
      guestUrl.searchParams.set("targetUrl", `${HOST}/discovery/search`);
      guestUrl.searchParams.set("viewId", VIEW);
      const tokenValue = await responseJson(
        await timedFetch(
          fetcher,
          guestUrl.toString(),
          { headers: { "User-Agent": USER_AGENT } },
          remaining(),
        ),
        deadlineAt,
      );
      if (typeof tokenValue !== "string" || !tokenValue) {
        throw new Error("Invalid guest token.");
      }
      cached = { token: tokenValue, expiresAt: now() + TOKEN_TTL_MS };
      tokenCache.set(fetcher, cached);
    }

    const searchUrl = new URL("/primaws/rest/pub/pnxs", HOST);
    for (
      const [key, value] of Object.entries({
        inst: INSTITUTION,
        vid: VIEW,
        lang: "he",
        tab: "Everything",
        scope: "MyInstitution",
        q: searchQuery(book),
        mode: "advanced",
        limit: "20",
        offset: "0",
        sort: "rank",
        skipDelivery: "N",
        rtaLinks: "true",
        pcAvailability: "false",
        getMore: "0",
      })
    ) searchUrl.searchParams.set(key, value);

    let searchValue: unknown;
    try {
      searchValue = await responseJson(
        await timedFetch(
          fetcher,
          searchUrl.toString(),
          {
            headers: {
              Authorization: `Bearer ${cached.token}`,
              "User-Agent": USER_AGENT,
            },
          },
          remaining(),
        ),
        deadlineAt,
      );
    } catch (error) {
      // A rejected guest token must not keep failing lookups until it expires.
      if (
        error instanceof UpstreamStatusError &&
        (error.status === 401 || error.status === 403) &&
        tokenCache.get(fetcher) === cached
      ) tokenCache.delete(fetcher);
      throw error;
    }
    if (!searchValue || typeof searchValue !== "object") {
      throw new Error("Invalid search response.");
    }
    const docs = (searchValue as { docs?: unknown }).docs;
    if (!validDocs(docs)) {
      throw new Error("Search response has malformed documents.");
    }
    return { status: "ok", places: placesFor(inStockCodes(docs, book)) };
  } catch {
    return { status: "unknown", places: [] };
  }
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.every((item) => typeof item === "string");
}

/** Absent or null optional fields are fine (Primo omits or nulls empty fields); only wrong types are malformed. */
function optionalStrings(value: unknown): boolean {
  return value === undefined || value === null || stringArray(value);
}

function validDocs(value: unknown): value is Array<{
  pnx: {
    display: { title?: string[]; creator?: string[]; contributor?: string[] };
  };
  delivery?: {
    holding?: Array<{
      libraryCode: string;
      mainLocation: string;
      subLocation: string;
      availabilityStatus: string;
    }>;
  };
}> {
  if (!Array.isArray(value)) return false;
  return value.every((item) => {
    if (!item || typeof item !== "object") return false;
    const doc = item as Record<string, unknown>;
    if (!doc.pnx || typeof doc.pnx !== "object") return false;
    const display = (doc.pnx as Record<string, unknown>).display;
    if (!display || typeof display !== "object") return false;
    const fields = display as Record<string, unknown>;
    if (
      !optionalStrings(fields.title) || !optionalStrings(fields.creator) ||
      !optionalStrings(fields.contributor)
    ) return false;
    if (doc.delivery === undefined || doc.delivery === null) return true;
    if (!doc.delivery || typeof doc.delivery !== "object") return false;
    const holdings = (doc.delivery as Record<string, unknown>).holding;
    if (holdings === undefined || holdings === null) return true;
    if (!Array.isArray(holdings)) return false;
    return holdings.every((holding) => {
      if (!holding || typeof holding !== "object") return false;
      const row = holding as Record<string, unknown>;
      return typeof row.libraryCode === "string" &&
        typeof row.mainLocation === "string" &&
        typeof row.subLocation === "string" &&
        typeof row.availabilityStatus === "string";
    });
  });
}

type FunctionDeps = {
  requireUser: typeof requireUser;
  serviceClient: () => Database;
  fetch: Fetcher;
  lookup?: (book: Book) => Promise<LookupResult>;
  lookupBooksefer?: (book: Book) => Promise<LookupResult>;
  lookupEvrit?: (book: Book) => Promise<{
    status: "ok" | "unknown";
    url: string | null;
  }>;
  now: () => number;
  lookupTimeoutMs: number;
};

const defaults: FunctionDeps = {
  requireUser,
  serviceClient,
  fetch: globalThis.fetch,
  now: Date.now,
  lookupTimeoutMs: LOOKUP_TIMEOUT_MS,
};

function result(
  status: WhereToGetResponse["status"],
  places: StockPlace[],
  source: StockSource = "tlv-libraries",
  url?: string | null,
): WhereToGetResponse {
  return url === undefined
    ? { source, status, places }
    : { source, status, places, url };
}

function failDb(error: { message?: string } | null): void {
  if (error) throw new Error(error.message || "Database request failed.");
}

async function cleanupOldLookups(
  db: Database,
  timestamp: number,
): Promise<void> {
  if (timestamp - lastCleanupAt < 60 * 60 * 1000) return;
  lastCleanupAt = timestamp;
  try {
    await db.from("stock_lookups").delete().lt(
      "at",
      new Date(timestamp - 24 * 60 * 60 * 1000).toISOString(),
    );
  } catch {
    // Opportunistic maintenance must not affect the response.
  }
  try {
    await db.from("stock_requests").delete().lt(
      "requested_at",
      new Date(timestamp - 24 * 60 * 60 * 1000).toISOString(),
    );
  } catch {
    // Same as above.
  }
}

const QUEUED_KEY_PREFIX: Record<QueuedSource, string> = {
  "haifa-libraries": "haifa",
  "tirat-library": "tirat",
  "simania-stores": "simstores",
};

/**
 * The Haifa/Tirat catalogs and Simania refuse Supabase server IPs, so a miss
 * is only queued here; the stock worker looks it up and fills stock_cache.
 */
async function queuedLookup(
  db: Database,
  source: QueuedSource,
  simaniaId: number,
  book: Book,
  userId: string,
  timestamp: number,
): Promise<WhereToGetResponse> {
  const key = `${QUEUED_KEY_PREFIX[source]}:${simaniaId}`;
  try {
    const cacheQuery = await db.from("stock_cache")
      .select("status,places,fetched_at")
      .eq("key", key)
      .maybeSingle();
    failDb(cacheQuery.error);
    const cached = cacheQuery.data as
      | (LookupResult & { fetched_at: string })
      | null;
    if (cached && Array.isArray(cached.places)) {
      const age = timestamp - new Date(cached.fetched_at).getTime();
      const okTtl = source === "simania-stores" ? OK_TTL_MS : LIBRARY_OK_TTL_MS;
      if (age < (cached.status === "ok" ? okTtl : UNKNOWN_TTL_MS)) {
        return result(cached.status, cached.places, source);
      }
    }

    const openQuery = await db.from("stock_requests")
      .select("id")
      .eq("key", key)
      .is("done_at", null)
      .gt("requested_at", new Date(timestamp - PENDING_TTL_MS).toISOString())
      .limit(1);
    failDb(openQuery.error);
    if ((openQuery.data as unknown[] | null)?.length) {
      return result("pending", [], source);
    }

    const admission = await db.rpc("acquire_stock_lookup", {
      p_user_id: userId,
    });
    failDb(admission.error);
    if (admission.data !== true) return result("unknown", [], source);

    const insert = await db.from("stock_requests").insert({
      key,
      source,
      simania_id: simaniaId,
      title: book.title,
      author: book.author,
    });
    failDb(insert.error);
    return result("pending", [], source);
  } catch {
    return result("unknown", [], source);
  }
}

async function fetchCatalog(
  fetcher: Fetcher,
  timeoutMs: number,
): Promise<CatalogItems | null> {
  const deadlineAt = performance.now() + timeoutMs;
  try {
    const response = await timedFetch(
      fetcher,
      GOLDMUND_CATALOG_URL,
      { headers: { "User-Agent": USER_AGENT } },
      timeoutMs,
    );
    return parseGoldmundCatalog(await responseJson(response, deadlineAt));
  } catch {
    return null;
  }
}

async function catalogItems(
  db: Database,
  fetcher: Fetcher,
  timestamp: number,
): Promise<CatalogItems | null> {
  const metadataQuery = await db.from("store_catalogs")
    .select("fetched_at")
    .eq("source", "goldmund")
    .maybeSingle();
  failDb(metadataQuery.error);
  const metadata = metadataQuery.data as { fetched_at: string | null } | null;
  let fetchedAt = metadata?.fetched_at ?? null;
  let items: CatalogItems = [];

  if (fetchedAt && goldmundMemory?.fetchedAt === fetchedAt) {
    items = goldmundMemory.items;
  } else if (metadata) {
    const catalogQuery = await db.from("store_catalogs")
      .select("items,fetched_at")
      .eq("source", "goldmund")
      .maybeSingle();
    failDb(catalogQuery.error);
    const row = catalogQuery.data as {
      items: unknown;
      fetched_at: string | null;
    } | null;
    fetchedAt = row?.fetched_at ?? null;
    if (Array.isArray(row?.items)) items = row.items as CatalogItems;
    if (fetchedAt) goldmundMemory = { fetchedAt, items };
  }

  const stale = !fetchedAt ||
    timestamp - new Date(fetchedAt).getTime() >= CATALOG_TTL_MS;
  if (items.length === 0 || stale) {
    const claim = await db.rpc("claim_store_catalog_refresh", {
      p_source: "goldmund",
    });
    failDb(claim.error);
    if (claim.data === true) {
      const refreshed = await fetchCatalog(fetcher, CATALOG_TIMEOUT_MS);
      if (refreshed) {
        const refreshedAt = new Date(timestamp).toISOString();
        const write = await db.from("store_catalogs").upsert({
          source: "goldmund",
          items: refreshed,
          fetched_at: refreshedAt,
        });
        if (!write.error) {
          items = refreshed;
          goldmundMemory = { fetchedAt: refreshedAt, items };
        }
      }
    }
  }
  return items.length ? items : null;
}

export function createHandler(overrides: Partial<FunctionDeps> = {}) {
  const deps = { ...defaults, ...overrides };
  return async (req: Request): Promise<Response> => {
    const preflight = options(req);
    if (preflight) return preflight;
    try {
      const userId = await deps.requireUser(req);
      const input = await body<Partial<WhereToGetRequest>>(req);
      if (!Number.isSafeInteger(input?.simania_id) || input.simania_id === 0) {
        throw new HttpError(400, "A valid Simania ID is required.");
      }
      const source = input.source ?? "tlv-libraries";
      if (
        !([
          "tlv-libraries",
          "goldmund",
          "evrit",
          "haifa-libraries",
          "tirat-library",
          "simania-stores",
          "booksefer",
        ] as const).includes(source as StockSource)
      ) {
        throw new HttpError(400, "Unknown availability source.");
      }

      const timestamp = deps.now();
      const db = deps.serviceClient();
      await cleanupOldLookups(db, timestamp);
      const editionQuery = await db.from("editions")
        .select("title,author")
        .eq("simania_id", input.simania_id)
        .maybeSingle();
      failDb(editionQuery.error);
      const edition = editionQuery.data as Book | null;
      if (!edition?.title) {
        return json(
          result("unknown", [], source, source === "evrit" ? null : undefined),
        );
      }

      if (source === "goldmund") {
        const items = await catalogItems(db, deps.fetch, timestamp);
        return json(result(
          items ? "ok" : "unknown",
          items ? goldmundPlaces(items, edition) : [],
          "goldmund",
        ));
      }

      if (
        source === "haifa-libraries" || source === "tirat-library" ||
        source === "simania-stores"
      ) {
        return json(
          await queuedLookup(
            db,
            source,
            input.simania_id!,
            edition,
            userId,
            timestamp,
          ),
        );
      }

      const cachePrefix = source === "evrit"
        ? "evrit"
        : source === "booksefer"
        ? "booksefer"
        : "tlv";
      const cacheKey = `${cachePrefix}:${input.simania_id}`;
      const cacheQuery = await db.from("stock_cache")
        .select("status,places,url,fetched_at")
        .eq("key", cacheKey)
        .maybeSingle();
      failDb(cacheQuery.error);
      const cached = cacheQuery.data as {
        status: "ok" | "unknown";
        places: StockPlace[];
        url?: string | null;
        fetched_at: string;
      } | null;
      if (cached && Array.isArray(cached.places)) {
        const age = timestamp - new Date(cached.fetched_at).getTime();
        const ttl = cached.status === "ok"
          ? (source === "evrit" ? EVRIT_OK_TTL_MS : OK_TTL_MS)
          : UNKNOWN_TTL_MS;
        if (age < ttl) {
          return json(result(
            cached.status,
            cached.places,
            source,
            source === "evrit" ? cached.url ?? null : undefined,
          ));
        }
      }

      const admission = await db.rpc("acquire_stock_lookup", {
        p_user_id: userId,
      });
      failDb(admission.error);
      if (admission.data !== true) {
        return json(
          result("unknown", [], source, source === "evrit" ? null : undefined),
        );
      }

      if (source === "evrit") {
        let evritResult: { status: "ok" | "unknown"; url: string | null };
        try {
          evritResult = deps.lookupEvrit
            ? await deps.lookupEvrit(edition)
            : await lookupEvrit(edition, deps.fetch, deps.lookupTimeoutMs);
        } catch {
          evritResult = { status: "unknown", url: null };
        }
        try {
          await db.from("stock_cache").upsert({
            key: cacheKey,
            status: evritResult.status,
            places: [],
            url: evritResult.url,
            fetched_at: new Date(timestamp).toISOString(),
          });
        } catch {
          // The resolved product remains useful when caching fails.
        }
        return json(result(evritResult.status, [], "evrit", evritResult.url));
      }
      let lookupResult: LookupResult;
      try {
        if (source === "booksefer") {
          lookupResult = deps.lookupBooksefer
            ? await deps.lookupBooksefer(edition)
            : await lookupBooksefer(edition, deps.fetch, {
              timeoutMs: deps.lookupTimeoutMs,
            });
        } else {
          lookupResult = deps.lookup
            ? await deps.lookup(edition)
            : await lookupTlvLibraries(
              edition,
              deps.fetch,
              deps.lookupTimeoutMs,
              deps.now,
            );
        }
      } catch {
        lookupResult = { status: "unknown", places: [] };
      }

      try {
        await db.from("stock_cache").upsert({
          key: cacheKey,
          status: lookupResult.status,
          places: lookupResult.places,
          fetched_at: new Date(timestamp).toISOString(),
        });
      } catch {
        // Availability remains useful even when the cache cannot be updated.
      }
      return json(result(lookupResult.status, lookupResult.places, source));
    } catch (error) {
      return errorResponse(error);
    }
  };
}

export const handler = createHandler();
if (import.meta.main) Deno.serve(handler);
