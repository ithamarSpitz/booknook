import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  cliOverrides,
  main,
  type RunDeps,
} from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";
import {
  PageBlockedError,
  PageServerError,
} from "../../scripts/lib/page-provider.ts";

const makeWork = (n: number): RematchWork => ({
  id: `w${n}`,
  hardcover_id: 100 + n,
  original_title: `Invented Tale ${n}`,
  original_authors: ["Zed Quarrel"],
});

interface Options {
  works?: RematchWork[];
  /** Hebrew names the DB/Wikidata gives (empty: NLI route). */
  names?: string[];
  /** Books found per author query (by Hebrew name). */
  books?: Record<string, { id: number; title: string; author: string }[]>;
  editionAuthor?: string;
}

const NAME = "זד קוורל";
const NAME2 = "זאד קוורל";

function harness(options: Options = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const works = options.works ?? [makeWork(1)];
  const names = options.names ?? [NAME];
  const books = options.books ??
    { [NAME]: [{ id: 501, title: "סיפור בדוי", author: NAME }] };
  const calls = { page: [] as number[], nli: [] as string[], apply: 0 };
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({
        end: () => Promise.resolve(),
      })) as unknown as RunDeps[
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
      Promise.resolve(new Map([["Zed Quarrel", names]])),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve(null),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    searchBooks: (query: string) => {
      const all = Object.entries(books).filter(([name]) =>
        query === name || name.includes(query)
      ).flatMap(([, list]) => list);
      return Promise.resolve(all);
    },
    hebrewAuthorBySound: () => Promise.resolve(null),
    resolveMatch: () =>
      Promise.resolve({
        found: null,
        failed: false,
        failures: [],
      }) as unknown as ReturnType<RunDeps["resolveMatch"]>,
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: "סיפור בדוי",
        author: options.editionAuthor ?? NAME,
      }),
    hardcoverBooks: () => Promise.resolve([]),
    readTextFile: () => Promise.resolve(""),
    sleep: () => Promise.resolve(),
    now: () => new Date(0),
    pageSpacingMs: 0,
    log: (m) => lines.push(m),
    error: (m) => errors.push(m),
  };
  return { deps, lines, errors, calls };
}

const ARGS = ["--no-cache", "--runs-dir", "/tmp/rematch-page-nli-unused"];
const proposalOf = (line: string) => JSON.parse(line).proposal;

Deno.test("without the deps an author_books work behaves as before", async () => {
  const h = harness();
  h.deps.nliOriginal = () => Promise.resolve({ title: "Invented Tale 1" });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(proposalOf(h.lines[0]).via, "author_books");
  const summary = JSON.parse(h.lines.at(-1)!);
  assertEquals("page_fetches" in summary, false);
  assertEquals("nli_author_calls" in summary, false);
});

Deno.test("page route: the page original bridges, once per id per run", async () => {
  const h = harness({
    works: [makeWork(1), makeWork(1)].map((w, i) => ({
      ...w,
      id: `w${i}`,
      hardcover_id: 200 + i,
    })),
  });
  h.deps.pageOriginal = (id) => {
    h.calls.page.push(id);
    return Promise.resolve({ title: "Invented Tale 1" });
  };
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(proposalOf(h.lines[0]).via, "author_books");
  assertEquals(h.calls.page, [501]);
  const summary = JSON.parse(h.lines.at(-1)!);
  assertEquals(summary.page_fetches, 1);
  assertEquals(summary.page_calls, 2);
  assertEquals(summary.page_errors, 0);
});

Deno.test("a cached page does not count against the cap", async () => {
  const h = harness({
    books: {
      [NAME]: [
        { id: 501, title: "אחד", author: NAME },
        { id: 502, title: "שניים", author: NAME },
      ],
    },
  });
  h.deps.pageCached = () => Promise.resolve(true);
  h.deps.pageOriginal = () => Promise.resolve(null);
  assertEquals(await main([...ARGS, "--page-cap", "1"], h.deps), 0);
  assertEquals(JSON.parse(h.lines.at(-1)!).page_fetches, 0);
});

Deno.test("NLI route: empty names, NLI name finds the book and passes the author check", async () => {
  const nliName = "אברהם כהן"; // Unrelated sound: only the NLI name can agree.
  const h = harness({
    names: [],
    books: { [nliName]: [{ id: 501, title: "סיפור בדוי", author: nliName }] },
    editionAuthor: nliName,
  });
  h.deps.nliOriginal = () => Promise.resolve({ title: "Invented Tale 1" });
  h.deps.nliAuthor = () => Promise.resolve({ records: 3, names: [nliName] });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(proposalOf(h.lines[0]).simania_id, 501);
  assertEquals(JSON.parse(h.lines.at(-1)!).nli_author_calls, 1);
});

Deno.test("NLI route: records 0 gives no proposal and no_hebrew_editions", async () => {
  const h = harness({ names: [], books: {} });
  h.deps.nliAuthor = () => Promise.resolve({ records: 0, names: [] });
  assertEquals(await main(ARGS, h.deps), 0);
  const line = JSON.parse(h.lines[0]);
  assertEquals(line.proposal, undefined);
  assertEquals(line.evidence, "no_hebrew_editions");
});

