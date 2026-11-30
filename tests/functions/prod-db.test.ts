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

function fakeFactory(initial = "on") {
  const fake = {
    options: undefined as FakeOpts | undefined,
    value: initial,
    ended: 0,
    statements: [] as string[],
  };
  const factory = (options: FakeOpts): Sql => {
    fake.options = options;
    const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join("?");
      fake.statements.push(text);
      if (/show transaction_read_only/.test(text)) {
        return Promise.resolve([{ transaction_read_only: fake.value }]);
      }
      return Promise.resolve(values.length ? [values] : []);
    };
    sql.end = () => {
      fake.ended++;
      return Promise.resolve();
    };
    sql.unsafe = (text: string) => {
      fake.statements.push(text);
      if (/show transaction_read_only/.test(text)) {
        return Promise.resolve([{ transaction_read_only: fake.value }]);
      }
      return Promise.resolve([]);
    };
    sql.begin = async (fn: (tx: unknown) => unknown) => await fn(sql);
    return sql as unknown as Sql;
  };
  return { fake, factory };
}

function withDbEnv<T>(run: () => Promise<T>): Promise<T> {
  return run();
}

Deno.test("openProdDb readOnly passes per-connection parameters and timeouts", async () => {
  await withDbEnv(async () => {
    const { fake, factory } = fakeFactory();
    await openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } });
    const o = fake.options!;
    assertEquals(
      (o.connection as Record<string, string>).default_transaction_read_only,
      "on",
    );
    assertEquals((o.connection as Record<string, string>).statement_timeout, "60000");
    assertEquals(o.idle_timeout, 30);
    assertEquals(o.max_lifetime, 600);
    assertEquals(o.connect_timeout, 15);
  });
});

Deno.test("openProdDb rejects and ends when the server is not read-only", async () => {
  await withDbEnv(async () => {
    const { fake, factory } = fakeFactory("off");
    await assertRejects(
      () => openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } }),
      Error,
      "prod DB connection is not read-only",
    );
    assertEquals(fake.ended, 1);
  });
});

Deno.test("onparameter reporting off makes the next query reject", async () => {
  await withDbEnv(async () => {
    const { fake, factory } = fakeFactory();
    const sql = await openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } });
    await sql`select 1`;
    (fake.options!.onparameter as (k: string, v: string) => void)(
      "default_transaction_read_only",
      "off",
    );
    await assertRejects(
      async () => await sql`select 2`,
      Error,
      "not read-only",
    );
  });
});

Deno.test("every 200 queries the read-only check re-runs and detects off", async () => {
  await withDbEnv(async () => {
    const { fake, factory } = fakeFactory();
    const sql = await openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } });
    const shows = () =>
      fake.statements.filter((s) => /show transaction_read_only/.test(s)).length;
    assertEquals(shows(), 1);
    fake.value = "off";
    for (let i = 0; i < 199; i++) await sql`select 1`;
    assertEquals(shows(), 1);
    await sql`select 1`; // 200th triggers the re-check
    assertEquals(shows(), 2);
    await new Promise((r) => setTimeout(r, 0));
    await assertRejects(
      async () => await sql`select 1`,
      Error,
      "not read-only",
    );
  });
});

Deno.test("readOnly false sets no read-only parameter and runs no check", async () => {
  await withDbEnv(async () => {
    const { fake, factory } = fakeFactory("off");
    const sql = await openProdDb({ readOnly: false, postgresFactory: factory, env: { dbPassword: "x" } });
    assertEquals(fake.options!.connection, undefined);
    assertEquals(fake.options!.onparameter, undefined);
    assertEquals(fake.statements.length, 0);
    assertEquals(sql.end === undefined, false);
  });
});

Deno.test("nested fragments work through the read-only wrapper", async () => {
  await withDbEnv(async () => {
    const { factory } = fakeFactory();
    const sql = await openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } });
    const inner = sql`select 1`;
    const rows = await sql`select * from (${inner}) as t where x = ${5}`;
    assertEquals(rows.length, 1);
    await sql.end();
  });
});

Deno.test("unsafe and begin are guarded after onparameter reports off", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } });
  assertEquals(await sql.begin(() => Promise.resolve("ok")), "ok");
  await sql.unsafe("select 1");
  (fake.options!.onparameter as (k: string, v: string) => void)(
    "default_transaction_read_only",
    "off",
  );
  await assertRejects(async () => await sql.unsafe("select 1"), Error, "not read-only");
  await assertRejects(
    async () => await sql.begin(() => Promise.resolve("ok")),
    Error,
    "not read-only",
  );
});

Deno.test("unsafe calls count toward the 200-query re-check", async () => {
  const { fake, factory } = fakeFactory();
  const sql = await openProdDb({ readOnly: true, postgresFactory: factory, env: { dbPassword: "x" } });
  fake.value = "off";
  for (let i = 0; i < 200; i++) await sql.unsafe("select 1");
  await new Promise((r) => setTimeout(r, 0));
  await assertRejects(async () => await sql.unsafe("select 1"), Error, "not read-only");
});
