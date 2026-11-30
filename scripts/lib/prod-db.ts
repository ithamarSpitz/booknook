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

export function loadOperatorEnv(): { dbPassword: string; dbHost?: string } {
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
  return dbHost ? { dbPassword, dbHost } : { dbPassword };
}

export function prodDbConfig(dbHost?: string) {
  return { ...PROD_DB, host: dbHost || PROD_DB.host };
}

const NOT_READ_ONLY = "prod DB connection is not read-only";
const RECHECK_EVERY = 200;

type PostgresFactory = (options: Record<string, unknown>) => Sql;

async function readOnlyIsOn(sql: Sql): Promise<boolean> {
  const rows = await sql`show transaction_read_only`;
  return (rows[0] as Record<string, unknown> | undefined)
    ?.transaction_read_only === "on";
}

/**
 * Wraps `sql` so every top-level call first checks the recorded failure flag
 * and, every RECHECK_EVERY calls, queues a `show transaction_read_only` ahead
 * of the caller's query on the same connection (max: 1). A failed re-check
 * makes the next call throw. Calls are never awaited here, so fragments stay lazy.
 */
function guardReadOnly(sql: Sql, state: { failed: boolean }): Sql {
  let count = 0;
  const check = () => {
    if (state.failed) throw new Error(NOT_READ_ONLY);
    if (++count % RECHECK_EVERY === 0) {
      readOnlyIsOn(sql).then(
        (ok) => {
          if (!ok) state.failed = true;
        },
        () => {},
      );
    }
  };
  // `unsafe` and `begin` are queries too: guard and count them like templates.
  const guarded = new Map<string | symbol, unknown>();
  return new Proxy(sql, {
    apply(target, thisArg, args) {
      check();
      return Reflect.apply(target, thisArg, args);
    },
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if ((prop === "unsafe" || prop === "begin") && typeof value === "function") {
        if (!guarded.has(prop)) {
          guarded.set(prop, (...args: unknown[]) => {
            check();
            return Reflect.apply(value, target, args);
          });
        }
        return guarded.get(prop);
      }
      return value;
    },
  });
}

export async function openProdDb(
  { readOnly = true, statementTimeoutMs = 60000, postgresFactory, env }: {
    readOnly?: boolean;
    statementTimeoutMs?: number;
    postgresFactory?: PostgresFactory;
    /** Test hook: skips reading BOOKNOOK_ENV_FILE. */
    env?: { dbPassword: string; dbHost?: string };
  } = {},
): Promise<Sql> {
  const { dbPassword, dbHost } = env ?? loadOperatorEnv();
  const state = { failed: false };
  const options: Record<string, unknown> = {
    ...prodDbConfig(dbHost),
    password: dbPassword,
    ssl: "require",
    max: 1,
    idle_timeout: 30,
    max_lifetime: 600,
    connect_timeout: 15,
  };
  if (readOnly) {
    options.connection = {
      default_transaction_read_only: "on",
      statement_timeout: String(statementTimeoutMs),
    };
    options.onparameter = (key: string, value: string) => {
      if (key === "default_transaction_read_only" && value !== "on") {
        state.failed = true;
      }
    };
  }
  const sql = (postgresFactory ??
    (postgres as unknown as PostgresFactory))(options);

  if (!readOnly) return sql;

  try {
    if (!(await readOnlyIsOn(sql))) throw new Error(NOT_READ_ONLY);
    await sql`set default_transaction_read_only = on`;
  } catch (error) {
    await sql.end();
    throw error;
  }

  return guardReadOnly(sql, state);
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
