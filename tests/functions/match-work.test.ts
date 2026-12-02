import { assertEquals } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import { pickByDictionary } from "../../scripts/lib/dictionary.ts";
import {
  confirmCandidate,
  findCandidates,
  type RematchWork,
} from "../../scripts/lib/rematch.ts";
import {
  duplicateSimaniaIds,
  duplicateTargets,
} from "../../supabase/functions/_shared/match/duplicates.ts";
import {
  matchWork,
  type MatchWorkDeps,
  type RematchSearchDeps,
} from "../../supabase/functions/_shared/match/match-work.ts";
import type { MeasureProviders } from "../../supabase/functions/_shared/match/decide.ts";
import type {
  ProviderFailure,
  ResolveMatchResult,
} from "../../supabase/functions/_shared/catalog.ts";
import type { HardcoverBook } from "../../supabase/functions/_shared/hardcover.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";

const TITLE_A = "Violet Compass";
const AUTHOR_EN = "Ives Larkspur";
const AUTHOR_HE = "איבס לרקספור";
const BOOK_ID = 70001;
const SIMANIA_ID = 80001;

const work = (id: number, title = TITLE_A): RematchWork => ({
  id: `inv-${id}`,
  hardcover_id: id,
  original_title: title,
  original_authors: [AUTHOR_EN],
});

const hcBook = (id: number, title = TITLE_A): HardcoverBook => ({
  id,
  title,
  cached_contributors: [{ author: { name: AUTHOR_EN } }],
});

const editionRow = (
  simaniaId: number,
  author = AUTHOR_HE,
  title = "מצפן סגול",
): EditionRow => ({
  simania_id: simaniaId,
  work_id: null,
  resolve_status: "pending",
  resolved_at: null,
  title,
  author,
  translator: null,
  publisher: null,
  series: null,
  category: null,
  year: null,
  pages: null,
  description: null,
  cover_url: null,
  simania_rating: null,
  simania_rating_count: null,
  details_at: null,
});

Deno.test("duplicateTargets matches the rematch guard", () => {
  const targets = [
    { simania_id: 9001, hardcover_id: 11 },
    { simania_id: 9001, hardcover_id: 22 },
    { simania_id: 9002, hardcover_id: 33 },
  ];
  assertEquals(duplicateTargets(targets), [
    { simania_id: 9001, hardcover_ids: [11, 22] },
  ]);
  assertEquals(duplicateSimaniaIds(targets), new Set([9001]));
});

function mainHarness(over: Partial<RunDeps> = {}, works = [work(BOOK_ID)]) {
  const lines: string[] = [];
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({ end: () => Promise.resolve() })) as unknown as RunDeps[
        "openProdDb"
      ],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: () => Promise.resolve(works),
    authorStore: () => memoryAuthorStore(),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    loadEdition: () => Promise.resolve(null),
    insertEdition: () => Promise.resolve(),
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([[AUTHOR_EN, [AUTHOR_HE]]])),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve({ title: TITLE_A }),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    searchBooks: () => Promise.resolve([]),
    hebrewAuthorBySound: () => Promise.resolve(null),
    fetchEditionDetails: (id) =>
      Promise.resolve({ simania_id: id, title: "מצפן סגול", author: AUTHOR_HE }),
    resolveMatch: () =>
      Promise.resolve({
        found: null,
        failed: false,
        failures: [],
      }) as unknown as ReturnType<RunDeps["resolveMatch"]>,
    hardcoverBooks: () => Promise.resolve([]),
    now: () => new Date(0),
    sleep: () => Promise.resolve(),
    log: (line) => lines.push(line),
    error: () => {},
    ...over,
  };
  return { deps, lines };
}

async function runMain(over: Partial<RunDeps>) {
  const h = mainHarness(over);
  await main(["--no-cache", "--runs-dir", "/tmp/match-work-test"], h.deps);
  return JSON.parse(h.lines[0]);
}

type MatchOverrides = {
  search: RematchSearchDeps;
  resolveMatch?: (edition: EditionRow) => Promise<ResolveMatchResult>;
  nliOriginal?: MatchWorkDeps["nliOriginal"];
  measure?: MeasureProviders;
  fetchEdition?: (id: number) => Promise<EditionRow>;
  pageBridgedBooks?: Set<number>;
};

async function runMatch(over: MatchOverrides) {
  const failures: ProviderFailure[] = [];
  const w = work(BOOK_ID);
  return await matchWork({
    work: w,
    failures,
    search: over.search,
    findCandidates,
    confirmCandidate,
    loadEdition: () => Promise.resolve(null),
    fetchEdition: over.fetchEdition ?? ((id) => Promise.resolve(editionRow(id))),
    loadLinkedWork: () => Promise.resolve(null),
    knownHebrewNames: () => Promise.resolve([AUTHOR_HE]),
    resolveMatch: over.resolveMatch ??
      (() =>
        Promise.resolve({
          found: null,
          failed: false,
          failures: [],
        })),
    pickByDictionary,
    wiktionaryGlosses: () => Promise.resolve([]),
    nliOriginal: over.nliOriginal ?? (() => Promise.resolve({ title: TITLE_A })),
    pageBridgedBooks: over.pageBridgedBooks,
    measure: over.measure ?? {
      searchBooks: () => Promise.resolve([]),
      nliOriginal: () => Promise.resolve(null),
      wikidataOriginal: () => Promise.resolve(null),
    },
  });
}

