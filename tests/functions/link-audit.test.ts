import { assert, assertEquals } from "jsr:@std/assert@1.0.14";
import type { Sql } from "npm:postgres@3.4.5";
import type { AuthorStore } from "../../supabase/functions/_shared/authors.ts";
import { auditLink } from "../../scripts/lib/link-audit.ts";
import {
  type LinkedEdition,
  main,
  runDefaults,
  type RunDeps,
} from "../../scripts/link-audit.ts";

function fixture(overrides: Record<string, unknown> = {}) {
  return {
    work: {
      original_title: "The Ember Orchard",
      original_authors: [] as string[],
    },
    edition: { title: "מטע הגחלים", author: "זברן מוליק" },
    nli: { title: "The Ember Orchard", author: "זברן מוליק" },
    wd: null,
    storeNames: {},
    ...overrides,
  };
}

Deno.test("author audit checks all original authors, not only the first", () => {
  const result = auditLink(fixture({
    work: {
      original_title: "The Ember Orchard",
      original_authors: ["Tovak Ren", "Zevran Molik", "Pelor Venn"],
    },
  }));
  assertEquals(result.heading_source, "nli");
  assert(!result.reasons.includes("author_mismatch"));
});

Deno.test("unrelated Hebrew heading is an author mismatch", () => {
  const result = auditLink(fixture({
    work: {
      original_title: "The Ember Orchard",
      original_authors: ["Tovak Ren"],
    },
  }));
  assert(result.reasons.includes("author_mismatch"));
  assert(result.suspect);
});

Deno.test("stored Hebrew skeleton and verso Latin name can each agree", () => {
  const stored = auditLink(fixture({
    work: {
      original_title: "The Ember Orchard",
      original_authors: ["Pelor Venn"],
    },
    nli: { title: "The Ember Orchard", author: "ליאורה כסיף" },
    storeNames: { "Pelor Venn": ["ליארה כסף"] },
  }));
  assert(!stored.reasons.includes("author_mismatch"));

  const verso = auditLink(fixture({
    work: {
      original_title: "The Ember Orchard",
      original_authors: ["Élian Morcant"],
    },
    nli: {
      title: "The Ember Orchard",
      author: "כתב זר",
      versoAuthor: "Elian Morcant",
    },
  }));
  assert(!verso.reasons.includes("author_mismatch"));
});

Deno.test("without a Hebrew heading there is no author verdict", () => {
  const result = auditLink(fixture({
    work: {
      original_title: "The Ember Orchard",
      original_authors: ["Tovak Ren"],
    },
    edition: { title: "מטע הגחלים", author: "Zevran Molik" },
    nli: { title: "The Ember Orchard", author: "Zevran Molik" },
  }));
  assertEquals(result.heading, null);
  assert(!result.reasons.includes("author_mismatch"));
});

Deno.test("Latin-only edition is non-Hebrew", () => {
  const result = auditLink(fixture({
    edition: { title: "Ember Orchard", author: "Zevran Molik" },
    nli: { title: "The Ember Orchard" },
  }));
  assert(result.reasons.includes("non_hebrew_edition"));
});

Deno.test("adaptation marker is flagged only when it occurs on one side", () => {
  const oneSide = auditLink(fixture({
    work: {
      original_title: "Moonforge: The Graphic Novel",
      original_authors: [],
    },
    nli: { title: "Moonforge" },
  }));
  assert(oneSide.reasons.includes("adaptation_marker"));

  const both = auditLink(fixture({
    work: {
      original_title: "Moonforge: The Graphic Novel",
      original_authors: [],
    },
    nli: { title: "Moonforge Graphic Novel" },
  }));
  assert(!both.reasons.includes("adaptation_marker"));

  const neither = auditLink(fixture());
  assert(!neither.reasons.includes("adaptation_marker"));
});

Deno.test("different original is suspect; absent originals are informational", () => {
  const differ = auditLink(fixture({
    nli: { title: "A Clockwork Meadow" },
  }));
  assert(differ.reasons.includes("title_differ"));
  assert(differ.suspect);

  const absent = auditLink(fixture({ nli: null, wd: null }));
  assertEquals(absent.reasons, ["no_original"]);
  assertEquals(absent.suspect, false);
});

