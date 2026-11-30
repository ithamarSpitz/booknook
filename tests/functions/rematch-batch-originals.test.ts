import { assertEquals } from "jsr:@std/assert@1";
import {
  findCandidates,
  type RematchDeps,
  type RematchWork,
} from "../../scripts/lib/rematch.ts";

const work: RematchWork = {
  id: "w1",
  hardcover_id: 11,
  original_title: "Ember Tide",
  original_authors: ["Mara Fenwick"],
};
const A = "מרה פנוויק";
const pageBooks = [
  { id: 1, title: "גחלת", author: A },
  { id: 2, title: "משחקי הסערה", author: A },
  { id: 2, title: "משחקי הסערה", author: A },
  { id: 3, title: "no hebrew", author: A },
  { id: 4, title: "ספר אחר", author: "מישהו אחר לגמרי" },
  { id: 5, title: "עוד ספר", author: A },
];
const wd: Record<string, string[]> = { "גחלת": ["Ember Tide"] };

function setup(failBatch = false) {
  const log = { batches: [] as string[][], single: [] as string[][] };
  const wikidataOriginals = (titles: string[]) => {
    if (titles.length > 1 && failBatch) return Promise.reject(new Error("x"));
    return Promise.resolve(new Map(titles.map((t) => [t, wd[t] ?? []])));
  };
  const stored = new Map<string, string[]>();
  const base: RematchDeps = {
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    hebrewNames: () => Promise.resolve([A]),
    searchBooks: (_q: string, _l: number, offset: number) =>
      Promise.resolve(offset === 0 ? pageBooks : []) as never,
    linkedSimaniaIds: new Set<number>(),
    originals: async (title: string) => {
      const s = stored.get(title);
      if (s) return s;
      log.single.push([title]);
      return [...(await wikidataOriginals([title])).get(title) ?? []];
    },
  } as unknown as RematchDeps;
  const withPrefetch: RematchDeps = {
    ...base,
    prefetchOriginals: async (titles) => {
      log.batches.push(titles);
      try {
        const got = await wikidataOriginals(titles);
        for (const t of titles) stored.set(t, got.get(t) ?? []);
      } catch { /* per-title path */ }
    },
  };
  return { base, withPrefetch, log };
}

Deno.test("prefetch keeps results and batches once per page", async () => {
  const plain = setup();
  const pre = setup();
  const a = await findCandidates(work, plain.base);
  const b = await findCandidates(work, pre.withPrefetch);
  assertEquals(b, a);
  assertEquals(a.candidates, [{ simania_id: 1, via: "reverse" }]);
  assertEquals(pre.log.batches, [["גחלת", "משחקי הסערה", "עוד ספר"]]);
  assertEquals(pre.log.single, []);
});

Deno.test("batch argument does not depend on earlier lookups", async () => {
  const pre = setup();
  await findCandidates(work, pre.withPrefetch);
  await findCandidates(work, pre.withPrefetch);
  assertEquals(pre.log.batches[0], pre.log.batches[1]);
});

Deno.test("failing batch falls back to per-title with same outcome", async () => {
  const plain = setup(true);
  const pre = setup(true);
  const a = await findCandidates(work, plain.base);
  const b = await findCandidates(work, pre.withPrefetch);
  assertEquals(b, a);
  assertEquals(pre.log.single.length, 3);
});

// --- Through rematch-cached's real `originals` / `prefetchOriginals`. ---
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";

const hc = {
  id: 11,
  title: "Ember Tide",
  cached_contributors: [{ author: { name: "Mara Fenwick" } }],
};
const cachedBooks = [
  { id: 101, title: "גחלת", author: A },
  { id: 102, title: "משחקי הסערה", author: A },
];

async function runCached(
  wikidataOriginals: RunDeps["wikidataOriginals"],
  workCount = 1,
) {
  const lines: string[] = [];
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({
        end: () => Promise.resolve(),
      })) as unknown as RunDeps["openProdDb"],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: () =>
      Promise.resolve(
        Array.from({ length: workCount }, (_, i) => ({
          id: `w${i}`,
          hardcover_id: 11 + i,
          original_title: "Ember Tide",
          original_authors: ["Mara Fenwick"],
        })),
      ),
    authorStore: () => memoryAuthorStore(),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    loadEdition: () => Promise.resolve(null),
    insertEdition: () => Promise.resolve(),
    wikidataHebrewAuthors: () =>
      Promise.resolve(new Map([["Mara Fenwick", [A]]])),
    wikidataOriginals,
    nliOriginal: () => Promise.resolve(null),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: () => Promise.resolve(null),
    searchBooks: (_q: string, _l: number, offset: number) =>
      Promise.resolve(offset === 0 ? cachedBooks : []) as never,
    hebrewAuthorBySound: () => Promise.resolve(null),
    resolveMatch: () =>
      Promise.resolve({
        found: { book: hc, status: "wikidata" as const },
        failed: false,
        failures: [],
      }) as unknown as ReturnType<RunDeps["resolveMatch"]>,
    fetchEditionDetails: (id) =>
      Promise.resolve({ simania_id: id, title: "גחלת", author: A }),
    sleep: () => Promise.resolve(),
    now: () => new Date(0),
    log: (line) => lines.push(line),
    error: () => {},
  };
  await main([], deps);
  return lines;
}

const wdFor = (titles: string[]) =>
  new Map(titles.map((t) => [t, wd[t] ?? []]));

Deno.test("rematch-cached: one batched Wikidata call per page, same results", async () => {
  const batched: string[][] = [];
  const a = await runCached((titles) => {
    batched.push(titles);
    return Promise.resolve(wdFor(titles));
  });
  // Single-title-only provider: the batch fails, per-title path runs (today).
  const singles: string[][] = [];
  const b = await runCached((titles) => {
    if (titles.length > 1) return Promise.reject(new Error("no batch"));
    singles.push(titles);
    return Promise.resolve(wdFor(titles));
  });
  assertEquals(batched, [["גחלת", "משחקי הסערה"]]);
  assertEquals(singles, [["גחלת"], ["משחקי הסערה"]]);
  assertEquals(a, b);
});

Deno.test("rematch-cached: batch key ignores titles memoized by an earlier work", async () => {
  const batched: string[][] = [];
  const singles: string[][] = [];
  await runCached((titles) => {
    (titles.length > 1 ? batched : singles).push(titles);
    return Promise.resolve(wdFor(titles));
  }, 2);
  assertEquals(batched, [
    ["גחלת", "משחקי הסערה"],
    ["גחלת", "משחקי הסערה"],
  ]);
  assertEquals(singles, []);
});

Deno.test("rematch-cached: failing batch then failing per-title records the detail as today", async () => {
  const calls: string[][] = [];
  const lines = await runCached((titles) => {
    calls.push(titles);
    return Promise.reject(new Error("wd boom"));
  });
  const line = JSON.parse(lines[0]);
  assertEquals(line.skipped, "provider_failure");
  assertEquals(line.failures, [{ provider: "wikidata", error: "wd boom" }]);
  // Batch attempt first, then the per-title call that records the failure.
  assertEquals(calls[0], ["גחלת", "משחקי הסערה"]);
  assertEquals(calls[1], ["גחלת"]);
});
