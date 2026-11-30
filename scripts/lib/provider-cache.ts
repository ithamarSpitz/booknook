// On-disk response cache for provider fetches (dev scripts only).
const HOSTS = new Set([
  "www.wikidata.org",
  "query.wikidata.org",
  "nli.alma.exlibrisgroup.com",
  "en.wiktionary.org",
  "simania.co.il",
  "www.simania.co.il",
  "api.hardcover.app",
]);
const DAY_MS = 24 * 60 * 60 * 1000;
const NON_EMPTY_TTL_MS = 30 * DAY_MS;
const EMPTY_TTL_MS = 7 * DAY_MS;
const ENTRY_VERSION = 2;
// Request headers (authorization, x-api-key, ...) are never part of the key
// and never stored: an entry holds only status, content type and body.

export interface GroupStats {
  hits: number;
  misses: number;
  stored: number;
  rejected: number;
}

export type CacheStats = GroupStats;

export function newStats(): CacheStats {
  return { hits: 0, misses: 0, stored: 0, rejected: 0 };
}

function groupOf(hostname: string): string {
  if (hostname.endsWith("wikidata.org")) return "wikidata";
  if (hostname.includes("simania")) return "simania";
  if (hostname.includes("exlibris")) return "nli";
  if (hostname.includes("hardcover")) return "hardcover";
  return "wiktionary";
}

/** File operations; injectable so tests need no write permission. */
export interface CacheFs {
  readTextFile(path: string): Promise<string>;
  writeTextFile(path: string, text: string): Promise<void>;
  mkdir(dir: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove?(path: string): Promise<void>;
}

const denoFs: CacheFs = {
  readTextFile: (path) => Deno.readTextFile(path),
  writeTextFile: (path, text) => Deno.writeTextFile(path, text),
  mkdir: (dir) => Deno.mkdir(dir, { recursive: true }),
  rename: (from, to) => Deno.rename(from, to),
  remove: (path) => Deno.remove(path),
};

export interface CacheOptions {
  fs?: CacheFs;
  dir: string;
  ttlMs?: number;
  now?: () => number;
  stats?: CacheStats;
  /** Per-provider stats, keyed by wikidata, simania, nli, hardcover, wiktionary. */
  groups?: Record<string, GroupStats>;
}

/** The Hardcover quota query is never cached: its answer is in a header. */
function isBudgetQuery(body: string): boolean {
  try {
    const query = JSON.parse(body)?.query;
    return typeof query === "string" &&
      /^\s*\{\s*me\s*\{\s*id\s*\}\s*\}\s*$/.test(query);
  } catch {
    return false;
  }
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const json = JSON.parse(text);
    return json && typeof json === "object" && !Array.isArray(json)
      ? json as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

/** Simania replies may be plain JSON or SSE: the envelopes are the `data:`
 * lines when there are any, else the whole body (framing of `parseMcp` in
 * `supabase/functions/_shared/simania.ts`). */
function simaniaEnvelopes(text: string): (Record<string, unknown> | null)[] {
  const dataLines = text.split(/\r?\n/).filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim());
  // A frame that is not a JSON object stays `null`, so the check can reject it.
  return (dataLines.length ? dataLines : [text]).map(parseObject);
}

/** The tool payload of one envelope: the `result.content[].text` strings. */
function simaniaTexts(envelope: Record<string, unknown>): string[] {
  const content = (envelope.result as { content?: unknown } | undefined)
    ?.content;
  if (!Array.isArray(content)) return [];
  return content.map((item) => (item as { text?: unknown })?.text)
    .filter((text): text is string => typeof text === "string");
}

/** Valid only when some envelope is JSON-RPC with a `result`, and no envelope
 * has `error`, `result.isError` true, or an error payload in its text. */
function isSimaniaOk(text: string): boolean {
  const envelopes = simaniaEnvelopes(text);
  if (envelopes.length === 0) return false;
  for (const envelope of envelopes) {
    // Every frame must be a JSON-RPC object whose `result` is an object with
    // a `content` array; anything else rejects the whole body.
    if (envelope === null || "error" in envelope) return false;
    const result = envelope.result;
    if (!result || typeof result !== "object" || Array.isArray(result)) {
      return false;
    }
    if (!Array.isArray((result as { content?: unknown }).content)) return false;
    if ((result as { isError?: unknown }).isError === true) return false;
    for (const payload of simaniaTexts(envelope)) {
      let inner: unknown;
      try {
        inner = JSON.parse(payload);
      } catch {
        continue; // plain text payload
      }
      if (
        inner && typeof inner === "object" && !Array.isArray(inner) &&
        ("error" in inner || (inner as { isError?: unknown }).isError === true)
      ) return false;
    }
  }
  return true;
}

/** Per-provider body check: true only when the answer may be stored.
 * Anything else (HTML gateway or captcha pages, malformed bodies, error
 * shapes) is rejected. */
function passesBodyCheck(group: string, status: number, text: string): boolean {
  switch (group) {
    case "simania":
      return isSimaniaOk(text);
    case "nli":
      return /<(?:[\w.-]+:)?searchRetrieveResponse[\s>]/.test(text) &&
        !/<(?:[\w.-]+:)?diagnostics[\s>/]/.test(text);
    case "hardcover": {
      const o = parseObject(text);
      const data = o?.data;
      return status === 200 && o !== null && !("errors" in o) &&
        !("error" in o) && data !== null && typeof data === "object" &&
        !Array.isArray(data);
    }
    case "wikidata": {
      const o = parseObject(text);
      if (o === null || "error" in o) return false;
      const bindings = (o.results as { bindings?: unknown } | undefined)
        ?.bindings;
      const entities = o.entities;
      return Array.isArray(bindings) || Array.isArray(o.search) ||
        (entities !== null && typeof entities === "object" &&
          !Array.isArray(entities));
    }
    case "wiktionary": {
      if (status === 404) return true;
      // A 200 for a word with no Hebrew section has other languages and no
      // `he`: a real (empty) answer. Only non-objects and API errors fail.
      const o = parseObject(text);
      return status === 200 && o !== null && !("error" in o);
    }
    default:
      return false;
  }
}

/** Keys under which `searchBooks` (supabase/functions/_shared/simania.ts) reads its result list. */
const SIMANIA_LIST_KEYS = ["books", "results", "items", "data"] as const;

/** A tool payload holding no items: `null`, an empty array or object, or an
 * object whose only fields are empty known result lists. An object with any
 * other field (a book's details, for example) is an answer. */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (typeof value !== "object") return false;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return true;
  return entries.every(([key, v]) =>
    (SIMANIA_LIST_KEYS as readonly string[]).includes(key) &&
    Array.isArray(v) && v.length === 0
  );
}

