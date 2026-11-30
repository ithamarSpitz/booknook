import { assertEquals } from "jsr:@std/assert@1";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";
import { matcherVersion } from "../../scripts/lib/matcher-version.ts";
import { appendHistory, appendRun } from "../../scripts/lib/run-history.ts";
import { memoryFiles } from "../../scripts/lib/run-out.ts";

const NOW = new Date("2026-11-30T00:00:00Z");
const mkWork = (id: number): RematchWork => ({
  id: `w${id}`,
  hardcover_id: id,
  original_title: `Book ${id}`,
  original_authors: ["Suzanne Collins"],
});
const ago = (days: number) =>
  new Date(NOW.getTime() - days * 86_400_000).toISOString();

let n = 0;
function harness(works: RematchWork[], over: Partial<RunDeps> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const seen: string[] = [];
  let loadOptions: unknown = null;
  const deps: Partial<RunDeps> = {
    loadOperatorEnv: (() => ({})) as unknown as RunDeps["loadOperatorEnv"],
    openProdDb: (() =>
      Promise.resolve({ end: () => Promise.resolve() })) as unknown as RunDeps[
        "openProdDb"
      ],
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: (_sql, options) => {
      loadOptions = options;
      return Promise.resolve(
        options.inUse ? works.filter((w) => w.hardcover_id <= 2) : works,
      );
    },
    authorStore: () => memoryAuthorStore(),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    wikidataHebrewAuthors: () => Promise.resolve(new Map()),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve(null),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: () => Promise.resolve(null),
    hebrewAuthorBySound: () => Promise.resolve(null),
    searchBooks: () => {
      return Promise.resolve([]);
    },
    hardcoverBooks: (ids) =>
      Promise.resolve(ids.map((id) => {
        seen.push(`w${id}`);
        return { id, title: `Book ${id}` };
      })),
    sleep: () => Promise.resolve(),
    now: () => NOW,
    log: (m) => lines.push(m),
    error: (m) => errors.push(m),
    ...over,
  };
  return { deps, lines, errors, seen, loadOptions: () => loadOptions };
}

const hist = (
  dir: string,
  run: string,
  key: string,
  days: number,
  extra: Record<string, unknown> = {},
) =>
  appendHistory(dir, {
    run_id: run,
    run_at: ago(days),
    mode: "english",
    matcher_version: matcherVersion(),
    key,
    result: "no_candidate",
    timing: false,
    rechecked: false,
    ...extra,
  });
const runLine = (dir: string, run: string, extra = {}) =>
  appendRun(dir, { run_id: run, mode: "english", ...extra });

function fixture() {
  const dir = `memory:inc${n++}`;
  // w1 new (no line); w2 timing; w3 old matcher; w4 40 days; w5 fresh.
  hist(dir, "r1", "w2", 1, { result: "provider_failure", timing: true });
  hist(dir, "r1", "w3", 1, { matcher_version: "old" });
  hist(dir, "r1", "w4", 40);
  hist(dir, "r1", "w5", 1);
  runLine(dir, "r1");
  return dir;
}
const works = [1, 2, 3, 4, 5].map(mkWork);
// Which works ran: the output lines carry hardcover_id.
const ran = (lines: string[]) =>
  lines.map((l) => JSON.parse(l)).filter((l) => l.hardcover_id).map((l) =>
    l.hardcover_id
  );

Deno.test("--incremental selects new, timing, matcher and age", async () => {
  const dir = fixture();
  const h = harness(works);
  assertEquals(
    await main(["--incremental", "--runs-dir", dir, "--no-cache"], h.deps),
    0,
  );
  const inc = JSON.parse(h.errors.find((e) => e.includes("incremental"))!)
    .incremental;
  assertEquals(inc.selected, 4);
  assertEquals(inc.total, 5);
  assertEquals(inc.why, { new: 1, timing: 1, matcher: 1, age: 1 });
  assertEquals(inc.population, "all");
  assertEquals(JSON.parse(h.lines.at(-1)!).works, 4);
});

Deno.test("--max-age-days 60 skips the 40-day work; no flag runs all", async () => {
  const dir = fixture();
  const a = harness(works);
  await main(
    ["--incremental", "--max-age-days", "60", "--runs-dir", dir, "--no-cache"],
    a.deps,
  );
  assertEquals(JSON.parse(a.lines.at(-1)!).works, 3);
  const b = harness(works);
  await main(["--runs-dir", dir, "--no-cache"], b.deps);
  assertEquals(JSON.parse(b.lines.at(-1)!).works, 5);
  assertEquals("population" in JSON.parse(b.lines.at(-1)!), false);
});

Deno.test("usage errors", async () => {
  for (
    const args of [
      ["--max-age-days", "5"],
      ["--incremental", "--max-age-days", "400"],
      ["--incremental", "--apply"],
      ["--incremental", "--from", "x.jsonl"],
      ["--in-use", "--hebrew"],
    ]
  ) {
    const h = harness(works);
    assertEquals(await main(args, h.deps), 2, args.join(" "));
  }
});

Deno.test("budget stop writes a runs line; unreached works are selected", async () => {
  const dir = `memory:inc${n++}`;
  const a = harness(works, {
    budgetCheckEvery: 2,
    hardcoverDailyRemaining: () => Promise.resolve(10),
  });
  assertEquals(await main(["--runs-dir", dir, "--no-cache"], a.deps), 4);
  const runs = memoryFiles.get(`${dir}/runs.jsonl`)!.trim().split("\n").map(
    (l) => JSON.parse(l),
  );
  assertEquals(runs.length, 1);
  assertEquals(runs[0].stopped, "hardcover_budget");
  assertEquals(runs[0].last_index, 1);
  const b = harness(works);
  await main(["--incremental", "--runs-dir", dir, "--no-cache"], b.deps);
  const inc = JSON.parse(b.errors.find((e) => e.includes("incremental"))!)
    .incremental;
  assertEquals(inc.selected, 3);
  assertEquals(inc.why.new, 3);
});

Deno.test("history without a runs line is ignored until a resume finishes it", async () => {
  const dir = `memory:inc${n++}`;
  for (const w of ["w1", "w2", "w3", "w4", "w5"]) hist(dir, "crashed", w, 1);
  const a = harness(works);
  await main(["--incremental", "--runs-dir", dir, "--no-cache"], a.deps);
  assertEquals(
    JSON.parse(a.errors.find((e) => e.includes("incremental"))!).incremental
      .why.new,
    5,
  );
  // The resume writes the runs line with the same run_id at its end.
  runLine(dir, "crashed");
  const b = harness(works);
  await main(["--incremental", "--runs-dir", dir, "--no-cache"], b.deps);
  assertEquals(
    JSON.parse(b.errors.find((e) => e.includes("incremental"))!).incremental
      .selected,
    0,
  );
});

Deno.test("--in-use passes the option and labels the population", async () => {
  const dir = fixture();
  const h = harness(works);
  await main(
    ["--in-use", "--incremental", "--runs-dir", dir, "--no-cache"],
    h.deps,
  );
  assertEquals((h.loadOptions() as { inUse: boolean }).inUse, true);
  const inc = JSON.parse(h.errors.find((e) => e.includes("incremental"))!)
    .incremental;
  assertEquals(inc.population, "in_use");
  assertEquals(inc.total, 2);
  const summary = JSON.parse(h.lines.at(-1)!);
  assertEquals(summary.population, "in_use");
  assertEquals(summary.works, 2); // w1 new, w2 timing
});
