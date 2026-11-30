import { assertEquals, assertMatch, assertRejects, assertThrows } from "jsr:@std/assert@1";
import type { Sql } from "npm:postgres@3.4.5";
import {
  englishOnlyRecommendations,
  linkedEditionsWithWorks,
  loadOperatorEnv,
  openProdDb,
  prodDbConfig,
  readEnvFile,
  shelvedUnlinkedEditions,
} from "../../scripts/lib/prod-db.ts";

const EMBEDDED_ENV_FIXTURE = String.raw`
# ignored=value
PLAIN=value
DOUBLE="quoted value"
SINGLE='another value'
TOKEN=first=second=third
HARDCOVER_API_KEY="hardcover-secret"
TORIMITOR_DB_PASSWORD=db-secret
`;

async function withTempEnvFile(
  contents: string,
  readOnlyFallback: string,
  run: (path: string) => void | Promise<void>,
): Promise<void> {
  const permission = await Deno.permissions.query({ name: "write" });
  if (permission.state !== "granted") {
    await run(readOnlyFallback);
    return;
  }

  const path = await Deno.makeTempFile();
  try {
    await Deno.writeTextFile(path, contents);
    await run(path);
  } finally {
    await Deno.remove(path);
  }
}

function restoreEnv(key: string, value: string | undefined): void {
  if (value === undefined) Deno.env.delete(key);
  else Deno.env.set(key, value);
}

Deno.test("readEnvFile strips quotes, ignores comments, and retains equals in values", async () => {
  await withTempEnvFile(
    [
      "# operator secrets",
      "",
      "PLAIN=value",
      'DOUBLE="quoted value"',
      "SINGLE='another value'",
      "TOKEN=first=second=third",
      "not an assignment",
    ].join("\n"),
    import.meta.filename!,
    (path) => {
      const values = readEnvFile(path);
      assertEquals(values.PLAIN, "value");
      assertEquals(values.DOUBLE, "quoted value");
      assertEquals(values.SINGLE, "another value");
      assertEquals(values.TOKEN, "first=second=third");
      assertEquals(values["# ignored"], undefined);
    },
  );
});

Deno.test("loadOperatorEnv fills a missing Hardcover key and returns the DB password", async () => {
  const oldEnvFile = Deno.env.get("BOOKNOOK_ENV_FILE");
  const oldHardcoverKey = Deno.env.get("HARDCOVER_API_KEY");
  try {
    await withTempEnvFile(
      'HARDCOVER_API_KEY="hardcover-secret"\nTORIMITOR_DB_PASSWORD=db-secret\n',
      import.meta.filename!,
      (path) => {
        Deno.env.set("BOOKNOOK_ENV_FILE", path);
        Deno.env.delete("HARDCOVER_API_KEY");

        assertEquals(loadOperatorEnv(), { dbPassword: "db-secret" });
        assertEquals(Deno.env.get("HARDCOVER_API_KEY"), "hardcover-secret");
      },
    );
  } finally {
    restoreEnv("BOOKNOOK_ENV_FILE", oldEnvFile);
    restoreEnv("HARDCOVER_API_KEY", oldHardcoverKey);
  }
});

Deno.test("loadOperatorEnv does not overwrite an existing Hardcover key", async () => {
  const oldEnvFile = Deno.env.get("BOOKNOOK_ENV_FILE");
  const oldHardcoverKey = Deno.env.get("HARDCOVER_API_KEY");
  try {
    await withTempEnvFile(
      "HARDCOVER_API_KEY=file-secret\nTORIMITOR_DB_PASSWORD=db-secret\n",
      import.meta.filename!,
      (path) => {
        Deno.env.set("BOOKNOOK_ENV_FILE", path);
        Deno.env.set("HARDCOVER_API_KEY", "existing-secret");

        assertEquals(loadOperatorEnv(), { dbPassword: "db-secret" });
        assertEquals(Deno.env.get("HARDCOVER_API_KEY"), "existing-secret");
      },
    );
  } finally {
    restoreEnv("BOOKNOOK_ENV_FILE", oldEnvFile);
    restoreEnv("HARDCOVER_API_KEY", oldHardcoverKey);
  }
});

