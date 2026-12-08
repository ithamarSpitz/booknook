import {
  type FailureProvider,
  type ProviderFailure,
  providerFromError,
  type ResolveMatchResult,
} from "../catalog.ts";
import { nameKey } from "../authors.ts";
import type { HardcoverBook } from "../hardcover.ts";
import type { EditionRow } from "../types.ts";
import { normalize } from "../utils.ts";
import { authorAgreesWithWork, authorVariants } from "./author.ts";
import {
  decideMissedTranslation,
  type EvidenceClass,
  type MeasureProviders,
} from "./decide.ts";
import { sameAuthorSkeleton } from "./nli-names.ts";
import { sameOrSubtitle, titleVerdict } from "./title-rules.ts";

export type { EvidenceClass } from "./decide.ts";

export type RematchVia = "forward" | "reverse" | "dictionary" | "author_books";
export type RematchStatus = "wikidata" | "nli" | "fuzzy" | "dictionary";
export type AuthorBooksSource = "page" | "nli" | "names";

export type MatchRoute =
  | "forward"
  | "reverse"
  | "dictionary"
  | { via: "author_books"; source: AuthorBooksSource };

export type MatchSkipReason =
  | "provider_failure"
  | "dictionary_unconfirmed"
  | "author_mismatch"
  | "rejected"
  | "linked_elsewhere"
  | "no_candidate"
  | "nli_english_mismatch";

export interface RematchWork {
  id: string;
  hardcover_id: number;
  original_title: string;
  original_authors: string[] | null;
}

export interface MatchProposal {
  simania_id: number;
  edition: EditionRow;
  existed: boolean;
  via: RematchVia;
  status: RematchStatus;
  book: HardcoverBook;
}

export interface MatchResult {
  proposal: MatchProposal | null;
  skipped: MatchSkipReason | null;
  evidence: EvidenceClass | null;
  failures: ProviderFailure[];
  route: MatchRoute | null;
  /** When `skipped` is `linked_elsewhere`, optional hint for a duplicate work. */
  duplicateOf: number | null;
}

export type DictionaryCandidate = { simania_id: number; title: string };
export type Glosses = (word: string) => Promise<string[]>;

export interface Candidate {
  simania_id: number;
  via: "forward" | "reverse";
}

export interface AuthorBook {
  simania_id: number;
  title: string;
}

export interface RematchSearchDeps {
  hebrewHint(
    work: RematchWork,
  ): Promise<{ title: string; author?: string | null } | null | undefined>;
  matchHebrewBook(title: string, author: string): Promise<number | null>;
  hebrewNames(work: RematchWork): Promise<string[]>;
  searchBooks(
    query: string,
    limit: number,
    offset: number,
  ): Promise<
    { id?: unknown; bookId?: unknown; title: string; author?: string }[]
  >;
  originals(title: string, hebrewAuthor: string): Promise<string[]>;
  prefetchOriginals?(titles: string[]): Promise<void>;
  siblingTitles?(englishAuthor: string, workTitle: string): Promise<string[]>;
  linkedSimaniaIds: Set<number>;
}

export interface MatchWorkDeps {
  work: RematchWork;
  /** Shared collector for provider failures (including search dep wrappers). */
  failures: ProviderFailure[];
  /** Relink uses raw providers; legacy callers already capture provider errors. */
  failureCapture?: "matcher" | "caller";
  search: RematchSearchDeps;
  findCandidates(
    work: RematchWork,
    search: RematchSearchDeps,
  ): Promise<
    {
      candidates: Candidate[];
      authorBooks: AuthorBook[];
      failed: boolean;
      failure?: ProviderFailure;
    }
  >;
  confirmCandidate(
    work: RematchWork,
    edition: EditionRow,
    authorAgrees: boolean,
    deps: { resolveMatch(edition: EditionRow): Promise<ResolveMatchResult> },
  ): Promise<{
    accepted: boolean;
    status: RematchStatus | null;
    book: HardcoverBook | null;
    failed: boolean;
  }>;
  loadEdition(simaniaId: number): Promise<EditionRow | null>;
  fetchEdition(simaniaId: number): Promise<EditionRow>;
  loadLinkedWork(
    simaniaId: number,
  ): Promise<
    {
      hardcover_id: number;
      original_title: string;
      original_authors: string[] | null;
    } | null
  >;
  knownHebrewNames(englishAuthors: string[]): Promise<string[] | null>;
  resolveMatch(edition: EditionRow): Promise<ResolveMatchResult>;
  pickByDictionary(
    englishTitle: string,
    candidates: DictionaryCandidate[],
    glosses: Glosses,
  ): Promise<DictionaryCandidate | null>;
  wiktionaryGlosses: Glosses;
  nliOriginal(
    hebrewTitle: string,
    hebrewAuthor: string,
  ): Promise<{ title: string } | null>;
  measure: MeasureProviders;
  /** Simania ids whose author_books hit used the page bridge (no extra provider calls). */
  pageBridgedBooks?: ReadonlySet<number>;
}

