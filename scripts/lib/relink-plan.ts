import type {
  MatchResult,
  RematchWork,
} from "../../supabase/functions/_shared/match/match-work.ts";
import { duplicateSimaniaIds } from "../../supabase/functions/_shared/match/duplicates.ts";
import type { Reason } from "../../supabase/functions/_shared/match/audit.ts";
import type {
  EditionRow,
  ResolveStatus,
} from "../../supabase/functions/_shared/types.ts";

export const RECHECK_AGE_DAYS = 30;
export const UNLINK_RULES: readonly Reason[] = [];

export type RelinkAction = "link" | "unlink" | "relink";

export interface RelinkPlanRow {
  simania_id: number;
  work_id_before: string | null;
  work_id_after: string | null;
  status_before: ResolveStatus;
  status_after: ResolveStatus;
  action: RelinkAction;
  rule: string;
  route: string | null;
  evidence: Record<string, unknown>;
  matcher_version: number;
  run_id: string;
}

export interface MatchState {
  matcher_version: number;
  matched_at: string;
}

export interface RelinkWork extends RematchWork {
  editions: EditionRow[];
  match_state: MatchState | null;
}

export interface AuditDecision {
  reasons: Reason[];
  evidence?: Record<string, unknown>;
}

export interface RelinkPlanReport {
  matcher_version: number;
  works_seen: number;
  current_links: number;
  skipped: Record<string, number>;
  counts: Array<
    { rule: string; route: string | null; action: RelinkAction; count: number }
  >;
  provider_stats: Record<string, unknown>;
}

export interface RelinkPlanResult {
  rows: RelinkPlanRow[];
  report: RelinkPlanReport;
  processed_work_ids: string[];
  stopped: number | null;
}

export interface RelinkPlannerDeps {
  matcherVersion: number;
  runId: string;
  now: Date;
  incremental: boolean;
  unlinkRules?: readonly Reason[];
  minHardcover: number;
  currentLinks?: number;
  hardcoverRemaining?: () => Promise<number | null>;
  match(work: RelinkWork): Promise<MatchResult>;
  audit(work: RelinkWork, edition: EditionRow): Promise<AuditDecision>;
  providerStats?: () => Record<string, unknown>;
}

export function routeName(route: MatchResult["route"]): string | null {
  if (route === null) return null;
  return typeof route === "string" ? route : `${route.via}:${route.source}`;
}

export function shouldProcessWork(
  state: MatchState | null,
  matcherVersion: number,
  now: Date,
  incremental = true,
): boolean {
  if (!incremental || state === null) return true;
  if (state.matcher_version < matcherVersion) return true;
  const matched = Date.parse(state.matched_at);
  return !Number.isFinite(matched) ||
    now.getTime() - matched >= RECHECK_AGE_DAYS * 24 * 60 * 60 * 1000;
}

export function countKey(
  row: Pick<RelinkPlanRow, "rule" | "route" | "action">,
): string {
  return `${row.rule}\t${row.route ?? "none"}\t${row.action}`;
}

function increment(target: Record<string, number>, key: string, by = 1): void {
  target[key] = (target[key] ?? 0) + by;
}

function proposalRow(
  work: RelinkWork,
  matched: MatchResult,
  matcherVersion: number,
  runId: string,
  action: RelinkAction,
  afterUnlink = false,
): RelinkPlanRow | null {
  const proposal = matched.proposal;
  if (!proposal) return null;
  return {
    simania_id: proposal.simania_id,
    work_id_before: afterUnlink ? null : proposal.edition.work_id,
    work_id_after: work.id,
    status_before: afterUnlink ? "unlinked" : proposal.edition.resolve_status,
    status_after: proposal.status,
    action,
    rule: `match:${proposal.via}`,
    route: routeName(matched.route),
    evidence: matched.evidence === null ? {} : { class: matched.evidence },
    matcher_version: matcherVersion,
    run_id: runId,
  };
}

