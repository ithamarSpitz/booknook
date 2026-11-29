import { assertEquals } from "jsr:@std/assert@1";
import {
  isTimingLine,
  memoryFiles,
  newRunId,
  openRunOut,
  readResume,
} from "../../scripts/lib/run-out.ts";

Deno.test("run id is a UTC timestamp and 8 hex digits", () => {
  assertEquals(
    /^\d{8}T\d{6}\d{3}Z-[0-9a-f]{8}$/.test(newRunId()),
    true,
  );
});

Deno.test("written lines read back; a truncated last line is ignored", () => {
  const path = `memory:${crypto.randomUUID()}`;
  const out = openRunOut(path, { runId: "r1", mode: "m" });
  out.write(0, [JSON.stringify({ skipped: "no_proposal" })]);
  out.write(1, [JSON.stringify({ skipped: "provider_failure" })]);
  out.write(2, [JSON.stringify({ proposal: 1 })]);
  out.close();
  memoryFiles.set(path, memoryFiles.get(path) + '{"index":3,"run_id":"r1","mo');
  const state = readResume(path);
  assertEquals(state.run_id, "r1");
  assertEquals(state.mode, "m");
  assertEquals([...state.finalIndices], [0, 2]);
  const first = JSON.parse((memoryFiles.get(path) ?? "").split("\n")[0]);
  assertEquals(first.index, 0);
  assertEquals(first.run_id, "r1");
});

Deno.test("a recheck line replaces the first result", () => {
  const path = `memory:${crypto.randomUUID()}`;
  const out = openRunOut(path, { runId: "r", mode: "m" });
  out.write(0, [JSON.stringify({ skipped: "provider_failure" })]);
  out.write(0, [JSON.stringify({ skipped: "no_proposal" })], true);
  out.write(1, [JSON.stringify({ skipped: "no_proposal" })]);
  out.write(1, [JSON.stringify({ skipped: "provider_failure" })], true);
  out.close();
  assertEquals([...readResume(path).finalIndices], [0]);
});

Deno.test("timing lines are provider failures only", () => {
  assertEquals(isTimingLine({ skipped: "provider_failure" }), true);
  assertEquals(isTimingLine({ class: "failed" }), true);
  assertEquals(isTimingLine({ skipped: "no_candidate" }), false);
  assertEquals(isTimingLine({ proposal: {} }), false);
});
