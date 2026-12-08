import type { Sql } from "npm:postgres@3.4.5";
import { assertEquals } from "jsr:@std/assert@1.0.14";
import {
  cliOverrides,
  decideMissedTranslation,
  main,
  type MeasureProviders,
  NO_HEBREW_EDITIONS_FALSE_NONE,
  runDefaults,
  type RunDeps,
} from "../../scripts/measure-links.ts";

const WORK = {
  original_title: "Lanterns Beyond the Orchard",
  original_authors: ["Zarina Velmor"],
};

type Book = { id: number; title: string; author: string };

function providers(
  over: Partial<MeasureProviders> = {},
): MeasureProviders {
  return {
    searchBooks: () => Promise.resolve([]),
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
    ...over,
  };
}

Deno.test("without nliAuthor the existing no-name and named results stay unchanged", async () => {
  assertEquals(
    await decideMissedTranslation(WORK, new Set(), providers()),
    { missed: false, failed: false, class: "no_hebrew_author" },
  );
  assertEquals(
    await decideMissedTranslation(
      WORK,
      new Set(),
      providers({ hebrewNames: () => Promise.resolve(["זרינה ולמור"]) }),
    ),
    { missed: false, failed: false, class: "no_author_books" },
  );
});

Deno.test("NLI-derived names use the normal scan and report the name on a miss", async () => {
  const queries: string[] = [];
  const decision = await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve([]),
      nliAuthor: () => Promise.resolve({ records: 2, names: ["זרינה ולמור"] }),
      searchBooks: (query, _limit, offset) => {
        queries.push(query);
        return Promise.resolve(
          offset === 0 && query === "זרינה ולמור"
            ? [{ id: 41, title: "פנסים מעבר לפרדס", author: "זרינה ולמור" }]
            : [],
        );
      },
      nliOriginal: () => Promise.resolve({ title: WORK.original_title }),
    }),
    { withName: true },
  );
  assertEquals(decision, {
    missed: true,
    failed: false,
    class: "missed",
    hebrewName: "זרינה ולמור",
  });
  assertEquals(queries, ["זרינה ולמור"]);
});

Deno.test("only a guarded empty-record NLI answer is no_hebrew_editions", async () => {
  const emptyAnswer = providers({
    hebrewNames: () => Promise.resolve([]),
    nliAuthor: () => Promise.resolve({ records: 0, names: [] }),
  });
  assertEquals(
    (await decideMissedTranslation(WORK, new Set(), emptyAnswer)).class,
    "no_hebrew_editions",
  );
  assertEquals(
    (await decideMissedTranslation(
      { ...WORK, original_authors: ["Z. Velmor"] },
      new Set(),
      providers({
        hebrewNames: () => Promise.resolve([]),
        nliAuthor: (name) =>
          Promise.resolve({
            records: name === "Z. Velmor" ? 0 : 1,
            names: [],
          }),
      }),
    )).class,
    "no_hebrew_author",
  );
  assertEquals(
    (await decideMissedTranslation(
      { ...WORK, original_authors: ["Zarina Velmor Jr."] },
      new Set(),
      providers({
        hebrewNames: () => Promise.resolve([]),
        nliAuthor: (name) =>
          Promise.resolve({
            records: name === "Zarina Velmor Jr." ? 0 : 1,
            names: [],
          }),
      }),
    )).class,
    "no_hebrew_author",
  );
  assertEquals(
    (await decideMissedTranslation(
      WORK,
      new Set(),
      providers({
        hebrewNames: () => Promise.resolve([]),
        nliAuthor: () => Promise.resolve({ records: 3, names: [] }),
      }),
    )).class,
    "no_hebrew_author",
  );
  assertEquals(
    await decideMissedTranslation(
      WORK,
      new Set(),
      providers({
        hebrewNames: () => Promise.resolve([]),
        nliAuthor: () => Promise.reject(new Error("NLI unavailable")),
      }),
    ),
    { missed: false, failed: true, class: "failed" },
  );
});

Deno.test("existing Hebrew names prevent the NLI author lookup", async () => {
  let calls = 0;
  await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve(["זרינה ולמור"]),
      nliAuthor: () => {
        calls++;
        return Promise.resolve({ records: 0, names: [] });
      },
    }),
  );
  assertEquals(calls, 0);
});

