import type { Sql } from "npm:postgres@3.4.5";
import { assertEquals } from "jsr:@std/assert@1.0.14";
import {
  classifyUnlinkedWork,
  decideMissedTranslation,
  type InUseWork,
  main,
  type MeasureProviders,
  type RunDeps,
  type UnlinkedEvidenceProviders,
} from "../../scripts/measure-links.ts";
import type { AuthorStore } from "../../supabase/functions/_shared/authors.ts";

const WORK = {
  original_title: "Marble Orchard Night",
  original_authors: ["Rowan Vale"],
};

type Book = { id: number; title: string; author: string };

/** Providers whose catalog is keyed by the Hebrew author query. */
function providers(
  catalog: Record<string, Book[]>,
  bridged: Record<string, string>,
  extra: Partial<MeasureProviders> = {},
) {
  const queries: string[] = [];
  const nliNames: string[] = [];
  const p: MeasureProviders = {
    searchBooks: (query, _limit, offset) => {
      queries.push(query);
      return Promise.resolve(offset === 0 ? catalog[query] ?? [] : []);
    },
    nliOriginal: (title, name) => {
      nliNames.push(name);
      return Promise.resolve(bridged[title] ? { title: bridged[title] } : null);
    },
    wikidataOriginal: () => Promise.resolve(null),
    ...extra,
  };
  return { p, queries, nliNames };
}

const FIRST: Book = { id: 1, title: "ספר ראשון", author: "רואן וייל" };
const SECOND: Book = { id: 2, title: "ספר שני", author: "רואן ויילר" };

Deno.test("hebrewNames beats hebrewAuthor; names scanned in order, books unioned", async () => {
  const { p, queries, nliNames } = providers(
    { "רואן וייל": [FIRST], "רואן ויילר": [SECOND] },
    { "ספר ראשון": "Other Title", "ספר שני": "Marble Orchard Night" },
    {
      hebrewNames: () => Promise.resolve(["רואן וייל", "רואן ויילר"]),
      hebrewAuthor: () => Promise.resolve("לא בשימוש"),
    },
  );
  const decision = await decideMissedTranslation(WORK, new Set(), p, {
    withBook: true,
    withName: true,
  });
  assertEquals(decision, {
    missed: true,
    failed: false,
    class: "missed",
    book: { simania_id: 2, title: "ספר שני" },
    hebrewName: "רואן ויילר",
  });
  assertEquals(queries.slice(0, 1), ["רואן וייל"]);
  assertEquals(queries.includes("רואן ויילר"), true);
  assertEquals(queries.includes("לא בשימוש"), false);
  // The book found under the second name is bridged with that name.
  assertEquals(nliNames, ["רואן וייל", "רואן ויילר"]);
});

Deno.test("a book reached under the second name only is missed; empty list is no_hebrew_author", async () => {
  const { p } = providers(
    { "רואן ויילר": [SECOND] },
    { "ספר שני": "Marble Orchard Night" },
    { hebrewNames: () => Promise.resolve(["רואן וייל", "רואן ויילר"]) },
  );
  assertEquals((await decideMissedTranslation(WORK, new Set(), p)).class, "missed");

  const empty = providers({}, {}, { hebrewNames: () => Promise.resolve([]) });
  assertEquals(
    await decideMissedTranslation(WORK, new Set(), empty.p),
    { missed: false, failed: false, class: "no_hebrew_author" },
  );
  const none = providers({}, {});
  assertEquals(
    (await decideMissedTranslation(WORK, new Set(), none.p)).class,
    "no_hebrew_author",
  );
});

Deno.test("withName is opt-in; the shape is unchanged without it", async () => {
  const { p } = providers(
    { "רואן וייל": [FIRST] },
    { "ספר ראשון": "Marble Orchard Night" },
    { hebrewNames: () => Promise.resolve(["רואן וייל"]) },
  );
  assertEquals(
    await decideMissedTranslation(WORK, new Set(), p, { withBook: true }),
    {
      missed: true,
      failed: false,
      class: "missed",
      book: { simania_id: 1, title: "ספר ראשון" },
    },
  );
  assertEquals(await decideMissedTranslation(WORK, new Set(), p), {
    missed: true,
    failed: false,
    class: "missed",
  });
  const full: UnlinkedEvidenceProviders = {
    ...p,
    wikidataWork: () => Promise.resolve(null),
  };
  assertEquals(await classifyUnlinkedWork(WORK, new Set(), full), {
    class: "missed",
    via: "existing",
  });
  assertEquals(
    await classifyUnlinkedWork(WORK, new Set(), full, { withName: true }),
    { class: "missed", via: "existing", hebrewName: "רואן וייל" },
  );
});