Deno.test("title audit uses sibling titles for conjunction works", () => {
  const withoutSiblings = auditLink(fixture({
    work: {
      original_title: "Ember Rise and Cinder Fall",
      original_authors: [],
    },
    nli: { title: "Ember Rise and Cinder Falls" },
  }));
  assert(!withoutSiblings.reasons.includes("title_differ"));

  const withSiblings = auditLink(fixture({
    work: {
      original_title: "Ember Rise and Cinder Fall",
      original_authors: [],
    },
    nli: { title: "Ember Rise and Cinder Falls" },
    siblingTitles: ["Ember Rise", "Cinder Fall"],
  }));
  assert(withSiblings.reasons.includes("title_differ"));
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

const ROWS: LinkedEdition[] = [
  {
    work_id: "work-a",
    original_title: "The Ember Orchard",
    original_authors: ["Tovak Ren"],
    simania_id: 101,
    title: "מטע הגחלים",
    author: "זרק בלום",
  },
  {
    work_id: "work-b",
    original_title: "Lanterns Beneath the Pale Sky",
    original_authors: [],
    simania_id: 102,
    title: "פנס לחורף",
    author: null,
  },
];

function cliHarness(rows = ROWS) {
  const opens: Array<{ readOnly?: boolean }> = [];
  const siblingLookups: Array<[string, string]> = [];
  let ends = 0;
  let output = "";
  const logs: string[] = [];
  const errors: string[] = [];
  const sql = { end: () => ends++ } as unknown as Sql;
  const deps: Partial<RunDeps> = {
    openProdDb: ((options?: { readOnly?: boolean }) => {
      opens.push(options ?? {});
      return Promise.resolve(sql);
    }) as RunDeps["openProdDb"],
    loadLinks: () => Promise.resolve(rows),
    loadSiblingTitles: (_sql, author, title) => {
      siblingLookups.push([author, title]);
      return Promise.resolve(["Ember Rise", "Cinder Fall"]);
    },
    authorStore: () => emptyStore(),
    providers: {
      nliOriginal: (title) =>
        Promise.resolve(
          title === "מטע הגחלים"
            ? { title: "The Ember Orchard", author: "זרק בלום" }
            : null,
        ),
      wikidataOriginal: () => Promise.resolve(null),
    },
    writeOutput: (_path, contents) => {
      output = contents;
      return Promise.resolve();
    },
    log: (line) => logs.push(line),
    error: (line) => errors.push(line),
  };
  return {
    deps,
    opens,
    siblingLookups,
    logs,
    errors,
    output: () => output,
    ends: () => ends,
  };
}

Deno.test("CLI writes one line per link and prints reason counts", async () => {
  const h = cliHarness();
  assertEquals(await main(["--out", "/unused/report.jsonl"], h.deps), 0);
  assertEquals(h.opens, [{ readOnly: true }]);
  assertEquals(h.ends(), 1);
  const lines = h.output().trim().split("\n").map((line) => JSON.parse(line));
  assertEquals(lines.length, 2);
  assertEquals(lines[0].reasons, ["author_mismatch"]);
  assertEquals(lines[0].heading_source, "nli");
  assertEquals(lines[1].reasons, ["no_original"]);
  assertEquals(JSON.parse(h.logs[0]), {
    non_hebrew_edition: 0,
    author_mismatch: 1,
    adaptation_marker: 0,
    title_differ: 0,
    no_original: 1,
    suspects: 1,
    failed: 0,
    links: 2,
  });
});

Deno.test("provider error is failed and is neither suspect nor counted", async () => {
  const h = cliHarness(ROWS.slice(0, 1));
  h.deps.providers = {
    nliOriginal: () => Promise.reject(new Error("provider unavailable")),
    wikidataOriginal: () => Promise.resolve({ title: "The Ember Orchard" }),
  };
  assertEquals(await main(["--out", "/unused/report.jsonl"], h.deps), 0);
  const line = JSON.parse(h.output().trim());
  assertEquals(line.failed, "provider unavailable");
  assertEquals(line.suspect, false);
  assertEquals(line.reasons, []);
  const summary = JSON.parse(h.logs[0]);
  assertEquals(summary.failed, 1);
  assertEquals(summary.suspects, 0);
});

Deno.test("CLI loads sibling titles for conjunction work title context", async () => {
  const row: LinkedEdition = {
    work_id: "work-c",
    original_title: "Ember Rise and Cinder Fall",
    original_authors: ["Tovak Ren"],
    simania_id: 103,
    title: "עליית הגחלת ונפילת האפר",
    author: "טובק רן",
  };
  const h = cliHarness([row]);
  h.deps.providers = {
    nliOriginal: () =>
      Promise.resolve({
        title: "Ember Rise and Cinder Falls",
        author: "טובק רן",
      }),
    wikidataOriginal: () => Promise.resolve(null),
  };

  assertEquals(await main(["--out", "/unused/report.jsonl"], h.deps), 0);
  assertEquals(h.siblingLookups, [["Tovak Ren", row.original_title]]);
  const line = JSON.parse(h.output().trim());
  assert(line.reasons.includes("title_differ"));
});

Deno.test("default dependencies expose no provider or real cache directory", () => {
  assertEquals(runDefaults.providers, undefined);
  assertEquals(
    runDefaults.resolveCacheDir([], { get: () => "/real/runs" }),
    null,
  );
});