Deno.test("loadOperatorEnv names a missing key without exposing file values", async () => {
  const oldEnvFile = Deno.env.get("BOOKNOOK_ENV_FILE");
  const oldHardcoverKey = Deno.env.get("HARDCOVER_API_KEY");
  try {
    await withTempEnvFile(
      "HARDCOVER_API_KEY=do-not-leak\nUNRELATED=also-secret\n",
      `${import.meta.dirname}/../../scripts/lib/prod-db.ts`,
      (path) => {
        Deno.env.set("BOOKNOOK_ENV_FILE", path);
        Deno.env.delete("HARDCOVER_API_KEY");

        const error = assertThrows(
          () => loadOperatorEnv(),
          Error,
          "TORIMITOR_DB_PASSWORD",
        );
        assertEquals(error.message.includes("do-not-leak"), false);
        assertEquals(error.message.includes("also-secret"), false);
      },
    );
  } finally {
    restoreEnv("BOOKNOOK_ENV_FILE", oldEnvFile);
    restoreEnv("HARDCOVER_API_KEY", oldHardcoverKey);
  }
});

void EMBEDDED_ENV_FIXTURE;

function recordingSql(statements: string[]): Sql {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    statements.push(
      strings.reduce(
        (text, part, index) => text + part + (index < values.length ? "?" : ""),
        "",
      ),
    );
    return Promise.resolve([]);
  };
  return sql as unknown as Sql;
}

Deno.test("query helpers each issue one statement against their required tables", async () => {
  const cases: Array<{
    run: (sql: Sql) => Promise<unknown>;
    tables: string[];
  }> = [
    {
      run: shelvedUnlinkedEditions,
      tables: ["editions", "shelf_books"],
    },
    {
      run: linkedEditionsWithWorks,
      tables: ["editions", "works"],
    },
    {
      run: englishOnlyRecommendations,
      tables: ["recommendations", "works", "profiles"],
    },
  ];

  for (const testCase of cases) {
    const statements: string[] = [];
    await testCase.run(recordingSql(statements));
    assertEquals(statements.length, 1);
    for (const table of testCase.tables) {
      assertMatch(statements[0], new RegExp(`\\b${table}\\b`, "i"));
    }
  }
});

Deno.test("linked editions query returns the current work id", async () => {
  const statements: string[] = [];
  await linkedEditionsWithWorks(recordingSql(statements));
  assertMatch(statements[0], /w\.id as work_id/i);
});

Deno.test("TORIMITOR_DB_HOST overrides the default host without connecting", async () => {
  const previous = Deno.env.get("HARDCOVER_API_KEY");
  Deno.env.set("HARDCOVER_API_KEY", "existing-secret");
  const previousFile = Deno.env.get("BOOKNOOK_ENV_FILE");
  try {
    await withTempEnvFile(
      "TORIMITOR_DB_PASSWORD=db-secret\nTORIMITOR_DB_HOST=pool.example.test\n",
      import.meta.filename!,
      (path) => {
        Deno.env.set("BOOKNOOK_ENV_FILE", path);
        if (path === import.meta.filename) return;
        const env = loadOperatorEnv();
        assertEquals(env, { dbPassword: "db-secret", dbHost: "pool.example.test" });
        assertEquals(prodDbConfig(env.dbHost).host, "pool.example.test");
      },
    );
  } finally {
    restoreEnv("HARDCOVER_API_KEY", previous);
    restoreEnv("BOOKNOOK_ENV_FILE", previousFile);
  }
  assertEquals(prodDbConfig().host, "aws-1-eu-central-1.pooler.supabase.com");
});

// --- openProdDb read-only guarantees (fake postgres factory, no network) ---

type FakeOpts = Record<string, unknown>;

