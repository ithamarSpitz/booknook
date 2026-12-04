import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import {
  buildRelinkPlan,
  type RelinkPlanRow,
  type RelinkWork,
} from "../../scripts/lib/relink-plan.ts";
import { main, type RunDeps } from "../../scripts/relink.ts";
import { PageBlockedError } from "../../scripts/lib/page-provider.ts";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";

const TARGET: EditionRow = {
  simania_id: 750001,
  work_id: null,
  resolve_status: "pending",
  resolved_at: null,
  title: "עיר מזכוכית כחולה",
  author: "נועם הדר",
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
};

const WORK: RelinkWork = {
  id: "invented-retry-work",
  hardcover_id: 750101,
  original_title: "A City of Blue Glass",
  original_authors: ["Noam Hadar"],
  editions: [],
  match_state: null,
};

const failure = (error: string) => ({
  proposal: null,
  skipped: "provider_failure" as const,
  evidence: null,
  failures: [{ provider: "wikidata" as const, error }],
  route: null,
  duplicateOf: null,
});

const noCandidate = () => ({
  proposal: null,
  skipped: "no_candidate" as const,
  evidence: null,
  failures: [],
  route: null,
  duplicateOf: null,
});

const success = () => ({
  proposal: {
    simania_id: TARGET.simania_id,
    edition: TARGET,
    existed: true,
    via: "forward" as const,
    status: "wikidata" as const,
    book: {
      id: WORK.hardcover_id,
      title: WORK.original_title,
      cached_contributors: [],
    },
  },
  skipped: null,
  evidence: null,
  failures: [],
  route: "forward" as const,
  duplicateOf: null,
});

const base = {
  matcherVersion: MATCHER_VERSION,
  runId: "invented-retry-run",
  now: new Date("2031-02-01T00:00:00Z"),
  incremental: false,
  minHardcover: 1500,
  audit: () => Promise.resolve({ reasons: [] }),
};

Deno.test("one delayed retry recovers a provider failure", async () => {
  let calls = 0;
  const sleeps: number[] = [];
  const result = await buildRelinkPlan([WORK], {
    ...base,
    match: () => Promise.resolve(++calls === 1 ? failure("first") : success()),
    sleep: (milliseconds) => {
      sleeps.push(milliseconds);
      return Promise.resolve();
    },
  });
  assertEquals(result.rows.length, 1);
  assertEquals(result.skips, []);
  assertEquals(result.report.retried, { attempted: 1, recovered: 1 });
  assertEquals(sleeps, [60_000]);
});

Deno.test("retry detail replaces the first provider failure detail", async () => {
  let calls = 0;
  const result = await buildRelinkPlan([WORK], {
    ...base,
    match: () => Promise.resolve(failure(++calls === 1 ? "first" : "second")),
    sleep: () => Promise.resolve(),
  });
  assertEquals(result.report.retried, { attempted: 1, recovered: 0 });
  assertEquals(result.skips[0].evidence, {
    failures: [{ provider: "wikidata", error: "second" }],
  });
});

Deno.test("a retry page stop replaces stale failure detail and counts the attempt", async () => {
  let calls = 0;
  const result = await buildRelinkPlan([WORK], {
    ...base,
    match: () => {
      calls++;
      if (calls === 1) return Promise.resolve(failure("first"));
      return Promise.reject(new PageBlockedError(750002, "invented block"));
    },
    sleep: () => Promise.resolve(),
  });
  assertEquals(result.stopped, 6);
  assertEquals(result.report.retried, { attempted: 1, recovered: 0 });
  assertEquals(result.report.skipped, { page_blocked: 1 });
  assertEquals(result.skips, [{
    work_id: WORK.id,
    reason: "page_blocked",
    evidence: null,
    route: null,
    run_id: base.runId,
  }]);
});

Deno.test("a run without provider failures does not sleep or retry", async () => {
  let sleeps = 0;
  let calls = 0;
  const result = await buildRelinkPlan([WORK], {
    ...base,
    match: () => {
      calls++;
      return Promise.resolve(noCandidate());
    },
    sleep: () => {
      sleeps++;
      return Promise.resolve();
    },
  });
  assertEquals({ calls, sleeps }, { calls: 1, sleeps: 0 });
  assertEquals(result.report.retried, { attempted: 0, recovered: 0 });
});

Deno.test("live brake compares the post-retry plan", async () => {
  let calls = 0;
  let writes = 0;
  const dryRow: RelinkPlanRow = {
    simania_id: TARGET.simania_id,
    work_id_before: null,
    work_id_after: WORK.id,
    status_before: "pending",
    status_after: "wikidata",
    action: "link",
    rule: "match:forward",
    route: "forward",
    evidence: {},
    matcher_version: MATCHER_VERSION,
    run_id: "invented-dry-run",
  };
  const sql = { end: () => Promise.resolve() } as unknown as Sql;
  const code = await main([
    "--mode",
    "live",
    "--dry-artifact",
    "invented-plan.jsonl",
    "--out",
    "unused",
  ], {
    env: {
      get: (name) =>
        name === "RELINK_MODE"
          ? "live"
          : name === "RELINK_DB_USER"
          ? "invented-job"
          : name === "RELINK_DB_PASSWORD"
          ? "invented-secret"
          : undefined,
    },
    connectLive: () => Promise.resolve(sql),
    loadWorks: () => Promise.resolve([WORK]),
    matchDeps: () => Promise.resolve({} as never),
    matchWork: (() =>
      Promise.resolve(
        ++calls === 1 ? failure("temporary") : success(),
      )) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: undefined,
    sleep: () => Promise.resolve(),
    readArtifact: () =>
      Promise.resolve({ rows: [dryRow], matcherVersion: MATCHER_VERSION }),
    writeArtifacts: () => Promise.resolve(),
    applyRow: () => {
      writes++;
      return Promise.resolve();
    },
    applyState: () => Promise.resolve(),
    error: () => undefined,
  });
  assertEquals(code, 0);
  assertEquals(calls, 2);
  assertEquals(writes, 1);
});
