// Run history (S54): runs.jsonl (one line per run) and history.jsonl (one
// line per final result). Same flushed append writer as --out.

import { openRunOut } from "./run-out.ts";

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

/** Latest history line per key for one mode (later run_at wins, then order). */
export function latestByKey(
  lines: HistoryLine[],
  mode: HistoryMode,
): Map<string, HistoryLine> {
  const latest = new Map<string, HistoryLine>();
  for (const line of lines) {
    if (line.mode !== mode) continue;
    const key = String(line.key);
    const seen = latest.get(key);
    if (!seen || line.run_at >= seen.run_at) latest.set(key, line);
  }
  return latest;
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
        })
      );
    },
  };
}
