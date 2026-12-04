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
import {
  PageBlockedError,
  PageCapError,
  PageErrorsError,
} from "./page-provider.ts";

export const RECHECK_AGE_DAYS = 30;
export const UNLINK_RULES: readonly Reason[] = [];

export type RelinkAction = "link" | "unlink" | "relink";

export type RelinkEditionInsert = Pick<
  EditionRow,
  | "simania_id"
  | "resolve_status"
  | "title"
  | "author"
  | "translator"
  | "publisher"
  | "series"
  | "category"
  | "year"
  | "pages"
  | "description"
  | "cover_url"
  | "simania_rating"
  | "simania_rating_count"
  | "details_at"
>;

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
  existed?: boolean;
  edition?: RelinkEditionInsert;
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
  works_total: number;
  works_processed: number;
  stopped: number | null;
  current_links: number;
  skipped: Record<string, number>;
  counts: Array<
    { rule: string; route: string | null; action: RelinkAction; count: number }
  >;
  provider_stats: Record<string, unknown>;
  retried: { attempted: number; recovered: number };
}

export interface RelinkSkipRow {
  work_id: string;
  reason: string;
  evidence: string | Record<string, unknown> | null;
  route: string | null;
  run_id: string;
}

export interface RelinkPlanResult {
  rows: RelinkPlanRow[];
  report: RelinkPlanReport;
  skips: RelinkSkipRow[];
  processed_work_ids: string[];
  stopped: number | null;
}

export interface RelinkBudgetControl {
  beforeWork: () => Promise<boolean>;
  recordWorkProcessed: () => void;
}

export interface RelinkBudgetTracker extends RelinkBudgetControl {
  readonly remaining: number | null;
  readonly probes: number;
  noteHardcoverHeader: (remaining: number) => void;
  probeBeforeLiveWrites: () => Promise<void>;
}

export function createRelinkBudgetTracker(
  minHardcover: number,
  probe: () => Promise<number | null>,
): RelinkBudgetTracker {
  let remaining: number | null = null;
  let started = false;
  let processedSinceProbe = 0;
  let freshSinceProbe = false;
  let probes = 0;

  const startWindow = () => {
    processedSinceProbe = 0;
    freshSinceProbe = false;
  };

  const runProbe = async () => {
    probes++;
    remaining = await probe();
    startWindow();
  };

  return {
    get remaining() {
      return remaining;
    },
    get probes() {
      return probes;
    },
    noteHardcoverHeader(value: number) {
      remaining = value;
      freshSinceProbe = true;
    },
    async beforeWork() {
      if (!started) {
        started = true;
        await runProbe();
      } else if (processedSinceProbe >= 100) {
        if (!freshSinceProbe) await runProbe();
        else startWindow();
      }
      return remaining !== null && remaining < minHardcover;
    },
    recordWorkProcessed() {
      processedSinceProbe++;
    },
    async probeBeforeLiveWrites() {
      await runProbe();
    },
  };
}

