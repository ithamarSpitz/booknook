import { assertEquals } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";
import type { HardcoverBook } from "../../supabase/functions/_shared/hardcover.ts";

const mkWork = (id: number, title = "Catching Fire"): RematchWork => ({
  id: `w${id}`,
  hardcover_id: id,
  original_title: title,
  original_authors: ["Suzanne Collins"],
});
const bookOf = (id: number, title = "Catching Fire"): HardcoverBook => ({
  id,
  title,
  cached_contributors: [{ author: { name: "Suzanne Collins" } }],
});

function harness(
  works: RematchWork[],
  over: Partial<RunDeps> = {},
) {
  const lines: string[] = [];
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
    loadLinkedWork: () => Promise.resolve(null),
    insertEdition: () => Promise.resolve(),
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([["Suzanne Collins", ["סוזן קולינס"]]])),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve({ title: "Something Else" }),
    wiktionaryGlosses: () => Promise.resolve([]),
    // The forward hint is the only candidate; the resolver rejects it.
    hebrewHint: () =>
      Promise.resolve({ title: "התלקחות", author: "סוזן קולינס" }),
    matchHebrewBook: () => Promise.resolve({ id: 101 }),
    searchBooks: () =>
      Promise.resolve([{ id: 101, title: "התלקחות", author: "סוזן קולינס" }]),
    hebrewAuthorBySound: () => Promise.resolve(null),
    resolveMatch: (_db, edition) => {
      void edition;
      return Promise.resolve({ found: null, failed: false, failures: [] });
    },
    fetchEditionDetails: (id) =>
      Promise.resolve({
        simania_id: id,
        title: "התלקחות",
        author: "סוזן קולינס",
      }),
    hardcoverBooks: (ids) => Promise.resolve(ids.map((i) => bookOf(i))),
    sleep: () => Promise.resolve(),
    now: () => new Date(0),
    log: (m) => lines.push(m),
    error: () => {},
    ...over,
  };
  return { deps, lines };
}

import { decideMissedTranslation } from "../../scripts/measure-links.ts";

Deno.test("an English skip line carries the same evidence as measure:links", async () => {
  const works = [mkWork(1)];
  const h = harness(works);
  await main(["--no-cache", "--runs-dir", "memory:ev"], h.deps);
  const line = JSON.parse(h.lines[0]);
  const searchBooks = () =>
    Promise.resolve([{ id: 101, title: "התלקחות", author: "סוזן קולינס" }]);
  const measured = await decideMissedTranslation(
    {
      original_title: works[0].original_title,
      original_authors: works[0].original_authors ?? [],
    },
    new Set(),
    {
      hebrewAuthor: () => Promise.resolve("סוזן קולינס"),
      searchBooks: searchBooks as never,
      nliOriginal: () => Promise.resolve({ title: "Something Else" }),
      wikidataOriginal: () => Promise.resolve(null),
    },
  );
  assertEquals(measured.class, "catalog_checked");
  assertEquals(line.skipped !== undefined, true);
  assertEquals(line.evidence, measured.class);
});

const mismatch: Partial<RunDeps> = {
  fetchEditionDetails: (id) =>
    Promise.resolve({ simania_id: id, title: "התלקחות", author: "דן אחר" }),
};
const runLines = async (over: Partial<RunDeps>) => {
  const h = harness([mkWork(1)], { ...mismatch, ...over });
  await main(["--no-cache", "--runs-dir", "memory:ev"], h.deps);
  return h.lines.map((l) => JSON.parse(l)).filter((l) => l.hardcover_id !== undefined && l.skipped);
};

Deno.test("author mismatch with a failed evidence lookup is provider_failure", async () => {
  const [line] = await runLines({
    nliOriginal: () => Promise.reject(new Error("nli down")),
    wikidataOriginals: () => Promise.reject(new Error("wd down")),
  });
  assertEquals(line.skipped, "provider_failure");
  assertEquals(line.evidence, undefined);
  assertEquals(Array.isArray(line.failures) && line.failures.length > 0, true);
});

Deno.test("author mismatch with a working evidence lookup keeps its evidence", async () => {
  const [line] = await runLines({});
  assertEquals(line.skipped, "author_mismatch");
  assertEquals(typeof line.evidence, "string");
});

Deno.test("a failed evidence lookup is rechecked and the second result is final", async () => {
  let calls = 0;
  const [line, ...rest] = await runLines({
    nliOriginal: () =>
      ++calls === 1
        ? Promise.reject(new Error("nli down"))
        : Promise.resolve({ title: "Something Else" }),
    wikidataOriginals: () => Promise.resolve(new Map()),
  });
  assertEquals(rest.length, 0);
  assertEquals(line.skipped, "author_mismatch");
  assertEquals(typeof line.evidence, "string");
});
