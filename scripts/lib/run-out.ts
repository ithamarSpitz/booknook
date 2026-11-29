// Append-only JSONL output and resume for long rematch/measure runs (S54).

export interface RunOutWriter {
  runId: string;
  mode: string;
  /** Writes each line of one finished work with its index; flushed at once. */
  write(index: number, lines: string[], recheck?: boolean): void;
  close(): void;
}

export interface ResumeState {
  run_id: string;
  mode: string;
  finalIndices: Set<number>;
}

export function newRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().replace(/[-:.]/g, "");
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  return `${stamp}-${hex}`;
}

/** Timing class (S54): the outcome depends on host load, not on the book. */
export function isTimingLine(line: Record<string, unknown>): boolean {
  return line.skipped === "provider_failure" || line.class === "failed" ||
    line.kind === "provider_failure";
}

/** Paths starting with `memory:` live in this map (test seam, no disk access). */
export const memoryFiles = new Map<string, string>();
const MEMORY = "memory:";

export function openRunOut(
  path: string,
  options: { runId: string; mode: string },
): RunOutWriter {
  const memory = path.startsWith(MEMORY);
  const file = memory ? null : Deno.openSync(path, {
    create: true,
    append: true,
    write: true,
  });
  const encoder = new TextEncoder();
  return {
    runId: options.runId,
    mode: options.mode,
    write(index, lines, recheck = false) {
      for (const text of lines) {
        const line = {
          ...(JSON.parse(text) as Record<string, unknown>),
          index,
          run_id: options.runId,
          mode: options.mode,
          ...(recheck ? { recheck: true } : {}),
        };
        const full = JSON.stringify(line) + "\n";
        if (!file) {
          memoryFiles.set(path, (memoryFiles.get(path) ?? "") + full);
          continue;
        }
        let data = encoder.encode(full);
        while (data.length > 0) data = data.subarray(file.writeSync(data));
        file.syncSync();
      }
    },
    close() {
      file?.close();
    },
  };
}

/** Reads an earlier --out file. A truncated last line is ignored. */
export function readResume(path: string): ResumeState {
  const text = path.startsWith(MEMORY)
    ? memoryFiles.get(path) ?? ""
    : Deno.readTextFileSync(path);
  const parts = text.split("\n");
  // The last part is either "" (clean end) or a line cut by a kill.
  parts.pop();
  let runId: string | null = null;
  let mode: string | null = null;
  const state = new Map<number, { recheck: boolean; timing: boolean }>();
  for (const part of parts) {
    if (part.trim() === "") continue;
    let line: Record<string, unknown>;
    try {
      line = JSON.parse(part);
    } catch {
      continue;
    }
    if (typeof line.index !== "number") continue;
    runId ??= typeof line.run_id === "string" ? line.run_id : null;
    mode ??= typeof line.mode === "string" ? line.mode : null;
    let entry = state.get(line.index);
    if (!entry || (line.recheck === true && !entry.recheck)) {
      entry = { recheck: line.recheck === true, timing: false };
      state.set(line.index, entry);
    }
    if (isTimingLine(line)) entry.timing = true;
  }
  const finalIndices = new Set<number>();
  for (const [index, entry] of state) {
    if (!entry.timing) finalIndices.add(index);
  }
  return { run_id: runId ?? newRunId(), mode: mode ?? "", finalIndices };
}
