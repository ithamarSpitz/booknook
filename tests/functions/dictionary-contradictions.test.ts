import { assertEquals } from "jsr:@std/assert@1";
import {
  dictionaryVerdict,
  pickByDictionary,
  wordForms,
} from "../../scripts/lib/dictionary.ts";

function glossesFor(
  words: Record<string, string[]>,
): (word: string) => Promise<string[]> {
  const answers: Record<string, string[]> = {};
  for (const [word, answer] of Object.entries(words)) {
    for (const form of wordForms(word)) answers[form] = [];
    answers[word] = answer;
  }
  return (word) => Promise.resolve(answers[word] ?? []);
}

Deno.test("dictionary contradictions reject green Saturn and accept red Saturn", async () => {
  const glosses = glossesFor({
    שבתאי: ["Saturn"],
    ירוק: ["green"],
    אדום: ["red"],
  });
  assertEquals(await dictionaryVerdict("שבתאי הירוק", "Red Saturn", glosses), {
    english: 0.5,
    hebrew: 0.5,
    contradicted: 1,
  });
  assertEquals(
    await pickByDictionary("Red Saturn", [
      { simania_id: 1, title: "שבתאי הירוק" },
    ], glosses),
    null,
  );
  assertEquals(
    await pickByDictionary("Red Saturn", [
      { simania_id: 2, title: "שבתאי האדום" },
    ], glosses),
    { simania_id: 2, title: "שבתאי האדום" },
  );
});

Deno.test("dictionary unknown words lower Hebrew coverage without contradicting", async () => {
  const glosses = glossesFor({
    הדוכסית: [],
    דוכסית: ["duchess"],
    מתגעגעת: [],
  });
  assertEquals(
    await dictionaryVerdict("הדוכסית מתגעגעת", "The Duchess Letters", glosses),
    { english: 0.5, hebrew: 0.5, contradicted: 0 },
  );
  assertEquals(
    await pickByDictionary("The Duchess Letters", [
      { simania_id: 3, title: "הדוכסית מתגעגעת" },
    ], glosses),
    null,
  );
});

Deno.test("dictionary accepts a complete one-word translation", async () => {
  assertEquals(
    await pickByDictionary("Stone", [
      { simania_id: 4, title: "אבן" },
    ], glossesFor({ אבן: ["stone"] })),
    { simania_id: 4, title: "אבן" },
  );
});

Deno.test("dictionary rejects two qualifying candidates with the same score", async () => {
  assertEquals(
    await pickByDictionary("Stone", [
      { simania_id: 5, title: "אבן" },
      { simania_id: 6, title: "סלע" },
    ], glossesFor({ אבן: ["stone"], סלע: ["stone"] })),
    null,
  );
});

Deno.test("dictionary grammar notes are not contradictions", async () => {
  const glosses = glossesFor({
    ירוק: ["masculine singular form of x"],
    שבתאי: ["Saturn"],
  });
  const verdict = await dictionaryVerdict("שבתאי ירוק", "Red Saturn", glosses);
  assertEquals(verdict.contradicted, 0);
  const noted = glossesFor({ שבתאי: ["Saturn (planet)"], ירוק: ["plural form"] });
  assertEquals(
    (await dictionaryVerdict("שבתאי ירוק", "Plural Saturn", noted)).hebrew,
    0.5,
  );
});
