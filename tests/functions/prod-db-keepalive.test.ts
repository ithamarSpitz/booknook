import { assert, assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import {
  KEEPALIVE_MS,
  openProdDb,
  READER_IDLE_TIMEOUT_FLOOR_MS,
} from "../../scripts/lib/prod-db.ts";

function fakeFactory(): Sql {
  const query = (rows: unknown[]) => {
    const promise = Promise.resolve(rows) as Promise<unknown[]> & {
      execute: () => Promise<unknown[]>;
    };
    promise.execute = () => promise;
    return promise;
  };
  const sql = ((strings: TemplateStringsArray) =>
    query(
      strings.join("").includes("show transaction_read_only")
        ? [{ transaction_read_only: "on" }]
        : [],
    )) as unknown as Sql;
  sql.unsafe = () => query([]) as never;
  sql.end = () => Promise.resolve() as never;
  return sql;
}

Deno.test("default keepalive stays below the configured idle floor", async () => {
  assert(KEEPALIVE_MS * 2 <= READER_IDLE_TIMEOUT_FLOOR_MS);
  let scheduledMs: number | undefined;
  const sql = await openProdDb({
    postgresFactory: () => fakeFactory(),
    env: { dbPassword: "fixture-secret" },
    stderr: () => {},
    timers: {
      setInterval: (_fn, ms) => {
        scheduledMs = ms;
        return "keepalive";
      },
      clearInterval: () => {},
    },
  });
  assertEquals(scheduledMs, KEEPALIVE_MS);
  await sql.end();
});
