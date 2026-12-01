import type { Sql } from "npm:postgres@3.4.5";
import { assert, assertEquals } from "jsr:@std/assert@1.0.14";
import {
  blockReason,
  classifyUnlinkedWork,
  cliOverrides,
  EXIT_PAGE_BLOCKED,
  EXIT_PAGE_CAP,
  type InUseWork,
  main,
  PageBlockedError,
  runDefaults,
  type RunDeps,
  type UnlinkedEvidenceProviders,
} from "../../scripts/measure-links.ts";

const WORK = {
  id: "w1",
  original_title: "The Quiet Lantern of Orsolo",
  original_authors: ["Imaginary Writer"],
};
const HE_AUTHOR = "כותב דמיוני";
const book = (id: number) => ({ id, title: `ספר ${id}`, author: HE_AUTHOR });

function fake(
  over: Partial<UnlinkedEvidenceProviders> = {},
): UnlinkedEvidenceProviders {
  return {
    hebrewAuthor: () => Promise.resolve(HE_AUTHOR),
    searchBooks: () => Promise.resolve([book(1)]),
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
    wikidataWork: () => Promise.resolve(null),
    ...over,
  };
}

const cls = async (p: UnlinkedEvidenceProviders) =>
  (await classifyUnlinkedWork(WORK, new Set(), p)).class;

Deno.test("page original that agrees → missed", async () => {
  assertEquals(
    await cls(fake({
      pageOriginal: () => Promise.resolve({ title: WORK.original_title }),
    })),
    "missed",
  );
});

Deno.test("page original that differs, all bridged → catalog_checked", async () => {
  assertEquals(
    await cls(fake({
      pageOriginal: () => Promise.resolve({ title: "A Different Book" }),
    })),
    "catalog_checked",
  );
});

Deno.test("page returning null → unbridged_books", async () => {
  assertEquals(
    await cls(fake({ pageOriginal: () => Promise.resolve(null) })),
    "unbridged_books",
  );
});

Deno.test("without pageOriginal results are unchanged", async () => {
  assertEquals(await cls(fake()), "unbridged_books");
  assertEquals(
    await cls(fake({ nliOriginal: () => Promise.resolve({ title: "Other" }) })),
    "catalog_checked",
  );
});

Deno.test("page provider is called only for books with no other original", async () => {
  const called: number[] = [];
  const result = await cls(fake({
    searchBooks: () => Promise.resolve([book(1), book(2), book(3)]),
    nliOriginal: (title) =>
      Promise.resolve(title === "ספר 1" ? { title: "Other" } : null),
    wikidataOriginal: (title) =>
      Promise.resolve(title === "ספר 2" ? { title: "Another" } : null),
    pageOriginal: (id) => {
      called.push(id);
      return Promise.resolve({ title: "Yet Another" });
    },
  }));
  assertEquals(called, [3]);
  assertEquals(result, "catalog_checked");
});

function harness(works: InUseWork[], providers: UnlinkedEvidenceProviders) {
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
    pageSpacingMs: 0,
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
  };
  return { deps, logs, errors };
}

const mk = (i: number): InUseWork => ({
  id: String(i),
  original_title: `Invented Title ${i}`,
  original_authors: ["Imaginary Writer"],
  has_hebrew: false,
  simania_id: null,
});

Deno.test("a blocked page stops the run with the block code", async () => {
  let calls = 0;
  const h = harness([mk(1), mk(2)], fake());
  h.deps.pageOriginal = () => {
    calls++;
    return Promise.reject(new PageBlockedError(1, "no site title"));
  };
  assertEquals(await main(["--all"], h.deps), EXIT_PAGE_BLOCKED);
  assertEquals(calls, 1);
  assertEquals(h.logs.length, 0);
  assertEquals(JSON.parse(h.errors[0]).error, "simania_page_blocked");
});

Deno.test("the page cap stops the run with the cap code", async () => {
  let calls = 0;
  const digits = (text: string) => Number(text.replace(/\D/g, ""));
  const works = [mk(1), mk(2), mk(3)].map((w, i) => ({
    ...w,
    original_authors: [`Imaginary Writer ${i + 1}`],
  }));
  const providers = fake({
    hebrewAuthor: (name) => Promise.resolve(`${HE_AUTHOR} ${digits(name)}`),
    searchBooks: (query) =>
      Promise.resolve([book(digits(query) || 1)]),
  });
  const h = harness(works, providers);
  h.deps.pageOriginal = () => {
    calls++;
    return Promise.resolve(null);
  };
  assertEquals(await main(["--all", "--page-cap", "2"], h.deps), EXIT_PAGE_CAP);
  assertEquals(calls, 2);
  assertEquals(h.logs.length, 0);
  assertEquals(JSON.parse(h.errors[0]).error, "page_cap_reached");
});

Deno.test("page_fetches is reported in the summary", async () => {
  const h = harness([mk(1)], fake());
  h.deps.pageOriginal = () => Promise.resolve(null);
  assertEquals(await main(["--all"], h.deps), 0);
  assertEquals(JSON.parse(h.logs[0]).page_fetches, 1);
});

Deno.test("cliOverrides has pageOriginal, runDefaults does not", () => {
  assertEquals(typeof cliOverrides().pageOriginal, "function");
  assertEquals(runDefaults.pageOriginal, undefined);
});

Deno.test("blockReason checks every title element", () => {
  const ok = "<svg><title>icon</title></svg><title>ספר מומצא | סימניה</title>";
  assertEquals(blockReason(ok), null);
  assert(blockReason("<title>icon</title><title>Welcome</title>") !== null);
  assert(
    blockReason("<title>Just a moment...</title><title>סימניה</title>") !==
      null,
  );
});