Deno.test("author filtering is similarity OR the shared skeleton", async () => {
  const checked: string[] = [];
  const skeleton = await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve(["מאירה קואלור"]),
      searchBooks: (_query, _limit, offset) =>
        Promise.resolve(
          offset === 0
            ? [{ id: 51, title: "ספר שלדי", author: "מירה קולור" }]
            : [],
        ),
      nliOriginal: (title) => {
        checked.push(title);
        return Promise.resolve({ title: WORK.original_title });
      },
    }),
  );
  assertEquals(skeleton.class, "missed");

  const similarity = await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve(["זרינה אביה ולמור"]),
      searchBooks: (_query, _limit, offset) =>
        Promise.resolve(
          offset === 0
            ? [{ id: 52, title: "ספר דומה", author: "סרינה אביה ולמור" }]
            : [],
        ),
      nliOriginal: (title) => {
        checked.push(title);
        return Promise.resolve({ title: WORK.original_title });
      },
    }),
  );
  assertEquals(similarity.class, "missed");
  assertEquals(checked, ["ספר שלדי", "ספר דומה"]);
});

Deno.test("surname fallback is NLI-only, skeleton-only, and skipped after a full-name hit", async () => {
  const fallbackQueries: string[] = [];
  const fallback = await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve([]),
      nliAuthor: () => Promise.resolve({ records: 1, names: ["מאירה קואלור"] }),
      searchBooks: (query, _limit, offset) => {
        fallbackQueries.push(query);
        if (offset || query !== "קואלור") return Promise.resolve([]);
        return Promise.resolve([
          { id: 61, title: "ספר זר", author: "מאירה פלדון" },
          { id: 62, title: "ספר מתאים", author: "מירה קולור" },
        ]);
      },
      nliOriginal: (title) =>
        Promise.resolve(
          title === "ספר מתאים" ? { title: WORK.original_title } : null,
        ),
    }),
  );
  assertEquals(fallback.class, "missed");
  assertEquals(fallbackQueries, ["מאירה קואלור", "קואלור"]);

  const existingQueries: string[] = [];
  await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve(["מאירה קואלור"]),
      searchBooks: (query) => {
        existingQueries.push(query);
        return Promise.resolve([]);
      },
    }),
  );
  assertEquals(existingQueries, ["מאירה קואלור"]);

  const hitQueries: string[] = [];
  await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve([]),
      nliAuthor: () => Promise.resolve({ records: 1, names: ["מאירה קואלור"] }),
      searchBooks: (query, _limit, offset) => {
        hitQueries.push(query);
        return Promise.resolve(
          offset === 0 && query === "מאירה קואלור"
            ? [{ id: 63, title: "ספר מלא", author: "מירה קולור" }]
            : [],
        );
      },
      nliOriginal: () => Promise.resolve({ title: "Another Lantern" }),
    }),
  );
  assertEquals(hitQueries, ["מאירה קואלור"]);
});

Deno.test("a truncating NLI surname fallback cannot be catalog_checked", async () => {
  const fullPage: Book[] = Array.from({ length: 50 }, (_, index) => ({
    id: index + 100,
    title: `ספר ${index}`,
    author: "מירה קולור",
  }));
  const decision = await decideMissedTranslation(
    WORK,
    new Set(),
    providers({
      hebrewNames: () => Promise.resolve([]),
      nliAuthor: () => Promise.resolve({ records: 1, names: ["מאירה קואלור"] }),
      searchBooks: (query) =>
        Promise.resolve(query === "קואלור" ? fullPage : []),
      nliOriginal: () => Promise.resolve({ title: "Different Orchard" }),
    }),
  );
  assertEquals(decision.class, "catalog_truncated");
});

Deno.test("summary reports the negative and adds only its error term to strict high", async () => {
  const logs: string[] = [];
  const work = {
    id: "invented-work",
    ...WORK,
    has_hebrew: false,
    simania_id: null,
  };
  const deps: Partial<RunDeps> = {
    openProdDb:
      (() => Promise.resolve({ end: () => {} } as unknown as Sql)) as RunDeps[
        "openProdDb"
      ],
    loadAllWorks: () => Promise.resolve([work]),
    loadInUseWorks: () => Promise.resolve([work]),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEditionWork: () => Promise.resolve(null),
    providers: {
      ...providers({
        hebrewNames: () => Promise.resolve([]),
        nliAuthor: () => Promise.resolve({ records: 0, names: [] }),
      }),
      wikidataWork: () => Promise.resolve(null),
    },
    log: (line) => logs.push(line),
    error: () => {},
  };
  assertEquals(await main(["--all", "--no-cache"], deps), 0);
  const summary = JSON.parse(logs.at(-1)!);
  assertEquals(summary.no_hebrew_editions, 1);
  assertEquals(summary.no_evidence, 0);
  assertEquals(summary.missed_rate_low, 0);
  assertEquals(summary.missed_rate_high, 0);
  assertEquals(
    summary.missed_rate_strict_high,
    Number(NO_HEBREW_EDITIONS_FALSE_NONE.toFixed(4)),
  );
});

Deno.test("CLI supplies memoized NLI wiring while runDefaults stays offline", () => {
  assertEquals(typeof cliOverrides().nliAuthor, "function");
  assertEquals("nliAuthor" in runDefaults, false);
});
