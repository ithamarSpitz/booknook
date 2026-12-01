import type { Sql } from "npm:postgres@3.4.5";
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.14";
import {
  EXIT_PAGE_BLOCKED,
  EXIT_PAGE_CAP,
  EXIT_PAGE_ERRORS,
  fetchPageOriginal,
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
    searchBooks: (_a, _t) => Promise.resolve([book(1)]),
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

/** Each work gets one book whose simania id is the work index. */
function harness(count: number) {
  const works = Array.from({ length: count }, (_, i) => mk(i + 1));
  const providers = fake();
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
    pageSpacingMs: 0,
    log: (m) => logs.push(m),
    error: (m) => errors.push(m),
  };
  return { deps, logs, errors };
}

/** Page stub: ids in `bad` answer 5xx, everything else is a good page. */
function stubPages(
  h: ReturnType<typeof harness>,
  bad: (id: number) => boolean,
) {
  const calls: number[] = [];
  h.deps.pageOriginal = (id) => {
    calls.push(id);
    return bad(id)
      ? Promise.reject(new PageServerError(id, 502))
      : Promise.resolve({ title: "Some Other Book" });
  };
  return calls;
}

async function withFetch(status: number, run: () => Promise<void>) {
  const original = globalThis.fetch;
  globalThis.fetch = (() =>
    Promise.resolve(new Response("x", { status }))) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = original;
  }
}

Deno.test("fetchPageOriginal: 5xx is a server error", async () => {
  for (const status of [500, 502]) {
    await withFetch(status, async () => {
      const error = await assertRejects(
        () => fetchPageOriginal(7),
        PageServerError,
      );
      assertEquals(error.status, status);
      assertEquals(error.simaniaId, 7);
    });
  }
});

Deno.test("fetchPageOriginal: 403 and 429 stay blocks, 404 is null", async () => {
  for (const status of [403, 429]) {
    await withFetch(status, async () => {
      await assertRejects(() => fetchPageOriginal(7), PageBlockedError);
    });
  }
  await withFetch(404, async () => {
    assertEquals(await fetchPageOriginal(7), null);
  });
});

Deno.test("one 5xx among good pages: run continues, never retried", async () => {
  const h = harness(5);
  const calls = stubPages(h, (id) => id === 3);
  assertEquals(await main(["--all"], h.deps), 0);
  assertEquals(calls.filter((id) => id === 3).length, 1);
  assertEquals(calls.length, 5);
  const summary = JSON.parse(h.logs[h.logs.length - 1]);
  assertEquals(summary.page_errors, 1);
  assertEquals(summary.page_fetches, 5);
  const warn = h.errors.map((e) => JSON.parse(e)).find((e) =>
    e.warn === "simania_page_error"
  );
  assertEquals(warn, { warn: "simania_page_error", simania_id: 3, status: 502 });
});

Deno.test("the work whose only unbridged book got 5xx is unbridged_books", async () => {
  const h = harness(1);
  stubPages(h, () => true);
  assertEquals(await main(["--all"], h.deps), 0);
  const out = h.logs.join("\n");
  assert(out.includes("unbridged_books"));
  assertEquals(JSON.parse(h.logs[h.logs.length - 1]).page_errors, 1);
});

Deno.test("3 consecutive 5xx stop the run with exit 5, no summary", async () => {
  const h = harness(10);
  stubPages(h, (id) => id >= 2 && id <= 4);
  assertEquals(await main(["--all"], h.deps), EXIT_PAGE_ERRORS);
  assertEquals(h.logs.length, 0);
  const line = JSON.parse(h.errors[h.errors.length - 1]);
  assertEquals(line, {
    error: "simania_page_errors",
    consecutive: 3,
    page_errors: 3,
    page_fetches: 4,
  });
});

Deno.test("2 consecutive 5xx, a good page, 2 more: no stop", async () => {
  const h = harness(8);
  stubPages(h, (id) => [1, 2, 4, 5].includes(id));
  assertEquals(await main(["--all"], h.deps), 0);
  assertEquals(JSON.parse(h.logs[h.logs.length - 1]).page_errors, 4);
});

Deno.test("rate rule: more than 1% after 100 fetches stops the run", async () => {
  const h = harness(120);
  stubPages(h, (id) => id === 10 || id === 50 || id === 100);
  assertEquals(await main(["--all"], h.deps), EXIT_PAGE_ERRORS);
  assertEquals(h.logs.length, 0);
  const line = JSON.parse(h.errors[h.errors.length - 1]);
  assertEquals(line.error, "simania_page_errors");
  assertEquals(line.page_fetches, 100);
});

Deno.test("two non-consecutive 5xx in the first 20 fetches: no stop", async () => {
  const h = harness(20);
  stubPages(h, (id) => id === 3 || id === 9);
  assertEquals(await main(["--all"], h.deps), 0);
});

Deno.test("a 403 page still exits 3 and the cap still exits 4", async () => {
  const blocked = harness(3);
  blocked.deps.pageOriginal = (id) =>
    Promise.reject(new PageBlockedError(id, "HTTP 403"));
  assertEquals(await main(["--all"], blocked.deps), EXIT_PAGE_BLOCKED);

  const capped = harness(3);
  stubPages(capped, () => false);
  assertEquals(
    await main(["--all", "--page-cap", "2"], capped.deps),
    EXIT_PAGE_CAP,
  );
});
