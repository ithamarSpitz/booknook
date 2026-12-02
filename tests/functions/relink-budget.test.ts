import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import type { EditionRow } from "../../supabase/functions/_shared/types.ts";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import {
  PageBlockedError,
  PageCapError,
  PageErrorsError,
} from "../../scripts/lib/page-provider.ts";
import {
  createRelinkBudgetTracker,
  type RelinkPlanRow,
  type RelinkWork,
} from "../../scripts/lib/relink-plan.ts";
import {
  artifactFiles,
  main,
  type RunDeps,
  wrapFetchForHardcoverBudget,
} from "../../scripts/relink.ts";

const edition = (
  simania_id: number,
  work_id: string | null = null,
): EditionRow => ({
  simania_id,
  work_id,
  resolve_status: work_id ? "nli" : "pending",
  resolved_at: null,
  title: "Invented Harbor",
  author: "Invented Pen",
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
  original_title: "Invented Harbor",
  original_authors: ["Invented Pen"],
  editions,
  match_state: null,
});

const noMatch = () => ({
  proposal: null,
  skipped: "no_candidate" as const,
  evidence: null,
  failures: [],
  route: null,
  duplicateOf: null,
});

const matched = (target: EditionRow) => ({
  proposal: {
    simania_id: target.simania_id,
    edition: target,
    existed: true,
    via: "forward" as const,
    status: "wikidata" as const,
    book: { id: 1, title: "Invented Harbor", cached_contributors: [] },
  },
  skipped: null,
  evidence: null,
  failures: [],
  route: "forward" as const,
  duplicateOf: null,
});

const fakeSql = (): Sql =>
  ({
    end: () => Promise.resolve(),
  }) as unknown as Sql;

const matchDeps = () => Promise.resolve({} as never);

const stubWorks = (count: number): RelinkWork[] =>
  Array.from(
    { length: count },
    (_, index) => work(`w-stub-${index}`, 5000 + index),
  );

const HARDCOVER_URL = "https://api.hardcover.app/v1/graphql";

const jsonResponse = (
  body: unknown,
  headers: Record<string, string> = {},
  status = 200,
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const dryRun = async (
  works: RelinkWork[],
  overrides: Partial<RunDeps> = {},
) => {
  let files: ReturnType<typeof artifactFiles> | null = null;
  const code = await main(["--mode", "dry", "--out", "unused"], {
    openProdDb: () => Promise.resolve(fakeSql()),
    loadWorks: () => Promise.resolve(works),
    matchDeps,
    matchWork: (() => Promise.resolve(noMatch())) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: undefined,
    writeArtifacts: (_dir, result) => {
      files = artifactFiles(result);
      return Promise.resolve();
    },
    ...overrides,
  });
  return { code, files: files! };
};

Deno.test("budget probes without real Hardcover responses", async () => {
  const tracker = createRelinkBudgetTracker(1500, () => Promise.resolve(5000));
  const { code, files } = await dryRun(stubWorks(250), {
    hardcoverRemaining: undefined,
    hardcoverBudgetTracker: tracker,
  });
  assertEquals(code, 0);
  assertEquals(tracker.probes, 3);
  const report = JSON.parse(files["report.json"]);
  assertEquals(report.works_total, 250);
  assertEquals(report.works_processed, 250);
  assertEquals(report.stopped, null);
});

Deno.test("budget uses Hardcover response headers without extra probes", async () => {
  const tracker = createRelinkBudgetTracker(1500, () => Promise.resolve(5000));
  const originalFetch = globalThis.fetch;
  let hardcoverFetches = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes("api.hardcover.app")) {
      return originalFetch(input as RequestInfo);
    }
    hardcoverFetches++;
    return Promise.resolve(jsonResponse({ data: { books: [{ id: 1 }] } }, {
      "x-ratelimit-daily-remaining": "5000",
    }));
  }) as typeof fetch;
  try {
    const { code, files } = await dryRun(stubWorks(120), {
      hardcoverRemaining: undefined,
      hardcoverBudgetTracker: tracker,
      matchWork: (async () => {
        await fetch(HARDCOVER_URL, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ query: "{ inventedBudgetBooks { id } }" }),
        });
        return noMatch();
      }) as RunDeps["matchWork"],
    });
    assertEquals(code, 0);
    assertEquals(tracker.probes, 1);
    assertEquals(hardcoverFetches, 120);
    const report = JSON.parse(files["report.json"]);
    assertEquals(report.works_processed, 120);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("budget fetch wrapper reads only live Hardcover remaining headers", async () => {
  const tracker = createRelinkBudgetTracker(1500, () => Promise.resolve(5000));
  await tracker.beforeWork();
  assertEquals(tracker.remaining, 5000);

  const replies: Response[] = [
    jsonResponse({ data: {} }, { "x-ratelimit-daily-remaining": "11" }),
    jsonResponse({ error: "limited" }, {}, 429),
    jsonResponse({ data: {} }, { "content-type": "application/json" }),
    jsonResponse({ data: {} }, {
      "x-ratelimit-daily-remaining": "not-an-integer",
    }),
    jsonResponse({ data: {} }, { "x-ratelimit-daily-remaining": "4100" }),
  ];
  const urls = [
    "https://example.test/other",
    HARDCOVER_URL,
    HARDCOVER_URL,
    HARDCOVER_URL,
    HARDCOVER_URL,
  ];
  let index = 0;
  const observed = wrapFetchForHardcoverBudget(() => {
    const reply = replies[index++];
    return Promise.resolve(reply);
  }, tracker);

  await observed(urls[0]);
  assertEquals(tracker.remaining, 5000);
  await observed(urls[1]);
  assertEquals(tracker.remaining, 5000);
  await observed(urls[2]);
  assertEquals(tracker.remaining, 5000);
  await observed(urls[3]);
  assertEquals(tracker.remaining, 5000);
  await observed(urls[4]);
  assertEquals(tracker.remaining, 4100);
});

