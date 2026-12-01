import { assertEquals } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";
import type { HardcoverBook } from "../../supabase/functions/_shared/hardcover.ts";

const AUTHOR_EN = "Mara Fenwick";
const AUTHOR_HE = "מרה פנוויק";

const workOf = (id: number): RematchWork => ({
  id: `invented-${id}`,
  hardcover_id: id,
  original_title: "Clockwork Orchard",
  original_authors: [AUTHOR_EN],
});

const bookOf = (id: number): HardcoverBook => ({
  id,
  title: "Clockwork Orchard",
  cached_contributors: [{ author: { name: AUTHOR_EN } }],
});

function harness(
  targetByBook: Map<number, number>,
  over: Partial<RunDeps> = {},
) {
  const works = [...targetByBook.keys()].map(workOf);
  const books = new Map(
    works.map((work) => [work.hardcover_id, bookOf(work.hardcover_id)]),
  );
  const targetToBooks = new Map<number, HardcoverBook[]>();
  for (const [bookId, target] of targetByBook) {
    const matches = targetToBooks.get(target) ?? [];
    matches.push(books.get(bookId)!);
    targetToBooks.set(target, matches);
  }
  const lines: string[] = [];
  const writes: number[] = [];
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({
        end: () => Promise.resolve(),
      })) as unknown as RunDeps["openProdDb"],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: () => Promise.resolve(works),
    authorStore: () => memoryAuthorStore(),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    loadEdition: () => Promise.resolve(null),
    loadLinkedWork: () => Promise.resolve(null),
    insertEdition: (_sql, edition) => {
      writes.push(edition.simania_id);
      return Promise.resolve();
    },
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([[AUTHOR_EN, [AUTHOR_HE]]])),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve(null),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: (book) =>
      Promise.resolve({ title: `מטע שעונים ${book.id}`, author: AUTHOR_HE }),
    matchHebrewBook: (title) => {
      const bookId = Number(title.match(/\d+$/)?.[0]);
      return Promise.resolve({ id: targetByBook.get(bookId) });
    },
    searchBooks: () => Promise.resolve([]),
    hebrewAuthorBySound: () => Promise.resolve(null),
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: `מטע שעונים ${id}`,
        author: AUTHOR_HE,
      }),
    resolveMatch: (_db, edition) => {
      const matches = targetToBooks.get(edition.simania_id)!;
      const book = matches.shift()!;
      matches.push(book);
      return Promise.resolve({
        found: { book, status: "wikidata" },
        failed: false,
      }) as unknown as ReturnType<RunDeps["resolveMatch"]>;
    },
    hardcoverBooks: (ids) => Promise.resolve(ids.map((id) => books.get(id)!)),
    isSearchDocumentBook: () => false,
    applyRepair: (_sql, plan) => {
      writes.push(plan.simania_id);
      return Promise.resolve({
        simania_id: plan.simania_id,
        status: "linked",
        work_id: "invented",
      });
    },
    now: () => new Date(0),
    sleep: () => Promise.resolve(),
    log: (line) => lines.push(line),
    error: () => {},
    ...over,
  };
  return { deps, lines, writes };
}

const parsed = (lines: string[]) => lines.map((line) => JSON.parse(line));

Deno.test("--from skips every member of a duplicate target before writes", async () => {
  const h = harness(new Map(), {
    readTextFile: () =>
      Promise.resolve([
        JSON.stringify({
          title: "Clockwork Orchard",
          proposal: { simania_id: 701, book_id: 11, status: "wikidata" },
        }),
        JSON.stringify({
          title: "Clockwork Orchard",
          proposal: { simania_id: 701, book_id: 22, status: "nli" },
        }),
      ].join("\n")),
  });
  assertEquals(await main(["--apply", "--from", "saved.jsonl"], h.deps), 0);
  assertEquals(parsed(h.lines).slice(0, 2), [
    { simania_id: 701, book_id: 11, skipped: "duplicate_target" },
    { simania_id: 701, book_id: 22, skipped: "duplicate_target" },
  ]);
  assertEquals(h.writes, []);
});

Deno.test("--from keeps linked_elsewhere for an already-linked edition", async () => {
  const h = harness(new Map([[11, 702]]), {
    readTextFile: () =>
      Promise.resolve(
        JSON.stringify({
          proposal: { simania_id: 702, book_id: 11, status: "fuzzy" },
        }),
      ),
    loadEdition: () =>
      Promise.resolve({ simania_id: 702, work_id: "other" } as never),
  });
  assertEquals(await main(["--apply", "--from", "saved.jsonl"], h.deps), 0);
  assertEquals(parsed(h.lines)[0], {
    simania_id: 702,
    book_id: 11,
    skipped: "linked_elsewhere",
  });
  assertEquals(h.writes, []);
});

Deno.test("dry run reports both proposals and both duplicate members", async () => {
  const h = harness(new Map([[11, 703], [22, 703]]));
  assertEquals(await main([], h.deps), 0);
  const output = parsed(h.lines);
  assertEquals(output.slice(0, 2).every((line) => !!line.proposal), true);
  assertEquals(output.slice(2, 4), [
    {
      simania_id: 703,
      hardcover_id: 11,
      skipped: "duplicate_target",
      duplicate_of: [22],
    },
    {
      simania_id: 703,
      hardcover_id: 22,
      skipped: "duplicate_target",
      duplicate_of: [11],
    },
  ]);
  assertEquals(output.at(-1), {
    works: 2,
    proposals: 2,
    linked: 0,
    skipped: { duplicate_target: 2 },
    duplicate_targets: [{ simania_id: 703, hardcover_ids: [11, 22] }],
  });
});

Deno.test("direct apply drops duplicate members and applies a distinct proposal", async () => {
  const h = harness(new Map([[11, 704], [22, 704], [33, 705]]));
  assertEquals(await main(["--apply"], h.deps), 0);
  assertEquals(h.writes, [705, 705]);
  assertEquals(parsed(h.lines).at(-1).linked, 1);
});

Deno.test("distinct dry targets preserve the existing output shape", async () => {
  const h = harness(new Map([[11, 706], [22, 707]]));
  assertEquals(await main([], h.deps), 0);
  assertEquals(parsed(h.lines).at(-1), {
    works: 2,
    proposals: 2,
    linked: 0,
    skipped: {},
  });
});

Deno.test("duplicate output is byte-identical across concurrency", async () => {
  const run = async (concurrency: string) => {
    const h = harness(new Map([[33, 709], [11, 708], [22, 708]]));
    assertEquals(await main(["--concurrency", concurrency], h.deps), 0);
    return h.lines.join("\n");
  };
  assertEquals(await run("3"), await run("1"));
});

Deno.test("direct apply stores a sound answer without asking the provider again", async () => {
  const store = memoryAuthorStore();
  let lookups = 0;
  const h = harness(new Map([[11, 701]]), {
    authorStore: () => store,
    wikidataHebrewAuthors: () => Promise.resolve(new Map()),
    hebrewHint: () => Promise.resolve(null),
    hebrewAuthorBySound: () => {
      lookups++;
      if (lookups > 1) return Promise.reject(new Error("down"));
      return Promise.resolve(AUTHOR_HE);
    },
  });
  assertEquals(await main(["--apply"], h.deps), 0);
  assertEquals(lookups, 1);
  const found = await store.find("en", "mara fenwick");
  assertEquals(
    found?.names.some((row) => row.lang === "he" && row.name === AUTHOR_HE),
    true,
  );
});
