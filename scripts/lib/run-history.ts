// Run history (S54): runs.jsonl (one line per run) and history.jsonl (one
// line per final result). Same flushed append writer as --out.

import { memoryFiles, openRunOut } from "./run-out.ts";

export type HistoryMode = "english" | "hebrew" | "measure";

export interface HistoryLine {
  run_id: string;
  run_at: string;
  mode: HistoryMode;
  matcher_version: string;
  key: string;
  result: string;
  evidence?: string;
  timing: boolean;
  rechecked: boolean;
  title?: string;
  author?: string;
  has_translator?: boolean;
}

const MEMORY = "memory:";

function join(dir: string, name: string): string {
  return `${dir.replace(/[\\/]+$/, "")}/${name}`;
}

function append(
  dir: string,
  name: string,
  runId: string,
  mode: string,
  line: unknown,
) {
  if (!dir.startsWith(MEMORY)) Deno.mkdirSync(dir, { recursive: true });
  const out = openRunOut(join(dir, name), { runId, mode });
  try {
    out.write(0, [JSON.stringify(line)]);
  } finally {
    out.close();
  }
}

export function appendHistory(dir: string, line: HistoryLine): void {
  append(dir, "history.jsonl", line.run_id, line.mode, line);
}

export function appendRun(
  dir: string,
  line: { run_id: string; mode: HistoryMode } & Record<string, unknown>,
): void {
  append(dir, "runs.jsonl", line.run_id, line.mode, line);
}

/** Timing class (S54): the result depends on host load, not on the book. */
export function isTimingClass(result: string): boolean {
  return result === "provider_failure" || result === "failed";
}

/** The final result carried by one work's output lines, or null. */
export function resultOfLines(
  lines: string[],
): { result: string; evidence?: string } | null {
  for (const text of lines) {
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(text);
    } catch {
      continue;
    }
    if (line.proposal) return { result: "proposal" };
    if (typeof line.skipped === "string") {
      return {
        result: line.skipped,
        ...(typeof line.evidence === "string"
          ? { evidence: line.evidence }
          : {}),
      };
    }
  }
  return null;
}

export interface RunLine {
  run_id: string;
  stopped?: string;
  last_index?: number;
  [key: string]: unknown;
}

/** Parses JSONL text; a line cut by a kill is skipped. */
export function parseJsonl<T>(text: string): T[] {
  const out: T[] = [];
  for (const part of text.split("\n")) {
    if (part.trim() === "") continue;
    try {
      const line = JSON.parse(part);
      if (line && typeof line === "object") out.push(line as T);
    } catch {
      // A line cut by a kill.
    }
  }
  return out;
}

/** The last runs line per run_id (a resume appends a later one). */
export function lastRunLines(runs: RunLine[]): Map<string, RunLine> {
  const byRun = new Map<string, RunLine>();
  for (const run of runs) {
    if (typeof run.run_id === "string") byRun.set(run.run_id, run);
  }
  return byRun;
}

function readText(path: string): string {
  try {
    return path.startsWith(MEMORY)
      ? memoryFiles.get(path) ?? ""
      : Deno.readTextFileSync(path);
  } catch {
    return "";
  }
}

/** Reads history.jsonl and runs.jsonl of a runs directory (missing = empty). */
export function readRunHistory(dir: string): {
  lines: HistoryLine[];
  runs: Map<string, RunLine>;
} {
  return {
    lines: parseJsonl<HistoryLine>(readText(join(dir, "history.jsonl"))),
    runs: lastRunLines(parseJsonl<RunLine>(readText(join(dir, "runs.jsonl")))),
  };
}

/**
 * Latest history line per key for one mode (later run_at wins, then order).
 * With `finishedRuns`, lines of runs that wrote no runs line (crashed or
 * killed) are ignored, so their keys count as unchecked.
 */
