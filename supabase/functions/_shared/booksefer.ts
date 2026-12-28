import { unescape } from "jsr:@std/html@1.0.7/entities";
import entityList from "jsr:@std/html@1.0.7/named-entity-list.json" with {
  type: "json",
};
import { matchTitle } from "./catalog.ts";
import { STOCK_USER_AGENT } from "./evrit.ts";
import { authorKey, bookTitleForSearch, normTitle } from "./stock.ts";
import type { StockPlace } from "./types.ts";

const BOOKSEFER_HOME = "https://www.booksefer.co.il/";

export const BOOKSEFER_PLACE: StockPlace = {
  id: "booksefer",
  code: "BOOKSEFER",
  name: "בוקספר – ספרים יד שנייה",
  type: "store",
  address: "דרך העצמאות 82, חיפה",
  phone: "04-8663451",
  website: BOOKSEFER_HOME,
  lat: 32.81723,
  lng: 35.00222,
};

type Book = { title: string; author: string | null };
type Fetcher = typeof fetch;
type BookseferResult = { item: string; text: string };

function decodeHtml(value: string): string {
  return unescape(value.replace(/<[^>]*>/g, " "), { entityList })
    .replace(/\s+/g, " ")
    .trim();
}

export function parseBookseferResults(html: string): BookseferResult[] | null {
  if (!/page=search/i.test(html.replace(/&amp;/gi, "&"))) {
    return null;
  }

  const results: BookseferResult[] = [];
  const seen = new Set<string>();
  const anchors = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const anchor of html.matchAll(anchors)) {
    const hrefMatch = anchor[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i);
    if (!hrefMatch) continue;
    const href = decodeHtml(hrefMatch[2]);
    const queryAt = href.indexOf("?");
    if (queryAt < 0) continue;
    const params = new URLSearchParams(href.slice(queryAt + 1));
    const item = params.get("cs");
    if (
      params.get("dir") !== "site" || params.get("page") !== "catalog" ||
      params.get("op") !== "item" || !item || !/^\d+$/.test(item) ||
      seen.has(item)
    ) continue;

    const title = anchor[2].match(
      /<div\b[^>]*\bclass\s*=\s*(["'])[^"']*\bbox-product__title\b[^"']*\1[^>]*>([\s\S]*?)<\/div\s*>/i,
    );
    if (!title) continue;
    seen.add(item);
    results.push({ item, text: decodeHtml(title[2]) });
  }
  return results;
}

function itemUrl(item: string): string {
  return `${BOOKSEFER_HOME}index.php?dir=site&page=catalog&op=item&cs=${item}`;
}

function isInStock(text: string): boolean {
  return text.includes("במלאי") && !/(?:נמכר|אזל|חסר)/.test(text);
}

function matches(result: BookseferResult, book: Book): boolean {
  const wantedTitle = normTitle(bookTitleForSearch(matchTitle(book.title)));
  const wantedAuthor = authorKey(book.author);
  if (book.author?.trim() && !wantedAuthor) return false;
  const text = normTitle(result.text);
  return text.startsWith(wantedTitle) &&
    (!wantedAuthor || text.includes(wantedAuthor));
}

export async function lookupBooksefer(
  book: Book,
  fetcher: Fetcher,
  { timeoutMs = 8000 }: { timeoutMs?: number } = {},
): Promise<{ status: "ok" | "unknown"; places: StockPlace[] }> {
  const query = encodeURIComponent(bookTitleForSearch(matchTitle(book.title)));
  const url = `${BOOKSEFER_HOME}index.php?dir=site&page=search&q=${query}`;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new DOMException("Lookup timed out", "AbortError"));
    }, Math.max(0, timeoutMs));
  });
  try {
    const response = await Promise.race([
      fetcher(url, {
        method: "GET",
        headers: { "User-Agent": STOCK_USER_AGENT },
        signal: controller.signal,
      }),
      timeout,
    ]);
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { status: "unknown", places: [] };
    }
    const results = parseBookseferResults(
      await Promise.race([response.text(), timeout]),
    );
    if (results === null) return { status: "unknown", places: [] };
    const found = results.find((result) =>
      isInStock(result.text) && matches(result, book)
    );
    return {
      status: "ok",
      places: found
        ? [{ ...BOOKSEFER_PLACE, website: itemUrl(found.item) }]
        : [],
    };
  } catch {
    return { status: "unknown", places: [] };
  } finally {
    clearTimeout(timer);
  }
}
