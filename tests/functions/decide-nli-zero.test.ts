import { assertEquals } from "jsr:@std/assert@1";
import {
  decideMissedTranslation,
  type MeasureProviders,
} from "../../supabase/functions/_shared/match/decide.ts";

const WORK = {
  original_title: "The Clockwork Meadow",
  original_authors: ["Neria Valen"],
};
const HEBREW_NAMES = ["נריה ולן", "נריה ואלן"];

function providers(
  overrides: Partial<MeasureProviders> = {},
): MeasureProviders {
  return {
    hebrewNames: () => Promise.resolve(HEBREW_NAMES),
    searchBooks: () => Promise.resolve([]),
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
    nliAuthor: () => Promise.resolve({ records: 0, names: [] }),
    nliHebrewRecords: () => Promise.resolve(0),
    ...overrides,
  };
}

async function evidence(fake: MeasureProviders) {
  return (await decideMissedTranslation(WORK, new Set(), fake)).class;
}

Deno.test("empty NLI results for every resolved name settle an empty listing", async () => {
  const called: string[] = [];
  assertEquals(
    await evidence(providers({
      nliHebrewRecords: (name) => {
        called.push(name);
        return Promise.resolve(0);
      },
    })),
    "no_hebrew_editions",
  );
  assertEquals(called, HEBREW_NAMES);
});

Deno.test("a Hebrew name with NLI records keeps no_author_books", async () => {
  assertEquals(
    await evidence(providers({
      nliHebrewRecords: (name) =>
        Promise.resolve(name === HEBREW_NAMES[1] ? 2 : 0),
    })),
    "no_author_books",
  );
});

Deno.test("English NLI records keep no_author_books", async () => {
  let englishCalls = 0;
  let hebrewCalls = 0;
  assertEquals(
    await evidence(providers({
      hebrewNames: () => Promise.resolve([]),
      nliAuthor: () => {
        englishCalls++;
        return Promise.resolve({ records: 1, names: HEBREW_NAMES });
      },
      nliHebrewRecords: () => {
        hebrewCalls++;
        return Promise.resolve(0);
      },
    })),
    "no_author_books",
  );
  assertEquals(englishCalls, 1);
  assertEquals(hebrewCalls, 0);
});

Deno.test("an initial-only English name does not use the empty-NLI fallback", async () => {
  let nliCalls = 0;
  assertEquals(
    (await decideMissedTranslation(
      { ...WORK, original_authors: ["A. B. Invented"] },
      new Set(),
      providers({
        nliAuthor: () => {
          nliCalls++;
          return Promise.resolve({ records: 0, names: [] });
        },
      }),
    )).class,
    "no_author_books",
  );
  assertEquals(nliCalls, 0);
});

Deno.test("a Hebrew NLI lookup error keeps no_author_books without failing", async () => {
  assertEquals(
    await decideMissedTranslation(
      WORK,
      new Set(),
      providers({
        nliHebrewRecords: () => Promise.reject(new Error("invented outage")),
      }),
    ),
    { missed: false, failed: false, class: "no_author_books" },
  );
});

Deno.test("without the Hebrew NLI provider behavior stays unchanged", async () => {
  const fake = providers();
  delete fake.nliHebrewRecords;
  assertEquals(await evidence(fake), "no_author_books");
});

Deno.test("a non-empty listing never calls the empty-NLI fallback", async () => {
  let calls = 0;
  assertEquals(
    await evidence(providers({
      searchBooks: (_query, _limit, offset) =>
        Promise.resolve(
          offset === 0
            ? [{ id: 701, title: "אחו מכני", author: HEBREW_NAMES[0] }]
            : [],
        ),
      translatorOf: () => Promise.resolve(null),
      nliHebrewRecords: () => {
        calls++;
        return Promise.resolve(0);
      },
    })),
    "catalog_checked",
  );
  assertEquals(calls, 0);
});

Deno.test("a truncated listing never calls the empty-NLI fallback", async () => {
  let calls = 0;
  const page = Array.from({ length: 50 }, (_, index) => ({
    id: 800 + index,
    title: `Invented ${index}`,
    author: HEBREW_NAMES[0],
  }));
  assertEquals(
    await evidence(providers({
      searchBooks: () => Promise.resolve(page),
      nliHebrewRecords: () => {
        calls++;
        return Promise.resolve(0);
      },
    })),
    "catalog_truncated",
  );
  assertEquals(calls, 0);
});
