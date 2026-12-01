import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.14";
import {
  type AuthorStore,
  type FoundAuthor,
  nameKey,
} from "../../supabase/functions/_shared/authors.ts";
import { resolveHebrewNames } from "../../scripts/lib/hebrew-names.ts";

const NOW = new Date("2026-06-01T00:00:00Z");
const now = () => NOW;

function row(
  name: string,
  source: "link" | "wikidata" | "sound",
  lang: "he" | "en" = "he",
) {
  return { lang, name, source } as FoundAuthor["names"][number];
}

function found(names: FoundAuthor["names"]): FoundAuthor {
  return {
    author_id: "a1",
    wikidata_checked_at: null,
    sound_checked_at: null,
    names,
  };
}

function fakeStore(rows: Record<string, FoundAuthor | null>) {
  return {
    find: (_lang: string, key: string) => Promise.resolve(rows[key] ?? null),
    create: () => Promise.resolve("new"),
    addNames: () => Promise.resolve(),
    merge: () => Promise.resolve(),
    markWikidataChecked: () => Promise.resolve(),
    markSoundChecked: () => Promise.resolve(),
  } as unknown as AuthorStore;
}

Deno.test("resolveHebrewNames orders DB, then strictLabel, then batch, deduplicated", async () => {
  const store = fakeStore({
    [nameKey("Rowan Vale")]: found([
      row("רואן ב", "wikidata"),
      row("רואן א", "link"),
    ]),
  });
  const out = await resolveHebrewNames("Rowan Vale", {
    store,
    strictLabel: () => Promise.resolve("רואן ג"),
    wikidataAnswers: () => ["רואן א", "רואן ג", "רואן ד"],
    sound: () => Promise.reject(new Error("sound should not run")),
    now,
  });
  assertEquals(out, ["רואן א", "רואן ב", "רואן ג", "רואן ד"]);
});

Deno.test("resolveHebrewNames returns [strict] when only strictLabel answers and skips sound", async () => {
  const store = fakeStore({});
  let soundCalls = 0;
  const out = await resolveHebrewNames("Mira Dane", {
    store,
    strictLabel: () => Promise.resolve("מירה דיין"),
    wikidataAnswers: () => [],
    sound: () => {
      soundCalls++;
      return Promise.resolve("מירה");
    },
    now,
  });
  assertEquals(out, ["מירה דיין"]);
  assertEquals(soundCalls, 0);
});

Deno.test("resolveHebrewNames reports onFailure('wikidata') and rejects when strictLabel fails", async () => {
  const store = fakeStore({});
  const steps: string[] = [];
  await assertRejects(
    () =>
      resolveHebrewNames("Tess Orlo", {
        store,
        strictLabel: () => Promise.reject(new Error("wd failed")),
        wikidataAnswers: () => undefined,
        sound: () => Promise.resolve(null),
        now,
        onFailure: (step) => steps.push(step),
      }),
    Error,
    "wd failed",
  );
  assertEquals(steps, ["wikidata"]);
});

Deno.test("resolveHebrewNames without strictLabel preserves existing DB + batch + sound behaviour", async () => {
  const store = fakeStore({
    [nameKey("Rowan Vale")]: found([row("רואן א", "link")]),
  });
  const fromDbAndBatch = await resolveHebrewNames("Rowan Vale", {
    store,
    wikidataAnswers: () => ["רואן א", "רואן ב"],
    sound: () => Promise.reject(new Error("no sound")),
    now,
  });
  assertEquals(fromDbAndBatch, ["רואן א", "רואן ב"]);

  const emptyStore = fakeStore({});
  const fromSound = await resolveHebrewNames("Tess Orlo", {
    store: emptyStore,
    wikidataAnswers: () => [],
    sound: () => Promise.resolve("טס אורלו"),
    now,
  });
  assertEquals(fromSound, ["טס אורלו"]);
});
