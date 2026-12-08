import { assertEquals } from "jsr:@std/assert@1";
import {
  decideMissedTranslation,
  type EvidenceClass,
  type MeasureProviders,
} from "../../supabase/functions/_shared/match/decide.ts";
import { stripNameInitials } from "../../supabase/functions/_shared/match/nli-names.ts";

Deno.test("stripNameInitials removes only initial and suffix tokens", () => {
  for (
    const [input, expected] of [
      ["A.B. Invented", "Invented"],
      ["Firstname Q. Invented", "Firstname Invented"],
      ["Firstname Invented Jr.", "Firstname Invented"],
      ["J Invented", "Invented"],
      ["A. B.", ""],
      ["Given-Name Invented", "Given-Name Invented"],
      ["  ;Firstname,\t,Q.;  Invented; ,sR., II iii. ", "Firstname Invented"],
      ["É. Invented", "Invented"],
      ["Invented Junior", "Invented Junior"],
      ["", ""],
    ]
  ) {
    assertEquals(stripNameInitials(input), expected, input);
  }
});

async function check(options: {
  author?: string;
  records?: number;
  strippedRecords?: number;
  throws?: boolean;
  resolvedNames?: string[];
  nliNames?: string[];
  expected: EvidenceClass;
  calls: string[];
}) {
  const author = options.author ?? "A.B. Invented";
  const calls: string[] = [];
  const providers: MeasureProviders = {
    hebrewNames: () => Promise.resolve(options.resolvedNames ?? []),
    nliAuthor: (name) => {
      calls.push(name);
      if (name === author) {
        return Promise.resolve({
          records: options.records ?? 0,
          names: options.nliNames ?? [],
        });
      }
      if (options.throws) return Promise.reject(new Error("invented outage"));
      return Promise.resolve({
        records: options.strippedRecords ?? 0,
        names: [],
      });
    },
    searchBooks: () => Promise.resolve([]),
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
  };
  assertEquals(
    await decideMissedTranslation(
      { original_title: "Invented Test Volume", original_authors: [author] },
      new Set(),
      providers,
    ),
    { missed: false, failed: false, class: options.expected },
  );
  assertEquals(calls, options.calls);
}

Deno.test("stripped zero records settle the no-name branch with one extra lookup", async () => {
  await check({
    expected: "no_hebrew_editions",
    calls: ["A.B. Invented", "Invented"],
  });
});

Deno.test("stripped positive records keep no_hebrew_author", async () => {
  await check({
    strippedRecords: 2,
    expected: "no_hebrew_author",
    calls: ["A.B. Invented", "Invented"],
  });
});

Deno.test("stripped lookup failure keeps no_hebrew_author without failing", async () => {
  await check({
    throws: true,
    expected: "no_hebrew_author",
    calls: ["A.B. Invented", "Invented"],
  });
});

Deno.test("guarded zero records settle without a stripped lookup", async () => {
  await check({
    author: "Firstname Invented",
    expected: "no_hebrew_editions",
    calls: ["Firstname Invented"],
  });
});

Deno.test("English records prevent a stripped lookup", async () => {
  await check({
    records: 1,
    expected: "no_hebrew_author",
    calls: ["A.B. Invented"],
  });
});

Deno.test("initials alone do not cause an empty stripped lookup", async () => {
  await check({
    author: "A. B.",
    expected: "no_hebrew_author",
    calls: ["A. B."],
  });
});

Deno.test("resolved Hebrew names bypass the stripped lookup", async () => {
  await check({
    resolvedNames: ["שם מומצא"],
    expected: "no_author_books",
    calls: [],
  });
});

Deno.test("NLI-derived names bypass the stripped lookup", async () => {
  await check({
    records: 1,
    nliNames: ["שם מומצא"],
    expected: "no_author_books",
    calls: ["A.B. Invented"],
  });
});

Deno.test("unchanged cleaned query does not cause a redundant lookup", async () => {
  await check({
    author: "(A.)  Invented,",
    expected: "no_hebrew_author",
    calls: ["(A.)  Invented,"],
  });
});