Deno.test("title acceptance follows rematch: 0.6-0.72 no longer matches", async () => {
  const check = async (original: string) => {
    const { p } = providers(
      { "רואן וייל": [FIRST] },
      { "ספר ראשון": original },
      { hebrewNames: () => Promise.resolve(["רואן וייל"]) },
    );
    return (await decideMissedTranslation(WORK, new Set(), p)).class;
  };
  assertEquals(await check("Marble Orchard Dawn"), "catalog_checked");
  assertEquals(await check("Marble Orchard Night"), "missed");

  const numbered = { ...WORK, original_title: "Marble Orchard 2" };
  const { p } = providers(
    { "רואן וייל": [FIRST] },
    { "ספר ראשון": "Marble Orchard 3" },
    { hebrewNames: () => Promise.resolve(["רואן וייל"]) },
  );
  assertEquals(
    (await decideMissedTranslation(numbered, new Set(), p)).missed,
    false,
  );
});

Deno.test("main builds read-only shared-module names: one Wikidata batch, sound last", async () => {
  const works: InUseWork[] = [
    {
      id: "01",
      original_title: "Marble Orchard Night",
      original_authors: ["Rowan Vale"], // known in the DB
      has_hebrew: false,
      simania_id: null,
    },
    {
      id: "02",
      original_title: "Quiet Ember Garden",
      original_authors: ["Mira Dane"], // Wikidata answers
      has_hebrew: false,
      simania_id: null,
    },
    {
      id: "03",
      original_title: "Copper Harbor Winds",
      original_authors: ["Tess Orlo"], // sound only
      has_hebrew: false,
      simania_id: null,
    },
  ];
  const fresh = new Date().toISOString();
  const writes: string[] = [];
  const store: AuthorStore = {
    find: (_lang, key) =>
      Promise.resolve(
        key === "rowan vale"
          ? {
            author_id: "a1",
            wikidata_checked_at: fresh,
            sound_checked_at: null,
            names: [{
              author_id: "a1",
              lang: "he",
              name: "רואן וייל",
              name_key: "רואן וייל",
              source: "link",
            }],
          }
          : null,
      ),
    create: () => {
      writes.push("create");
      return Promise.resolve("x");
    },
    addNames: () => {
      writes.push("addNames");
      return Promise.resolve();
    },
    merge: () => {
      writes.push("merge");
      return Promise.resolve();
    },
    markWikidataChecked: () => {
      writes.push("markWikidataChecked");
      return Promise.resolve();
    },
    markSoundChecked: () => {
      writes.push("markSoundChecked");
      return Promise.resolve();
    },
  };
  const batches: string[][] = [];
  const sounded: string[] = [];
  const logs: string[] = [];
  const sql = { end: () => {} } as unknown as Sql;
  const catalog: Record<string, Book[]> = {
    "מירה דיין": [{ id: 5, title: "ספר חמישי", author: "מירה דיין" }],
  };
  const deps: Partial<RunDeps> = {
    openProdDb: (() => Promise.resolve(sql)) as RunDeps["openProdDb"],
    loadAllWorks: () => Promise.resolve(works),
    loadInUseWorks: () => Promise.resolve(works),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEditionWork: () => Promise.resolve(null),
    loadSiblingTitles: () => Promise.resolve([]),
    authorStore: () => store,
    wikidataHebrewAuthors: (names) => {
      batches.push(names);
      return Promise.resolve(new Map([["Mira Dane", ["מירה דיין"]]]));
    },
    hebrewAuthorBySound: (name) => {
      sounded.push(name);
      return Promise.resolve(null);
    },
    providers: {
      searchBooks: (query, _limit, offset) =>
        Promise.resolve(offset === 0 ? catalog[query] ?? [] : []),
      nliOriginal: (title) =>
        Promise.resolve(
          title === "ספר חמישי" ? { title: "Quiet Ember Garden" } : null,
        ),
      wikidataOriginal: () => Promise.resolve(null),
      wikidataWork: () => Promise.resolve(null),
    },
    log: (message) => logs.push(message),
    error: () => {},
  };
  assertEquals(await main(["--all"], deps), 0);
  assertEquals(writes, []);
  assertEquals(batches, [["Mira Dane", "Tess Orlo"]]);
  assertEquals(sounded, ["Tess Orlo"]);
  const summary = JSON.parse(logs[logs.length - 1]);
  assertEquals(summary.missed, 1);
});
