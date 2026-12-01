import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  decideMissedTranslation,
  type MeasureProviders,
} from "../../scripts/measure-links.ts";
import {
  nliEnglishMismatch,
  nliVerdict,
} from "../../scripts/lib/nli-english-mismatch.ts";
import { titleMatches } from "../../scripts/lib/rematch.ts";
import type { TitleRule } from "../../scripts/lib/title-rules.ts";
import { TITLE_CASES } from "./fixtures/title-rules-cases.ts";

const FIXTURE_AUTHOR = "fixture-author";
const HEBREW_AUTHOR = "מחבר בדיקה";
const HEBREW_TITLE = "כותרת בדיקה";

function fakeProviders(
  candidate: string,
  siblingTitles: string[],
): MeasureProviders {
  return {
    hebrewAuthor: () => Promise.resolve(HEBREW_AUTHOR),
    searchBooks: (_query, _limit, offset) =>
      Promise.resolve(
        offset === 0
          ? [{ id: 1, title: HEBREW_TITLE, author: HEBREW_AUTHOR }]
          : [],
      ),
    nliOriginal: () => Promise.resolve({ title: candidate }),
    wikidataOriginal: () => Promise.resolve(null),
    siblingTitles: () => Promise.resolve(siblingTitles),
  };
}

for (const testCase of TITLE_CASES) {
  Deno.test(`title rule call-site parity: ${testCase.name}`, async () => {
    const siblingTitles = testCase.siblings ?? [];

    assertEquals(
      titleMatches(testCase.work, testCase.candidate, { siblingTitles }),
      testCase.match,
    );

    const measured = await decideMissedTranslation(
      {
        original_title: testCase.work,
        original_authors: [FIXTURE_AUTHOR],
      },
      new Set(),
      fakeProviders(testCase.candidate, siblingTitles),
    );
    assertEquals(measured.failed, false);
    assertEquals(measured.missed, testCase.match);

    assertEquals(
      nliEnglishMismatch(testCase.work, testCase.candidate),
      testCase.verdict === "differ",
    );
    const guard = nliVerdict(testCase.work, testCase.candidate);
    assertEquals(guard.verdict, testCase.verdict);

    if (testCase.match) {
      assert(
        guard.verdict === "agree" || guard.verdict === "unknown",
        `${testCase.name}: a match must never have a differ verdict`,
      );
    }
  });
}

Deno.test("title fixture table covers every TitleRule", () => {
  const allRules: Record<TitleRule, true> = {
    exact: true,
    subtitle_only: true,
    adaptation: true,
    numeral: true,
    omnibus: true,
    companion: true,
    shared_prefix: true,
    extension: true,
    shared_suffix: true,
    not_english: true,
    similar: true,
    dissimilar: true,
  };
  const covered = new Set(TITLE_CASES.map((testCase) => testCase.rule));

  for (const rule of Object.keys(allRules) as TitleRule[]) {
    assert(covered.has(rule), `missing TitleRule fixture: ${rule}`);
  }
});