export function latestByKey(
  lines: HistoryLine[],
  mode: HistoryMode,
  finishedRuns?: { has(runId: string): boolean },
): Map<string, HistoryLine> {
  const latest = new Map<string, HistoryLine>();
  for (const line of lines) {
    if (line.mode !== mode) continue;
    if (finishedRuns && !finishedRuns.has(line.run_id)) continue;
    const key = String(line.key);
    const seen = latest.get(key);
    if (!seen || line.run_at >= seen.run_at) latest.set(key, line);
  }
  return latest;
}

export interface IncrementalWhy {
  new: number;
  timing: number;
  matcher: number;
  age: number;
}

/** Keeps the items whose latest history line is missing, timing, another
 * matcher version or older than maxAgeDays (S54). Order is preserved. */
export function selectIncremental<T>(
  items: T[],
  keyOf: (item: T) => string,
  latest: Map<string, HistoryLine>,
  options: { matcherVersion: string; now: Date; maxAgeDays: number },
): { selected: T[]; why: IncrementalWhy } {
  const why: IncrementalWhy = { new: 0, timing: 0, matcher: 0, age: 0 };
  const selected: T[] = [];
  const limit = options.maxAgeDays * 86_400_000;
  for (const item of items) {
    const line = latest.get(keyOf(item));
    let reason: keyof IncrementalWhy | null = null;
    if (!line) reason = "new";
    else if (line.timing || isTimingClass(line.result)) reason = "timing";
    else if (line.matcher_version !== options.matcherVersion) {
      reason = "matcher";
    } else if (options.now.getTime() - Date.parse(line.run_at) > limit) {
      reason = "age";
    }
    if (reason) {
      why[reason]++;
      selected.push(item);
    }
  }
  return { selected, why };
}

export interface HistoryRecorder {
  add(
    key: string | number,
    result: { result: string; evidence?: string } | null,
    extra?: {
      title?: string | null;
      author?: string | null;
      has_translator?: boolean;
      rechecked?: boolean;
    },
  ): void;
  finish(info: {
    args: string[];
    summary: unknown;
    providers: unknown;
    stopped?: string;
    last_index?: number;
  }): void;
}

export function historyRecorder(
  dir: string,
  options: {
    runId: string;
    mode: HistoryMode;
    startedAt: string;
    matcherVersion: () => string;
    now?: () => Date;
  },
): HistoryRecorder {
  const now = options.now ?? (() => new Date());
  // History is advisory: a failed write warns once and never stops a run.
  let warned = false;
  const safe = (fn: () => void) => {
    try {
      fn();
    } catch (error) {
      if (warned) return;
      warned = true;
      console.error(
        `run history not written: ${
          error instanceof Error ? error.message.split("\n")[0] : error
        }`,
      );
    }
  };
  let version: string | null = null;
  const getVersion = () => (version ??= options.matcherVersion());
  return {
    add(key, found, extra = {}) {
      if (!found) return;
      safe(() =>
        appendHistory(dir, {
          run_id: options.runId,
          run_at: now().toISOString(),
          mode: options.mode,
          matcher_version: getVersion(),
          key: String(key),
          result: found.result,
          ...(found.evidence && !isTimingClass(found.result)
            ? { evidence: found.evidence }
            : {}),
          timing: isTimingClass(found.result),
          rechecked: extra.rechecked === true,
          ...(extra.title ? { title: extra.title } : {}),
          ...(extra.author ? { author: extra.author } : {}),
          ...(extra.has_translator !== undefined
            ? { has_translator: extra.has_translator }
            : {}),
        })
      );
    },
    finish(info) {
      safe(() =>
        appendRun(dir, {
          run_id: options.runId,
          mode: options.mode,
          started_at: options.startedAt,
          finished_at: now().toISOString(),
          matcher_version: getVersion(),
          args: info.args,
          summary: info.summary,
          providers: info.providers,
          ...(info.stopped
            ? { stopped: info.stopped, last_index: info.last_index }
            : {}),
        })
      );
    },
  };
}
