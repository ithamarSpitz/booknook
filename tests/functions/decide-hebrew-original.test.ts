import { assertEquals } from "jsr:@std/assert@1";
import {
  decideMissedTranslation,
  type MeasureProviders,
} from "../../supabase/functions/_shared/match/decide.ts";

const WORK = {
  original_title: "The Quiet Lantern",
  original_authors: ["Liora Vale"],
};

const BOOKS = [
  { id: 101, title: "פנס שקט", author: "ליאורה וייל" },
  { id: 102, title: "נהר כחול", author: "ליאורה וייל" },
];

function providers(
  overrides: Partial<MeasureProviders> = {},
): MeasureProviders {
  return {
    hebrewAuthor: () => Promise.resolve("ליאורה וייל"),
    searchBooks: (_query, _limit, offset) =>
      Promise.resolve(offset === 0 ? BOOKS : []),
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
    translatorOf: () => Promise.resolve(null),
    ...overrides,
  };
}

async function evidence(fake: MeasureProviders) {
  return (await decideMissedTranslation(WORK, new Set(), fake)).class;
}

Deno.test("all plain unbridged books without translators are excluded", async () => {
  assertEquals(await evidence(providers()), "catalog_checked");
});

Deno.test("one translator keeps an unbridged book unexplained", async () => {
  assertEquals(
    await evidence(providers({
      translatorOf: (id) => Promise.resolve(id === 102 ? "תרגם בדוי" : null),
    })),
    "unbridged_books",
  );
});

Deno.test("a set marker keeps an unbridged book unexplained", async () => {
  assertEquals(
    await evidence(providers({
      searchBooks: (_query, _limit, offset) =>
        Promise.resolve(
          offset === 0
            ? [BOOKS[0], { ...BOOKS[1], title: "מארז נהר כחול" }]
            : [],
        ),
    })),
    "unbridged_books",
  );
});

Deno.test("a translator lookup error keeps the book unexplained", async () => {
  assertEquals(
    await evidence(providers({
      translatorOf: (id) =>
        id === 102
          ? Promise.reject(new Error("details unavailable"))
          : Promise.resolve(null),
    })),
    "unbridged_books",
  );
});

Deno.test("without translatorOf the existing strict behavior remains", async () => {
  const fake = providers();
  delete fake.translatorOf;
  assertEquals(await evidence(fake), "unbridged_books");
});

Deno.test("catalog truncation still wins when every book is excluded", async () => {
  const books = Array.from({ length: 50 }, (_, index) => ({
    id: index + 201,
    title: `ספר בדוי ${index}`,
    author: "ליאורה וייל",
  }));
  assertEquals(
    await evidence(providers({ searchBooks: () => Promise.resolve(books) })),
    "catalog_truncated",
  );
});
