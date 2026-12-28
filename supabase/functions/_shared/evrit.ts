import { authorKey, bookTitleForSearch, normTitle } from "./stock.ts";

export const EVRIT_HOME = "https://www.e-vrit.co.il/";
export const STOCK_USER_AGENT =
  "BookNook/1.0 (personal reading app; on-demand availability lookup)";
const EVRIT_SEARCH = "https://www.e-vrit.co.il/api/search";

type Book = { title: string; author: string | null };
type Fetcher = typeof fetch;
export type EvritResult = { status: "ok" | "unknown"; url: string | null };

async function responseJson(
  response: Response,
  deadlineAt: number,
): Promise<unknown> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new DOMException("Lookup timed out", "AbortError")),
      Math.max(0, deadlineAt - performance.now()),
    );
  });
  try {
    return await Promise.race([response.json(), expired]);
  } catch (error) {
    response.body?.cancel().catch(() => {});
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function validProductUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      (url.hostname !== "e-vrit.co.il" &&
        url.hostname !== "www.e-vrit.co.il") ||
      !/^\/product\/\d+(\/|$)/.test(url.pathname)
    ) return null;
    return url.href;
  } catch {
    return null;
  }
}

export async function lookupEvrit(
  book: Book,
  fetcher: Fetcher = globalThis.fetch,
  timeoutMs = 3000,
): Promise<EvritResult> {
  if (timeoutMs <= 0) return { status: "unknown", url: null };
  const deadlineAt = performance.now() + timeoutMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(0, timeoutMs));
  try {
    const response = await fetcher(EVRIT_SEARCH, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "User-Agent": STOCK_USER_AGENT,
      },
      body: JSON.stringify({ q: bookTitleForSearch(book.title) }),
      signal: controller.signal,
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { status: "unknown", url: null };
    }
    const value = await responseJson(response, deadlineAt);
    const rows = (value as {
      results?: { product?: { r?: unknown } };
    })?.results?.product?.r;
    if (!Array.isArray(rows)) return { status: "unknown", url: null };

    const wantedTitle = normTitle(bookTitleForSearch(book.title));
    const wantedAuthor = authorKey(book.author);
    if (book.author?.trim() && !wantedAuthor) {
      return { status: "ok", url: null };
    }
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const pd = (row as { pd?: unknown }).pd;
      if (!pd || typeof pd !== "object") continue;
      const product = pd as Record<string, unknown>;
      if (normTitle(product.title) !== wantedTitle) continue;
      if (wantedAuthor && !normTitle(product.author).includes(wantedAuthor)) {
        continue;
      }
      return { status: "ok", url: validProductUrl(product.siteUrl) };
    }
    return { status: "ok", url: null };
  } catch {
    return { status: "unknown", url: null };
  } finally {
    clearTimeout(timer);
  }
}
