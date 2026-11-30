// Stuck report (S54): reads history.jsonl only. No network, no database.

import { runsDir } from "./lib/run-dirs.ts";
import {
  type HistoryLine,
  type HistoryMode,
  isTimingClass,
  lastRunLines,
  latestByKey,
  parseJsonl,
  type RunLine,
} from "./lib/run-history.ts";

const MODES: HistoryMode[] = ["english", "hebrew", "measure"];
const BUCKETS = ["<1d", "1-7d", "7-14d", "14-30d", ">30d"] as const;
const DAY = 86_400_000;

export function ageBucket(ms: number): typeof BUCKETS[number] {
  const days = ms / DAY;
  return days < 1
    ? "<1d"
    : days < 7
    ? "1-7d"
    : days < 14
    ? "7-14d"
    : days < 30
    ? "14-30d"
    : ">30d";
}

interface Group {
  unresolved: number;
  by_reason: Record<string, number>;
  by_evidence: Record<string, number>;
  age_first_seen: Record<string, number>;
  age_last_run: Record<string, number>;
  runs_unresolved: Record<string, number>;
}

const newGroup = (): Group => ({
  unresolved: 0,
  by_reason: {},
  by_evidence: {},
  age_first_seen: Object.fromEntries(BUCKETS.map((b) => [b, 0])),
  age_last_run: Object.fromEntries(BUCKETS.map((b) => [b, 0])),
  runs_unresolved: {},
});

const bump = (record: Record<string, number>, key: string) => {
  record[key] = (record[key] ?? 0) + 1;
};

/** A timing class is reported as provider_failure, never as evidence. */
const reasonOf = (line: HistoryLine) =>
  isTimingClass(line.result) ? "provider_failure" : line.result;

export function buildReport(
  allLines: HistoryLine[],
  options: {
    now: Date;
    top?: number;
    mode?: HistoryMode;
    runs?: Map<string, RunLine>;
  },
) {
  // Partial runs (stopped, or no runs line) are listed, never used for ages.
  const runs = options.runs ?? new Map<string, RunLine>();
  const partial = new Map<string, RunLine | null>();
  for (const line of allLines) {
    const run = runs.get(line.run_id);
    if (!run || run.stopped) partial.set(line.run_id, run ?? null);
  }
  const lines = allLines.filter((line) => !partial.has(line.run_id));
  const now = options.now.getTime();
  const top = options.top ?? 30;
  const report: Record<string, unknown> = {};
  for (const mode of options.mode ? [options.mode] : MODES) {
    const modeLines = lines.filter((line) => line.mode === mode);
    const partialRuns = [...partial]
      .filter(([id]) =>
        allLines.some((l) => l.run_id === id && l.mode === mode) ||
        runs.get(id)?.mode === mode
      )
      .map(([run_id, run]) => ({
        run_id,
        stopped: run?.stopped ?? null,
        last_index: run?.last_index ?? null,
      }));
    if (modeLines.length === 0 && partialRuns.length === 0) continue;
    const latest = latestByKey(modeLines, mode);
    const byKey = new Map<string, HistoryLine[]>();
    for (const line of modeLines) {
      const list = byKey.get(String(line.key)) ?? [];
      list.push(line);
      byKey.set(String(line.key), list);
    }
    const total = newGroup();
    const withTranslator = newGroup();
    const noTranslator = newGroup();
    const stuck: Record<string, unknown>[] = [];
    for (const [key, last] of latest) {
      if (last.result === "proposal") continue;
      const history = byKey.get(key)!;
      // One result per run (the last written, so a recheck wins).
      const perRun = new Map<string, HistoryLine>();
      for (const line of history) perRun.set(line.run_id, line);
      const ordered = [...perRun.values()].sort((a, b) =>
        a.run_at < b.run_at ? -1 : a.run_at > b.run_at ? 1 : 0
      );
      let runs = 0;
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (ordered[i].result === "proposal") break;
        runs++;
      }
      const firstSeen = history.find((line) =>
        line.result !== "proposal"
      )!.run_at;
      const groups = [total];
      if (mode === "hebrew") {
        groups.push(
          last.has_translator === true ? withTranslator : noTranslator,
        );
      }
      const reason = reasonOf(last);
      for (const group of groups) {
        group.unresolved++;
        bump(group.by_reason, reason);
        if (!isTimingClass(last.result) && last.evidence) {
          bump(group.by_evidence, last.evidence);
        }
        bump(group.age_first_seen, ageBucket(now - Date.parse(firstSeen)));
        bump(group.age_last_run, ageBucket(now - Date.parse(last.run_at)));
        bump(group.runs_unresolved, String(runs));
      }
      stuck.push({
        key,
        reason,
        ...(!isTimingClass(last.result) && last.evidence
          ? { evidence: last.evidence }
          : {}),
        runs_unresolved: runs,
        first_seen: firstSeen,
        last_run: last.run_at,
        ...(last.title ? { title: last.title } : {}),
        ...(last.author ? { author: last.author } : {}),
        ...(mode === "hebrew"
          ? {
            group: last.has_translator === true
              ? "has_translator"
              : "no_translator_recorded",
          }
          : {}),
      });
    }
    stuck.sort((a, b) =>
      (b.runs_unresolved as number) - (a.runs_unresolved as number) ||
      (a.first_seen as string).localeCompare(b.first_seen as string) ||
      (a.key as string).localeCompare(b.key as string)
    );
    report[mode] = {
      keys: latest.size,
      ...total,
      ...(mode === "hebrew"
        ? {
          has_translator: withTranslator,
          // A missing field proves nothing: never counted as fine or resolved.
          no_translator_recorded: noTranslator,
        }
        : {}),
      top: stuck.slice(0, top),
      ...(partialRuns.length > 0 ? { partial_runs: partialRuns } : {}),
    };
  }
  return report;
}

