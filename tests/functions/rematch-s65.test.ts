import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";

const TITLE = "Quartz Meadow";
const AUTHOR_EN = "Tess Invented";
const AUTHOR_HE = "טס המצאה";
const BOOK_ID = 880001;
const HEBREW_TITLE = "אחו קוורץ";
const GLOSS_WORDS = ["quartz", "meadow"];
const ARGS = ["--no-cache", "--runs-dir", "/tmp/rematch-s65-unused"];

const WORK: RematchWork = {
  id: "inv-work-1",
  hardcover_id: 880000,
  original_title: TITLE,
  original_authors: [AUTHOR_EN],
};

type HarnessOpts = {
  nliOriginal?: RunDeps["nliOriginal"];
  searchBooks?: RunDeps["searchBooks"];
  loadEdition?: RunDeps["loadEdition"];
  wiktionaryGlosses?: RunDeps["wiktionaryGlosses"];
  hebrewHint?: RunDeps["hebrewHint"];
  matchHebrewBook?: RunDeps["matchHebrewBook"];
  wikidataHebrewAuthors?: RunDeps["wikidataHebrewAuthors"];
  nliAuthor?: RunDeps["nliAuthor"];
  fetchEditionDetails?: RunDeps["fetchEditionDetails"];
  resolveMatch?: RunDeps["resolveMatch"];
  authorStore?: RunDeps["authorStore"];
  /** When false, the dictionary step gets no Wiktionary glosses. */
  dictionary?: boolean;
};

async function seededAuthorStore(
  english: string,
  hebrew: string,
): Promise<ReturnType<typeof memoryAuthorStore>> {
  const store = memoryAuthorStore();
  const id = await store.create();
  await store.addNames(id, [
    { lang: "en", name: english, source: "link" },
    { lang: "he", name: hebrew, source: "link" },
  ]);
  return store;
}

function harness(opts: HarnessOpts = {}) {
  const lines: string[] = [];
  const useDictionary = opts.dictionary ?? false;
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({ end: () => Promise.resolve() })) as unknown as RunDeps[
        "openProdDb"
      ],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: () => Promise.resolve([WORK]),
    authorStore: opts.authorStore ?? (() => memoryAuthorStore()),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    loadEdition: opts.loadEdition ?? (() => Promise.resolve(null)),
    insertEdition: () => Promise.resolve(),
    siblingTitles: () => Promise.resolve([]),
    wikidataHebrewAuthors: opts.wikidataHebrewAuthors ??
      (() => Promise.resolve(new Map([[AUTHOR_EN, [AUTHOR_HE]]]))),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: opts.nliOriginal ??
      (() => Promise.resolve({ title: TITLE })),
    wiktionaryGlosses: opts.wiktionaryGlosses ??
      (() => Promise.resolve(useDictionary ? GLOSS_WORDS : [])),
    hebrewHint: opts.hebrewHint ?? (() => Promise.resolve(null)),
    matchHebrewBook: opts.matchHebrewBook ?? (() => Promise.resolve(null)),
    searchBooks: opts.searchBooks ??
      (() =>
        Promise.resolve([{
          id: BOOK_ID,
          title: HEBREW_TITLE,
          author: AUTHOR_HE,
        }])),
    hebrewAuthorBySound: () => Promise.resolve(null),
    fetchEditionDetails: opts.fetchEditionDetails ??
      ((id) =>
        Promise.resolve({
          simania_id: id,
          title: HEBREW_TITLE,
          author: AUTHOR_HE,
        })),
    resolveMatch: opts.resolveMatch ??
      (() =>
        Promise.resolve({
          found: null,
          failed: false,
          failures: [],
        }) as unknown as ReturnType<RunDeps["resolveMatch"]>),
    ...(opts.nliAuthor ? { nliAuthor: opts.nliAuthor } : {}),
    log: (line) => lines.push(line),
    error: () => {},
  };
  return { deps, lines };
}

const first = (lines: string[]) => JSON.parse(lines[0]);

Deno.test("unconfirmed dictionary and agreeing author_books → proposal via author_books", async () => {
  let calls = 0;
  const store = await seededAuthorStore(AUTHOR_EN, AUTHOR_HE);
  const h = harness({
    dictionary: true,
    authorStore: () => store,
    nliOriginal: () => {
      calls++;
      if (calls === 1) return Promise.resolve(null);
      if (calls === 2) return Promise.resolve({ title: "Wrong Quartz Title" });
      return Promise.resolve({ title: TITLE });
    },
  });
  assertEquals(await main(ARGS, h.deps), 0);
  const line = first(h.lines);
  assertEquals(line.proposal?.via, "author_books");
  assertFalse(line.proposal?.via === "dictionary");
  assert(calls >= 2);
});

