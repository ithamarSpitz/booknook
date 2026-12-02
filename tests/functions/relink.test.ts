import { assertEquals, assertStringIncludes } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import {
  brakeReason,
  buildRelinkPlan,
  type RelinkPlanRow,
  type RelinkWork,
} from "../../scripts/lib/relink-plan.ts";
import {
  applyRow,
  artifactFiles,
  main,
  type RunDeps,
} from "../../scripts/relink.ts";

const edition = (
  simania_id: number,
  work_id: string | null = null,
): EditionRow => ({
  simania_id,
  work_id,
  resolve_status: work_id ? "nli" : "pending",
  resolved_at: null,
  title: "Invented River",
  author: "Invented Writer",
  translator: null,
  publisher: null,
  series: null,
  category: null,
  year: null,
  pages: null,
  description: null,
  cover_url: null,
  simania_rating: null,
  simania_rating_count: null,
  details_at: null,
});

const work = (
  id: string,
  hardcover_id: number,
  editions: EditionRow[] = [],
): RelinkWork => ({
  id,
  hardcover_id,
  original_title: "Invented River",
  original_authors: ["Invented Writer"],
  editions,
  match_state: null,
});

const matched = (target: EditionRow) => ({
  proposal: {
    simania_id: target.simania_id,
    edition: target,
    existed: true,
    via: "forward" as const,
    status: "wikidata" as const,
    book: { id: 1, title: "Invented River", cached_contributors: [] },
  },
  skipped: null,
  evidence: null,
  failures: [],
  route: "forward" as const,
  duplicateOf: null,
});

const noMatch = () => ({
  proposal: null,
  skipped: "no_candidate" as const,
  evidence: null,
  failures: [],
  route: null,
  duplicateOf: null,
});

const fakeSql = (): Sql =>
  ({
    end: () => Promise.resolve(),
  }) as unknown as Sql;

const planRow = (
  simaniaId: number,
  before: string | null,
  after: string | null,
  version = MATCHER_VERSION,
): RelinkPlanRow => ({
  simania_id: simaniaId,
  work_id_before: before,
  work_id_after: after,
  status_before: before ? "nli" : "pending",
  status_after: after ? "wikidata" : "unlinked",
  action: before && after ? "relink" : before ? "unlink" : "link",
  rule: before ? "audit:author_mismatch" : "match:forward",
  route: before ? null : "forward",
  evidence: {},
  matcher_version: version,
  run_id: "invented-run",
});

const matchDeps = () => Promise.resolve({} as never);

Deno.test("planner counts rule route action and rejects every duplicate claimant", async () => {
  const target = edition(7001);
  const result = await buildRelinkPlan([work("w-a", 101), work("w-b", 202)], {
    matcherVersion: 3,
    runId: "run-a",
    now: new Date("2030-01-01T00:00:00Z"),
    incremental: true,
    minHardcover: 1500,
    match: () => Promise.resolve(matched(target)),
    audit: () => Promise.resolve({ reasons: [] }),
  });
  assertEquals(result.rows, []);
  assertEquals(result.report.skipped.duplicate_target, 2);
  assertEquals(result.report.counts, []);
});

Deno.test("only an injected approved audit reason unlinks", async () => {
  const linked = edition(7002, "w-c");
  const base = {
    matcherVersion: 3,
    runId: "run-b",
    now: new Date("2030-01-01T00:00:00Z"),
    incremental: true,
    minHardcover: 1500,
    match: () =>
      Promise.resolve({
        proposal: null,
        skipped: "no_candidate" as const,
        evidence: null,
        failures: [],
        route: null,
        duplicateOf: null,
      }),
    audit: () => Promise.resolve({ reasons: ["author_mismatch" as const] }),
  };
  assertEquals(
    (await buildRelinkPlan([work("w-c", 303, [linked])], base)).rows,
    [],
  );
  const approved = await buildRelinkPlan([work("w-c", 303, [linked])], {
    ...base,
    unlinkRules: ["author_mismatch"],
  });
  assertEquals(approved.rows[0].action, "unlink");
  assertEquals(approved.rows[0].status_after, "unlinked");
  assertEquals(approved.report.counts, [{
    rule: "audit:author_mismatch",
    route: null,
    action: "unlink",
    count: 1,
  }]);
});