function failureDetail(
  provider: FailureProvider,
  error: unknown,
): ProviderFailure {
  return {
    provider,
    error: String((error as Error)?.message ?? error).slice(0, 200),
  };
}

function nliEnglishMismatch(workTitle: string, nliTitle: string): boolean {
  return titleVerdict(workTitle, nliTitle).verdict === "differ";
}

async function proposalHasEnglishMismatch(
  nliOriginal: MatchWorkDeps["nliOriginal"],
  edition: EditionRow,
  workTitle: string,
  lookup?: Promise<{ title: string } | null>,
): Promise<boolean> {
  try {
    const original = await (lookup ??
      nliOriginal(edition.title, edition.author ?? ""));
    return original !== null && nliEnglishMismatch(workTitle, original.title);
  } catch {
    return false;
  }
}

function authorBooksSource(
  nliDerived: boolean | undefined,
  pageBridged: boolean,
): AuthorBooksSource {
  if (pageBridged) return "page";
  if (nliDerived) return "nli";
  return "names";
}

function routeOf(
  via: RematchVia,
  nliDerived?: boolean,
  pageBridged?: boolean,
): MatchRoute {
  if (via === "author_books") {
    return {
      via: "author_books",
      source: authorBooksSource(nliDerived, pageBridged ?? false),
    };
  }
  return via;
}

