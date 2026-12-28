import { authorKey, bookTitleForSearch, normTitle } from "./stock.ts";
import type { StockPlace } from "./types.ts";

export const GOLDMUND_CATALOG_URL =
  "https://files.goldmundbooks.com/catalog.json";

export const GOLDMUND_PLACE: StockPlace = {
  id: "goldmund",
  code: "GOLDMUND",
  name: "גולדמונד – ספרים יד שנייה",
  type: "store",
  address: "עקרון 6, חיפה",
  phone: "04-8622472",
  website: "https://goldmundbooks.com/",
  lat: 32.8101,
  lng: 35.0009,
};

type Book = { title: string; author: string | null };

export function parseGoldmundCatalog(
  value: unknown,
): Array<[string, string]> | null {
  if (!Array.isArray(value)) return null;
  const items: Array<[string, string]> = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.title !== "string" || !row.title.trim()) continue;
    items.push([row.title, typeof row.author === "string" ? row.author : ""]);
  }
  return items.length >= 1000 ? items : null;
}

export function goldmundPlaces(
  items: Array<[string, string]>,
  book: Book,
): StockPlace[] {
  const wantedTitle = normTitle(bookTitleForSearch(book.title));
  const wantedAuthor = authorKey(book.author);
  if (book.author?.trim() && !wantedAuthor) return [];
  const match = items.some(([title, author]) =>
    normTitle(bookTitleForSearch(title)) === wantedTitle &&
    (!wantedAuthor || normTitle(author).includes(wantedAuthor))
  );
  return match ? [GOLDMUND_PLACE] : [];
}