Deno.test("forward route agrees with main", async () => {
  const resolveMatch = () =>
    Promise.resolve({
      found: { book: hcBook(BOOK_ID), status: "wikidata" as const },
      failed: false,
      failures: [],
    });
  const stub = {
    hebrewHint: () => Promise.resolve({ title: "מצפן סגול", author: AUTHOR_HE }),
    matchHebrewBook: () => Promise.resolve({ id: SIMANIA_ID }),
    resolveMatch: () => resolveMatch() as ReturnType<RunDeps["resolveMatch"]>,
  };
  const line = await runMain(stub);
  const search = {
    hebrewHint: stub.hebrewHint,
    matchHebrewBook: () => Promise.resolve(SIMANIA_ID),
    hebrewNames: () => Promise.resolve([AUTHOR_HE]),
    searchBooks: () => Promise.resolve([]),
    originals: () => Promise.resolve([]),
    linkedSimaniaIds: new Set<number>(),
  };
  const direct = await runMatch({
    search,
    resolveMatch,
  });
  assertEquals(line.proposal?.via, "forward");
  assertEquals(direct.proposal?.via, line.proposal?.via);
  assertEquals(direct.proposal?.simania_id, line.proposal?.simania_id);
  assertEquals(direct.route, "forward");
});

Deno.test("author_books names route when NLI original bridges", async () => {
  const search = {
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    hebrewNames: () => Promise.resolve([AUTHOR_HE]),
    searchBooks: () =>
      Promise.resolve([{ id: SIMANIA_ID, title: "מצפן סגול", author: AUTHOR_HE }]),
    originals: () => Promise.resolve([]),
    linkedSimaniaIds: new Set<number>(),
  };
  const direct = await runMatch({
    search,
    nliOriginal: () => Promise.resolve({ title: TITLE_A }),
    measure: {
      hebrewNames: () => Promise.resolve([AUTHOR_HE]),
      searchBooks: search.searchBooks,
      nliOriginal: () => Promise.resolve({ title: TITLE_A }),
      wikidataOriginal: () => Promise.resolve(null),
    },
  });
  assertEquals(direct.proposal?.via, "author_books");
  assertEquals(direct.route, { via: "author_books", source: "names" });
});

Deno.test("author_books page route", async () => {
  const search = {
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    hebrewNames: () => Promise.resolve([AUTHOR_HE]),
    searchBooks: () =>
      Promise.resolve([{ id: SIMANIA_ID, title: "מצפן סגול", author: AUTHOR_HE }]),
    originals: () => Promise.resolve([]),
    linkedSimaniaIds: new Set<number>(),
  };
  const direct = await runMatch({
    search,
    pageBridgedBooks: new Set([SIMANIA_ID]),
    measure: {
      hebrewNames: () => Promise.resolve([AUTHOR_HE]),
      searchBooks: search.searchBooks,
      nliOriginal: () => Promise.resolve(null),
      wikidataOriginal: () => Promise.resolve(null),
      pageOriginal: () => Promise.resolve({ title: TITLE_A }),
    },
  });
  assertEquals(direct.proposal?.via, "author_books");
  assertEquals(direct.route, { via: "author_books", source: "page" });
});

Deno.test("author_books nli name source", async () => {
  const nliName = "איבס אחר";
  const search = {
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    hebrewNames: () => Promise.resolve([]),
    searchBooks: () =>
      Promise.resolve([{ id: SIMANIA_ID, title: "מצפן סגול", author: nliName }]),
    originals: () => Promise.resolve([]),
    linkedSimaniaIds: new Set<number>(),
  };
  const direct = await runMatch({
    search,
    fetchEdition: (id) => Promise.resolve(editionRow(id, nliName)),
    measure: {
      hebrewNames: () => Promise.resolve([]),
      nliAuthor: () => Promise.resolve({ records: 2, names: [nliName] }),
      searchBooks: search.searchBooks,
      nliOriginal: () => Promise.resolve({ title: TITLE_A }),
      wikidataOriginal: () => Promise.resolve(null),
    },
  });
  assertEquals(direct.proposal?.via, "author_books");
  assertEquals(direct.route, { via: "author_books", source: "nli" });
});

Deno.test("main and matchWork share skip on provider failure", async () => {
  const line = await runMain({
    hebrewHint: () => Promise.reject(new Error("simania down")),
  });
  const search = {
    hebrewHint: () => Promise.reject(new Error("simania down")),
    matchHebrewBook: () => Promise.resolve(null),
    hebrewNames: () => Promise.resolve([AUTHOR_HE]),
    searchBooks: () => Promise.resolve([]),
    originals: () => Promise.resolve([]),
    linkedSimaniaIds: new Set<number>(),
  };
  const direct = await runMatch({ search });
  assertEquals(line.skipped, "provider_failure");
  assertEquals(direct.skipped, line.skipped);
});