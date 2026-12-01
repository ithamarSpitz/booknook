import type { Sql } from "npm:postgres@3.4.5";
import { assertEquals } from "jsr:@std/assert@1.0.14";
import { wikidataHebrewAuthorStrict } from "../../supabase/functions/_shared/bridges.ts";
import type { AuthorStore } from "../../supabase/functions/_shared/authors.ts";
import {
  cliOverrides as measureCliOverrides,
  type InUseWork,
  main as measureMain,
  type RunDeps as MeasureRunDeps,
} from "../../scripts/measure-links.ts";
import {
  cliOverrides as rematchCliOverrides,
} from "../../scripts/rematch-cached.ts";

Deno.test("CLI entry overrides supply wikidataHebrewAuthorStrict for both scripts", () => {
  assertEquals(measureCliOverrides().strictLabel, wikidataHebrewAuthorStrict);
  assertEquals(rematchCliOverrides().strictLabel, wikidataHebrewAuthorStrict);
});

Deno.test("measure main without strictLabel override does not call wikidataHebrewAuthorStrict", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = () => {
    fetchCalls++;
    return Promise.reject(new Error("unexpected network call"));
  };
  try {
    const works: InUseWork[] = [{
      id: "01",
      original_title: "Marble Orchard Night",
      original_authors: ["Rowan Vale"],
      has_hebrew: false,
      simania_id: null,
    }];
    const store = {
      find: () => Promise.resolve(null),
      create: () => Promise.resolve("x"),
      addNames: () => Promise.resolve(),
      merge: () => Promise.resolve(),
      markWikidataChecked: () => Promise.resolve(),
      markSoundChecked: () => Promise.resolve(),
    } as unknown as AuthorStore;
    const sql = { end: () => {} } as unknown as Sql;
    const deps: Partial<MeasureRunDeps> = {
      openProdDb: (() => Promise.resolve(sql)) as MeasureRunDeps["openProdDb"],
      loadAllWorks: () => Promise.resolve(works),
      loadInUseWorks: () => Promise.resolve(works),
      loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
      loadEditionWork: () => Promise.resolve(null),
      loadSiblingTitles: () => Promise.resolve([]),
      authorStore: () => store,
      wikidataHebrewAuthors: () => Promise.resolve(new Map()),
      hebrewAuthorBySound: () => Promise.resolve(null),
      providers: {
        searchBooks: () => Promise.resolve([]),
        nliOriginal: () => Promise.resolve(null),
        wikidataOriginal: () => Promise.resolve(null),
        wikidataWork: () => Promise.resolve(null),
      },
      log: () => {},
      error: () => {},
    };
    assertEquals(await measureMain(["--all", "--no-cache"], deps), 0);
    assertEquals(fetchCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("measure main with stub strictLabel calls it and orders its answer after DB names", async () => {
  const works: InUseWork[] = [{
    id: "01",
    original_title: "Marble Orchard Night",
    original_authors: ["Rowan Vale"],
    has_hebrew: false,
    simania_id: null,
  }];
  const fresh = new Date().toISOString();
  const store = {
    find: (_lang: string, key: string) =>
      Promise.resolve(
        key === "rowan vale"
          ? {
            author_id: "a1",
            wikidata_checked_at: fresh,
            sound_checked_at: null,
            names: [{
              author_id: "a1",
              lang: "he",
              name: "רואן מהמסד",
              name_key: "רואן מהמסד",
              source: "link",
            }],
          }
          : null,
      ),
    create: () => Promise.resolve("x"),
    addNames: () => Promise.resolve(),
    merge: () => Promise.resolve(),
    markWikidataChecked: () => Promise.resolve(),
    markSoundChecked: () => Promise.resolve(),
  } as unknown as AuthorStore;
  const sql = { end: () => {} } as unknown as Sql;
  const queried: string[] = [];
  const strictCalls: string[] = [];
  const deps: Partial<MeasureRunDeps> = {
    openProdDb: (() => Promise.resolve(sql)) as MeasureRunDeps["openProdDb"],
    loadAllWorks: () => Promise.resolve(works),
    loadInUseWorks: () => Promise.resolve(works),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEditionWork: () => Promise.resolve(null),
    loadSiblingTitles: () => Promise.resolve([]),
    authorStore: () => store,
    wikidataHebrewAuthors: () => Promise.resolve(new Map()),
    strictLabel: (name) => {
      strictCalls.push(name);
      return Promise.resolve("רואן מתגית");
    },
    hebrewAuthorBySound: () => Promise.resolve(null),
    providers: {
      searchBooks: (query) => {
        queried.push(query);
        return Promise.resolve([]);
      },
      nliOriginal: () => Promise.resolve(null),
      wikidataOriginal: () => Promise.resolve(null),
      wikidataWork: () => Promise.resolve(null),
    },
    log: () => {},
    error: () => {},
  };
  assertEquals(await measureMain(["--all", "--no-cache"], deps), 0);
  assertEquals(strictCalls, ["Rowan Vale"]);
  assertEquals(queried, ["רואן מהמסד", "רואן מתגית"]);
});