Deno.test("same-edition unlink and replacement form an applicable relink sequence", async () => {
  const linked = edition(7003, "w-same");
  linked.resolve_status = "wikidata";
  const result = await buildRelinkPlan([work("w-same", 304, [linked])], {
    matcherVersion: 3,
    runId: "run-same",
    now: new Date("2030-01-01T00:00:00Z"),
    incremental: true,
    unlinkRules: ["author_mismatch"],
    minHardcover: 1500,
    match: () => Promise.resolve(matched(linked)),
    audit: () => Promise.resolve({ reasons: ["author_mismatch"] }),
  });
  assertEquals(result.rows.length, 2);
  assertEquals(result.rows.map((row) => row.action), ["relink", "relink"]);
  assertEquals(
    [result.rows[0].work_id_after, result.rows[0].status_after],
    [result.rows[1].work_id_before, result.rows[1].status_before],
  );
  assertEquals(
    [result.rows[1].work_id_after, result.rows[1].status_after],
    ["w-same", "wikidata"],
  );
});

Deno.test("incremental selection uses version and thirty-day age", async () => {
  let calls = 0;
  const current = work("w-d", 404);
  current.match_state = {
    matcher_version: 3,
    matched_at: "2029-12-15T00:00:00Z",
  };
  const old = work("w-e", 505);
  old.match_state = { matcher_version: 2, matched_at: "2029-12-31T00:00:00Z" };
  const stale = work("w-f", 606);
  stale.match_state = {
    matcher_version: 3,
    matched_at: "2029-11-30T00:00:00Z",
  };
  const result = await buildRelinkPlan([current, old, stale], {
    matcherVersion: 3,
    runId: "run-c",
    now: new Date("2030-01-01T00:00:00Z"),
    incremental: true,
    minHardcover: 1500,
    match: () => {
      calls++;
      return Promise.resolve({
        proposal: null,
        skipped: "no_candidate",
        evidence: null,
        failures: [],
        route: null,
        duplicateOf: null,
      });
    },
    audit: () => Promise.resolve({ reasons: [] }),
  });
  assertEquals(calls, 2);
  assertEquals(result.report.skipped.incremental_fresh, 1);
});

Deno.test("brake rejects six percent drift, excessive unlinks and version mismatch", () => {
  const row = (
    n: number,
    before: string | null,
    after: string | null,
    version = 3,
  ): RelinkPlanRow => ({
    simania_id: n,
    work_id_before: before,
    work_id_after: after,
    status_before: before ? "nli" : "pending",
    status_after: after ? "wikidata" : "unlinked",
    action: before ? "unlink" : "link",
    rule: "match:forward",
    route: "forward",
    evidence: {},
    matcher_version: version,
    run_id: "run-d",
  });
  const dry = Array.from({ length: 100 }, (_, i) => row(i + 1, null, "w"));
  const live = Array.from({ length: 106 }, (_, i) => row(i + 1, null, "w"));
  assertEquals(brakeReason(live, dry, 3, 1000), "action_count:link");
  assertEquals(
    brakeReason([row(1, "w", null)], [row(1, "w", null)], 3, 99),
    "unlink_rate",
  );
  assertEquals(
    brakeReason([], [row(1, null, "w", 2)], 3, 1000),
    "matcher_version",
  );
});

