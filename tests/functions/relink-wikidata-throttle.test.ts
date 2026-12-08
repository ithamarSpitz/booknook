import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import {
  main,
  relinkWikimediaThrottleOptions,
  type RunDeps,
} from "../../scripts/relink.ts";

const WIKIDATA =
  "https://www.wikidata.org/w/api.php?action=query&token=not-for-logs";

function drySql(): Sql {
  return { end: () => Promise.resolve() } as unknown as Sql;
}

function liveSql(): Sql {
  return Object.assign(
    () =>
      Promise.resolve([{
        link_changes: "link_changes",
        work_match_state: "work_match_state",
      }]),
    { end: () => Promise.resolve() },
  ) as unknown as Sql;
}

function fetchThenEmpty(fetchCalls: { value: number }): RunDeps["loadWorks"] {
  return async () => {
    fetchCalls.value++;
    await globalThis.fetch(WIKIDATA);
    return [];
  };
}

Deno.test("dry relink extends Wikimedia retry and queue limits", () => {
  assertEquals(relinkWikimediaThrottleOptions("dry"), {
    maxRetryAfterS: 600,
    queueTimeoutMs: 15 * 60 * 1000,
  });
});

Deno.test("live relink uses Wikimedia throttle defaults", () => {
  assertEquals(relinkWikimediaThrottleOptions("live"), undefined);
});

Deno.test("dry relink logs one sanitized line for an extended Wikimedia wait", async () => {
  const originalFetch = globalThis.fetch;
  const errors: string[] = [];
  const sleeps: number[] = [];
  const fetchCalls = { value: 0 };
  let providerCalls = 0;
  globalThis.fetch = (() => {
    providerCalls++;
    return Promise.resolve(
      providerCalls === 1
        ? new Response("", {
          status: 429,
          headers: { "Retry-After": "120" },
        })
        : new Response("ok"),
    );
  }) as typeof fetch;

  try {
    const code = await main(["--mode", "dry", "--out", "unused"], {
      env: { get: () => undefined },
      openProdDb: () => Promise.resolve(drySql()),
      loadWorks: fetchThenEmpty(fetchCalls),
      hardcoverRemaining: undefined,
      sleep: (ms) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      writeArtifacts: () => Promise.resolve(),
      error: (line) => errors.push(line),
    });

    assertEquals(code, 0);
    assertEquals(fetchCalls.value, 1);
    assertEquals(providerCalls, 2);
    assertEquals(sleeps.includes(120_000), true);
    assertEquals(errors, [
      JSON.stringify({ host: "www.wikidata.org", seconds: 120 }),
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("live relink keeps the default cap and logs no long wait", async () => {
  const originalFetch = globalThis.fetch;
  const errors: string[] = [];
  const fetchCalls = { value: 0 };
  let providerCalls = 0;
  globalThis.fetch = (() => {
    providerCalls++;
    return Promise.resolve(
      new Response("", {
        status: 429,
        headers: { "Retry-After": "120" },
      }),
    );
  }) as typeof fetch;

  try {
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
      connectLive: () => Promise.resolve(liveSql()),
      loadWorks: fetchThenEmpty(fetchCalls),
      hardcoverRemaining: undefined,
      writeArtifacts: () => Promise.resolve(),
      readArtifact: () =>
        Promise.resolve({ rows: [], matcherVersion: MATCHER_VERSION }),
      applyRow: () => Promise.resolve(),
      applyState: () => Promise.resolve(),
      error: (line) => errors.push(line),
    });

    assertEquals(code, 0);
    assertEquals(fetchCalls.value, 1);
    assertEquals(providerCalls, 1);
    assertEquals(errors, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
