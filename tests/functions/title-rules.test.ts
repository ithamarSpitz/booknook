import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  looksEnglish,
  sameOrSubtitle,
  titleBlock,
  titleNumbers,
  titleVerdict,
} from "../../scripts/lib/title-rules.ts";
import { similarity } from "../../supabase/functions/_shared/utils.ts";
import { TITLE_CASES } from "./fixtures/title-rules-cases.ts";

for (const c of TITLE_CASES) {
  Deno.test(`title rules guard: ${c.name}`, () => {
    const got = titleVerdict(c.work, c.candidate);
    assertEquals([got.verdict, got.rule], [c.verdict, c.rule]);
  });

  Deno.test(`title rules part 1: ${c.name}`, () => {
    const ctx = { siblingTitles: c.siblings ?? [] };
    const blocked = titleBlock(c.work, c.candidate, ctx);
    if (c.candidateScript === "he") {
      assertEquals(blocked, c.rule === "numeral" ? "numeral" : null);
      return;
    }
    const match = blocked
      ? false
      : sameOrSubtitle(c.work, c.candidate) !== null ||
        similarity(c.work, c.candidate) >= 0.72;
    assertEquals(match, c.match);
    // Both call sites (0.72 and 0.6) must agree: no fixture lands in [0.6, 0.72).
    if (
      !blocked && !sameOrSubtitle(c.work, c.candidate) &&
      looksEnglish(c.candidate)
    ) {
      const score = titleVerdict(c.work, c.candidate).score;
      assert(
        score < 0.6 || score >= 0.72,
        `score ${score} is between the thresholds`,
      );
    }
  });
}

Deno.test("titleNumbers reads digits, roman numerals and marked words", () => {
  assertEquals(titleNumbers("Queen Mara IV"), [4]);
  assertEquals(titleNumbers("Queen Mara V"), [5]);
  assertEquals(titleNumbers("Volume 3 and Book Two"), [2, 3]);
  assertEquals(titleNumbers("Second Book of Ash"), [2]);
  assertEquals(titleNumbers("Mara II, Part Ten"), [2, 10]);
  assertEquals(titleNumbers("V"), []);
  assertEquals(titleNumbers("I Know My Way"), []);
  assertEquals(titleNumbers("One Lamp Burning"), []);
  assertEquals(titleNumbers("Pocket X"), [10]);
  assertEquals(titleNumbers("Harbor 2 X"), [2]);
});

Deno.test("titleNumbers reads Hebrew ordinals and letter numerals", () => {
  assertEquals(titleNumbers("המלך סורל הרביעי"), [4]);
  assertEquals(titleNumbers("סורל החמישית"), [5]);
  assertEquals(titleNumbers("הספר השני"), [2]);
  assertEquals(titleNumbers("סורל שנים עשר"), [12]);
  assertEquals(titleNumbers("כרוניקות חלק י״ב"), [12]);
  assertEquals(titleNumbers("כרוניקות חלק־י״ב"), [12]);
  assertEquals(titleNumbers('כרוניקות חלק י"א'), [11]);
  assertEquals(titleNumbers("כרוניקות ספר ג׳ והלאה"), [3]);
  assertEquals(titleNumbers("כרוניקות ב'"), [2]);
  assertEquals(titleNumbers("ב׳ כרוניקות"), []);
});

Deno.test("hebrew numerals across scripts", () => {
  assertEquals(titleBlock("King Sorel IV", "המלך סורל הרביעי"), null);
  assertEquals(titleBlock("King Sorel IV", "המלך סורל החמישי"), "numeral");
  assertEquals(titleBlock("King Sorel", "המלך סורל הרביעי"), null);
  assertEquals(titleBlock("Part Two of Ash", "המלך סורל"), null);
});

Deno.test("looksEnglish", () => {
  assertEquals(looksEnglish("The Glass Wing"), true);
  assertEquals(looksEnglish("Wingborn"), false);
  assertEquals(looksEnglish("El ala de cristal"), false);
  assertEquals(looksEnglish("המלך סורל"), false);
  assertEquals(looksEnglish("Glass of Wing"), true);
});

Deno.test("an omnibus never needs a sibling list for a marker, and needs one for X and Y", () => {
  assertEquals(titleBlock("Salt and Ash", "Salt"), null);
  assertEquals(
    titleBlock("Salt and Ash", "Salt", { siblingTitles: ["Salt", "Ash"] }),
    "omnibus",
  );
  assertEquals(
    titleBlock("Salt and Ash", "Salt", { siblingTitles: ["Salt"] }),
    null,
  );
});

Deno.test("an omnibus marker beats a subtitle-only reading", () => {
  assertEquals(
    sameOrSubtitle("Ember Tide: The Complete Trilogy", "Ember Tide"),
    null,
  );
  assertEquals(
    titleBlock("Ember Tide: The Complete Trilogy", "Ember Tide"),
    "omnibus",
  );
});

Deno.test("a single english word that is not exact is unknown (deliberate)", () => {
  assertEquals(titleVerdict("Wingborn Rising", "Wingborn").verdict, "unknown");
  assertEquals(titleVerdict("Wingborn", "Wingborn").verdict, "agree");
});

Deno.test("titleVerdict scores: 1 for exact, 0 for a block or unknown", () => {
  assertEquals(titleVerdict("Glass Wing", "Glass Wing").score, 1);
  assertEquals(titleVerdict("Queen Mara IV", "Queen Mara V").score, 0);
  assertEquals(titleVerdict("The Glass Wing", "El ala de cristal").score, 0);
});