Deno.test("budget re-arms the periodic probe after a header window", async () => {
  const tracker = createRelinkBudgetTracker(1500, () => Promise.resolve(5000));
  let hardcoverFetches = 0;
  const observed = wrapFetchForHardcoverBudget(async () => {
    hardcoverFetches++;
    return jsonResponse({ data: { books: [] } }, {
      "x-ratelimit-daily-remaining": "4000",
    });
  }, tracker);
  let processed = 0;
  const { code, files } = await dryRun(stubWorks(220), {
    hardcoverRemaining: undefined,
    hardcoverBudgetTracker: tracker,
    matchWork: (async () => {
      processed++;
      if (processed <= 10) {
        await observed(HARDCOVER_URL, { method: "POST" });
      }
      return noMatch();
    }) as RunDeps["matchWork"],
  });
  assertEquals(code, 0);
  assertEquals(hardcoverFetches, 10);
  assertEquals(tracker.probes, 2);
  const report = JSON.parse(files["report.json"]);
  assertEquals(report.works_processed, 220);
  assertEquals(report.stopped, null);
});

Deno.test("budget stops when a Hardcover header drops below headroom", async () => {
  const tracker = createRelinkBudgetTracker(1500, () => Promise.resolve(5000));
  let processedWorks = 0;
  const works = stubWorks(80);
  const { code, files } = await dryRun(works, {
    hardcoverRemaining: undefined,
    hardcoverBudgetTracker: tracker,
    matchWork: (() => {
      processedWorks++;
      if (processedWorks === 50) tracker.noteHardcoverHeader(1200);
      else tracker.noteHardcoverHeader(5000);
      return Promise.resolve(noMatch());
    }) as RunDeps["matchWork"],
  });
  assertEquals(code, 4);
  assertEquals(processedWorks, 50);
  const report = JSON.parse(files["report.json"]);
  assertEquals(report.stopped, 4);
  assertEquals(report.works_processed, 50);
});

Deno.test("budget stops at the periodic probe below headroom", async () => {
  let probeCalls = 0;
  const tracker = createRelinkBudgetTracker(1500, () => {
    probeCalls++;
    return Promise.resolve(probeCalls === 2 ? 1499 : 5000);
  });
  let matches = 0;
  const { code, files } = await dryRun(stubWorks(150), {
    hardcoverRemaining: undefined,
    hardcoverBudgetTracker: tracker,
    matchWork: (() => {
      matches++;
      return Promise.resolve(noMatch());
    }) as RunDeps["matchWork"],
  });
  assertEquals(code, 4);
  assertEquals(matches, 100);
  assertEquals(tracker.probes, 2);
  const report = JSON.parse(files["report.json"]);
  assertEquals(report.works_processed, 100);
  assertEquals(report.stopped, 4);
});

