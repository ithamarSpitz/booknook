import { assertEquals } from "jsr:@std/assert@1";
import { main } from "../../scripts/bench-rematch.ts";

type Rematch = NonNullable<Parameters<typeof main>[1]>["rematch"];

function fake(
  answers: (run: number, id: number) => string,
  networkInRun2 = false,
  exitCode: (run: number) => number = () => 0,
  works = 3,
) {
  let run = 0;
  const rematch: Rematch = async (_args, overrides, observe) => {
    run++;
    const stats = observe!.session!.stats;
    if (run === 1) stats.wikimedia.requests++;
    // Like the real main: the quota check is a Hardcover request unless stubbed.
    const quota = { min: 1, force: false, log: () => {} };
    const realQuota = run === 1;
    if (realQuota) stats.hardcover.requests++;
    else {
      await overrides!.checkHardcoverBudget!(quota);
      await overrides!.hardcoverDailyRemaining!();
    }
    const loaded = await overrides!.loadWorks!({} as never, {
      hardcoverId: null,
      offset: 0,
      limit: null,
    });
    const ids = loaded.map((w) => w.hardcover_id);
    for (const id of ids) {
      if (run === 2 && networkInRun2) stats.wikimedia.requests++;
      overrides!.log!(
        JSON.stringify({ hardcover_id: id, skipped: answers(run, id) }),
      );
    }
    overrides!.log!(JSON.stringify({ proposals: 0 }));
    return exitCode(run);
  };
  return rematch;
}

async function bench(
  rematch: Rematch,
  args: string[] = ["--limit", "3"],
  works = 3,
) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(args, {
    rematch,
    overrides: {
      loadWorks: () =>
        Promise.resolve(
          Array.from({ length: works }, (_, i) => i + 1).map((n) => ({ id: n, hardcover_id: n })) as never,
        ),
    },
    log: (m) => out.push(m),
    error: (m) => err.push(m),
  });
  return { code, report: out[0] ? JSON.parse(out[0]) : null, err };
}

Deno.test("identical runs exit 0", async () => {
  const r = await bench(fake(() => "no_candidate"));
  assertEquals(r.code, 0);
  assertEquals(r.report.differing, []);
  assertEquals(r.report.compared, 3);
  assertEquals(r.report.network_in_run2, 0);
});

Deno.test("a changed answer in run 2 exits 1 with its id", async () => {
  const r = await bench(
    fake((run, id) => run === 2 && id === 2 ? "rejected" : "no_candidate"),
  );
  assertEquals(r.code, 1);
  assertEquals(r.report.differing, ["2"]);
});

Deno.test("a provider_failure difference is ignored", async () => {
  const r = await bench(
    fake((run, id) =>
      run === 2 && id === 3 ? "provider_failure" : "no_candidate"
    ),
  );
  assertEquals(r.code, 0);
  assertEquals(r.report.compared, 2);
});

Deno.test("run 2 stubs the quota check so it is not counted", async () => {
  const r = await bench(fake(() => "no_candidate"));
  assertEquals(r.report.runs[0].providers.hardcover.requests, 1);
  assertEquals(r.report.runs[1].providers.hardcover.requests, 0);
  assertEquals(r.code, 0);
});

Deno.test("network use in run 2 fails", async () => {
  const r = await bench(fake(() => "no_candidate", true));
  assertEquals(r.code, 1);
  assertEquals(r.report.network_in_run2, 3);
  assertEquals(r.report.network_clean_in_run1, 3);
});

Deno.test("--apply and --from are rejected", async () => {
  for (const args of [["--apply"], ["--from", "x.jsonl"]]) {
    const r = await bench(fake(() => "x"), args);
    assertEquals(r.code, 2);
    assertEquals(r.report, null);
    assertEquals(r.err.length, 1);
  }
});

Deno.test("a non-zero rematch exit fails the bench", async () => {
  for (const failing of [1, 2]) {
    const r = await bench(
      fake(() => "no_candidate", false, (run) => run === failing ? 4 : 0),
    );
    assertEquals(r.code, 1);
    assertEquals(r.report.differing, []);
    assertEquals(r.report.runs[failing - 1].exit, 4);
  }
});

Deno.test("comparing nothing is not a pass", async () => {
  const r = await bench(
    fake(() => "no_candidate", false, () => 0, 0),
    undefined,
    0,
  );
  assertEquals(r.report.compared, 0);
  assertEquals(r.code, 1);
});

Deno.test("a bench run leaves the real runs dir untouched", async () => {
  const { memoryFiles } = await import("../../scripts/lib/run-out.ts");
  const { runsDir } = await import("../../scripts/lib/run-dirs.ts");
  const { appendHistory } = await import("../../scripts/lib/run-history.ts");
  const before = Deno.env.get("BOOKNOOK_RUNS_DIR");
  Deno.env.set("BOOKNOOK_RUNS_DIR", "memory:real-runs");
  const seen: string[][] = [];
  try {
    const inner = fake(() => "no_candidate");
    // Like the real main: history goes to runsDir(args, env).
    const rematch: Rematch = async (args, overrides, observe) => {
      seen.push(args);
      appendHistory(runsDir(args, Deno.env), {
        run_id: "r", run_at: "t", mode: "english", matcher_version: "m",
        key: "w1", result: "no_candidate", timing: false,
        rechecked: false,
      } as Parameters<typeof appendHistory>[1]);
      return await inner(args, overrides, observe);
    };
    const r = await bench(rematch, [
      "--limit", "3", "--cache-dir", "memory:bench-cache",
    ]);
    assertEquals(r.code, 0);
    assertEquals(seen.length, 2);
    for (const args of seen) {
      const dir = args[args.indexOf("--runs-dir") + 1];
      assertEquals(dir, "memory:bench-cache/bench-runs");
    }
    const keys = [...memoryFiles.keys()];
    assertEquals(keys.filter((k) => k.startsWith("memory:real-runs")), []);
    assertEquals(
      keys.some((k) => k.startsWith("memory:bench-cache/bench-runs/history.jsonl")),
      true,
    );
  } finally {
    if (before === undefined) Deno.env.delete("BOOKNOOK_RUNS_DIR");
    else Deno.env.set("BOOKNOOK_RUNS_DIR", before);
  }
});

Deno.test("clean works still fail the bench when a timing work is excluded", async () => {
  const r = await bench(
    fake((run, id) =>
      run === 1 && id === 2 ? "provider_failure" : "no_candidate", true),
  );
  // Works 1 and 3 are clean and make a request each; work 2 is excluded.
  assertEquals(r.report.run1_timing_ids, ["2"]);
  assertEquals(r.report.network_after_run1_failure, 0);
  assertEquals(r.report.network_clean_in_run1, 2);
  assertEquals(r.code, 1);
});

Deno.test("only a timing work: no network, bench passes", async () => {
  const r = await bench(
    fake((run, id) => run === 1 && id === 2 ? "provider_failure" : "no_candidate"),
  );
  assertEquals(r.report.run1_timing_ids, ["2"]);
  assertEquals(r.report.network_in_run2, 0);
  assertEquals(r.code, 0);
});