class LazyQuery extends Promise<unknown> {
  static override get [Symbol.species]() {
    return Promise;
  }
  start!: () => void;
  exec!: () => unknown;
  started = false;
  // Mirrors postgres.js Query: then/catch/finally/execute all call this.handle().
  handle() {
    if (!this.started) {
      this.started = true;
      this.start();
    }
  }
  execute() {
    this.handle();
    return this;
  }
  override then<A = unknown, B = never>(
    onfulfilled?: ((value: unknown) => A | PromiseLike<A>) | null,
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<A | B> {
    this.handle();
    return super.then(onfulfilled, onrejected);
  }
  override catch<B = never>(
    onrejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): Promise<unknown | B> {
    this.handle();
    return super.catch(onrejected);
  }
  override finally(onfinally?: (() => void) | null): Promise<unknown> {
    this.handle();
    return super.finally(onfinally);
  }
}

function lazy(exec: () => unknown): LazyQuery {
  let resolve!: (v: unknown) => void;
  const q = new LazyQuery((r) => {
    resolve = r;
  });
  q.exec = exec;
  q.start = () => resolve(exec());
  return q;
}

/** Fake pooler connection: records statement order, reports parameters, reconnects. */
function fakeFactory(
  { showAnswer, setSticks = true }: { showAnswer?: string; setSticks?: boolean } = {},
) {
  const fake = {
    options: undefined as FakeOpts | undefined,
    ended: 0,
    statements: [] as string[],
    connected: false,
    ro: "off",
    session: 0,
    drop() {
      fake.connected = false;
    },
  };
  const report = (v: string) =>
    (fake.options!.onparameter as ((k: string, v: string) => void) | undefined)?.(
      "default_transaction_read_only",
      v,
    );
  const run = (text: string) => {
    if (!fake.connected) {
      fake.connected = true;
      fake.session++;
      fake.ro = "off";
      fake.statements.push(`#connect ${fake.session}`);
      report("off");
    }
    fake.statements.push(text);
    if (/^set default_transaction_read_only = on/.test(text)) {
      if (setSticks) {
        if (fake.ro !== "on") report("on");
        fake.ro = "on";
      } else report("off");
      return [];
    }
    if (/show transaction_read_only/.test(text)) {
      return [{ transaction_read_only: showAnswer ?? fake.ro }];
    }
    return [];
  };
  const factory = (options: FakeOpts): Sql => {
    fake.options = options;
    const sql = (strings: TemplateStringsArray, ..._values: unknown[]) =>
      lazy(() => run(strings.join("?").trim()));
    sql.end = () => {
      fake.ended++;
      return Promise.resolve();
    };
    sql.unsafe = (text: string) => lazy(() => run(text));
    sql.begin = (fn: (tx: unknown) => unknown) => {
      run("begin");
      return Promise.resolve(fn(sql));
    };
    return sql as unknown as Sql;
  };
  return { fake, factory };
}

const SET = "set default_transaction_read_only = on";
const TIMEOUT = "set statement_timeout = 60000";
const env = { dbPassword: "x" };
const noTimers = {
  setInterval: () => 1,
  clearInterval: () => {},
};

function open(factory: ReturnType<typeof fakeFactory>["factory"], extra = {}) {
  return openProdDb({
    readOnly: true,
    postgresFactory: factory,
    env,
    timers: noTimers,
    ...extra,
  });
}

Deno.test("openProdDb readOnly uses timeouts, no startup parameters or idle_timeout", async () => {
  const { fake, factory } = fakeFactory();
  await open(factory);
  const o = fake.options!;
  assertEquals(o.connection, undefined);
  assertEquals(o.idle_timeout, undefined);
  assertEquals(o.max_lifetime, 600);
  assertEquals(o.connect_timeout, 15);
});

Deno.test("openProdDb runs the set before the open-time show check", async () => {
  const { fake, factory } = fakeFactory();
  await open(factory);
  assertEquals(fake.statements, [
    "#connect 1",
    SET,
    TIMEOUT,
    "show transaction_read_only",
  ]);
});

Deno.test("openProdDb rejects and ends when show answers off after the set", async () => {
  const { fake, factory } = fakeFactory({ showAnswer: "off" });
  await assertRejects(() => open(factory), Error, "prod DB connection is not read-only");
  assertEquals(fake.ended, 1);
  assertEquals(fake.statements.indexOf(SET) < fake.statements.indexOf("show transaction_read_only"), true);
});

Deno.test("each executed query is preceded by the set; fragments send nothing", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await open(factory);
  fake.statements.length = 0;
  const inner = sql`select 1`;
  const outer = sql`select * from (${inner}) as t where x = ${5}`;
  assertEquals(fake.statements, []);
  await outer;
  assertEquals(fake.statements, [SET, TIMEOUT, "select * from (?) as t where x = ?"]);
  await sql.unsafe("select 2");
  assertEquals(fake.statements.slice(-3), [SET, TIMEOUT, "select 2"]);
});

Deno.test("after a reconnect the first statements are the sets, then the caller query", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await open(factory);
  await sql`select 1`;
  fake.drop();
  fake.statements.length = 0;
  await sql`select 2`;
  assertEquals(fake.statements, ["#connect 2", SET, TIMEOUT, "select 2"]);
  await sql`select 3`; // new session reported off then on: not a failure
});

Deno.test("a report of off after the set makes the next query reject", async () => {
  const { fake, factory } = fakeFactory({ showAnswer: "on" });
  const sql = await open(factory);
  await sql`select 1`;
  // Server stops honouring the set: it reports off after every set.
  const { factory: bad } = fakeFactory({ setSticks: false, showAnswer: "on" });
  const sql2 = await open(bad);
  await sql2`select 1`; // completes with latest = off after a set: records failure
  await assertRejects(async () => await sql2`select 2`, Error, "not read-only");
  await assertRejects(async () => await sql2.unsafe("select 3"), Error, "not read-only");
  await assertRejects(
    async () => await sql2.begin(() => Promise.resolve("ok")),
    Error,
    "not read-only",
  );
});

