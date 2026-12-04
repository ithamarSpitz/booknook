import {
  authors,
  type HardcoverBook,
} from "../../supabase/functions/_shared/hardcover.ts";
import {
  providerFromError,
  type ProviderFailure,
  type ResolveMatchResult,
} from "../../supabase/functions/_shared/catalog.ts";
import type { SimaniaBook } from "../../supabase/functions/_shared/simania.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import { sameBook } from "../../supabase/functions/link-edition/index.ts";
import { similarity } from "../../supabase/functions/_shared/utils.ts";
import { type TitleContext } from "../../supabase/functions/_shared/match/title-rules.ts";
import { titleMatches } from "../../supabase/functions/_shared/match/titles.ts";

export {
  authorAgreesWithWork,
  authorNamesFromLinks,
  authorVariants,
} from "../../supabase/functions/_shared/match/author.ts";
export { titleMatches } from "../../supabase/functions/_shared/match/titles.ts";

export type RematchWork = {
  id: string;
  hardcover_id: number;
  original_title: string;
  original_authors: string[] | null;
};

export type Candidate = { simania_id: number; via: "forward" | "reverse" };
export type AuthorBook = { simania_id: number; title: string };

export type RematchDeps = {
  hebrewHint(
    work: RematchWork,
  ): Promise<{ title: string; author?: string | null } | null | undefined>;
  matchHebrewBook(title: string, author: string): Promise<number | null>;
  hebrewNames(work: RematchWork): Promise<string[]>;
  searchBooks(
    query: string,
    limit: number,
    offset: number,
  ): Promise<SimaniaBook[]>;
  originals(title: string, hebrewAuthor: string): Promise<string[]>;
  /** Optional: warm Wikidata answers for a page's eligible titles in one call. */
  prefetchOriginals?(titles: string[]): Promise<void>;
  siblingTitles?(
    englishAuthor: string,
    workTitle: string,
  ): Promise<string[]>;
  linkedSimaniaIds: Set<number>;
};

const AUTHOR_SCORE = 0.6;
const PAGE = 50;
const MAX_OFFSET = 250;
const MAX_BOOKS = 60;

function bookId(book: SimaniaBook): number | null {
  const id = Number(book.id ?? book.bookId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function searchQuery(name: string): string {
  const words = name.trim().split(/\s+/u);
  return words.length <= 1
    ? name.trim()
    : `${words[0]} ${words[words.length - 1]}`;
}

export async function findCandidates(
  work: RematchWork,
  deps: RematchDeps,
): Promise<
  {
    candidates: Candidate[];
    authorBooks: AuthorBook[];
    failed: boolean;
    failure?: ProviderFailure;
  }
> {
  const candidates: Candidate[] = [];
  const authorBooks: AuthorBook[] = [];
  try {
    const hint = await deps.hebrewHint(work);
    if (hint) {
      const id = await deps.matchHebrewBook(hint.title, hint.author ?? "");
      if (id != null && !deps.linkedSimaniaIds.has(id)) {
        candidates.push({ simania_id: id, via: "forward" });
      }
    }
    if (candidates.length > 0) {
      return { candidates, authorBooks, failed: false };
    }

    const names = await deps.hebrewNames(work);
    const ctx: TitleContext = {};
    if (
      deps.siblingTitles && /\s(?:and|&|\+)\s/i.test(work.original_title)
    ) {
      ctx.siblingTitles = await deps.siblingTitles(
        work.original_authors?.[0]?.trim() ?? "",
        work.original_title,
      );
    }
    const seen = new Set<number>();
    let checked = 0;
    for (const name of names) {
      const q = searchQuery(name);
      for (let offset = 0; offset <= MAX_OFFSET; offset += PAGE) {
        const page = await deps.searchBooks(q, PAGE, offset);
        if (deps.prefetchOriginals) {
          const titles: string[] = [];
          const pageSeen = new Set<number>();
          let n = checked;
          for (const book of page) {
            if (n >= MAX_BOOKS) break;
            const id = bookId(book);
            if (
              id == null || deps.linkedSimaniaIds.has(id) || seen.has(id) ||
              pageSeen.has(id) ||
              !/[א-ת]/u.test(book.title ?? "") ||
              similarity(name, book.author) < AUTHOR_SCORE
            ) continue;
            pageSeen.add(id);
            n++;
            titles.push(book.title);
          }
          if (titles.length > 0) await deps.prefetchOriginals(titles);
        }
        for (const book of page) {
          if (checked >= MAX_BOOKS) break;
          const id = bookId(book);
          if (
            id == null || deps.linkedSimaniaIds.has(id) || seen.has(id) ||
            !/[א-ת]/u.test(book.title ?? "") ||
            similarity(name, book.author) < AUTHOR_SCORE
          ) continue;
          seen.add(id);
          checked++;
          authorBooks.push({ simania_id: id, title: book.title });
          const originals = await deps.originals(book.title, name);
          if (
            originals.some((o) => titleMatches(work.original_title, o, ctx))
          ) {
            candidates.push({ simania_id: id, via: "reverse" });
          }
        }
        if (page.length < PAGE || checked >= MAX_BOOKS) break;
      }
      if (checked >= MAX_BOOKS) break;
    }
    return { candidates, authorBooks, failed: false };
  } catch (error) {
    return {
      candidates,
      authorBooks,
      failed: true,
      failure: {
        provider: providerFromError(error, "search"),
        error: String((error as Error)?.message ?? error).slice(0, 200),
      },
    };
  }
}

export async function confirmCandidate(
  work: RematchWork,
  edition: EditionRow,
  authorAgrees: boolean,
  deps: { resolveMatch(edition: EditionRow): Promise<ResolveMatchResult> },
): Promise<{
  accepted: boolean;
  status: "wikidata" | "nli" | "fuzzy" | null;
  book: HardcoverBook | null;
  failed: boolean;
}> {
  if (!authorAgrees) {
    return { accepted: false, status: null, book: null, failed: false };
  }
  const result = await deps.resolveMatch(edition);
  if (!result.found) {
    return { accepted: false, status: null, book: null, failed: result.failed };
  }
  const { book, status } = result.found;
  const accepted = book.id === work.hardcover_id || sameBook(
    { original_title: book.title, original_authors: authors(book) },
    work,
  );
  return { accepted, status, book, failed: false };
}
