import postgres, { type Sql } from "npm:postgres@3.4.5";

const PROD_DB = {
  host: "aws-1-eu-central-1.pooler.supabase.com",
  port: 5432,
  user: "postgres.zheosjpootcwvuazwjzh",
  database: "postgres",
} as const;

function parseEnvValue(raw: string): string {
  const value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    return value.slice(1, -1);
  }
  return value;
}

export function readEnvFile(path: string): Record<string, string> {
  const values: Record<string, string> = {};
  const text = Deno.readTextFileSync(path);

  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const equals = trimmed.indexOf("=");
    if (equals < 1) continue;

    const key = trimmed.slice(0, equals).trim();
    if (!key) continue;
    values[key] = parseEnvValue(trimmed.slice(equals + 1));
  }

  return values;
}

export type OperatorEnv = {
  dbPassword: string;
  dbHost?: string;
  readerUser?: string;
  readerPassword?: string;
};

export function loadOperatorEnv(): OperatorEnv {
  const envFile = Deno.env.get("BOOKNOOK_ENV_FILE")?.trim();
  if (!envFile) {
    throw new Error("BOOKNOOK_ENV_FILE is missing.");
  }

  let values: Record<string, string>;
  try {
    values = readEnvFile(envFile);
  } catch {
    throw new Error("BOOKNOOK_ENV_FILE could not be read.");
  }

  const dbPassword = values.TORIMITOR_DB_PASSWORD?.trim();
  if (!dbPassword) {
    throw new Error("TORIMITOR_DB_PASSWORD is missing from BOOKNOOK_ENV_FILE.");
  }

  if (!Deno.env.get("HARDCOVER_API_KEY")?.trim()) {
    const hardcoverApiKey = values.HARDCOVER_API_KEY?.trim();
    if (!hardcoverApiKey) {
      throw new Error("HARDCOVER_API_KEY is missing from BOOKNOOK_ENV_FILE.");
    }
    Deno.env.set("HARDCOVER_API_KEY", hardcoverApiKey);
  }

  const dbHost = values.TORIMITOR_DB_HOST?.trim();
  const result: OperatorEnv = dbHost ? { dbPassword, dbHost } : { dbPassword };
  const readerUser = values.BOOKNOOK_READER_USER?.trim();
  const readerPassword = values.BOOKNOOK_READER_PASSWORD?.trim();
  if (readerUser && readerPassword) {
    result.readerUser = readerUser;
    result.readerPassword = readerPassword;
  }
  return result;
}

export function prodDbConfig(dbHost?: string) {
  return { ...PROD_DB, host: dbHost || PROD_DB.host };
}

const NOT_READ_ONLY = "prod DB connection is not read-only";
const RECHECK_EVERY = 200;
const READER_CHECK_FAILED = "prod DB reader check failed";
const NO_READER_NOTE = "prod-db: no reader credentials, using admin with read-only guard";
let noReaderNoted = false;

/** Test hook: forget that the no-reader stderr note was written. */
export function resetReaderNoteForTests(): void {
  noReaderNoted = false;
}

async function readerIdentityOk(sql: Sql, readerUser: string): Promise<boolean> {
  const rows = await sql`select current_user as u, has_table_privilege(current_user, 'public.works', 'insert') or has_table_privilege(current_user, 'public.works', 'update') or has_table_privilege(current_user, 'public.works', 'delete') as can_write`;
  const row = rows[0] as Record<string, unknown> | undefined;
  return row?.u === readerUser.split(".")[0] && row?.can_write === false;
}

function redact(error: unknown, secrets: (string | undefined)[]): unknown {
  if (!(error instanceof Error)) return error;
  let message = error.message;
  let changed = false;
  for (const secret of secrets) {
    if (secret && message.includes(secret)) {
      message = message.split(secret).join("***");
      changed = true;
    }
  }
  return changed ? new Error(message) : error;
}

type PostgresFactory = (options: Record<string, unknown>) => Sql;

async function readOnlyIsOn(sql: Sql): Promise<boolean> {
  const rows = await sql`show transaction_read_only`;
  return (rows[0] as Record<string, unknown> | undefined)
    ?.transaction_read_only === "on";
}

// deno-lint-ignore no-explicit-any
type Loose = Record<string, any>;

export const KEEPALIVE_MS = 20_000;
/** Lowest idle-in-transaction timeout the read-only role may have.
 * The keepalive must stay well below it. */
export const READER_IDLE_TIMEOUT_FLOOR_MS = 60_000;
const ENTRY_POINTS = [
  "handle",
  "then",
  "catch",
  "finally",
  "execute",
  "values",
  "raw",
  "cursor",
  "forEach",
  "describe",
];

type Timers = {
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (id: unknown) => void;
};

type GuardState = {
  failed: boolean;
  /** Latest reported default_transaction_read_only. */
  latest: string | undefined;
  /** A `set` has been sent on this session. */
  setSent: boolean;
};