Deno.test("dry writes plan and grouped report through a read-only connection only", async () => {
  const opened: unknown[] = [];
  let writes = 0;
  let liveConnections = 0;
  let files: ReturnType<typeof artifactFiles> | null = null;
  const target = edition(7101);
  const code = await main(["--mode", "dry", "--out", "unused"], {
    openProdDb: (options) => {
      opened.push(options);
      return Promise.resolve(fakeSql());
    },
    connectLive: () => {
      liveConnections++;
      return Promise.resolve(fakeSql());
    },
    loadWorks: () => Promise.resolve([work("w-artifact", 701)]),
    matchDeps,
    matchWork: (() => Promise.resolve(matched(target))) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: undefined,
    writeArtifacts: (_dir, result) => {
      files = artifactFiles(result);
      return Promise.resolve();
    },
    applyRow: () => {
      writes++;
      return Promise.resolve();
    },
    applyState: () => {
      writes++;
      return Promise.resolve();
    },
  });
  const plan = files!["plan.jsonl"].trim().split("\n").map((line) =>
    JSON.parse(line)
  );
  const report = JSON.parse(files!["report.json"]);
  assertEquals(code, 0);
  assertEquals(opened, [{ readOnly: true }]);
  assertEquals(liveConnections, 0);
  assertEquals(writes, 0);
  assertEquals(plan.length, 1);
  assertEquals([plan[0].rule, plan[0].route, plan[0].action], [
    "match:forward",
    "forward",
    "link",
  ]);
  assertEquals(report.counts, [{
    rule: "match:forward",
    route: "forward",
    action: "link",
    count: 1,
  }]);
});

Deno.test("live refusals happen before connecting for each missing guard", async () => {
  let connections = 0;
  const connectLive = () => {
    connections++;
    throw new Error("must not connect");
  };
  const missingMode = await main([
    "--mode",
    "live",
    "--dry-artifact",
    "dry.jsonl",
  ], {
    env: {
      get: (name) =>
        name === "RELINK_DB_USER"
          ? "job-user"
          : name === "RELINK_DB_PASSWORD"
          ? "job-password"
          : undefined,
    },
    connectLive,
    error: () => undefined,
  });
  const missingCredentials = await main([
    "--mode",
    "live",
    "--dry-artifact",
    "dry.jsonl",
  ], {
    env: {
      get: (name) =>
        name === "RELINK_MODE"
          ? "live"
          : name === "TORIMITOR_DB_PASSWORD"
          ? "admin-secret"
          : undefined,
    },
    connectLive,
    error: () => undefined,
  });
  assertEquals([missingMode, missingCredentials], [2, 2]);
  assertEquals(connections, 0);
});

Deno.test("live connects with dedicated credentials and never the admin password", async () => {
  let credentials: unknown;
  let readOnlyConnections = 0;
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
          : name === "TORIMITOR_DB_PASSWORD"
          ? "admin-secret"
          : undefined,
    },
    openProdDb: () => {
      readOnlyConnections++;
      return Promise.resolve(fakeSql());
    },
    connectLive: (value) => {
      credentials = value;
      return Promise.resolve(fakeSql());
    },
    loadWorks: () => Promise.resolve([]),
    hardcoverRemaining: undefined,
    writeArtifacts: () => Promise.resolve(),
    readArtifact: () =>
      Promise.resolve({ rows: [], matcherVersion: MATCHER_VERSION }),
  });
  assertEquals(code, 0);
  assertEquals(credentials, { user: "job-user", password: "job-password" });
  assertEquals(readOnlyConnections, 0);
});

