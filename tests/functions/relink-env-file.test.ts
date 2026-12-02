import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import { MATCHER_VERSION } from "../../supabase/functions/_shared/match/version.ts";
import { prodDbConfig } from "../../scripts/lib/prod-db.ts";
import { main, type RunDeps } from "../../scripts/relink.ts";

const liveArgs = [
  "--mode",
  "live",
  "--dry-artifact",
  "dry.jsonl",
  "--out",
  "unused",
];

const fakeSql = {
  end: () => Promise.resolve(),
} as unknown as Sql;

function env(values: Record<string, string | undefined>) {
  return { get: (name: string) => values[name] };
}

function successfulLive(
  overrides: Partial<RunDeps>,
): Partial<RunDeps> {
  return {
    loadWorks: () => Promise.resolve([]),
    hardcoverRemaining: undefined,
    writeArtifacts: () => Promise.resolve(),
    readArtifact: () =>
      Promise.resolve({ rows: [], matcherVersion: MATCHER_VERSION }),
    ...overrides,
  };
}

Deno.test("live relink reads dedicated credentials and host from the env file", async () => {
  let connectedWith: unknown;
  const code = await main(
    liveArgs,
    successfulLive({
      env: env({ RELINK_MODE: "live", BOOKNOOK_ENV_FILE: "invented.env" }),
      readEnvFile: (path) => {
        assertEquals(path, "invented.env");
        return {
          RELINK_DB_USER: "file-job",
          RELINK_DB_PASSWORD: "file-secret",
          TORIMITOR_DB_HOST: "file.db.test",
        };
      },
      connectLive: (credentials) => {
        connectedWith = credentials;
        return Promise.resolve(fakeSql);
      },
    }),
  );

  assertEquals(code, 0);
  assertEquals(connectedWith, {
    user: "file-job",
    password: "file-secret",
    host: "file.db.test",
  });
});

Deno.test("process env values override relink env file values", async () => {
  let connectedWith: unknown;
  const code = await main(
    liveArgs,
    successfulLive({
      env: env({
        RELINK_MODE: "live",
        RELINK_DB_USER: "process-job",
        RELINK_DB_PASSWORD: "process-secret",
        TORIMITOR_DB_HOST: "process.db.test",
        BOOKNOOK_ENV_FILE: "invented.env",
      }),
      readEnvFile: () => {
        throw new Error("process values should not require the env file");
      },
      connectLive: (credentials) => {
        connectedWith = credentials;
        return Promise.resolve(fakeSql);
      },
    }),
  );

  assertEquals(code, 0);
  assertEquals(connectedWith, {
    user: "process-job",
    password: "process-secret",
    host: "process.db.test",
  });
});

Deno.test("live relink refuses absent dedicated credentials without using admin password", async () => {
  let connected = false;
  const code = await main(liveArgs, {
    env: env({
      RELINK_MODE: "live",
      TORIMITOR_DB_PASSWORD: "admin-secret",
    }),
    connectLive: () => {
      connected = true;
      return Promise.resolve(fakeSql);
    },
    error: () => undefined,
  });

  assertEquals(code, 2);
  assertEquals(connected, false);
});

Deno.test("live relink refuses an unreadable env file before connecting", async () => {
  let connected = false;
  const code = await main(liveArgs, {
    env: env({ RELINK_MODE: "live", BOOKNOOK_ENV_FILE: "missing.env" }),
    readEnvFile: () => {
      throw new Error("unreadable");
    },
    connectLive: () => {
      connected = true;
      return Promise.resolve(fakeSql);
    },
    error: () => undefined,
  });

  assertEquals(code, 2);
  assertEquals(connected, false);
});

Deno.test("live relink refuses the production admin user from the env file", async () => {
  let connected = false;
  const code = await main(liveArgs, {
    env: env({ RELINK_MODE: "live", BOOKNOOK_ENV_FILE: "invented.env" }),
    readEnvFile: () => ({
      RELINK_DB_USER: prodDbConfig().user,
      RELINK_DB_PASSWORD: "file-secret",
      TORIMITOR_DB_HOST: "file.db.test",
    }),
    connectLive: () => {
      connected = true;
      return Promise.resolve(fakeSql);
    },
    error: () => undefined,
  });

  assertEquals(code, 2);
  assertEquals(connected, false);
});

Deno.test("RELINK_MODE in the env file cannot enable live relink", async () => {
  let connected = false;
  let fileRead = false;
  const code = await main(liveArgs, {
    env: env({ BOOKNOOK_ENV_FILE: "invented.env" }),
    readEnvFile: () => {
      fileRead = true;
      return {
        RELINK_MODE: "live",
        RELINK_DB_USER: "file-job",
        RELINK_DB_PASSWORD: "file-secret",
      };
    },
    connectLive: () => {
      connected = true;
      return Promise.resolve(fakeSql);
    },
    error: () => undefined,
  });

  assertEquals(code, 2);
  assertEquals(fileRead, false);
  assertEquals(connected, false);
});