Deno.test("NLI route: a throw is a failure, never a negative", async () => {
  const h = harness({ names: [], books: {} });
  h.deps.nliAuthor = () => Promise.reject(new Error("nli down"));
  await main(ARGS, h.deps);
  const line = JSON.parse(h.lines[0]);
  assertEquals(line.skipped, "provider_failure");
  assertEquals(line.evidence, undefined);
});

Deno.test("full name list: a book under the second name is proposed", async () => {
  const h = harness({
    names: [NAME, NAME2],
    books: { [NAME2]: [{ id: 502, title: "סיפור בדוי", author: NAME2 }] },
  });
  h.deps.nliOriginal = () => Promise.resolve({ title: "Invented Tale 1" });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(proposalOf(h.lines[0]).simania_id, 502);
});

Deno.test("a page block stops the run with exit 6", async () => {
  const h = harness({ works: [makeWork(1), makeWork(2)] });
  h.deps.pageOriginal = (id) => Promise.reject(new PageBlockedError(id, "x"));
  assertEquals(await main(ARGS, h.deps), 6);
  assert(h.errors.some((e) => e.includes('"simania_page_blocked"')));
  assertEquals(h.lines.some((l) => l.includes("Invented Tale 2")), false);
});

Deno.test("the page cap stops the run with exit 7", async () => {
  const h = harness({
    works: [makeWork(1), makeWork(2)],
    books: {
      [NAME]: [
        { id: 501, title: "אחד", author: NAME },
        { id: 502, title: "שניים", author: NAME },
      ],
    },
  });
  h.deps.pageOriginal = () => Promise.resolve(null);
  assertEquals(await main([...ARGS, "--page-cap", "1"], h.deps), 7);
  assert(h.errors.some((e) => e.includes('"page_cap_reached"')));
  assertEquals(h.lines.some((l) => l.includes("Invented Tale 2")), false);
});

Deno.test("three consecutive page 5xx stop the run with exit 8", async () => {
  const h = harness({
    works: [makeWork(1), makeWork(2)],
    books: {
      [NAME]: [501, 502, 503].map((id) => ({
        id,
        title: `ספר ${id}`,
        author: NAME,
      })),
    },
  });
  h.deps.pageOriginal = (id) => Promise.reject(new PageServerError(id, 503));
  assertEquals(await main(ARGS, h.deps), 8);
  assert(h.errors.some((e) => e.includes('"simania_page_errors"')));
  assertEquals(h.lines.some((l) => l.includes("Invented Tale 2")), false);
});

Deno.test("cliOverrides supplies the page and NLI deps; runDefaults path does not", async () => {
  const overrides = cliOverrides();
  assertEquals(typeof overrides.pageOriginal, "function");
  assertEquals(typeof overrides.nliAuthor, "function");
  // No deps: a block-throwing page stub is never reached, and no cache is read.
  const h = harness();
  h.deps.nliOriginal = () => Promise.resolve({ title: "Invented Tale 1" });
  assertEquals(await main(ARGS, h.deps), 0);
  assertEquals(h.errors, []);
});

Deno.test("a page block first reached in the recheck pass stops with exit 6", async () => {
  const nliName = "אברהם כהן";
  const h = harness({
    names: [],
    books: { [nliName]: [{ id: 501, title: "סיפור בדוי", author: nliName }] },
    editionAuthor: nliName,
  });
  let nliCalls = 0;
  h.deps.nliAuthor = () => {
    // The first lookup fails (held for recheck); the recheck finds names.
    if (++nliCalls === 1) return Promise.reject(new Error("nli down"));
    return Promise.resolve({ records: 3, names: [nliName] });
  };
  h.deps.pageOriginal = (id) => Promise.reject(new PageBlockedError(id, "x"));
  assertEquals(await main(ARGS, h.deps), 6);
  assertEquals(nliCalls, 2);
  assert(h.errors.some((e) => e.includes('"simania_page_blocked"')));
  assertEquals(h.lines.some((l) => l.includes("proposal")), false);
});

Deno.test("runDefaults has no page or NLI dep; a resolved cache dir is used for pageCached", async () => {
  const source = await Deno.readTextFile(
    new URL("../../scripts/rematch-cached.ts", import.meta.url),
  );
  const start = source.indexOf("const runDefaults: RunDeps = {");
  const end = source.indexOf("\n};\n", start);
  const block = source.slice(start, end);
  assert(start > 0 && end > start);
  assertEquals(block.includes("pageOriginal"), false);
  assertEquals(block.includes("nliAuthor"), false);

  // With a cache dir (no --no-cache), a missing cache means not cached, so
  // the page is fetched and counted against the cap; no repo cache is read.
  const dir = "/tmp/rematch-page-nli-missing";
  const h = harness();
  h.deps.pageOriginal = (id) => {
    h.calls.page.push(id);
    return Promise.resolve({ title: "Invented Tale 1" });
  };
  assertEquals(
    await main(["--runs-dir", dir, "--cache-dir", `${dir}/cache`], h.deps),
    0,
  );
  assertEquals(h.calls.page, [501]);
  assertEquals(JSON.parse(h.lines.at(-1)!).page_fetches, 1);
});