/** Simania: the inner `result.content[].text` JSON, not the envelope. */
function isSimaniaEmpty(text: string): boolean {
  let seen = false;
  for (const envelope of simaniaEnvelopes(text)) {
    if (envelope === null || !("result" in envelope)) continue;
    seen = true;
    const joined = simaniaTexts(envelope).join("");
    if (joined.trim() === "") continue; // no items at all
    let payload: unknown;
    try {
      payload = JSON.parse(joined);
    } catch {
      return false; // plain text payload: assume an answer
    }
    if (!isEmptyValue(payload)) return false;
  }
  return seen;
}

function isWikidataEmpty(object: Record<string, unknown>): boolean {
  if (Array.isArray(object.search)) return object.search.length === 0;
  const bindings =
    (object.results as { bindings?: unknown } | undefined)?.bindings;
  if (Array.isArray(bindings)) return bindings.length === 0;
  const entities = object.entities;
  if (entities && typeof entities === "object") {
    const found = Object.values(entities as Record<string, unknown>)
      .filter((e) => (e as { missing?: unknown })?.missing === undefined);
    return found.length === 0;
  }
  return false;
}

/** Empty answer (7-day TTL instead of 30), using the provider's own shape. */
function isEmptyBody(group: string, status: number, text: string): boolean {
  if (status === 404 || text.trim() === "") return true;
  switch (group) {
    case "simania":
      return isSimaniaEmpty(text);
    case "nli":
      return /<(?:[\w.-]+:)?numberOfRecords[^>]*>\s*0\s*<\//.test(text);
    case "hardcover": {
      const data = parseObject(text)?.data;
      return data === null || data === undefined ||
        (typeof data === "object" &&
          Object.values(data as Record<string, unknown>).every((v) =>
            v === null || (Array.isArray(v) && v.length === 0)
          ));
    }
    case "wikidata": {
      const object = parseObject(text);
      return object !== null && isWikidataEmpty(object);
    }
    case "wiktionary": {
      // The client reads only `he`; missing or empty means no definitions.
      const he = parseObject(text)?.he;
      return !Array.isArray(he) || he.length === 0;
    }
    default:
      return false;
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Drops the per-call JSON-RPC `id` (a running counter) so equal requests share a key. */
function normalizeBody(body: string): string {
  try {
    const parsed = JSON.parse(body);
    if (
      parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
      "jsonrpc" in parsed && "id" in parsed
    ) {
      const { id: _id, ...rest } = parsed;
      return JSON.stringify(rest);
    }
  } catch {
    // not JSON: use as is
  }
  return body;
}

export function cachedFetch(
  fetchImpl: typeof fetch,
  options: CacheOptions,
): typeof fetch {
  const now = options.now ?? Date.now;
  const stats = options.stats;
  const bump = (group: string, field: keyof GroupStats) => {
    if (stats) stats[field]++;
    const g = options.groups;
    if (g) (g[group] ??= newStats())[field]++;
  };
  const fs = options.fs ?? denoFs;
  // Single-flight: concurrent requests with the same key share one fetch.
  const inFlight = new Map<string, Promise<{ stored: boolean; response: Response | null; error?: unknown }>>();
  return async (input, init) => {
    const request = new Request(input as Request | string | URL, init);
    const url = new URL(request.url);
    if (!HOSTS.has(url.hostname)) return fetchImpl(input, init);
    const body = await request.clone().text();
    const group = groupOf(url.hostname);
    if (group === "hardcover" && isBudgetQuery(body)) {
      return fetchImpl(input, init);
    }
    const key = await sha256(
      JSON.stringify([request.method, request.url, normalizeBody(body)]),
    );
    const path = `${options.dir}/${key}.json`;
    try {
      const entry = JSON.parse(await fs.readTextFile(path));
      const ttl = options.ttlMs ??
        (entry.empty ? EMPTY_TTL_MS : NON_EMPTY_TTL_MS);
      if (entry.v === ENTRY_VERSION && now() - entry.savedAt <= ttl) {
        bump(group, "hits");
        const nullBody = [101, 204, 205, 304].includes(entry.status);
        return new Response(nullBody ? null : entry.body, {
          status: entry.status,
          headers: entry.contentType
            ? { "content-type": entry.contentType }
            : {},
        });
      }
    } catch {
      // missing or unreadable entry: fetch
    }

    // Single-flight: if another request with the same key is already fetching,
    // wait for it then read the stored entry or get a clone.
    const existing = inFlight.get(key);
    if (existing) {
      const result = await existing;
      if (result.error !== undefined) throw result.error;
      bump(group, "hits");
      if (result.stored) {
        // Read the stored entry
        try {
          const entry = JSON.parse(await fs.readTextFile(path));
          const nullBody = [101, 204, 205, 304].includes(entry.status);
          return new Response(nullBody ? null : entry.body, {
            status: entry.status,
            headers: entry.contentType
              ? { "content-type": entry.contentType }
              : {},
          });
        } catch {
          // Stored entry unreadable; shouldn't happen, but fall through
        }
      }
      // Non-storable response: return a clone
      if (result.response) return result.response.clone();
      // Should not reach here, but fall through to own fetch
    }

    // This is the first request for this key: do the fetch.
    let resolveInFlight!: (v: { stored: boolean; response: Response | null; error?: unknown }) => void;
    const flight = new Promise<{ stored: boolean; response: Response | null; error?: unknown }>((r) => {
      resolveInFlight = r;
    });
    inFlight.set(key, flight);

    bump(group, "misses");
    let response: Response;
    try {
      response = await fetchImpl(input, init);
    } catch (error) {
      inFlight.delete(key);
      resolveInFlight({ stored: false, response: null, error });
      throw error;
    }
    const storable = (response.status >= 200 && response.status < 300) ||
      (response.status === 404 && url.hostname === "en.wiktionary.org");
    let stored = false;
    if (storable) {
      try {
        const text = await response.clone().text();
        if (!passesBodyCheck(group, response.status, text)) {
          bump(group, "rejected");
          inFlight.delete(key);
          resolveInFlight({ stored: false, response: response.clone() });
          return response;
        }
        await fs.mkdir(options.dir);
        const temp = `${path}.${crypto.randomUUID()}.tmp`;
        await fs.writeTextFile(
          temp,
          JSON.stringify({
            v: ENTRY_VERSION,
            empty: isEmptyBody(group, response.status, text),
            status: response.status,
            contentType: response.headers.get("content-type"),
            body: text,
            savedAt: now(),
          }),
        );
        try {
          try {
            await fs.rename(temp, path);
          } catch {
            // Windows: rename over an existing file can fail; retry once
            try {
              await fs.remove?.(path);
            } catch { /* ignore */ }
            await fs.rename(temp, path);
          }
        } catch (error) {
          // Never leave a temp file behind. Entries are read only by their
          // exact `<key>.json` path, so a stray `.tmp` is never an entry.
          try {
            await fs.remove?.(temp);
          } catch { /* ignore */ }
          throw error;
        }
        bump(group, "stored");
        stored = true;
      } catch {
        // cache write failure must not break the run
      }
    }
    inFlight.delete(key);
    resolveInFlight({ stored, response: response.clone() });
    return response;
  };
}
