import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  decideMissedTranslation,
  decideWrongLink,
  type MeasureProviders,
} from "../../scripts/measure-links.ts";
import { titleMatches } from "../../scripts/lib/rematch.ts";
import { TITLE_CASES } from "./fixtures/title-rules-cases.ts";

const HEBREW_AUTHOR = "רואן וייל";
const OTHER_HEBREW_AUTHOR = "טל נבו";
const HEBREW_TITLE = "כתר הערפל";

function measureProviders(
  candidate: string,
  siblings: string[] = [],
): MeasureProviders & { siblingCalls: () => number } {
  let calls = 0;
  return {
    hebrewAuthor: () => Promise.resolve(HEBREW_AUTHOR),
    searchBooks: (_query, _limit, offset) =>
      Promise.resolve(
        offset === 0
          ? [{ id: 901, title: HEBREW_TITLE, author: HEBREW_AUTHOR }]
          : [],
      ),
    nliOriginal: () => Promise.resolve({ title: candidate }),
    wikidataOriginal: () => Promise.resolve(null),
    siblingTitles: () => {
      calls++;
      return Promise.resolve(siblings);
    },
    siblingCalls: () => calls,
  };
}

for (const c of TITLE_CASES) {
  Deno.test(`title callers agree: ${c.name}`, async () => {
    const ctx = { siblingTitles: c.siblings ?? [] };
    assertEquals(titleMatches(c.work, c.candidate, ctx), c.match);

    const providers = measureProviders(c.candidate, c.siblings);
    const decision = await decideMissedTranslation(
      { original_title: c.work, original_authors: ["Rowan Vale"] },
      new Set(),
      providers,
    );
    assertEquals(decision.missed, c.match);
    assert(providers.siblingCalls() <= 1);
    assertEquals(
      providers.siblingCalls(),
      /\s(?:and|&|\+)\s/i.test(c.work) ? 1 : 0,
    );
  });
}

Deno.test("author catalog only accepts the agreeing Hebrew author", async () => {
  const work = {
    original_title: "The Lantern of Mist",
    original_authors: ["Rowan Vale"],
  };
  const fake = measureProviders(work.original_title);
  fake.searchBooks = (_query, _limit, offset) =>
    Promise.resolve(
      offset === 0
        ? [
          { id: 902, title: HEBREW_TITLE, author: OTHER_HEBREW_AUTHOR },
          { id: 901, title: HEBREW_TITLE, author: HEBREW_AUTHOR },
        ]
        : [],
    );
  assertEquals(
    await decideMissedTranslation(work, new Set(), fake, { withBook: true }),
    {
      missed: true,
      failed: false,
      class: "missed",
      book: { simania_id: 901, title: HEBREW_TITLE },
    },
  );

  fake.searchBooks = (_query, _limit, offset) =>
    Promise.resolve(
      offset === 0
        ? [{ id: 902, title: HEBREW_TITLE, author: OTHER_HEBREW_AUTHOR }]
        : [],
    );
  assertEquals(
    await decideMissedTranslation(work, new Set(), fake, { withBook: true }),
    { missed: false, failed: false, class: "catalog_checked" },
  );
});

Deno.test("a bridged original can match when the Hebrew titles do not overlap", async () => {
  const work = {
    original_title: "The Orchard of Rain",
    original_authors: ["Rowan Vale"],
  };
  const fake = measureProviders(work.original_title);
  assertEquals(
    await decideMissedTranslation(work, new Set(), fake, { withBook: true }),
    {
      missed: true,
      failed: false,
      class: "missed",
      book: { simania_id: 901, title: HEBREW_TITLE },
    },
  );
});

Deno.test("a failing sibling lookup is a provider failure", async () => {
  const fake = measureProviders("Reed");
  fake.siblingTitles = () => Promise.reject(new Error("catalog unavailable"));
  assertEquals(
    await decideMissedTranslation(
      {
        original_title: "Reed and Rain",
        original_authors: ["Rowan Vale"],
      },
      new Set(),
      fake,
    ),
    { missed: false, failed: true, class: "failed" },
  );
});

Deno.test("wrong-link rules preserve unknown and reject numeral mismatches", async () => {
  const details = () =>
    Promise.resolve({ title: HEBREW_TITLE, author: HEBREW_AUTHOR });
  assertEquals(
    await decideWrongLink(
      { original_title: "The Ember of Dawn", simania_id: 901 },
      {
        bookDetails: details,
        nliOriginal: () => Promise.resolve({ title: "Ember Tide" }),
      },
    ),
    { result: "unknown", nliTitle: "Ember Tide" },
  );
  assertEquals(
    await decideWrongLink(
      { original_title: "Queen Mara IV", simania_id: 901 },
      {
        bookDetails: details,
        nliOriginal: () => Promise.resolve({ title: "Queen Mara V" }),
      },
    ),
    { result: "differ", nliTitle: "Queen Mara V" },
  );
});
