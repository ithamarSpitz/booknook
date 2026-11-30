import type { Sql } from "npm:postgres@3.4.5";
import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import { inUseBySource, inUseWorkIds } from "../../scripts/lib/prod-db.ts";
import { loadWorks, main as rematchMain } from "../../scripts/rematch-cached.ts";
import {
  type InUseWork,
  loadInUseWorks,
  main as measureMain,
  type RunDeps as MeasureDeps,
} from "../../scripts/measure-links.ts";
import { memoryAuthorStore } from "../../scripts/lib/link-proposal.ts";

// Fake sql tag: nested fragments are inlined as text; awaiting yields no rows.
function fakeSql() {
  const queries: string[] = [];
  type Frag = { text: string; then: (f: (v: unknown[]) => unknown) => unknown };
  const tag = (strings: TemplateStringsArray, ...vals: unknown[]): Frag => {
    let text = strings[0];
    vals.forEach((v, i) => {
      text += (typeof v === "object" && v && "text" in v
        ? (v as Frag).text
        : String(v)) + strings[i + 1];
    });
    return {
      text,
      then: (f) => {
        queries.push(text);
        return Promise.resolve(f([]));
      },
    };
  };
  return { sql: tag as unknown as Sql, queries, tag };
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

Deno.test("inUseWorkIds covers shelf, non-dismissed rec and genre", () => {
  const { sql, tag } = fakeSql();
  const text = norm((inUseWorkIds(sql) as unknown as { text: string }).text);
  void tag;
  assertStringIncludes(text, "public.shelf_books");
  assertStringIncludes(text, "e.work_id is not null");
  assertStringIncludes(text, "r.dismissed = false");
  assertStringIncludes(text, "public.genre_recommendations");
  assertStringIncludes(text, "'shelf'");
  assertStringIncludes(text, "'rec'");
  assertStringIncludes(text, "'genre'");
});

Deno.test("both loaders select through the same shared fragment", async () => {
  const { sql, queries } = fakeSql();
  const shared = norm((inUseWorkIds(sql) as unknown as { text: string }).text);
  await loadInUseWorks(sql);
  await loadWorks(sql, {
    hardcoverId: null,
    offset: 0,
    limit: null,
    inUse: true,
  });
  assertEquals(queries.length, 2);
  for (const q of queries) assertStringIncludes(norm(q), shared);
});

Deno.test("in_use_by_source counts distinct works per source", () => {
  const rows = [
    { sources: ["shelf", "rec"] }, // shelved and recommended: both
    { sources: ["shelf"] }, // English-only shelved work
    { sources: ["genre", "genre"] },
  ];
  assertEquals(inUseBySource(rows), { shelf: 2, rec: 1, genre: 1 });
});

Deno.test("measure:links reports in_use_by_source", async () => {
  const works: InUseWork[] = [
    {
      id: "a",
      original_title: "Shelved English",
      original_authors: ["X"],
      has_hebrew: false,
      simania_id: null,
      sources: ["shelf"],
    },
    {
      id: "b",
      original_title: "Both",
      original_authors: ["Y"],
      has_hebrew: true,
      simania_id: 5,
      sources: ["shelf", "rec"],
    },
  ];
  const logs: string[] = [];
  const deps: Partial<MeasureDeps> = {
    openProdDb: (() =>
      Promise.resolve({ end: () => {} })) as unknown as MeasureDeps[
        "openProdDb"
      ],
    loadInUseWorks: () => Promise.resolve(works),
    loadAllWorks: () => Promise.resolve([]),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEditionWork: () => Promise.resolve(null),
    providers: {
      hebrewAuthor: () => Promise.resolve(null),
      searchBooks: () => Promise.resolve([]),
      nliOriginal: () => Promise.resolve(null),
      wikidataOriginal: () => Promise.resolve(null),
      wikidataWork: () => Promise.resolve(null),
    } as unknown as MeasureDeps["providers"],
    log: (m) => logs.push(m),
    error: () => {},
  };
  await measureMain(["--no-cache"], deps);
  const summary = JSON.parse(logs.find((l) => l.includes("in_use_works"))!);
  assertEquals(summary.in_use_by_source, { shelf: 2, rec: 1, genre: 0 });
});

Deno.test("rematch --in-use reports in_use_by_source", async () => {
  const logs: string[] = [];
  const deps = {
    loadOperatorEnv: () => ({}),
    openProdDb: () => Promise.resolve({ end: () => Promise.resolve() }),
    checkHardcoverBudget: () => Promise.resolve(true),
    hardcoverDailyRemaining: () => Promise.resolve(5000),
    loadWorks: () =>
      Promise.resolve([
        {
          id: "w1",
          hardcover_id: 1,
          original_title: "Shelved English",
          original_authors: ["X"],
          sources: ["shelf"],
        },
        {
          id: "w2",
          hardcover_id: 2,
          original_title: "Both",
          original_authors: ["Y"],
          sources: ["shelf", "rec"],
        },
      ]),
    authorStore: () => memoryAuthorStore(),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set<number>()),
    wikidataHebrewAuthors: () => Promise.resolve(new Map()),
    wikidataOriginals: () => Promise.resolve(new Map()),
    nliOriginal: () => Promise.resolve(null),
    wiktionaryGlosses: () => Promise.resolve([]),
    hebrewHint: () => Promise.resolve(null),
    hebrewAuthorBySound: () => Promise.resolve(null),
    searchBooks: () => Promise.resolve([]),
    hardcoverBooks: (ids: number[]) =>
      Promise.resolve(ids.map((id) => ({ id, title: `Book ${id}` }))),
    sleep: () => Promise.resolve(),
    now: () => new Date("2026-11-30T00:00:00Z"),
    log: (m: string) => logs.push(m),
    error: () => {},
  };
  await rematchMain(
    ["--in-use", "--no-cache", "--runs-dir", "memory:inuse"],
    deps as never,
  );
  const summary = JSON.parse(logs.find((l) => l.includes("population"))!);
  assertEquals(summary.population, "in_use");
  assertEquals(summary.in_use_by_source, { shelf: 2, rec: 1, genre: 0 });
});
