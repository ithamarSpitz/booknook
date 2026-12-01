import { assert, assertEquals } from "jsr:@std/assert@1.0.14";
import type { Sql } from "npm:postgres@3.4.5";
import type { AuthorStore } from "../../supabase/functions/_shared/authors.ts";
import { auditLink, normalizeHeading } from "../../scripts/lib/link-audit.ts";
import {
  type LinkedEdition,
  main,
  type RunDeps,
} from "../../scripts/link-audit.ts";

Deno.test("normalizeHeading inverts Last, First and drops dates", () => {
  assertEquals(normalizeHeading("Vell, Koran, 2886-"), "Koran Vell");
  assertEquals(
    normalizeHeading("Sten, Bora Nela, 1899-1985"),
    "Bora Nela Sten",
  );
});

Deno.test("normalizeHeading strips niqqud and parenthetical alternates", () => {
  const pointed = "ב\u05B4\u05BCר\u05B9\u05D0 (altspell)";
  assertEquals(normalizeHeading(pointed), "ברא");
});

Deno.test("normalizeHeading without comma only collapses whitespace", () => {
  assertEquals(normalizeHeading("  Koran   Vell  "), "Koran Vell");
});

function baseInput(overrides: Record<string, unknown> = {}) {
  return {
    work: {
      original_title: "The Lantern Path",
      original_authors: ["Koran Vell"],
    },
    edition: { title: "נתיב הפנס", author: "קורן ול" },
    nli: { title: "The Lantern Path", author: "Vell, Koran, 2886-" },
    wd: null,
    storeNames: {} as Record<string, string[]>,
    ...overrides,
  };
}

Deno.test("inverted NLI heading for Latin author avoids mismatch", () => {
  const result = auditLink(baseInput({
    nli: { title: "The Lantern Path", author: "ול, קורן, 2886-" },
    edition: { title: "נתיב הפנס", author: "אדם אחר" },
  }));
  assert(!result.reasons.includes("author_mismatch"));
  assertEquals(result.heading, "קורן ול");
  assertEquals(result.heading_source, "nli");
});

Deno.test("mis-picked NLI record sets info flag, not author mismatch", () => {
  const result = auditLink(baseInput({
    nli: { title: "Other Work", author: "שם זר לגמרי" },
    edition: { title: "נתיב הפנס", author: "קורן ול" },
  }));
  assert(!result.reasons.includes("author_mismatch"));
  assert(result.reasons.includes("nli_record_author_differs"));
  assert(!result.reasons.includes("no_original"));
});

Deno.test("both headings unrelated is author_mismatch", () => {
  const result = auditLink(baseInput({
    nli: { title: "The Lantern Path", author: "שם זר לגמרי" },
    edition: { title: "נתיב הפנס", author: "אדם אחר" },
    work: {
      original_title: "The Lantern Path",
      original_authors: ["Koran Vell"],
    },
  }));
  assert(result.reasons.includes("author_mismatch"));
});

Deno.test("Hebrew original author agrees by skeleton", () => {
  const agree = auditLink(baseInput({
    work: {
      original_title: "The Lantern Path",
      original_authors: ["קורן וייל"],
    },
    edition: { title: "נתיב הפנס", author: "קורן ויל" },
    nli: { title: "The Lantern Path", author: "קורן ויל" },
  }));
  assert(!agree.reasons.includes("author_mismatch"));

  const differ = auditLink(baseInput({
    work: {
      original_title: "The Lantern Path",
      original_authors: ["מולק זבר"],
    },
    edition: { title: "נתיב הפנס", author: "קורן ול" },
    nli: { title: "The Lantern Path", author: "קורן ול" },
  }));
  assert(differ.reasons.includes("author_mismatch"));
});

Deno.test("unknown-only title verdicts set title_unknown, not title_differ", () => {
  const result = auditLink({
    work: {
      original_title: "מקור בעברית",
      original_authors: [],
    },
    edition: { title: "מהדורה", author: "קורן ול" },
    nli: { title: "Titre francais", author: "קורן ול" },
    wd: null,
    storeNames: {},
  });
  assert(!result.reasons.includes("title_differ"));
  assert(result.reasons.includes("title_unknown"));
});

Deno.test("mixed title verdicts avoid title_differ", () => {
  const mixed = auditLink({
    work: {
      original_title: "The Lantern Path",
      original_authors: [],
    },
    edition: { title: "נתיב הפנס", author: "קורן ול" },
    nli: { title: "A Different Novel", author: "קורן ול" },
    wd: { title: "The Lantern Path" },
    storeNames: {},
  });
  assert(!mixed.reasons.includes("title_differ"));

  const onlyDiffer = auditLink({
    work: {
      original_title: "The Lantern Path",
      original_authors: [],
    },
    edition: { title: "נתיב הפנס", author: "קורן ול" },
    nli: { title: "A Different Novel", author: "קורן ול" },
    wd: null,
    storeNames: {},
  });
  assert(onlyDiffer.reasons.includes("title_differ"));
});

function emptyStore(): AuthorStore {
  return {
    find: () => Promise.resolve(null),
    create: () => Promise.reject(new Error("write called")),
    addNames: () => Promise.reject(new Error("write called")),
    merge: () => Promise.reject(new Error("write called")),
    markWikidataChecked: () => Promise.reject(new Error("write called")),
    markSoundChecked: () => Promise.reject(new Error("write called")),
  };
}

Deno.test("CLI second summary line counts info flags", async () => {
  const rows: LinkedEdition[] = [
    {
      work_id: "w1",
      original_title: "The Lantern Path",
      original_authors: ["Koran Vell"],
      simania_id: 201,
      title: "נתיב הפנס",
      author: "קורן ול",
    },
    {
      work_id: "w2",
      original_title: "מקור בעברית",
      original_authors: [],
      simania_id: 202,
      title: "מהדורה ב",
      author: "קורן ול",
    },
  ];
  const logs: string[] = [];
  let output = "";
  const sql = { end: () => 0 } as unknown as Sql;
  const deps: Partial<RunDeps> = {
    openProdDb: () => Promise.resolve(sql),
    loadLinks: () => Promise.resolve(rows),
    loadSiblingTitles: () => Promise.resolve([]),
    authorStore: () => emptyStore(),
    providers: {
      nliOriginal: (_title, author) =>
        Promise.resolve(
          author === "קורן ול"
            ? {
              title: _title === "מהדורה ב" ? "Titre francais" : "Other Work",
              author: _title === "נתיב הפנס" ? "שם זר לגמרי" : "קורן ול",
            }
            : null,
        ),
      wikidataOriginal: () => Promise.resolve(null),
    },
    writeOutput: (_path, contents) => {
      output = contents;
      return Promise.resolve();
    },
    log: (line) => logs.push(line),
    error: () => {},
  };

  assertEquals(await main(["--out", "/unused/precision.jsonl"], deps), 0);
  assertEquals(logs.length, 2);
  const outputRows = output.trim().split("\n").map((line) => JSON.parse(line));
  assert(outputRows[0].reasons.includes("nli_record_author_differs"));
  assert(outputRows[1].reasons.includes("title_unknown"));
  assert(!("info" in outputRows[0]));

  assertEquals(JSON.parse(logs[0]), {
    non_hebrew_edition: 0,
    author_mismatch: 0,
    adaptation_marker: 0,
    title_differ: 0,
    no_original: 0,
    suspects: 0,
    failed: 0,
    links: 2,
  });

  assertEquals(JSON.parse(logs[1]), {
    info: {
      nli_record_author_differs: 1,
      title_unknown: 1,
    },
  });
});