Deno.test("live brake exits nine without applying rows for drift, unlink rate, and version", async () => {
  const liveEnv = {
    get: (name: string) =>
      name === "RELINK_MODE"
        ? "live"
        : name === "RELINK_DB_USER"
        ? "job-user"
        : name === "RELINK_DB_PASSWORD"
        ? "job-password"
        : undefined,
  };
  const run = async (
    works: RelinkWork[],
    dryRows: RelinkPlanRow[],
    matcherVersion: number | null,
    overrides: Partial<RunDeps> = {},
  ) => {
    let writes = 0;
    const code = await main([
      "--mode",
      "live",
      "--dry-artifact",
      "dry.jsonl",
      "--out",
      "unused",
    ], {
      env: liveEnv,
      connectLive: () => Promise.resolve(fakeSql()),
      loadWorks: () => Promise.resolve(works),
      matchDeps,
      matchWork: ((input: { work: RelinkWork }) =>
        Promise.resolve(
          matched(edition(10000 + input.work.hardcover_id)),
        )) as unknown as RunDeps["matchWork"],
      audit: () => Promise.resolve({ reasons: [] }),
      hardcoverRemaining: undefined,
      writeArtifacts: () => Promise.resolve(),
      readArtifact: () => Promise.resolve({ rows: dryRows, matcherVersion }),
      applyRow: () => {
        writes++;
        return Promise.resolve();
      },
      applyState: () => {
        writes++;
        return Promise.resolve();
      },
      error: () => undefined,
      ...overrides,
    });
    return { code, writes };
  };

  const linkWorks = Array.from(
    { length: 106 },
    (_, index) => work(`w-link-${index}`, 800 + index),
  );
  const dryLinks = Array.from(
    { length: 100 },
    (_, index) => planRow(10800 + index, null, `w-link-${index}`),
  );
  assertEquals(await run(linkWorks, dryLinks, MATCHER_VERSION), {
    code: 9,
    writes: 0,
  });

  const linked = edition(7201, "w-unlink");
  const unlinkWork = work("w-unlink", 990, [linked]);
  assertEquals(
    await run(
      [unlinkWork],
      [planRow(7201, "w-unlink", null)],
      MATCHER_VERSION,
      {
        unlinkRules: ["author_mismatch"],
        audit: () => Promise.resolve({ reasons: ["author_mismatch"] }),
        matchWork: (() => Promise.resolve(noMatch())) as RunDeps["matchWork"],
      },
    ),
    { code: 9, writes: 0 },
  );

  assertEquals(await run([], [], MATCHER_VERSION - 1), { code: 9, writes: 0 });
});

Deno.test("hardcover headroom stops before the next work with exit four", async () => {
  let matches = 0;
  let worksProcessed: number | null = null;
  let stopped: number | null = null;
  const code = await main(["--mode", "dry", "--out", "unused"], {
    openProdDb: () => Promise.resolve(fakeSql()),
    loadWorks: () =>
      Promise.resolve([work("w-budget-a", 1101), work("w-budget-b", 1102)]),
    matchDeps,
    matchWork: (() => {
      matches++;
      return Promise.resolve(noMatch());
    }) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: () => Promise.resolve(1499),
    writeArtifacts: (_dir, result) => {
      worksProcessed = result.report.works_processed;
      stopped = result.report.stopped;
      return Promise.resolve();
    },
  });
  assertEquals(code, 4);
  assertEquals(matches, 0);
  assertEquals(worksProcessed, 0);
  assertEquals(stopped, 4);
});

Deno.test("applyRow writes update, audit, and state together and unlinks without delete", async () => {
  type Query = { text: string; values: unknown[] };
  const transactions: Query[][] = [];
  const sql = {
    begin: async (callback: (tx: Sql) => Promise<void>) => {
      const queries: Query[] = [];
      transactions.push(queries);
      const tx = Object.assign(
        (strings: TemplateStringsArray, ...values: unknown[]) => {
          queries.push({ text: strings.join("?"), values });
          return Promise.resolve({ count: 1 });
        },
        { json: (value: unknown) => value },
      ) as unknown as Sql;
      await callback(tx);
    },
  } as unknown as Sql;
  const at = new Date("2030-01-01T00:00:00Z");
  await applyRow(sql, planRow(7301, null, "w-write"), at);
  await applyRow(sql, planRow(7302, "w-write", null), at);

  assertEquals(transactions.length, 2);
  assertEquals(transactions.map((queries) => queries.length), [3, 3]);
  for (const queries of transactions) {
    assertStringIncludes(queries[0].text, "update public.editions");
    assertStringIncludes(queries[1].text, "insert into public.link_changes");
    assertStringIncludes(
      queries[2].text,
      "insert into public.work_match_state",
    );
    assertEquals(
      queries.some((query) => /\bdelete\b/i.test(query.text)),
      false,
    );
  }
  assertEquals(transactions[1][0].values.includes("unlinked"), true);
});
