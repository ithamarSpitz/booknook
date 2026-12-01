import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import {
  loadOperatorEnv,
  openProdDb,
  resetReaderNoteForTests,
} from "../../scripts/lib/prod-db.ts";

const ENV = {
  dbPassword: "fake-admin-secret",
  readerUser: "booknook_reader.fakeref",
  readerPassword: "fake-reader-secret",
};

type Fake = { options: Record<string, unknown>[]; queries: string[]; ended: number };

function fakeFactory(
  opts: { user?: string; canWrite?: boolean; failIdentity?: boolean; connectError?: string } = {},
) {
  const fake: Fake = { options: [], queries: [], ended: 0 };
  const factory = (options: Record<string, unknown>) => {
    fake.options.push(options);
    const run = (text: string) => {
      fake.queries.push(text);
      let rows: unknown[] = [];
      if (opts.connectError && text.startsWith("show")) {
        return Promise.reject(new Error(opts.connectError));
      }
      if (text.startsWith("show")) rows = [{ transaction_read_only: "on" }];
      if (text.includes("current_user")) {
        if (opts.failIdentity) return Promise.reject(new Error("boom"));
        rows = [{
          u: opts.user ?? "booknook_reader",
          can_write: opts.canWrite ?? false,
        }];
      }
      return Promise.resolve(rows);
    };
    const sql = ((strings: TemplateStringsArray) => {
      const p = run(strings.join("?")) as Promise<unknown> & { execute?: () => void };
      p.execute = () => {};
      return p;
    }) as unknown as Record<string, unknown>;
    sql.unsafe = (text: string) => {
      const p = run(text) as Promise<unknown> & { execute?: () => void };
      p.execute = () => {};
      return p;
    };
    sql.end = () => {
      fake.ended++;
      return Promise.resolve();
    };
    return sql as unknown as Sql;
  };
  return { fake, factory };
}

const open = (
  extra: Record<string, unknown>,
  f: ReturnType<typeof fakeFactory>,
  readOnly = true,
) =>
  openProdDb({
    readOnly,
    postgresFactory: f.factory,
    env: ENV,
    timers: { setInterval: () => 0, clearInterval: () => {} },
    stderr: () => {},
    ...extra,
  });

Deno.test("reader credentials + readOnly use the reader and send the read-only sets", async () => {
  const f = fakeFactory();
  await open({}, f);
  assertEquals(f.fake.options[0].user, ENV.readerUser);
  assertEquals(f.fake.options[0].password, ENV.readerPassword);
  assert(f.fake.queries.some((q) => q.includes("default_transaction_read_only = on")));
  assert(f.fake.queries.some((q) => q.includes("current_user")));
});

Deno.test("readOnly:false uses admin and runs no identity check", async () => {
  const f = fakeFactory();
  await open({}, f, false);
  assertEquals(f.fake.options[0].user, "postgres.zheosjpootcwvuazwjzh");
  assertEquals(f.fake.options[0].password, ENV.dbPassword);
  assertEquals(f.fake.queries.length, 0);
});

Deno.test("no reader credentials: admin, one stderr note per process; REQUIRE_READER throws", async () => {
  resetReaderNoteForTests();
  const lines: string[] = [];
  const env = { dbPassword: ENV.dbPassword };
  for (let i = 0; i < 2; i++) {
    const f = fakeFactory();
    await open({ env, stderr: (l: string) => lines.push(l) }, f);
    assertEquals(f.fake.options[0].password, ENV.dbPassword);
    assert(!f.fake.queries.some((q) => q.includes("current_user")));
  }
  assertEquals(lines, ["prod-db: no reader credentials, using admin with read-only guard"]);

  Deno.env.set("BOOKNOOK_REQUIRE_READER", "1");
  try {
    const f = fakeFactory();
    await assertRejects(
      () => open({ env }, f),
      Error,
      "reader credentials required (BOOKNOOK_REQUIRE_READER=1)",
    );
    assertEquals(f.fake.options.length, 0);
  } finally {
    Deno.env.delete("BOOKNOOK_REQUIRE_READER");
  }
});

Deno.test("only one reader key present is treated as absent", async () => {
  for (
    const env of [
      { dbPassword: ENV.dbPassword, readerUser: ENV.readerUser },
      { dbPassword: ENV.dbPassword, readerPassword: ENV.readerPassword },
    ]
  ) {
    const f = fakeFactory();
    await open({ env }, f);
    assertEquals(f.fake.options[0].password, ENV.dbPassword);
  }
});

Deno.test("identity check fails closed and closes the connection", async () => {
  for (
    const o of [{ user: "postgres" }, { canWrite: true }, { failIdentity: true }]
  ) {
    const f = fakeFactory(o);
    const err = await assertRejects(() => open({}, f), Error, "prod DB reader check failed");
    assertEquals(f.fake.ended, 1);
    assert(!err.message.includes("fake-reader-secret"));
    assert(!err.message.includes("fake-admin-secret"));
  }
});

Deno.test("connection errors never carry a password", async () => {
  const f = fakeFactory({
    connectError: "auth failed for fake-reader-secret and fake-admin-secret",
  });
  const err = await assertRejects(() => open({}, f), Error);
  assert(!err.message.includes("fake-reader-secret"));
  assert(!err.message.includes("fake-admin-secret"));
  assertEquals(f.fake.ended, 1);
});

// The test file doubles as the env file (tests run without write permission).
const ENV_FIXTURE = String.raw`
TORIMITOR_DB_PASSWORD=fake-admin-secret
BOOKNOOK_READER_USER= booknook_reader.fakeref 
BOOKNOOK_READER_PASSWORD=fake-reader-secret
`;

Deno.test("loadOperatorEnv reads reader keys and keeps required-key errors", () => {
  assert(ENV_FIXTURE.includes("BOOKNOOK_READER_USER"));
  const prevFile = Deno.env.get("BOOKNOOK_ENV_FILE");
  const prevKey = Deno.env.get("HARDCOVER_API_KEY");
  try {
    Deno.env.set("HARDCOVER_API_KEY", "x");
    Deno.env.set("BOOKNOOK_ENV_FILE", import.meta.filename!);
    assertEquals(loadOperatorEnv(), {
      dbPassword: "fake-admin-secret",
      readerUser: "booknook_reader.fakeref",
      readerPassword: "fake-reader-secret",
    });
    Deno.env.set("BOOKNOOK_ENV_FILE", new URL("../../docs/contract.md", import.meta.url).pathname);
    try {
      loadOperatorEnv();
      throw new Error("expected throw");
    } catch (e) {
      assertEquals(
        (e as Error).message,
        "TORIMITOR_DB_PASSWORD is missing from BOOKNOOK_ENV_FILE.",
      );
    }
  } finally {
    if (prevFile === undefined) Deno.env.delete("BOOKNOOK_ENV_FILE");
    else Deno.env.set("BOOKNOOK_ENV_FILE", prevFile);
    if (prevKey === undefined) Deno.env.delete("HARDCOVER_API_KEY");
    else Deno.env.set("HARDCOVER_API_KEY", prevKey);
  }
});
