import type { SimaniaBook } from "../simania.ts";
import { similarity } from "../utils.ts";
import { titleMatches } from "./titles.ts";
import {
  nameGuardOk,
  nliAuthorQuery,
  sameAuthorSkeleton,
  stripNameInitials,
} from "./nli-names.ts";
import { type TitleContext } from "./title-rules.ts";
import {
  PageBlockedError,
  PageCapError,
  PageErrorsError,
} from "./page-provider.ts";

export interface MeasureProviders {
  /** Third bridge: the original title shown on the Simania book page. */
  pageOriginal?: (simaniaId: number) => Promise<{ title: string } | null>;
  /** Trimmed translator from the Simania book details, or null when absent. */
  translatorOf?: (simaniaId: number) => Promise<string | null>;
  hebrewAuthor?: (englishName: string) => Promise<string | null>;
  /** All Hebrew names of an English author; takes precedence over `hebrewAuthor`. */
  hebrewNames?: (englishName: string) => Promise<string[]>;
  /** NLI Hebrew records and derived Hebrew author-name variants. */
  nliAuthor?: (
    englishName: string,
  ) => Promise<{ records: number; names: string[] }>;
  /** Hebrew-language NLI record count for one resolved Hebrew author name. */
  nliHebrewRecords?: (name: string) => Promise<number>;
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
  /** Only set with `withBook` when the names came from NLI: the Hebrew names searched. */
  names?: string[];
  nliDerived?: boolean;
  /** Only set when asked for with `withName`: the name the book was found under. */
  hebrewName?: string;
}

const HEBREW = /[\u0590-\u05ff]/;
// A set or collection is often a translation without translator metadata.
const SET_OR_VOLUME_MARKERS = [
  "מארז",
  "כרכים",
  "כרך",
  "טרילוגיה",
  "סדרה",
  "קובץ",
  "אוסף",
] as const;

function simaniaId(book: SimaniaBook): number | null {
  const value = Number(book.id ?? book.bookId);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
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
  work: { original_title: string; original_authors: string[] },
  linkedSimaniaIds: ReadonlySet<number>,
  providers: MeasureProviders,
  options: { withBook?: boolean; withName?: boolean } = {},
): Promise<WorkDecision> {
  try {
    const englishAuthor = work.original_authors?.[0]?.trim() ?? "";
    if (!englishAuthor) {
      return { missed: false, failed: false, class: "no_english_author" };
    }
    let nliAuthorLookup:
      | Promise<{ records: number; names: string[] }>
      | undefined;
    const lookupNliAuthor = () =>
      nliAuthorLookup ??= providers.nliAuthor!(englishAuthor);
    let names: string[];
    if (providers.hebrewNames) {
      names = await providers.hebrewNames(englishAuthor);
    } else if (providers.hebrewAuthor) {
      const answer = await providers.hebrewAuthor(englishAuthor);
      names = answer ? [answer] : [];
    } else names = [];
    let nliDerived = false;
    if (names.length === 0 && providers.nliAuthor) {
      const nli = await lookupNliAuthor();
      if (nli.names.length > 0) {
        names = nli.names;
        nliDerived = true;
      } else if (nli.records === 0 && nameGuardOk(englishAuthor)) {
        return { missed: false, failed: false, class: "no_hebrew_editions" };
      } else if (nli.records === 0 && !nameGuardOk(englishAuthor)) {
        const stripped = stripNameInitials(englishAuthor);
        if (
          stripped &&
          nliAuthorQuery(stripped) !== nliAuthorQuery(englishAuthor)
        ) {
          try {
            if ((await providers.nliAuthor(stripped)).records === 0) {
              return {
                missed: false,
                failed: false,
                class: "no_hebrew_editions",
              };
            }
          } catch {
            // Optional evidence: a failed broader query keeps no_hebrew_author.
          }
        }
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
              ? {
                book: { simania_id: bookId, title },
                ...(nliDerived ? { names, nliDerived } : {}),
              }
              : {}),
            ...(options.withName ? { hebrewName: name } : {}),
          };
        }
      }
      if (!nli?.title && !wikidata?.title && !page) {
        let excluded = false;
        if (
          providers.translatorOf &&
          !SET_OR_VOLUME_MARKERS.some((marker) => title.includes(marker))
        ) {
          try {
            excluded = !(await providers.translatorOf(bookId))?.trim();
          } catch {
            // Missing translator evidence is inconclusive when details fail.
          }
        }
        if (!excluded) unbridged = true;
      }
    }
    let evidence: EvidenceClass = truncated
      ? "catalog_truncated"
      : unbridged
      ? "unbridged_books"
      : listed === 0
      ? "no_author_books"
      : "catalog_checked";
    if (
      evidence === "no_author_books" && nameGuardOk(englishAuthor) &&
      providers.nliAuthor && providers.nliHebrewRecords
    ) {
      try {
        const nli = await lookupNliAuthor();
        if (
          nli.records === 0 &&
          (await Promise.all(names.map(providers.nliHebrewRecords))).every(
            (records) => records === 0,
          )
        ) {
          evidence = "no_hebrew_editions";
        }
      } catch {
        // This fallback is optional evidence; provider errors keep the old class.
      }
    }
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
