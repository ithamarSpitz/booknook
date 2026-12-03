import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import { main, type RunDeps } from "../../scripts/relink.ts";

const liveArgs = [
  "--mode",
  "live",
  "--dry-artifact",
  "dry.jsonl",
  "--out",
  "unused",
];
const placeholderKey = "invented-placeholder-key";
const fakeSql = { end: () => Promise.resolve() } as unknown as Sql;

function env(values: Record<string, string | undefined>) {
  return { get: (name: string) => values[name] };
}

function liveDeps(overrides: Partial<RunDeps>): Partial<RunDeps> {
  return {
    env: env({
      RELINK_MODE: "live",
      RELINK_DB_USER: "job-user",
      RELINK_DB_PASSWORD: "job-password",
    }),
    connectLive: () => Promise.resolve(fakeSql),
    loadWorks: () => Promise.resolve([]),
    hardcoverRemaining: undefined,
    writeArtifacts: () => Promise.resolve(),
    readArtifact: () =>
      Promise.resolve({ rows: [], matcherVersion: MATCHER_VERSION }),
    ...overrides,
  };
}

Deno.test("live relink sets an env-file Hardcover key before planning", async () => {
  const calls: string[] = [];
  const code = await main(
    liveArgs,
    liveDeps({
      env: env({
        RELINK_MODE: "live",
        RELINK_DB_USER: "job-user",
        RELINK_DB_PASSWORD: "job-password",
        BOOKNOOK_ENV_FILE: "invented.env",
      }),
      readEnvFile: () => ({ HARDCOVER_API_KEY: placeholderKey }),
      setEnv: (name, value) => {
        assertEquals([name, value], ["HARDCOVER_API_KEY", placeholderKey]);
        calls.push("set");
      },
      connectLive: () => {
        calls.push("connect");
        return Promise.resolve(fakeSql);
      },
      loadWorks: () => {
        calls.push("plan");
        return Promise.resolve([]);
      },
    }),
  );

  assertEquals(code, 0);
  assertEquals(calls, ["set", "connect", "plan"]);
});

Deno.test("live relink leaves an existing process Hardcover key unchanged", async () => {
  let setterCalls = 0;
  const code = await main(
    liveArgs,
    liveDeps({
      env: env({
        RELINK_MODE: "live",
        RELINK_DB_USER: "job-user",
        RELINK_DB_PASSWORD: "job-password",
        HARDCOVER_API_KEY: placeholderKey,
      }),
      setEnv: () => setterCalls++,
      readEnvFile: () => {
        throw new Error("the env file must not be read");
      },
    }),
  );

  assertEquals(code, 0);
  assertEquals(setterCalls, 0);
});

Deno.test("live relink refuses a missing Hardcover key before connecting", async () => {
  const errors: string[] = [];
  let connected = false;
  const code = await main(
    liveArgs,
    liveDeps({
      setEnv: () => {
        throw new Error("the setter must not be called");
      },
      connectLive: () => {
        connected = true;
        return Promise.resolve(fakeSql);
      },
      error: (message) => errors.push(message),
    }),
  );

  assertEquals(code, 2);
  assertEquals(connected, false);
  assertEquals(errors, [
    "HARDCOVER_API_KEY is missing from BOOKNOOK_ENV_FILE.",
  ]);
});

Deno.test("dry relink never invokes the Hardcover env setter", async () => {
  let setterCalls = 0;
  const code = await main(["--mode", "dry", "--out", "unused"], {
    setEnv: () => setterCalls++,
    openProdDb: () => Promise.resolve(fakeSql),
    loadWorks: () => Promise.resolve([]),
    hardcoverRemaining: undefined,
    writeArtifacts: () => Promise.resolve(),
  });

  assertEquals(code, 0);
  assertEquals(setterCalls, 0);
});