Deno.test("live mode probes immediately before writing", async () => {
  let probeCalls = 0;
  const tracker = createRelinkBudgetTracker(1500, () => {
    probeCalls++;
    return Promise.resolve(5000);
  });
  const target = edition(8801);
  const liveWork = work("w-live-budget", 8810);
  const dryRow: RelinkPlanRow = {
    simania_id: target.simania_id,
    work_id_before: null,
    work_id_after: "w-live-budget",
    status_before: "pending",
    status_after: "wikidata",
    action: "link",
    rule: "match:forward",
    route: "forward",
    evidence: {},
    matcher_version: MATCHER_VERSION,
    run_id: "invented-live",
  };
  let applyWrites = 0;
  const code = await main([
    "--mode",
    "live",
    "--dry-artifact",
    "dry.jsonl",
    "--out",
    "unused",
  ], {
    env: {
      get: (name: string) =>
        name === "RELINK_MODE"
          ? "live"
          : name === "RELINK_DB_USER"
          ? "job-user"
          : name === "RELINK_DB_PASSWORD"
          ? "job-password"
          : undefined,
    },
    connectLive: () => Promise.resolve(fakeSql()),
    loadWorks: () => Promise.resolve([liveWork]),
    matchDeps,
    matchWork: (() => Promise.resolve(matched(target))) as RunDeps["matchWork"],
    audit: () => Promise.resolve({ reasons: [] }),
    hardcoverRemaining: undefined,
    hardcoverBudgetTracker: tracker,
    readArtifact: () =>
      Promise.resolve({ rows: [dryRow], matcherVersion: MATCHER_VERSION }),
    writeArtifacts: () => Promise.resolve(),
    applyRow: () => {
      applyWrites++;
      return Promise.resolve();
    },
    applyState: () => Promise.resolve(),
  });
  assertEquals(code, 0);
  assertEquals(applyWrites, 1);
  assertEquals(tracker.probes, 2);
});

Deno.test("skips jsonl lines and report totals stay consistent", async () => {
  const linked = edition(8901, "w-mix");
  const { code, files } = await dryRun(
    [
      work("w-mix", 8900, [linked]),
      work("w-skip", 8901),
      work("w-link", 8902),
    ],
    {
      matchWork: (((input: { work: RelinkWork }) => {
        if (input.work.id === "w-link") {
          return Promise.resolve(matched(linked));
        }
        return Promise.resolve(noMatch());
      }) as unknown) as RunDeps["matchWork"],
    },
  );
  assertEquals(code, 0);
  const report = JSON.parse(files["report.json"]);
  const plan = files["plan.jsonl"].trim().split("\n").filter(Boolean).map((
    line,
  ) => JSON.parse(line));
  const skips = files["skips.jsonl"].trim().split("\n").filter(Boolean).map((
    line,
  ) => JSON.parse(line));
  const planWorks = new Set(
    plan.map((row: RelinkPlanRow) => row.work_id_after ?? row.work_id_before)
      .filter(Boolean),
  );
  assertEquals(report.works_total, 3);
  assertEquals(report.works_processed, 3);
  assertEquals(skips.length + planWorks.size, report.works_processed);
  assertEquals(skips.length, 2);
  assertEquals(
    skips.every((row: { reason: string }) => row.reason === "no_candidate"),
    true,
  );
  assertEquals(report.skipped.no_candidate, 2);
});

for (
  const testCase of [
    {
      name: "blocked",
      error: new PageBlockedError(9901, "invented block"),
      code: 6,
      reason: "page_blocked",
    },
    {
      name: "cap",
      error: new PageCapError(1),
      code: 7,
      reason: "page_cap",
    },
    {
      name: "errors",
      error: new PageErrorsError(3, 3, 3),
      code: 8,
      reason: "page_errors",
    },
  ] as const
) {
  Deno.test(`page ${testCase.name} stop is persisted in the partial artifact`, async () => {
    const { code, files } = await dryRun(stubWorks(2), {
      matchWork: (() => Promise.reject(testCase.error)) as RunDeps["matchWork"],
    });
    assertEquals(code, testCase.code);
    const report = JSON.parse(files["report.json"]);
    const skips = files["skips.jsonl"].trim().split("\n").filter(Boolean)
      .map((line) => JSON.parse(line));
    assertEquals(report.works_total, 2);
    assertEquals(report.works_processed, 1);
    assertEquals(report.stopped, testCase.code);
    assertEquals(report.skipped[testCase.reason], 1);
    assertEquals(skips.length, 1);
    assertEquals(skips[0].reason, testCase.reason);
  });
}