export function parseHistory(text: string): HistoryLine[] {
  return parseJsonl<HistoryLine>(text).filter((line) =>
    typeof line.key !== "undefined" && line.result
  );
}

const USAGE =
  "Usage: report:stuck [--top <n>] [--mode english|hebrew|measure] [--runs-dir <dir>]";

export function main(
  args: string[] = Deno.args,
  deps: {
    now?: () => Date;
    read?: (path: string) => string;
    log?: (text: string) => void;
    error?: (text: string) => void;
    env?: { get(name: string): string | undefined };
  } = {},
): number {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  let top = 30;
  let mode: HistoryMode | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--top" && /^[1-9]\d*$/.test(args[i + 1] ?? "")) {
      top = Number(args[++i]);
    } else if (
      args[i] === "--mode" && MODES.includes(args[i + 1] as HistoryMode)
    ) {
      mode = args[++i] as HistoryMode;
    } else if (args[i] === "--runs-dir" && args[i + 1]) i++;
    else {
      error(USAGE);
      return 2;
    }
  }
  const dir = runsDir(args, deps.env ?? Deno.env);
  let text = "";
  try {
    text = (deps.read ?? Deno.readTextFileSync)(
      `${dir.replace(/[\\/]+$/, "")}/history.jsonl`,
    );
  } catch {
    // No history yet: an empty report.
  }
  let runsText = "";
  try {
    runsText = (deps.read ?? Deno.readTextFileSync)(
      `${dir.replace(/[\\/]+$/, "")}/runs.jsonl`,
    );
  } catch {
    // No runs file: every run counts as partial.
  }
  const runs = lastRunLines(parseJsonl<RunLine>(runsText));
  const now = (deps.now ?? (() => new Date()))();
  log(JSON.stringify({
    generated_at: now.toISOString(),
    ...buildReport(parseHistory(text), { now, top, mode, runs }),
  }));
  return 0;
}

if (import.meta.main) Deno.exit(main());
