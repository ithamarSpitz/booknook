import { TLV_LIBRARIES } from "./tlv-libraries.ts";
import type { StockPlace } from "./types.ts";

type PrimoDoc = {
  pnx?: {
    display?: { title?: unknown; creator?: unknown; contributor?: unknown };
  };
  delivery?: { holding?: unknown };
};

type Book = { title: string; author: string | null };

const NIQQUD = /[\u0591-\u05bd\u05bf-\u05c2\u05c4\u05c5\u05c7]/g;

export function bookTitleForSearch(title: string): string {
  return title.replace(/\[[^\]]*\]/g, " ").replace(/\s+/g, " ").trim();
}

export function bookAuthorForSearch(author: string | null): string {
  return String(author ?? "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normTitle(value: unknown): string {
  return String(value ?? "")
    .replace(NIQQUD, "")
    .split(/ \/ | : | ; /, 1)[0]
    .replace(/["'״׳\-–—.,:;!?()\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function hasTwoLetters(word: string): boolean {
  return (word.match(/\p{L}/gu) ?? []).length >= 2;
}

/** The author's last normalized word, used to check a document's credits. */
export function authorKey(author: string | null): string {
  const lastWord = normTitle(bookAuthorForSearch(author)).split(" ").filter(
    Boolean,
  ).at(-1) ?? "";
  return hasTwoLetters(lastWord) ? lastWord : "";
}

/** The author's last word as sent to Primo: an inner geresh is part of the token. */
export function authorSearchWord(author: string | null): string {
  const lastWord = bookAuthorForSearch(author)
    .replace(NIQQUD, "")
    .trim()
    .split(/\s+/)
    .at(-1)!
    .replace(/^["'׳״]+|["'׳״]+$/g, "")
    .toLowerCase();
  return hasTwoLetters(lastWord) ? lastWord : "";
}

export function matchesBook(doc: PrimoDoc, book: Book): boolean {
  const title = strings(doc?.pnx?.display?.title)[0];
  if (
    !title ||
    normTitle(title) !== normTitle(bookTitleForSearch(book.title))
  ) return false;
  if (!book.author?.trim()) return true;
  const lastWord = authorKey(book.author);
  if (!lastWord) return false;
  const credits = [
    ...strings(doc?.pnx?.display?.creator),
    ...strings(doc?.pnx?.display?.contributor),
  ];
  // Normalise each credit on its own so a separator in one cannot cut off the rest.
  return credits.some((credit) => normTitle(credit).includes(lastWord));
}

export function inStockCodes(docs: PrimoDoc[], book: Book): Set<string> {
  const codes = new Set<string>();
  for (const doc of docs) {
    if (!matchesBook(doc, book)) continue;
    const holdings = Array.isArray(doc?.delivery?.holding)
      ? doc.delivery.holding
      : [];
    for (const holding of holdings) {
      if (!holding || typeof holding !== "object") continue;
      const row = holding as Record<string, unknown>;
      if (
        row.availabilityStatus === "available" &&
        typeof row.libraryCode === "string" &&
        !/מחסן|עיון|שמור/.test(String(row.subLocation ?? ""))
      ) codes.add(row.libraryCode);
    }
  }
  return codes;
}

export function placesFor(codes: Set<string>): StockPlace[] {
  return TLV_LIBRARIES.filter((place) => codes.has(place.code));
}