Deno.test("unconfirmed dictionary and empty author_books → dictionary_unconfirmed", async () => {
  let calls = 0;
  const store = await seededAuthorStore(AUTHOR_EN, AUTHOR_HE);
  const h = harness({
    dictionary: true,
    authorStore: () => store,
    nliOriginal: () => {
      calls++;
      return Promise.resolve(
        calls % 2 === 1 ? null : { title: "Wrong Quartz Title" },
      );
    },
  });
  assertEquals(await main(ARGS, h.deps), 0);
  const line = first(h.lines);
  assertEquals(line.skipped, "dictionary_unconfirmed");
});

Deno.test("unconfirmed dictionary with author book linked elsewhere → no proposal", async () => {
  let calls = 0;
  const store = await seededAuthorStore(AUTHOR_EN, AUTHOR_HE);
  const h = harness({
    dictionary: true,
    authorStore: () => store,
    nliOriginal: () => {
      calls++;
      return Promise.resolve(calls === 1 ? null : { title: TITLE });
    },
    loadEdition: () =>
      Promise.resolve({
        simania_id: BOOK_ID,
        work_id: "other-work",
        title: HEBREW_TITLE,
        author: AUTHOR_HE,
        resolve_status: "nli",
      } as unknown as Awaited<ReturnType<RunDeps["loadEdition"]>>),
  });
  assertEquals(await main(ARGS, h.deps), 0);
  const line = first(h.lines);
  assertEquals(line.proposal, undefined);
  assertEquals(line.skipped, "linked_elsewhere");
});

Deno.test("skeleton match on searched DB name passes author_books when sound fails", async () => {
  const searched = "נור פלדך";
  const editionAuthor = "נור פלדכ";
  const store = await seededAuthorStore(AUTHOR_EN, searched);
  const h = harness({
    authorStore: () => store,
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([[AUTHOR_EN, [searched]]])),
    searchBooks: () =>
      Promise.resolve([{
        id: BOOK_ID,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }]),
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }),
  });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(first(h.lines).proposal?.via, "author_books");
});

Deno.test("skeleton match on NLI-derived searched name", async () => {
  const nliName = "לורה וולדן";
  const editionAuthor = "לורה ולדן";
  const h = harness({
    wikidataHebrewAuthors: () => Promise.resolve(new Map([[AUTHOR_EN, []]])),
    nliAuthor: () => Promise.resolve({ records: 2, names: [nliName] }),
    searchBooks: (query) =>
      Promise.resolve(
        query.includes("וולדן") || query.includes("ולדן")
          ? [{
            id: BOOK_ID,
            title: HEBREW_TITLE,
            author: editionAuthor,
          }]
          : [],
      ),
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }),
  });
  assertEquals(await main(ARGS, h.deps), 0);
  const line = h.lines.map((l) => JSON.parse(l)).find((l) =>
    l.hardcover_id === WORK.hardcover_id
  );
  assert(line, `expected a work line, got: ${h.lines.join("|")}`);
  assertEquals(
    line.proposal?.via,
    "author_books",
    JSON.stringify(line),
  );
});

Deno.test("no skeleton match on searched names → author_mismatch", async () => {
  const searched = "נור פלדך";
  const editionAuthor = "נור פלדון";
  const store = await seededAuthorStore(AUTHOR_EN, searched);
  const h = harness({
    authorStore: () => store,
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([[AUTHOR_EN, [searched]]])),
    searchBooks: () =>
      Promise.resolve([{
        id: BOOK_ID,
        title: HEBREW_TITLE,
        author: searched,
      }]),
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }),
  });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(first(h.lines).skipped, "author_mismatch");
});

Deno.test("forward route author check ignores skeleton-on-searched rule", async () => {
  const searched = "נור פלדך";
  const editionAuthor = "נור פלדכ";
  const store = await seededAuthorStore(AUTHOR_EN, searched);
  const h = harness({
    authorStore: () => store,
    hebrewHint: () =>
      Promise.resolve({ title: HEBREW_TITLE, author: editionAuthor }),
    matchHebrewBook: () => Promise.resolve({ id: BOOK_ID }),
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([[AUTHOR_EN, [searched]]])),
    nliOriginal: () => Promise.resolve(null),
    searchBooks: () =>
      Promise.resolve([{
        id: BOOK_ID,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }]),
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }),
    resolveMatch: () =>
      Promise.resolve({
        found: {
          book: {
            id: WORK.hardcover_id,
            title: TITLE,
            cached_contributors: [{ author: { name: AUTHOR_EN } }],
          },
          status: "nli",
        },
        failed: false,
        failures: [],
      }) as unknown as ReturnType<RunDeps["resolveMatch"]>,
  });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(first(h.lines).skipped, "author_mismatch");
});

Deno.test("recorder: skeleton uses the DB name from hebrewNames, not a stale alias", async () => {
  const dbName = "טבין דאיר";
  const editionAuthor = "טבין דיאר";
  const store = await seededAuthorStore(AUTHOR_EN, dbName);
  const h = harness({
    authorStore: () => store,
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([[AUTHOR_EN, [dbName]]])),
    searchBooks: () =>
      Promise.resolve([{
        id: BOOK_ID,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }]),
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: HEBREW_TITLE,
        author: editionAuthor,
      }),
  });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(first(h.lines).proposal?.via, "author_books");
});