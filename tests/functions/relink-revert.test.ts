import { assertEquals } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import { type LinkChange, main } from "../../scripts/relink-revert.ts";

const changes: LinkChange[] = [
  {
    id: 2,
    simania_id: 8002,
    work_id_before: "work-old",
    work_id_after: "work-new",
    status_before: "nli",
    status_after: "wikidata",
    matcher_version: 4,
    created_at: "2030-01-02T00:00:00Z",
  },
  {
    id: 1,
    simania_id: 8001,
    work_id_before: null,
    work_id_after: "work-old",
    status_before: "pending",
    status_after: "nli",
    matcher_version: 4,
    created_at: "2030-01-01T00:00:00Z",
  },
];

Deno.test("revert is dry by default and reports newest first", async () => {
  const logged: string[] = [];
  let applied = false;
  const fake = { end: () => Promise.resolve() } as unknown as Sql;
  const code = await main(["--run", "source-run"], {
    openProdDb: () => Promise.resolve(fake),
    loadChanges: () => Promise.resolve(changes),
    applyChanges: () => {
      applied = true;
      return Promise.resolve();
    },
    log: (line) => logged.push(line),
  });
  assertEquals(code, 0);
  assertEquals(applied, false);
  assertEquals(JSON.parse(logged[0]).simania_id, 8002);
  assertEquals(JSON.parse(logged[1]).simania_id, 8001);
});

Deno.test("applied revert requires the live guard before connecting", async () => {
  let connected = false;
  const code = await main(["--run", "source-run", "--apply"], {
    env: { get: () => undefined },
    connectLive: () => {
      connected = true;
      throw new Error("must not connect");
    },
    error: () => undefined,
  });
  assertEquals(code, 2);
  assertEquals(connected, false);
});

Deno.test("applied revert passes the whole newest-first run and dedicated credentials", async () => {
  const fake = { end: () => Promise.resolve() } as unknown as Sql;
  let credentials: unknown;
  let applied: LinkChange[] = [];
  const code = await main(["--run", "source-run", "--apply"], {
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
    connectLive: (value) => {
      credentials = value;
      return Promise.resolve(fake);
    },
    loadChanges: () => Promise.resolve(changes),
    applyChanges: (_sql, _source, _revert, rows) => {
      applied = rows;
      return Promise.resolve();
    },
    log: () => undefined,
  });
  assertEquals(code, 0);
  assertEquals(credentials, { user: "job-user", password: "job-password" });
  assertEquals(applied.map((row) => row.id), [2, 1]);
});
