import type { Sql } from "npm:postgres@3.4.5";
import type { ResolveStatus } from "../supabase/functions/_shared/types.ts";
import { openProdDb } from "./lib/prod-db.ts";
import { runDefaults as relinkDefaults } from "./relink.ts";

const USAGE = "Usage: relink:revert --run <run_id> [--apply]";

export interface LinkChange {
  id: number;
  simania_id: number;
  work_id_before: string | null;
  work_id_after: string | null;
  status_before: ResolveStatus;
  status_after: ResolveStatus;
  matcher_version: number;
  created_at: string;
}

type EnvReader = { get(name: string): string | undefined };

export interface RevertDeps {
  env: EnvReader;
  openProdDb: typeof openProdDb;
  connectLive: (
    credentials: { user: string; password: string },
  ) => Promise<Sql>;
  loadChanges: (sql: Sql, runId: string) => Promise<LinkChange[]>;
  applyChanges: (
    sql: Sql,
    runId: string,
    revertRunId: string,
    rows: LinkChange[],
  ) => Promise<void>;
  runId: () => string;
  log: (message: string) => void;
  error: (message: string) => void;
}

export function parseArgs(
  args: string[],
): { runId: string; apply: boolean } | null {
  let runId: string | null = null;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--run" && runId === null && args[i + 1]?.trim()) {
      runId = args[++i];
    } else if (args[i] === "--apply" && !apply) apply = true;
    else return null;
  }
  return runId ? { runId, apply } : null;
}

export function loadChanges(sql: Sql, runId: string): Promise<LinkChange[]> {
  return sql<LinkChange[]>`
    select id, simania_id, work_id_before, work_id_after, status_before,
      status_after, matcher_version, created_at
    from public.link_changes
    where run_id = ${runId}
    order by created_at desc, id desc
  `;
}

function inverseAction(row: LinkChange): "link" | "unlink" | "relink" {
  if (row.work_id_before === null && row.work_id_after !== null) {
    return "unlink";
  }
  if (row.work_id_before !== null && row.work_id_after === null) return "link";
  return "relink";
}

export async function applyChanges(
  sql: Sql,
  runId: string,
  revertRunId: string,
  rows: LinkChange[],
): Promise<void> {
  await sql.begin(async (tx) => {
    for (const row of rows) {
      const updated = await tx`
        update public.editions set work_id = ${row.work_id_before},
          resolve_status = ${row.status_before}, resolved_at = now()
        where simania_id = ${row.simania_id}
          and work_id is not distinct from ${row.work_id_after}
          and resolve_status = ${row.status_after}
      `;
      if (updated.count !== 1) {
        throw new Error(`stale revert row for edition ${row.simania_id}`);
      }
      await tx`
        insert into public.link_changes (
          simania_id, work_id_before, work_id_after, status_before, status_after,
          action, rule, route, evidence, matcher_version, run_id
        ) values (
          ${row.simania_id}, ${row.work_id_after}, ${row.work_id_before},
          ${row.status_after}, ${row.status_before}, ${inverseAction(row)},
          ${`revert:${runId}`}, null, ${
        tx.json({ reverted_change_id: row.id })
      },
          ${row.matcher_version}, ${revertRunId}
        )
      `;
    }
  });
}

export const revertDefaults: RevertDeps = {
  env: Deno.env,
  openProdDb,
  connectLive: relinkDefaults.connectLive,
  loadChanges,
  applyChanges,
  runId: () => crypto.randomUUID(),
  log: console.log,
  error: console.error,
};

export async function main(
  args: string[] = Deno.args,
  overrides: Partial<RevertDeps> = {},
): Promise<number> {
  const options = parseArgs(args);
  const deps = { ...revertDefaults, ...overrides };
  if (!options) {
    deps.error(USAGE);
    return 2;
  }
  let credentials: { user: string; password: string } | null = null;
  if (options.apply) {
    const user = deps.env.get("RELINK_DB_USER")?.trim();
    const password = deps.env.get("RELINK_DB_PASSWORD")?.trim();
    if (deps.env.get("RELINK_MODE") !== "live" || !user || !password) {
      deps.error(
        "Applied revert requires RELINK_MODE=live, RELINK_DB_USER and RELINK_DB_PASSWORD.",
      );
      return 2;
    }
    credentials = { user, password };
  }

  let sql: Sql | null = null;
  try {
    sql = options.apply
      ? await deps.connectLive(credentials!)
      : await deps.openProdDb({ readOnly: true });
    const rows = await deps.loadChanges(sql, options.runId);
    for (const row of rows) {
      deps.log(JSON.stringify({
        simania_id: row.simania_id,
        work_id_before: row.work_id_after,
        work_id_after: row.work_id_before,
        status_before: row.status_after,
        status_after: row.status_before,
        rule: `revert:${options.runId}`,
      }));
    }
    if (options.apply) {
      await deps.applyChanges(sql, options.runId, deps.runId(), rows);
    }
    deps.log(
      JSON.stringify({
        run_id: options.runId,
        changes: rows.length,
        applied: options.apply,
      }),
    );
    return 0;
  } catch (error) {
    deps.error(error instanceof Error ? error.message : String(error));
    return 1;
  } finally {
    if (sql) await sql.end().catch(() => undefined);
  }
}

if (import.meta.main) Deno.exit(await main());