/**
 * Wraps `sql` so every *executed* top-level query (then/execute/values/raw/
 * cursor/forEach/describe, `unsafe`, `begin`) is preceded by
 * `set default_transaction_read_only = on` and `set statement_timeout`, queued
 * in the same tick (max: 1), so a reconnected session is read-only before the
 * caller's query. Fragments are never executed, so they send nothing. The
 * `set`s and check queries use the raw `sql` and do not recurse.
 */
function guardReadOnly(
  sql: Sql,
  state: GuardState,
  statementTimeoutMs: number,
  keepaliveMs: number,
  timers: Timers,
): Sql {
  let count = 0;
  const run = (q: unknown): Promise<unknown> => {
    const query = q as Loose;
    if (typeof query.execute === "function") query.execute();
    return Promise.resolve(query as PromiseLike<unknown>).then(() => {}, () => {
      state.failed = true;
    });
  };
  const sendSet = () => {
    state.setSent = true;
    run(sql`set default_transaction_read_only = on`);
    run(sql.unsafe(`set statement_timeout = ${Math.trunc(statementTimeoutMs)}`));
  };
  const done = () => {
    if (state.latest === "off" && state.setSent) state.failed = true;
  };
  const check = () => {
    if (state.failed) throw new Error(NOT_READ_ONLY);
  };
  const onExecute = () => {
    sendSet();
    if (++count % RECHECK_EVERY === 0) {
      readOnlyIsOn(sql).then(
        (ok) => {
          if (!ok) state.failed = true;
        },
        () => {},
      );
    }
  };
  const instrument = (q: unknown): unknown => {
    const query = q as Loose;
    if (!query || typeof query.then !== "function" || typeof query.execute !== "function") {
      return q;
    }
    let fired = false;
    const fire = () => {
      if (fired) return;
      fired = true;
      onExecute();
      // Observe completion without triggering execution.
      Promise.prototype.then.call(query as Promise<unknown>, done, done);
    };
    for (const name of ENTRY_POINTS) {
      const orig = query[name];
      if (typeof orig !== "function") continue;
      Object.defineProperty(query, name, {
        configurable: true,
        writable: true,
        value: (...args: unknown[]) => {
          fire();
          return orig.apply(query, args);
        },
      });
    }
    return q;
  };

  let timer: unknown;
  const stopKeepalive = () => {
    if (timer !== undefined) timers.clearInterval(timer);
    timer = undefined;
  };
  const guardedMethods = new Map<string | symbol, unknown>();
  const proxy: Sql = new Proxy(sql, {
    apply(target, thisArg, args) {
      check();
      return instrument(Reflect.apply(target, thisArg, args));
    },
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      if (prop === "unsafe" || prop === "begin" || prop === "end") {
        if (!guardedMethods.has(prop)) {
          guardedMethods.set(prop, (...args: unknown[]) => {
            if (prop === "end") {
              stopKeepalive();
              return Reflect.apply(value, target, args);
            }
            check();
            if (prop === "unsafe") return instrument(Reflect.apply(value, target, args));
            onExecute();
            const result = Reflect.apply(value, target, args);
            Promise.prototype.then.call(result as Promise<unknown>, done, done);
            return result;
          });
        }
        return guardedMethods.get(prop);
      }
      return value;
    },
  });

  timer = timers.setInterval(() => {
    try {
      (proxy`select 1` as unknown as PromiseLike<unknown>).then(() => {}, () => {});
    } catch {
      // failed flag already set; the next caller query reports it.
    }
  }, keepaliveMs);
  const unref = (globalThis as Loose).Deno?.unrefTimer;
  if (typeof timer === "number" && typeof unref === "function") unref(timer);
  return proxy;
}

