import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.14";
import {
  type AuthorStore,
  type FoundAuthor,
  nameKey,
} from "../../supabase/functions/_shared/authors.ts";
import {
  pickUnknownAuthors,
  resolveHebrewNames,
} from "../../scripts/lib/hebrew-names.ts";

const NOW = new Date("2026-06-01T00:00:00Z");
const now = () => NOW;
const DAY = 86_400_000;

function row(
  name: string,
  source: "link" | "wikidata" | "sound",
  lang: "he" | "en" = "he",
) {
  return { lang, name, source } as FoundAuthor["names"][number];
}

function found(
  names: FoundAuthor["names"],
  wikidata: Date | null = null,
): FoundAuthor {
  return {
    author_id: "a1",
    wikidata_checked_at: wikidata ? wikidata.toISOString() : null,
    sound_checked_at: null,
    names,
  };
}

function fakeStore(rows: Record<string, FoundAuthor | null>) {
  const calls: string[] = [];
  const store = {
    find: (_lang: string, key: string) => {
      calls.push(key);
      return Promise.resolve(rows[key] ?? null);
    },
    create: () => Promise.resolve("new"),
    addNames: () => Promise.resolve(),
    merge: () => Promise.resolve(),
    markWikidataChecked: () => Promise.resolve(),
    markSoundChecked: () => Promise.resolve(),
  } as unknown as AuthorStore;
  return { store, calls };
}

const keyOf = nameKey;

Deno.test("DB names come first, non-wikidata before wikidata", async () => {
  const { store } = fakeStore({
    [keyOf("Zed Quill")]: found([
      row("ב", "wikidata"),
      row("א", "link"),
      row("Zed Quill", "wikidata", "en"),
    ]),
  });
  const out = await resolveHebrewNames("Zed Quill", {
    store,
    wikidataAnswers: () => undefined,
    sound: () => Promise.reject(new Error("no sound")),
    now,
  });
  assertEquals(out, ["א", "ב"]);
});

Deno.test("Wikidata answers merge without duplicates", async () => {
  const { store } = fakeStore({
    [keyOf("Zed Quill")]: found([row("א", "link")]),
  });
  const out = await resolveHebrewNames("Zed Quill", {
    store,
    wikidataAnswers: () => ["א", "ג"],
    sound: () => Promise.reject(new Error("no sound")),
    now,
  });
  assertEquals(out, ["א", "ג"]);
});

Deno.test("sound runs only when DB and Wikidata are empty", async () => {
  const { store } = fakeStore({});
  let asked = 0;
  const out = await resolveHebrewNames("Zed Quill", {
    store,
    wikidataAnswers: () => [],
    sound: (name) => {
      asked++;
      assertEquals(name, "Zed Quill");
      return Promise.resolve("זד");
    },
    now,
  });
  assertEquals(out, ["זד"]);
  assertEquals(asked, 1);

  const withWikidata = await resolveHebrewNames("Zed Quill", {
    store,
    wikidataAnswers: () => ["ה"],
    sound: () => {
      asked++;
      return Promise.resolve(null);
    },
    now,
  });
  assertEquals(withWikidata, ["ה"]);
  assertEquals(asked, 1);
});

Deno.test("a sound failure propagates and is reported", async () => {
  const { store } = fakeStore({});
  const steps: string[] = [];
  await assertRejects(
    () =>
      resolveHebrewNames("Zed Quill", {
        store,
        wikidataAnswers: () => undefined,
        sound: () => Promise.reject(new Error("boom")),
        now,
        onFailure: (step) => steps.push(step),
      }),
    Error,
    "boom",
  );
  assertEquals(steps, ["sound"]);
});

Deno.test("an empty name gives [] with no store call", async () => {
  const { store, calls } = fakeStore({});
  const out = await resolveHebrewNames("", {
    store,
    wikidataAnswers: () => ["x"],
    sound: () => Promise.reject(new Error("no sound")),
    now,
  });
  assertEquals(out, []);
  assertEquals(calls, []);
});

Deno.test("pickUnknownAuthors selects missing, stale and unchecked-without-Hebrew", async () => {
  const { store } = fakeStore({
    [keyOf("Fresh Author")]: found(
      [row("א", "wikidata")],
      new Date(NOW.getTime() - 5 * DAY),
    ),
    [keyOf("Stale Author")]: found(
      [row("א", "wikidata")],
      new Date(NOW.getTime() - 31 * DAY),
    ),
    [keyOf("Unchecked Bare")]: found([row("Unchecked Bare", "link", "en")]),
    [keyOf("Unchecked Hebrew")]: found([row("ב", "link")]),
  });
  const { unknown, known } = await pickUnknownAuthors(
    [
      "Missing Person",
      "Fresh Author",
      "Stale Author",
      "Unchecked Bare",
      "Unchecked Hebrew",
      "Fresh Author",
    ],
    store,
    now,
  );
  assertEquals(unknown, ["Missing Person", "Stale Author", "Unchecked Bare"]);
  assertEquals(known.size, 5);
});