export interface RelinkPlannerDeps {
  matcherVersion: number;
  runId: string;
  now: Date;
  incremental: boolean;
  unlinkRules?: readonly Reason[];
  minHardcover: number;
  currentLinks?: number;
  budget?: RelinkBudgetControl;
  match(work: RelinkWork): Promise<MatchResult>;
  audit(work: RelinkWork, edition: EditionRow): Promise<AuditDecision>;
  providerStats?: () => Record<string, unknown>;
  sleep?: (milliseconds: number) => Promise<void>;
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

function decrement(target: Record<string, number>, key: string): void {
  if ((target[key] ?? 0) <= 1) delete target[key];
  else target[key]--;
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
  const row: RelinkPlanRow = {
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
    existed: proposal.existed,
  };
  if (!proposal.existed) {
    const {
      simania_id,
      resolve_status,
      title,
      author,
      translator,
      publisher,
      series,
      category,
      year,
      pages,
      description,
      cover_url,
      simania_rating,
      simania_rating_count,
      details_at,
    } = proposal.edition;
    row.edition = {
      simania_id,
      resolve_status,
      title,
      author,
      translator,
      publisher,
      series,
      category,
      year,
      pages,
      description,
      cover_url,
      simania_rating,
      simania_rating_count,
      details_at,
    };
  }
  return row;
}

/** Pure orchestration around the shared matcher/auditor. No database writes occur here. */
function evidenceClass(
  evidence: MatchResult["evidence"],
): string | null {
  if (evidence === null) return null;
  return typeof evidence === "string" ? evidence : String(evidence);
}

function skipEvidence(
  matched: MatchResult,
): string | Record<string, unknown> | null {
  if (matched.skipped === "provider_failure") {
    return {
      failures: matched.failures.slice(0, 5).map((failure) => ({
        ...failure,
        error: failure.error.slice(0, 200),
      })),
    };
  }
  return evidenceClass(matched.evidence);
}

function pageStop(
  error: unknown,
): { code: 6 | 7 | 8; reason: string } | null {
  if (error instanceof PageBlockedError) {
    return { code: 6, reason: "page_blocked" };
  }
  if (error instanceof PageCapError) return { code: 7, reason: "page_cap" };
  if (error instanceof PageErrorsError) {
    return { code: 8, reason: "page_errors" };
  }
  return null;
}

export async function buildRelinkPlan(
  works: readonly RelinkWork[],
  deps: RelinkPlannerDeps,
): Promise<RelinkPlanResult> {
  const skipped: Record<string, number> = {};
  const providerStats: Record<string, number> = {};
  const rows: RelinkPlanRow[] = [];
  const processed: string[] = [];
  const workSkipInfo = new Map<
    string,
    {
      reason: string;
      evidence: string | Record<string, unknown> | null;
      route: string | null;
    }
  >();
  const retryWorks: Array<{
    work: RelinkWork;
    approved: Array<{ edition: EditionRow; reason: Reason }>;
  }> = [];
  let retriedAttempted = 0;
  let retriedRecovered = 0;
  let seen = 0;
  let stopped: number | null = null;
  let activeWorkId: string | null = null;
  const allowed = new Set(deps.unlinkRules ?? UNLINK_RULES);
  const currentLinks = deps.currentLinks ?? works.reduce(
    (sum, work) =>
      sum + work.editions.filter((edition) => edition.work_id !== null).length,
    0,
  );

  const noteWorkSkip = (
    workId: string,
    reason: string,
    evidence: string | Record<string, unknown> | null,
    route: string | null,
  ) => {
    workSkipInfo.set(workId, { reason, evidence, route });
  };

  try {
    for (const work of works) {
      activeWorkId = null;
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
      if (deps.budget && await deps.budget.beforeWork()) {
        stopped = 4;
        break;
      }

      processed.push(work.id);
      activeWorkId = work.id;
      const linked = work.editions.filter((edition) =>
        edition.work_id === work.id
      );
      const approved: Array<
        {
          edition: EditionRow;
          reason: Reason;
          evidence: Record<string, unknown>;
        }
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
          noteWorkSkip(work.id, "audit_not_approved", null, null);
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
            noteWorkSkip(
              work.id,
              "unlinked_current_version",
              evidenceClass(matched.evidence),
              routeName(matched.route),
            );
            deps.budget?.recordWorkProcessed();
            activeWorkId = null;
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
        } else {
          const reason = matched.skipped ?? "no_candidate";
          increment(skipped, reason);
          if (reason === "provider_failure") {
            retryWorks.push({
              work,
              approved: approved.map(({ edition, reason }) => ({
                edition,
                reason,
              })),
            });
          }
          noteWorkSkip(
            work.id,
            reason,
            skipEvidence(matched),
            routeName(matched.route),
          );
        }
      }
      if (
        matched === null && linked.length > 0 && approved.length === 0 &&
        !workSkipInfo.has(work.id)
      ) {
        increment(skipped, "no_candidate");
        noteWorkSkip(work.id, "no_candidate", null, null);
      }
      deps.budget?.recordWorkProcessed();
      activeWorkId = null;
    }
  } catch (error) {
    const stop = pageStop(error);
    if (stop === null) throw error;
    stopped = stop.code;
    if (activeWorkId !== null) {
      increment(skipped, stop.reason);
      noteWorkSkip(activeWorkId, stop.reason, null, null);
    }
  }

  if (stopped === null && retryWorks.length > 0) {
    await (deps.sleep ??
      ((milliseconds) =>
        new Promise<void>((resolve) => setTimeout(resolve, milliseconds))))(
        60_000,
      );
    for (const { work, approved } of retryWorks) {
      if (deps.budget && await deps.budget.beforeWork()) {
        stopped = 4;
        break;
      }
      activeWorkId = work.id;
      retriedAttempted++;
      let matched: MatchResult;
      try {
        matched = await deps.match(work);
      } catch (error) {
        const stop = pageStop(error);
        if (stop === null) throw error;
        stopped = stop.code;
        decrement(skipped, "provider_failure");
        increment(skipped, stop.reason);
        noteWorkSkip(work.id, stop.reason, null, null);
        deps.budget?.recordWorkProcessed();
        activeWorkId = null;
        break;
      }
      for (const failure of matched.failures) {
        increment(providerStats, failure.provider);
      }
      decrement(skipped, "provider_failure");
      if (matched.proposal) {
        retriedRecovered++;
        workSkipInfo.delete(work.id);
        if (
          matched.proposal.edition.resolve_status === "unlinked" &&
          work.match_state !== null &&
          work.match_state.matcher_version >= deps.matcherVersion
        ) {
          increment(skipped, "unlinked_current_version");
          noteWorkSkip(
            work.id,
            "unlinked_current_version",
            skipEvidence(matched),
            routeName(matched.route),
          );
        } else {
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
          ) rows.push(row);
        }
      } else {
        const reason = matched.skipped ?? "no_candidate";
        if (reason !== "provider_failure") retriedRecovered++;
        increment(skipped, reason);
        noteWorkSkip(
          work.id,
          reason,
          skipEvidence(matched),
          routeName(matched.route),
        );
      }
      deps.budget?.recordWorkProcessed();
      activeWorkId = null;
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
    if (row.work_id_after !== null) {
      noteWorkSkip(row.work_id_after, "duplicate_target", null, row.route);
    }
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

  const worksWithRows = new Set(
    guarded.map((row) => row.work_id_after ?? row.work_id_before).filter(
      (workId): workId is string => workId !== null,
    ),
  );
  const skips: RelinkSkipRow[] = [];
  for (const workId of processed) {
    if (worksWithRows.has(workId)) continue;
    const info = workSkipInfo.get(workId);
    skips.push({
      work_id: workId,
      reason: info?.reason ?? "no_candidate",
      evidence: info?.evidence ?? null,
      route: info?.route ?? null,
      run_id: deps.runId,
    });
  }

  return {
    rows: guarded,
    skips,
    report: {
      matcher_version: deps.matcherVersion,
      works_seen: seen,
      works_total: works.length,
      works_processed: processed.length,
      stopped,
      current_links: currentLinks,
      skipped,
      counts,
      provider_stats: {
        failures: providerStats,
        ...(deps.providerStats?.() ?? {}),
      },
      retried: { attempted: retriedAttempted, recovered: retriedRecovered },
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