export async function openProdDb(
  { readOnly = true, statementTimeoutMs = 60000, postgresFactory, env, keepaliveMs, timers, stderr }: {
    readOnly?: boolean;
    statementTimeoutMs?: number;
    postgresFactory?: PostgresFactory;
    /** Test hook: skips reading BOOKNOOK_ENV_FILE. */
    env?: OperatorEnv;
    /** Test hook: writer for the one-line no-reader note. */
    stderr?: (line: string) => void;
    /** Test hooks for the keepalive. */
    keepaliveMs?: number;
    timers?: Timers;
  } = {},
): Promise<Sql> {
  const { dbPassword, dbHost, readerUser, readerPassword } = env ?? loadOperatorEnv();
  const useReader = readOnly && !!readerUser?.trim() && !!readerPassword?.trim();
  if (readOnly && !useReader) {
    if (Deno.env.get("BOOKNOOK_REQUIRE_READER") === "1") {
      throw new Error("reader credentials required (BOOKNOOK_REQUIRE_READER=1)");
    }
    if (!noReaderNoted) {
      noReaderNoted = true;
      (stderr ?? ((line: string) => console.error(line)))(NO_READER_NOTE);
    }
  }
  const state: GuardState = { failed: false, latest: undefined, setSent: false };
  const options: Record<string, unknown> = {
    ...prodDbConfig(dbHost),
    ...(useReader ? { user: readerUser, password: readerPassword } : { password: dbPassword }),
    ssl: "require",
    max: 1,
    max_lifetime: 600,
    connect_timeout: 15,
  };
  if (readOnly) {
    options.onparameter = (key: string, value: string) => {
      if (key === "default_transaction_read_only") state.latest = value;
    };
  }
  const sql = (postgresFactory ??
    (postgres as unknown as PostgresFactory))(options);

  if (!readOnly) return sql;

  try {
    // First set (queued ahead of the show) before the open-time check.
    state.setSent = true;
    for (
      const q of [
        sql`set default_transaction_read_only = on`,
        sql.unsafe(`set statement_timeout = ${Math.trunc(statementTimeoutMs)}`),
      ] as unknown as Loose[]
    ) {
      q.execute?.();
      Promise.resolve(q as PromiseLike<unknown>).then(() => {}, () => {
        state.failed = true;
      });
    }
    if (!(await readOnlyIsOn(sql))) throw new Error(NOT_READ_ONLY);
    if (state.failed) throw new Error(NOT_READ_ONLY);
    if (useReader) {
      let ok = false;
      try {
        ok = await readerIdentityOk(sql, readerUser!);
      } catch {
        ok = false;
      }
      if (!ok) throw new Error(READER_CHECK_FAILED);
    }
  } catch (error) {
    try {
      await sql.end();
    } catch {
      // original error wins
    }
    throw redact(error, [readerPassword, dbPassword]);
  }

  return guardReadOnly(sql, state, statementTimeoutMs, keepaliveMs ?? KEEPALIVE_MS, timers ?? {
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (id) => clearInterval(id as number),
  });
}

/**
 * The shared in-use population: rows of (work_id, source) where source is
 * "shelf", "rec" (non-dismissed recommendation) or "genre". A work may appear
 * under several sources. Usable as a subquery: `(${inUseWorkIds(sql)}) as used`.
 */
export function inUseWorkIds(sql: Sql) {
  return sql`
    select e.work_id, 'shelf'::text as source
    from public.shelf_books as sb
    inner join public.editions as e on e.simania_id = sb.simania_id
    where e.work_id is not null
    union all
    select r.work_id, 'rec'::text as source
    from public.recommendations as r
    where r.work_id is not null and r.dismissed = false
    union all
    select g.work_id, 'genre'::text as source
    from public.genre_recommendations as g
    where g.work_id is not null
  `;
}

export const IN_USE_SOURCES = ["shelf", "rec", "genre"] as const;

/** Distinct works per source, from rows carrying `sources`. */
export function inUseBySource(
  works: { sources?: string[] | null }[],
): Record<(typeof IN_USE_SOURCES)[number], number> {
  const counts = { shelf: 0, rec: 0, genre: 0 };
  for (const work of works) {
    for (const source of new Set(work.sources ?? [])) {
      if (source in counts) counts[source as keyof typeof counts]++;
    }
  }
  return counts;
}

export function shelvedUnlinkedEditions(sql: Sql) {
  return sql`
    select distinct
      e.simania_id,
      e.title,
      e.author,
      e.translator
    from public.editions as e
    inner join public.shelf_books as sb on sb.simania_id = e.simania_id
    where e.simania_id > 0
      and e.work_id is null
    order by e.simania_id
  `;
}

export function linkedEditionsWithWorks(sql: Sql) {
  return sql`
    select
      e.simania_id,
      w.id as work_id,
      e.title,
      e.author,
      w.hardcover_id,
      w.original_title,
      w.original_authors
    from public.editions as e
    inner join public.works as w on w.id = e.work_id
    where e.simania_id > 0
      and e.work_id is not null
    order by e.simania_id
  `;
}

export function englishOnlyRecommendations(sql: Sql) {
  return sql`
    select
      p.display_name,
      r.work_id,
      w.hardcover_id,
      w.original_title,
      w.original_authors
    from public.recommendations as r
    inner join public.works as w on w.id = r.work_id
    inner join public.profiles as p on p.id = r.user_id
    where r.dismissed = false
      and r.simania_id is null
  `;
}

export function fallbackPopulationRows(sql: Sql) {
  return sql`
    select
      source,
      user_id,
      display_name,
      work_id,
      hardcover_id,
      original_title,
      original_authors
    from (
      select
        'recommendations'::text as source,
        r.user_id,
        p.display_name,
        r.work_id,
        w.hardcover_id,
        w.original_title,
        w.original_authors
      from public.recommendations as r
      inner join public.works as w on w.id = r.work_id
      inner join public.profiles as p on p.id = r.user_id
      where r.dismissed = false
        and r.simania_id is null

      union all

      select
        'genre_recommendations'::text as source,
        g.user_id,
        p.display_name,
        g.work_id,
        w.hardcover_id,
        w.original_title,
        w.original_authors
      from public.genre_recommendations as g
      inner join public.works as w on w.id = g.work_id
      inner join public.profiles as p on p.id = g.user_id
      where g.simania_id is null
    ) as population
    order by original_title, work_id, user_id, source
  `;
}