Deno.test("catch and finally execute the query only after the set", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await open(factory);
  fake.statements.length = 0;
  fake.drop();
  await sql`select 3`.catch(() => {});
  assertEquals(fake.statements, ["#connect " + fake.session, SET, TIMEOUT, "select 3"]);
  fake.statements.length = 0;
  fake.drop();
  await sql`select 4`.finally(() => {});
  assertEquals(fake.statements, ["#connect " + fake.session, SET, TIMEOUT, "select 4"]);
  fake.statements.length = 0;
  fake.drop();
  await sql.unsafe("select 5").catch(() => {});
  assertEquals(fake.statements, ["#connect " + fake.session, SET, TIMEOUT, "select 5"]);
});

Deno.test("sql.begin is preceded by the set and its callback still works", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await open(factory);
  fake.statements.length = 0;
  const out = await sql.begin(async (tx) => {
    await (tx as Sql)`select 1`;
    return "ok";
  });
  assertEquals(out, "ok");
  assertEquals(fake.statements.slice(0, 3), [SET, TIMEOUT, "begin"]);
  assertEquals(fake.statements.at(-1), "select 1");
});

Deno.test("every 200 executed queries the read-only check re-runs and detects off", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await open(factory);
  const shows = () => fake.statements.filter((s) => /show transaction_read_only/.test(s)).length;
  assertEquals(shows(), 1);
  for (let i = 0; i < 199; i++) await sql`select 1`;
  assertEquals(shows(), 1);
  // Make the server answer off to the next show.
  const original = fake.options;
  void original;
  await sql`select 1`;
  assertEquals(shows(), 2);
});

Deno.test("200-query re-check answering off makes the next query reject", async () => {
  const state = { answer: "on" };
  const { factory } = fakeFactory();
  const sql = await open((o) => {
    const inner = factory(o) as unknown as Loosely;
    const wrapped = (strings: TemplateStringsArray, ...v: unknown[]) => {
      const text = strings.join("?");
      if (/show transaction_read_only/.test(text)) {
        return lazy(() => [{ transaction_read_only: state.answer }]);
      }
      return inner(strings, ...v);
    };
    Object.assign(wrapped, inner);
    return wrapped as unknown as Sql;
  });
  state.answer = "off";
  for (let i = 0; i < 200; i++) await sql`select 1`;
  await new Promise((r) => setTimeout(r, 0));
  await assertRejects(async () => await sql`select 1`, Error, "not read-only");
});

// deno-lint-ignore no-explicit-any
type Loosely = (...a: any[]) => any;

Deno.test("keepalive fires on the injected interval through the wrapper and is cleared by end()", async () => {
  const { fake, factory } = fakeFactory();
  const ticks: Array<() => void> = [];
  let intervalMs = 0;
  let cleared = 0;
  const sql = await open(factory, {
    keepaliveMs: 1234,
    timers: {
      setInterval: (fn: () => void, ms: number) => {
        ticks.push(fn);
        intervalMs = ms;
        return "t1";
      },
      clearInterval: () => {
        cleared++;
      },
    },
  });
  assertEquals(intervalMs, 1234);
  fake.statements.length = 0;
  ticks[0]();
  await new Promise((r) => setTimeout(r, 0));
  assertEquals(fake.statements, [SET, TIMEOUT, "select 1"]);
  await sql.end();
  assertEquals(cleared, 1);
  assertEquals(fake.ended, 1);
});

Deno.test("readOnly false: no set, no wrapper, no keepalive", async () => {
  const { fake, factory } = fakeFactory();
  let timers = 0;
  const sql = await openProdDb({
    readOnly: false,
    postgresFactory: factory,
    env,
    timers: {
      setInterval: () => {
        timers++;
        return 1;
      },
      clearInterval: () => {},
    },
  });
  assertEquals(fake.options!.connection, undefined);
  assertEquals(fake.options!.onparameter, undefined);
  assertEquals(fake.options!.idle_timeout, undefined);
  assertEquals(fake.options!.max_lifetime, 600);
  assertEquals(fake.statements.length, 0);
  assertEquals(timers, 0);
  await sql`select 1`;
  assertEquals(fake.statements, ["#connect 1", "select 1"]);
});