/** Pure orchestration around the shared matcher/auditor. No database writes occur here. */
export async function buildRelinkPlan(
  works: readonly RelinkWork[],
  deps: RelinkPlannerDeps,
): Promise<RelinkPlanResult> {
  const skipped: Record<string, number> = {};
  const providerStats: Record<string, number> = {};
  const rows: RelinkPlanRow[] = [];
  const processed: string[] = [];
  let seen = 0;
  let stopped: number | null = null;
  const allowed = new Set(deps.unlinkRules ?? UNLINK_RULES);
  const currentLinks = deps.currentLinks ?? works.reduce(
    (sum, work) =>
      sum + work.editions.filter((edition) => edition.work_id !== null).length,
    0,
  );

  for (const work of works) {
    seen++;
    if (
      !shouldProcessWork(
        work.match_state,
        deps.matcherVersion,
        deps.now,
        deps.incremental,
      )
    ) {
      increment(skipped, "incremental_fresh");
      continue;
    }
    if (deps.hardcoverRemaining) {
      const remaining = await deps.hardcoverRemaining();
      if (remaining !== null && remaining < deps.minHardcover) {
        stopped = 4;
        break;
      }
    }

    processed.push(work.id);
    const linked = work.editions.filter((edition) =>
      edition.work_id === work.id
    );
    const approved: Array<
      { edition: EditionRow; reason: Reason; evidence: Record<string, unknown> }
    > = [];
    for (const edition of linked) {
      const audited = await deps.audit(work, edition);
      const reason = audited.reasons.find((candidate) =>
        allowed.has(candidate)
      );
      if (reason) {
        approved.push({ edition, reason, evidence: audited.evidence ?? {} });
      } else if (audited.reasons.length > 0) {
        increment(skipped, "audit_not_approved");
      }
    }

    let matched: MatchResult | null = null;
    if (linked.length === 0 || approved.length > 0) {
      matched = await deps.match(work);
    }
    const hasReplacement = matched?.proposal !== null &&
      matched?.proposal !== undefined;
    for (const item of approved) {
      rows.push({
        simania_id: item.edition.simania_id,
        work_id_before: work.id,
        work_id_after: null,
        status_before: item.edition.resolve_status,
        status_after: "unlinked",
        action: hasReplacement ? "relink" : "unlink",
        rule: `audit:${item.reason}`,
        route: null,
        evidence: item.evidence,
        matcher_version: deps.matcherVersion,
        run_id: deps.runId,
      });
    }
    if (matched) {
      for (const failure of matched.failures) {
        increment(providerStats, failure.provider);
      }
      if (matched.proposal) {
        if (
          matched.proposal.edition.resolve_status === "unlinked" &&
          work.match_state !== null &&
          work.match_state.matcher_version >= deps.matcherVersion
        ) {
          increment(skipped, "unlinked_current_version");
          continue;
        }
        const row = proposalRow(
          work,
          matched,
          deps.matcherVersion,
          deps.runId,
          approved.length > 0 ? "relink" : "link",
          approved.some((item) =>
            item.edition.simania_id === matched.proposal?.simania_id
          ),
        );
        if (
          row &&
          !(row.work_id_before === row.work_id_after &&
            row.status_before === row.status_after)
        ) {
          rows.push(row);
        }
      } else increment(skipped, matched.skipped ?? "no_candidate");
    }
  }

  const linkRows = rows.filter((row) => row.work_id_after !== null);
  const duplicateIds = duplicateSimaniaIds(linkRows.map((row) => ({
    simania_id: row.simania_id,
    hardcover_id: works.find((work) =>
      work.id === row.work_id_after
    )?.hardcover_id ?? 0,
  })));
  const guarded = rows.filter((row) => {
    if (row.work_id_after === null || !duplicateIds.has(row.simania_id)) {
      return true;
    }
    increment(skipped, "duplicate_target");
    return false;
  });
  const worksWithReplacement = new Set(
    guarded.flatMap((row) =>
      row.work_id_after === null ? [] : [row.work_id_after]
    ),
  );
  for (const row of guarded) {
    if (row.work_id_after === null && row.work_id_before !== null) {
      row.action = worksWithReplacement.has(row.work_id_before)
        ? "relink"
        : "unlink";
    }
  }
  const byCount: Record<string, number> = {};
  for (const row of guarded) increment(byCount, countKey(row));
  const counts = Object.entries(byCount).map(([key, count]) => {
    const [rule, rawRoute, action] = key.split("\t");
    return {
      rule,
      route: rawRoute === "none" ? null : rawRoute,
      action: action as RelinkAction,
      count,
    };
  }).sort((a, b) =>
    a.rule.localeCompare(b.rule) ||
    String(a.route).localeCompare(String(b.route)) ||
    a.action.localeCompare(b.action)
  );

  return {
    rows: guarded,
    report: {
      matcher_version: deps.matcherVersion,
      works_seen: seen,
      current_links: currentLinks,
      skipped,
      counts,
      provider_stats: {
        failures: providerStats,
        ...(deps.providerStats?.() ?? {}),
      },
    },
    processed_work_ids: processed,
    stopped,
  };
}

export function actionCounts(
  rows: readonly RelinkPlanRow[],
): { link: number; unlink: number } {
  let link = 0;
  let unlink = 0;
  for (const row of rows) {
    if (
      row.work_id_after !== null && row.work_id_before !== row.work_id_after
    ) link++;
    if (
      row.work_id_before !== null && row.work_id_after !== row.work_id_before
    ) unlink++;
  }
  return { link, unlink };
}

export function brakeReason(
  live: readonly RelinkPlanRow[],
  dry: readonly RelinkPlanRow[],
  matcherVersion: number,
  currentLinks: number,
): string | null {
  if (dry.some((row) => row.matcher_version !== matcherVersion)) {
    return "matcher_version";
  }
  const a = actionCounts(live);
  const b = actionCounts(dry);
  for (const action of ["link", "unlink"] as const) {
    const denominator = Math.max(1, b[action]);
    if (Math.abs(a[action] - b[action]) / denominator > 0.05) {
      return `action_count:${action}`;
    }
  }
  if (a.unlink > currentLinks * 0.01) return "unlink_rate";
  return null;
}
