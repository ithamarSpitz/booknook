import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import {
  assertLiveMigrationReady,
  EXIT_REFUSED,
  loadWorks,
  main,
  type RunDeps,
} from "../../scripts/relink.ts";

const WORK_ID = "cccccccc-cccc-cccc-cccc-cccccccccccc";

const workRow = {
  id: WORK_ID,
  hardcover_id: 4401,
  original_title: "Invented Plain",
  original_authors: ["Invented Person"],
};

type RecordedQuery = { text: string; values: unknown[] };

function joinTemplate(
  strings: TemplateStringsArray,
  values: unknown[],
): string {
  return strings.reduce(
    (acc, part, index) =>
      acc + part + (index < values.length ? String(values[index]) : ""),
    "",
  );
}

function recordingSql(
  handlers: {
    state?: () => Promise<unknown[]>;
    migration?: () => Promise<
      Array<{ link_changes: string | null; work_match_state: string | null }>
    >;
  } = {},
): Sql & { queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = [];
  const sql = Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = joinTemplate(strings, values);
      queries.push({ text, values: [...values] });
      if (text.includes("to_regclass('public.link_changes')")) {
        return Promise.resolve(
          handlers.migration?.() ?? [{
            link_changes: "link_changes",
            work_match_state: "work_match_state",
          }],
        );
      }
      if (text.includes("from public.work_match_state")) {
        if (handlers.state) return handlers.state();
        return Promise.resolve([]);
      }
      if (
        text.includes("from public.works as w") &&
        text.includes("hardcover_id is not null")
      ) {
        return Promise.resolve([workRow]);
      }
      if (text.includes("from public.editions as e")) {
        return Promise.resolve([] as EditionRow[]);
      }
      return Promise.resolve([]);
    },
    { end: () => Promise.resolve() },
  ) as Sql & { queries: RecordedQuery[] };
  sql.queries = queries;
  return sql;
}

const fakeSql = (): Sql =>
  ({
    end: () => Promise.resolve(),
  }) as unknown as Sql;

const matchDeps = () => Promise.resolve({} as never);

Deno.test("dry loadWorks treats 42P01 on work_match_state as absent state", async () => {
  const sql = recordingSql({
    state: () =>
      Promise.reject(
        Object.assign(
          new Error('relation "public.work_match_state" does not exist'),
          { code: "42P01" },
        ),
      ),
  });
  const works = await loadWorks(sql, null, "dry");
  assertEquals(works.length, 1);
  assertEquals(works[0].match_state, null);
  assertEquals(
    (works as typeof works & { matchStateAbsent?: boolean }).matchStateAbsent,
    true,
  );
});

Deno.test("dry loadWorks rethrows non-42P01 state query errors", async () => {
  const sql = recordingSql({
    state: () =>
      Promise.reject(
        Object.assign(new Error("permission denied"), { code: "42501" }),
      ),
  });
  await assertRejects(() => loadWorks(sql, null, "dry"));
});

Deno.test("live loadWorks rethrows 42P01 on work_match_state", async () => {
  const sql = recordingSql({
    state: () =>
      Promise.reject(
        Object.assign(
          new Error('relation "public.work_match_state" does not exist'),
          { code: "42P01" },
        ),
      ),
  });
  await assertRejects(() => loadWorks(sql, null, "live"));
});

Deno.test("dry run records match_state absent and processes every work", async () => {
  const sql = recordingSql({
    state: () =>
      Promise.reject(
        Object.assign(
          new Error('relation "public.work_match_state" does not exist'),
          { code: "42P01" },
        ),
      ),
  });
  let matches = 0;
  let files: { "report.json": string } | null = null;
  const code = await main(["--mode", "dry", "--out", "unused"], {
    openProdDb: () => Promise.resolve(sql),
    matchDeps,
    matchWork: (() => {
      matches++;
      return Promise.resolve({
        proposal: null,
        skipped: "no_candidate",
        evidence: null,
        failures: [],
        route: null,
        duplicateOf: null,
      });
    }) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: undefined,
    writeArtifacts: (_dir, result) => {
      files = {
        "report.json": `${JSON.stringify(result.report, null, 2)}\n`,
      };
      return Promise.resolve();
    },
  });
  const report = JSON.parse(files!["report.json"]);
  assertEquals(code, 0);
  assertEquals(report.match_state, "absent");
  assertEquals(matches, 1);
  assertEquals(report.works_seen, 1);
});

Deno.test("live with missing migration tables exits 2 without writes", async () => {
  const sql = recordingSql({
    migration: () =>
      Promise.resolve([{ link_changes: null, work_match_state: null }]),
  });
  let loadCalls = 0;
  let writes = 0;
  const code = await main([
    "--mode",
    "live",
    "--dry-artifact",
    "dry.jsonl",
    "--out",
    "unused",
  ], {
    env: {
      get: (name) =>
        name === "RELINK_MODE"
          ? "live"
          : name === "RELINK_DB_USER"
          ? "job-user"
          : name === "RELINK_DB_PASSWORD"
          ? "job-password"
          : undefined,
    },
    connectLive: () => Promise.resolve(sql),
    loadWorks: () => {
      loadCalls++;
      return Promise.resolve([]);
    },
    writeArtifacts: () => Promise.resolve(),
    readArtifact: () => Promise.resolve({ rows: [], matcherVersion: 1 }),
    applyRow: () => {
      writes++;
      return Promise.resolve();
    },
    applyState: () => {
      writes++;
      return Promise.resolve();
    },
    error: () => undefined,
  });
  assertEquals(code, EXIT_REFUSED);
  assertEquals(loadCalls, 0);
  assertEquals(writes, 0);
});

Deno.test("assertLiveMigrationReady rejects a missing work_match_state table", async () => {
  const sql = recordingSql({
    migration: () =>
      Promise.resolve([{
        link_changes: "link_changes",
        work_match_state: null,
      }]),
  });
  await assertRejects(
    () => assertLiveMigrationReady(sql),
    Error,
    "live relink requires the link_changes migration",
  );
});

Deno.test("dry run sql never references the unlinked enum", async () => {
  const sql = recordingSql({
    state: () =>
      Promise.reject(
        Object.assign(
          new Error('relation "public.work_match_state" does not exist'),
          { code: "42P01" },
        ),
      ),
  });
  await main(["--mode", "dry", "--out", "unused"], {
    openProdDb: () => Promise.resolve(sql),
    matchDeps,
    matchWork: (() =>
      Promise.resolve({
        proposal: null,
        skipped: "no_candidate",
        evidence: null,
        failures: [],
        route: null,
        duplicateOf: null,
      })) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: undefined,
    writeArtifacts: () => Promise.resolve(),
  });
  for (const query of sql.queries) {
    assertEquals(query.text.includes("unlinked"), false);
    assertEquals(query.values.some((value) => value === "unlinked"), false);
  }
});