export async function matchWork(deps: MatchWorkDeps): Promise<MatchResult> {
  const { work, failures } = deps;
  let evidence: EvidenceClass | null = null;
  let proposal: MatchProposal | null = null;
  let duplicateOf: number | null = null;

  const rememberFailure = (provider: FailureProvider, error: unknown) => {
    const detail = failureDetail(provider, error);
    if (
      deps.failureCapture !== "matcher" ||
      !failures.some((failure) =>
        failure.provider === detail.provider && failure.error === detail.error
      )
    ) failures.push(detail);
  };

  const searchResult = await deps.findCandidates(work, deps.search);
  const { candidates, authorBooks, failed: searchFailed } = searchResult;
  if (
    deps.failureCapture === "matcher" &&
    searchResult.failure &&
    !failures.some((failure) =>
      failure.provider === searchResult.failure?.provider &&
      failure.error === searchResult.failure?.error
    )
  ) failures.push(searchResult.failure);
  let anyFailed = searchFailed ||
    (deps.failureCapture === "matcher" && failures.length > 0);
  let rejected = false;
  let authorMismatch = false;
  let linkedElsewhere = false;
  let dictionaryUnconfirmed = false;
  let proposalNliLookup:
    | ReturnType<MatchWorkDeps["nliOriginal"]>
    | undefined;

  const sameAuthors = async (a: string[], b: string[]) => {
    const keys = new Set(b.map((name) => nameKey(name)).filter(Boolean));
    return a.length > 0 && b.length > 0 &&
      a.some((name) => keys.has(nameKey(name)));
  };

  const candidateEdition = async (
    simaniaId: number,
  ): Promise<{ edition: EditionRow; existed: boolean } | null> => {
    let edition: EditionRow | null;
    try {
      edition = await deps.loadEdition(simaniaId);
    } catch (error) {
      anyFailed = true;
      failures.push(failureDetail("db", error));
      return null;
    }
    if (edition?.work_id) {
      linkedElsewhere = true;
      if (duplicateOf === null) {
        try {
          const other = await deps.loadLinkedWork(simaniaId);
          if (
            other && other.hardcover_id !== work.hardcover_id &&
            normalize(other.original_title) ===
              normalize(work.original_title) &&
            (await sameAuthors(
              work.original_authors ?? [],
              other.original_authors ?? [],
            ))
          ) {
            duplicateOf = other.hardcover_id;
          }
        } catch {
          // The duplicate hint is optional; it never changes the outcome.
        }
      }
      return null;
    }
    const existed = edition !== null;
    if (!edition) {
      try {
        edition = await deps.fetchEdition(simaniaId);
      } catch (error) {
        anyFailed = true;
        failures.push(failureDetail("simania", error));
        return null;
      }
    }
    return { edition, existed };
  };

  const agreementNames = async (
    englishAuthors: string[],
  ): Promise<string[] | null> => {
    try {
      return await deps.knownHebrewNames(englishAuthors);
    } catch (error) {
      anyFailed = true;
      failures.push(failureDetail("db", error));
      return null;
    }
  };

  for (const candidate of candidates) {
    const loaded = await candidateEdition(candidate.simania_id);
    if (!loaded) continue;
    const { edition, existed } = loaded;
    const knownNames = await agreementNames(work.original_authors ?? []);
    if (!knownNames) continue;
    const authorAgrees = authorAgreesWithWork(
      edition.author ?? "",
      work.original_authors ?? [],
      knownNames,
    );
    try {
      const result = await deps.confirmCandidate(work, edition, authorAgrees, {
        resolveMatch: async (e) => {
          const resolved = await deps.resolveMatch(e);
          failures.push(...(resolved.failures ?? []));
          return resolved;
        },
      });
      if (!authorAgrees) authorMismatch = true;
      else if (result.failed) anyFailed = true;
      else if (!result.accepted || !result.book || !result.status) {
        rejected = true;
      } else {
        proposal = {
          simania_id: edition.simania_id,
          edition,
          existed,
          via: candidate.via,
          status: result.status,
          book: result.book,
        };
        break;
      }
    } catch (error) {
      anyFailed = true;
      failures.push(failureDetail("db", error));
    }
  }

  const reasonBeforeDictionary = anyFailed
    ? "provider_failure"
    : authorMismatch
    ? "author_mismatch"
    : rejected
    ? "rejected"
    : linkedElsewhere
    ? "linked_elsewhere"
    : "no_candidate";
  if (
    !proposal && !anyFailed && authorBooks.length > 0 &&
    (reasonBeforeDictionary === "no_candidate" ||
      reasonBeforeDictionary === "rejected" ||
      reasonBeforeDictionary === "author_mismatch")
  ) {
    let picked: DictionaryCandidate | null = null;
    try {
      picked = await deps.pickByDictionary(
        work.original_title,
        authorBooks,
        deps.wiktionaryGlosses,
      );
    } catch (error) {
      anyFailed = true;
      failures.push(failureDetail("wiktionary", error));
    }
    if (picked) {
      const loaded = await candidateEdition(picked.simania_id);
      if (loaded) {
        const { edition, existed } = loaded;
        const knownNames = await agreementNames(work.original_authors ?? []);
        if (knownNames === null) {
          // The failed database lookup is already recorded.
        } else if (
          !authorAgreesWithWork(
            edition.author ?? "",
            work.original_authors ?? [],
            knownNames,
          )
        ) {
          authorMismatch = true;
        } else {
          proposal = {
            simania_id: edition.simania_id,
            edition,
            existed,
            via: "dictionary",
            status: "dictionary",
            book: {
              id: work.hardcover_id,
              title: work.original_title,
              cached_contributors: (work.original_authors ?? []).map((
                name,
              ) => ({
                author: { name },
              })),
            },
          };
          proposalNliLookup = deps.nliOriginal(
            edition.title,
            edition.author ?? "",
          );
          try {
            const original = await proposalNliLookup;
            if (
              original === null ||
              sameOrSubtitle(work.original_title, original.title) === null
            ) {
              proposal = null;
              dictionaryUnconfirmed = true;
            }
          } catch (error) {
            proposal = null;
            anyFailed = true;
            failures.push(failureDetail("nli", error));
          }
        }
      }
    }
  }

  let authorBooksNliDerived = false;
  let authorBooksPageBridged = false;
  if (!proposal && !anyFailed && !linkedElsewhere) {
    const searched: string[] = [];
    const recordNames = (names: string[]): string[] => {
      for (const name of names) {
        const trimmed = String(name ?? "").trim();
        if (trimmed && !searched.includes(trimmed)) searched.push(trimmed);
      }
      return names;
    };
    const capture = async <T>(
      provider: FailureProvider | ((error: unknown) => FailureProvider),
      operation: () => Promise<T>,
    ): Promise<T> => {
      try {
        return await operation();
      } catch (error) {
        rememberFailure(
          typeof provider === "function" ? provider(error) : provider,
          error,
        );
        throw error;
      }
    };
    const callerMeasure: MeasureProviders = {
      ...deps.measure,
      hebrewNames: deps.measure.hebrewNames
        ? (name) => deps.measure.hebrewNames!(name).then(recordNames)
        : undefined,
    };
    const measure: MeasureProviders = deps.failureCapture !== "matcher"
      ? callerMeasure
      : {
        ...deps.measure,
        searchBooks: (...args) =>
          capture("simania", () => deps.measure.searchBooks(...args)),
        nliOriginal: (...args) =>
          capture("nli", () => deps.measure.nliOriginal(...args)),
        wikidataOriginal: (...args) =>
          capture("wikidata", () => deps.measure.wikidataOriginal(...args)),
        pageOriginal: deps.measure.pageOriginal
          ? (id) => capture("simania", () => deps.measure.pageOriginal!(id))
          : undefined,
        // Details failures are inconclusive evidence, not matcher failures.
        translatorOf: deps.measure.translatorOf
          ? (id) => deps.measure.translatorOf!(id)
          : undefined,
        nliAuthor: deps.measure.nliAuthor
          ? (name) => capture("nli", () => deps.measure.nliAuthor!(name))
          : undefined,
        nliHebrewRecords: deps.measure.nliHebrewRecords
          ? (name) => capture("nli", () => deps.measure.nliHebrewRecords!(name))
          : undefined,
        siblingTitles: deps.measure.siblingTitles
          ? (...args) =>
            capture("db", () => deps.measure.siblingTitles!(...args))
          : undefined,
        hebrewNames: deps.measure.hebrewNames
          ? (name) =>
            capture(
              (error) => providerFromError(error, "search"),
              () => deps.measure.hebrewNames!(name),
            ).then(recordNames)
          : undefined,
        hebrewAuthor: deps.measure.hebrewAuthor
          ? (name) =>
            capture(
              (error) => providerFromError(error, "search"),
              () => deps.measure.hebrewAuthor!(name),
            )
          : undefined,
      };
    const decision = await decideMissedTranslation(
      {
        original_title: work.original_title,
        original_authors: work.original_authors ?? [],
      },
      deps.search.linkedSimaniaIds,
      measure,
      { withBook: true },
    );
    if (decision.failed) anyFailed = true;
    else evidence = decision.class;
    authorBooksNliDerived = decision.nliDerived ?? false;
    if (decision.book) {
      const loaded = await candidateEdition(decision.book.simania_id);
      const dbNames = loaded
        ? await agreementNames(work.original_authors ?? [])
        : null;
      const knownNames = dbNames && decision.nliDerived
        ? [...dbNames, ...(decision.names ?? [])]
        : dbNames;
      if (loaded && knownNames) {
        const skeletonPool = [
          ...searched,
          ...(decision.nliDerived ? (decision.names ?? []) : []),
        ];
        const authorOk = authorAgreesWithWork(
          loaded.edition.author ?? "",
          work.original_authors ?? [],
          knownNames,
        ) ||
          authorVariants(loaded.edition.author ?? "").some((variant) =>
            skeletonPool.some((name) => sameAuthorSkeleton(variant, name))
          );
        if (!authorOk) {
          authorMismatch = true;
        } else {
          proposal = {
            simania_id: loaded.edition.simania_id,
            edition: loaded.edition,
            existed: loaded.existed,
            via: "author_books",
            status: "nli",
            book: {
              id: work.hardcover_id,
              title: work.original_title,
              cached_contributors: (work.original_authors ?? []).map((
                name,
              ) => ({
                author: { name },
              })),
            },
          };
          if (decision.book) {
            authorBooksPageBridged = deps.pageBridgedBooks?.has(
              decision.book.simania_id,
            ) ?? false;
          }
        }
      }
    }
  }

  let route: MatchRoute | null = null;
  if (proposal) {
    route = routeOf(
      proposal.via,
      proposal.via === "author_books" ? authorBooksNliDerived : undefined,
      proposal.via === "author_books" ? authorBooksPageBridged : undefined,
    );
  }

  if (
    proposal &&
    await proposalHasEnglishMismatch(
      deps.nliOriginal,
      proposal.edition,
      work.original_title,
      proposalNliLookup,
    )
  ) {
    return {
      proposal: null,
      skipped: "nli_english_mismatch",
      evidence: null,
      failures,
      route: null,
      duplicateOf: null,
    };
  }

  if (!proposal) {
    const skipped: MatchSkipReason = anyFailed
      ? "provider_failure"
      : dictionaryUnconfirmed
      ? "dictionary_unconfirmed"
      : authorMismatch
      ? "author_mismatch"
      : rejected
      ? "rejected"
      : linkedElsewhere
      ? "linked_elsewhere"
      : "no_candidate";
    return {
      proposal: null,
      skipped,
      evidence: skipped === "provider_failure" ? null : evidence,
      failures,
      route: null,
      duplicateOf: linkedElsewhere ? duplicateOf : null,
    };
  }

  return {
    proposal,
    skipped: null,
    evidence: null,
    failures,
    route,
    duplicateOf: null,
  };
}
