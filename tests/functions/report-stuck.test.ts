import { assertEquals } from "jsr:@std/assert@1";
import { main } from "../../scripts/report-stuck.ts";

const L = (
  run: number,
  mode: string,
  key: string,
  result: string,
  extra: Record<string, unknown> = {},
) => ({
  run_id: `r${run}`,
  run_at: `2026-11-${String(run * 10).padStart(2, "0")}T00:00:00Z`,
  mode,
  matcher_version: "v",
  key,
  result,
  timing: result === "provider_failure",
  rechecked: false,
  ...extra,
});

const history = [
  L(1, "english", "a", "no_candidate", {
    evidence: "catalog_checked",
    title: "A",
  }),
  L(2, "english", "a", "no_candidate", {
    evidence: "catalog_checked",
    title: "A",
  }),
  L(3, "english", "a", "no_candidate", {
    evidence: "no_hebrew_author",
    title: "A",
  }),
  L(1, "english", "b", "no_candidate", { evidence: "catalog_checked" }),
  L(2, "english", "b", "no_candidate", { evidence: "catalog_checked" }),
  L(3, "english", "b", "proposal"),
  L(3, "english", "c", "provider_failure", { evidence: "catalog_checked" }),
  L(2, "hebrew", "1", "no_candidate", { has_translator: true }),
  L(3, "hebrew", "1", "no_candidate", { has_translator: true }),
  L(3, "hebrew", "2", "no_candidate", { has_translator: false }),
  L(3, "hebrew", "3", "no_candidate"),
];

function run(args: string[]) {
  const out: string[] = [];
  const code = main(args, {
    now: () => new Date("2026-12-01T00:00:00Z"),
    read: () => history.map((h) => JSON.stringify(h)).join("\n") + "\n",
    log: (t) => out.push(t),
    env: { get: () => undefined },
  });
  assertEquals(code, 0);
  return JSON.parse(out[0]);
}

Deno.test("english counts, ages, runs and top order", () => {
  const e = run([]).english;
  assertEquals(e.keys, 3);
  assertEquals(e.unresolved, 2); // b got a proposal in its latest run
  assertEquals(e.by_reason, { no_candidate: 1, provider_failure: 1 });
  // the timing key never shows up as an evidence class
  assertEquals(e.by_evidence, { no_hebrew_author: 1 });
  assertEquals(e.runs_unresolved, { "3": 1, "1": 1 });
  assertEquals(e.age_first_seen["14-30d"], 1); // a: first seen 2026-11-10
  assertEquals(e.age_first_seen["1-7d"], 1); // c: first seen 2026-11-30
  assertEquals(e.top.map((t: { key: string }) => t.key), ["a", "c"]);
  assertEquals(e.top[0].title, "A");
  assertEquals(e.top[0].runs_unresolved, 3);
});

Deno.test("hebrew has_translator split", () => {
  const h = run(["--mode", "hebrew", "--top", "2"]).hebrew;
  assertEquals(h.unresolved, 3);
  assertEquals(h.has_translator.unresolved, 1);
  assertEquals(h.no_translator_recorded.unresolved, 2);
  assertEquals(h.top.length, 2);
  assertEquals(run(["--mode", "hebrew"]).english, undefined);
});

Deno.test("partial runs are listed and excluded from the ages", () => {
  const lines = [
    L(1, "english", "a", "no_candidate"),
    L(2, "english", "a", "no_candidate"), // r2 crashed: no runs line
    L(3, "english", "d", "no_candidate"), // r3 stopped at the budget
  ];
  const runs = [
    { run_id: "r1", mode: "english" },
    { run_id: "r3", mode: "english", stopped: "hardcover_budget", last_index: 4 },
  ];
  const out: string[] = [];
  main([], {
    now: () => new Date("2026-12-01T00:00:00Z"),
    read: (path) =>
      (path.endsWith("runs.jsonl") ? runs : lines).map((x) => JSON.stringify(x))
        .join("\n"),
    log: (t) => out.push(t),
    env: { get: () => undefined },
  });
  const e = JSON.parse(out[0]).english;
  assertEquals(e.keys, 1); // only r1 lines count
  assertEquals(e.top[0].last_run, "2026-11-10T00:00:00Z");
  assertEquals(e.top[0].runs_unresolved, 1);
  assertEquals(e.partial_runs, [
    { run_id: "r2", stopped: null, last_index: null },
    { run_id: "r3", stopped: "hardcover_budget", last_index: 4 },
  ]);
});
