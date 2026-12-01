import type { Sql } from "npm:postgres@3.4.5";
import { assertEquals } from "jsr:@std/assert@1.0.14";
import {
  EXIT_PAGE_BLOCKED,
  EXIT_PAGE_CAP,
  EXIT_PAGE_ERRORS,
  type InUseWork,
  main,
  PageBlockedError,
  PageServerError,
  type RunDeps,
  type UnlinkedEvidenceProviders,
} from "../../scripts/measure-links.ts";

const HE_AUTHOR = "כותב דמיוני";
const book = (id: number) => ({ id, title: `ספר ${id}`, author: HE_AUTHOR });

function fake(): UnlinkedEvidenceProviders {
  return {
    hebrewAuthor: () => Promise.resolve(HE_AUTHOR),
    searchBooks: () => Promise.resolve([book(1)]),
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
    wikidataWork: () => Promise.resolve(null),
  };
}

const mk = (i: number): InUseWork => ({
  id: String(i),
  original_title: `Invented Title ${i}`,
  original_authors: [`Imaginary Writer ${i}`],
  has_hebrew: false,
  simania_id: null,
});

function harness(count: number, providers = fake()) {
  const works = Array.from({ length: count }, (_, i) => mk(i + 1));
  const digits = (text: string) => Number(text.replace(/\D/g, ""));
  providers.hebrewAuthor = (name) =>
    Promise.resolve(`${HE_AUTHOR} ${digits(name)}`);
  providers.searchBooks = (query) =>
    Promise.resolve([{
      id: digits(query),
      title: `ספר ${digits(query)}`,
      author: `${HE_AUTHOR} ${digits(query)}`,
    }]);
  const logs: string[] = [];
  const errors: string[] = [];
  const deps: Partial<RunDeps> = {
    openProdDb:
      (() => Promise.resolve({ end: () => {} } as unknown as Sql)) as RunDeps[
        "openProdDb"
      ],
    loadInUseWorks: () => Promise.resolve(works),
    loadAllWorks: () => Promise.resolve(works),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEditionWork: () => Promise.resolve(null),
    providers,
    pageSpacingMs: 50_000,
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
  };
  return { deps, logs, errors, works };
}

Deno.test("cached pages cost nothing against the cap or spacing", async () => {
  const h = harness(10);
  let rawCalls = 0;
  h.deps.pageCached = () => Promise.resolve(true);
  h.deps.pageOriginal = () => {
    rawCalls++;
    return Promise.resolve(null);
  };
  const t0 = Date.now();
  assertEquals(await main(["--all", "--page-cap", "2"], h.deps), 0);
  assertEquals(Date.now() - t0 < 1000, true);
  const summary = JSON.parse(h.logs[0]);
  assertEquals(summary.page_fetches, 0);
  assertEquals(summary.page_calls, 10);
  assertEquals(rawCalls, 10);
});

Deno.test("the cap counts only live fetches", async () => {
  const h = harness(4);
  let rawCalls = 0;
  h.deps.pageCached = (id) => Promise.resolve(id === 1);
  h.deps.pageOriginal = (id) => {
    rawCalls++;
    return Promise.resolve(null);
  };
  assertEquals(await main(["--all", "--page-cap", "2"], h.deps), EXIT_PAGE_CAP);
  assertEquals(rawCalls, 3);
  assertEquals(h.logs.length, 0);
});

Deno.test("cached successes do not reset consecutive live page errors", async () => {
  const h = harness(5);
  h.deps.pageSpacingMs = 0;
  h.deps.pageCached = (id) => Promise.resolve(id % 2 === 0);
  h.deps.pageOriginal = (id) =>
    id % 2 === 0
      ? Promise.resolve(null)
      : Promise.reject(new PageServerError(id, 502));
  assertEquals(await main(["--all"], h.deps), EXIT_PAGE_ERRORS);
  assertEquals(h.logs.length, 0);
  assertEquals(JSON.parse(h.errors[h.errors.length - 1]), {
    error: "simania_page_errors",
    consecutive: 3,
    page_errors: 3,
    page_fetches: 3,
  });
});

Deno.test("memo serves repeat ids once", async () => {
  const h = harness(2);
  h.deps.providers!.searchBooks = () =>
    Promise.resolve([book(7), book(7)]);
  let rawCalls = 0;
  h.deps.pageOriginal = () => {
    rawCalls++;
    return Promise.resolve(null);
  };
  assertEquals(await main(["--all"], h.deps), 0);
  assertEquals(rawCalls, 1);
  const summary = JSON.parse(h.logs[0]);
  assertEquals(summary.page_calls, 2);
  assertEquals(summary.page_fetches, 1);
});

Deno.test("a thrown error is not memoised; recheck calls rawPage again", async () => {
  const h = harness(1);
  let rawCalls = 0;
  h.deps.pageOriginal = () => {
    rawCalls++;
    if (rawCalls === 1) return Promise.reject(new Error("provider down"));
    return Promise.resolve(null);
  };
  assertEquals(await main(["--all"], h.deps), 0);
  assertEquals(rawCalls, 2);
  const summary = JSON.parse(h.logs[0]);
  assertEquals(summary.rechecked, 1);
});

Deno.test("a block still exits 3 without memoising the stop", async () => {
  const h = harness(2);
  h.deps.pageOriginal = () =>
    Promise.reject(new PageBlockedError(1, "no site title"));
  assertEquals(await main(["--all"], h.deps), EXIT_PAGE_BLOCKED);
});

Deno.test("without pageCached every call is live", async () => {
  const h = harness(3);
  let rawCalls = 0;
  h.deps.pageOriginal = () => {
    rawCalls++;
    return Promise.resolve(null);
  };
  assertEquals(await main(["--all", "--page-cap", "2"], h.deps), EXIT_PAGE_CAP);
  assertEquals(rawCalls, 2);
});
