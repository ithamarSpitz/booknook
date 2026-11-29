import { assertEquals } from "jsr:@std/assert@1";
import { memoryFiles } from "../../scripts/lib/run-out.ts";
import { main, type RunDeps } from "../../scripts/rematch-cached.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";
import type { RematchWork } from "../../scripts/lib/rematch.ts";
import type { HardcoverBook } from "../../supabase/functions/_shared/hardcover.ts";

const works: RematchWork[] = Array.from({ length: 6 }, (_, i) => ({
  id: `w${i}`,
  hardcover_id: 1000 + i,
  original_title: `Title ${i}`,
  original_authors: ["Stephen King"],
}));
const book = (id: number): HardcoverBook => ({
  id,
  title: `Title ${id - 1000}`,
  cached_contributors: [{ author: { name: "Stephen King" } }],
});

function harness(
  over: Partial<RunDeps> = {},
  failFirstOf: number | null = null,
  alwaysFail: number | null = null,
) {
  const lines: string[] = [];
  const seen = new Map<number, number>();
  const ran: number[] = [];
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
    wikidataHebrewAuthors: () => Promise.resolve(new Map()),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve(null),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: (b) => Promise.resolve({ title: `כותר ${b.id}` }),
    matchHebrewBook: (title) =>
      Promise.resolve({ id: 3000 + Number(title.replace(/\D/g, "")), title }),
    searchBooks: () => Promise.resolve([]),
    hebrewAuthorBySound: () => Promise.resolve(null),
    fetchEditionDetails: (id) =>
      Promise.resolve({ simania_id: id, title: "רזה", author: "סטיבן קינג" }),
    resolveMatch: (_db, edition) => {
      const n = edition.simania_id - 3000 - 1000;
      ran.push(n);
      seen.set(n, (seen.get(n) ?? 0) + 1);
      if (
        n === alwaysFail || (n === failFirstOf && seen.get(n) === 1)
      ) {
        return Promise.resolve({
          found: null,
          failed: true,
          failures: [{ provider: "wikidata", error: "boom" }],
        } as unknown as Awaited<ReturnType<RunDeps["resolveMatch"]>>);
      }
      return Promise.resolve({
        found: { book: book(edition.simania_id - 3000), status: "wikidata" },
        failed: false,
      } as unknown as Awaited<ReturnType<RunDeps["resolveMatch"]>>);
    },
    sleep: () => Promise.resolve(),
    log: (line) => lines.push(line),
    error: () => {},
    ...over,
  };
  return { deps, lines, ran };
}

const strip = (text: string) => {
  const o = JSON.parse(text);
  delete o.index;
  delete o.run_id;
  delete o.mode;
  return JSON.stringify(o);
};
const fileLines = (path: string) =>
  (memoryFiles.get(path) ?? "").split("\n").filter(Boolean).map((l) =>
    JSON.parse(l)
  );

Deno.test("--out then --resume completes the run like one uninterrupted run", async () => {
  const whole = harness();
  assertEquals(await main([], whole.deps), 0);
  const wholeLines = whole.lines.slice(0, -1);
  assertEquals(wholeLines.length, 6);

  const path = `memory:${crypto.randomUUID()}`;
  let logs = 0;
  const crash = harness({
    log: () => {
      if (++logs === 3) throw new Error("killed");
    },
  });
  let threw = false;
  try {
    await main(["--out", path], crash.deps);
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
  assertEquals(fileLines(path).length, 3);

  const second = harness();
  assertEquals(await main(["--resume", path], second.deps), 0);
  assertEquals([...second.ran].sort(), [3, 4, 5]);
  const summary = JSON.parse(second.lines.at(-1)!);
  assertEquals(summary.works, 3);
  assertEquals(summary.resumed, 3);
  const all = fileLines(path);
  assertEquals(all.map((l) => l.index).sort(), [0, 1, 2, 3, 4, 5]);
  assertEquals(new Set(all.map((l) => l.run_id)).size, 1);
  const combined = all.sort((a, b) => a.index - b.index).map((l) =>
    strip(JSON.stringify(l))
  );
  assertEquals(combined, wholeLines.map(strip));
});

Deno.test("a provider_failure line is re-run on resume; recheck lines are flagged", async () => {
  const path = `memory:${crypto.randomUUID()}`;
  const first = harness({}, null, 2);
  assertEquals(await main(["--out", path], first.deps), 0);
  const lines = fileLines(path);
  assertEquals(lines.filter((l) => l.recheck === true).length, 1);
  assertEquals(lines.filter((l) => l.index === 2).length, 2);

  const second = harness();
  assertEquals(await main(["--resume", path], second.deps), 0);
  assertEquals(second.ran, [2]);
});

Deno.test("resume rejects a mode mismatch and --apply", async () => {
  const path = `memory:${crypto.randomUUID()}`;
  const first = harness();
  assertEquals(await main(["--out", path], first.deps), 0);
  const hebrew = harness();
  assertEquals(await main(["--hebrew", "--resume", path], hebrew.deps), 2);
  const apply = harness();
  assertEquals(await main(["--apply", "--resume", path], apply.deps), 2);
});

Deno.test("recheck with --concurrency 3 matches --concurrency 1 on stdout", async () => {
  const out: string[] = [];
  for (const c of ["1", "3"]) {
    const h = harness({}, 1);
    assertEquals(await main(["--concurrency", c], h.deps), 0);
    out.push(h.lines.join("\n"));
  }
  assertEquals(out[0], out[1]);
});
