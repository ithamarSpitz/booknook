import { assertEquals } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import { memoryFiles } from "../../scripts/lib/run-out.ts";
import {
  type HistoryLine,
  isTimingClass,
  latestByKey,
} from "../../scripts/lib/run-history.ts";
import type { HardcoverBook } from "../../supabase/functions/_shared/hardcover.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";

const book: HardcoverBook = {
  id: 1,
  title: "Thinner",
  cached_contributors: [{ author: { name: "Stephen King" } }],
};
const edition = (id: number, translator: string | null = null): EditionRow => ({
  simania_id: id,
  work_id: null,
  resolve_status: "pending",
  resolved_at: null,
  title: "רזה",
  author: "סטיבן קינג",
  translator,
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

function deps(over: Partial<RunDeps> = {}): Partial<RunDeps> {
  const calls = new Map<number, number>();
  return {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({
        end: () => Promise.resolve(),
      })) as unknown as RunDeps[
        "openProdDb"
      ],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadUnlinkedEditions: () =>
      Promise.resolve([edition(1, "מתרגם"), edition(2), edition(3)]),
    authorStore: () => memoryAuthorStore(),
    nliOriginal: () => Promise.resolve(null),
    resolveMatch: ((_db: unknown, e: EditionRow) => {
      const n = (calls.get(e.simania_id) ?? 0) + 1;
      calls.set(e.simania_id, n);
      if (e.simania_id === 1) {
        return Promise.resolve({
          found: { book, status: "wikidata" },
          failed: false,
        });
      }
      if (e.simania_id === 3 && n === 1) {
        return Promise.resolve({ found: null, failed: true, failures: [] });
      }
      return Promise.resolve({ found: null, failed: false });
    }) as unknown as RunDeps["resolveMatch"],
    applyRepair: () => Promise.reject(new Error("must not apply")),
    log: () => {},
    error: () => {},
    ...over,
  };
}

const read = (dir: string, name: string): Record<string, unknown>[] =>
  (memoryFiles.get(`${dir}/${name}`) ?? "").split("\n").filter(Boolean).map((
    l,
  ) => JSON.parse(l));

Deno.test("a dry run writes history with timing and rechecked", async () => {
  memoryFiles.clear();
  await main(["--hebrew", "--no-cache", "--runs-dir", "memory:a"], deps());
  const history = read("memory:a", "history.jsonl");
  assertEquals(
    history.map((h) => [h.key, h.result, h.timing, h.rechecked]),
    [
      ["1", "proposal", false, false],
      ["2", "no_candidate", false, false],
      ["3", "no_candidate", false, true],
    ],
  );
  assertEquals(history[0].has_translator, true);
  assertEquals(history[1].has_translator, false);
  const runs = read("memory:a", "runs.jsonl");
  assertEquals(runs.length, 1);
  assertEquals(runs[0].mode, "hebrew");
  assertEquals((runs[0].matcher_version as string).length, 12);
});

const englishDeps = (over: Partial<RunDeps> = {}): Partial<RunDeps> => {
  const forbidden = () => Promise.reject(new Error("forbidden"));
  return {
    ...deps(),
    loadWorks: () =>
      Promise.resolve([{
        id: "w1",
        hardcover_id: 1,
        original_title: "Thinner",
        original_authors: ["Stephen King"],
      }]),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    loadEdition: () => Promise.resolve(null),
    loadLinkedWork: () => Promise.resolve(null),
    insertEdition: () => Promise.resolve(),
    wikidataHebrewAuthors: () => Promise.resolve(new Map()),
    wikidataOriginals: () => Promise.resolve(new Map()),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: () => Promise.resolve(null),
    matchHebrewBook: forbidden as unknown as RunDeps["matchHebrewBook"],
    searchBooks: () => Promise.resolve([]),
    hebrewAuthorBySound: () => Promise.resolve(null),
    fetchEditionDetails: (id) =>
      Promise.resolve({ simania_id: id, title: "רזה", author: "סטיבן קינג" }),
    applyRepair: (_sql, plan) =>
      Promise.resolve({
        simania_id: plan.simania_id,
        status: "linked" as const,
        work_id: "w",
      }),
    hardcoverBooks: (ids) => Promise.resolve(ids.map(() => book)),
    sleep: () => Promise.resolve(),
    now: () => new Date(0),
    ...over,
  };
};

const noHistory = (dir: string) => {
  assertEquals(memoryFiles.get(`${dir}/history.jsonl`), undefined);
  assertEquals(memoryFiles.get(`${dir}/runs.jsonl`), undefined);
};

Deno.test("an English dry run writes history and one runs line", async () => {
  memoryFiles.clear();
  const code = await main(
    ["--no-cache", "--runs-dir", "memory:e"],
    englishDeps(),
  );
  assertEquals(code, 0);
  assertEquals(read("memory:e", "history.jsonl").length, 1);
  assertEquals(read("memory:e", "runs.jsonl").length, 1);
});

Deno.test("English --apply runs and writes neither file", async () => {
  memoryFiles.clear();
  let opened = 0;
  const code = await main(
    ["--apply", "--no-cache", "--runs-dir", "memory:b"],
    englishDeps({
      openProdDb: (() => {
        opened++;
        return Promise.resolve({ end: () => Promise.resolve() });
      }) as unknown as RunDeps["openProdDb"],
    }),
  );
  assertEquals(code, 0);
  assertEquals(opened, 1);
  noHistory("memory:b");
});

Deno.test("English --from runs and writes neither file", async () => {
  memoryFiles.clear();
  let applied = 0;
  const file = JSON.stringify({
    hardcover_id: 1,
    title: "t",
    proposal: {
      simania_id: 3191,
      book_id: 1,
      hebrew_title: "רזה",
      via: "forward",
      status: "wikidata",
    },
  });
  const code = await main(
    ["--from", "x.jsonl", "--apply", "--runs-dir", "memory:c"],
    englishDeps({
      readTextFile: () => Promise.resolve(file),
      applyRepair: (_sql, plan) => {
        applied++;
        return Promise.resolve({
          simania_id: plan.simania_id,
          status: "linked" as const,
          work_id: "w",
        });
      },
    }),
  );
  assertEquals(code, 0);
  assertEquals(applied, 1);
  noHistory("memory:c");
});

Deno.test("timing class and latestByKey", () => {
  assertEquals(isTimingClass("provider_failure"), true);
  assertEquals(isTimingClass("failed"), true);
  assertEquals(isTimingClass("no_candidate"), false);
  const mk = (run_at: string, result: string, mode = "english") =>
    ({ run_at, result, mode, key: "k" }) as unknown as HistoryLine;
  const latest = latestByKey(
    [
      mk("2026-01-02", "proposal"),
      mk("2026-01-01", "x"),
      mk("2026-01-03", "y", "hebrew"),
    ],
    "english",
  );
  assertEquals(latest.get("k")?.result, "proposal");
});
