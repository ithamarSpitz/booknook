import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import { prodDbConfig } from "../../scripts/lib/prod-db.ts";
import { main } from "../../scripts/relink-revert.ts";

const args = ["--run", "source-run", "--apply"];
const fakeSql = { end: () => Promise.resolve() } as unknown as Sql;

function env(values: Record<string, string | undefined>) {
  return { get: (name: string) => values[name] };
}

function successful(overrides: Parameters<typeof main>[1]) {
  return {
    loadChanges: () => Promise.resolve([]),
    applyChanges: () => Promise.resolve(),
    log: () => undefined,
    ...overrides,
  };
}

Deno.test("applied revert reads credentials and host from the env file", async () => {
  let connectedWith: unknown;
  const code = await main(
    args,
    successful({
      env: env({ RELINK_MODE: "live", BOOKNOOK_ENV_FILE: "invented.env" }),
      readEnvFile: () => ({
        RELINK_DB_USER: "file-job",
        RELINK_DB_PASSWORD: "file-secret",
        TORIMITOR_DB_HOST: "file.db.test",
      }),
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

Deno.test("process env overrides applied revert env file values", async () => {
  let connectedWith: unknown;
  const code = await main(
    args,
    successful({
      env: env({
        RELINK_MODE: "live",
        RELINK_DB_USER: "process-job",
        RELINK_DB_PASSWORD: "process-secret",
        TORIMITOR_DB_HOST: "process.db.test",
        BOOKNOOK_ENV_FILE: "invented.env",
      }),
      readEnvFile: () => {
        throw new Error("complete process values should not read the file");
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

for (
  const test of [
    { name: "absent credentials", values: { RELINK_MODE: "live" } },
    {
      name: "production admin user",
      values: {
        RELINK_MODE: "live",
        RELINK_DB_USER: prodDbConfig().user,
        RELINK_DB_PASSWORD: "secret",
      },
    },
    {
      name: "mode only in file",
      values: { BOOKNOOK_ENV_FILE: "invented.env" },
    },
  ]
) {
  Deno.test(`applied revert refuses ${test.name} before connecting`, async () => {
    let connected = false;
    const code = await main(args, {
      env: env(test.values),
      readEnvFile: () => ({
        RELINK_MODE: "live",
        RELINK_DB_USER: "file-job",
        RELINK_DB_PASSWORD: "file-secret",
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
}
