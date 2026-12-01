import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  loadVerifyCases,
  VerifyCasesMissing,
} from "../../scripts/lib/verify-cases.ts";

const DIR = new URL("./fixtures/verify-cases", import.meta.url).pathname;
const env = (value: string | undefined) => ({ get: () => value });
const fromText = (text: string) => ({
  env: env("/x"),
  readTextFile: () => Promise.resolve(text),
});

Deno.test("loads fallback and localization fixtures", async () => {
  const fb = await loadVerifyCases<{ expected: unknown[]; guard: unknown[] }>(
    "fallback",
    { env: env(DIR) },
  );
  assertEquals(fb.expected.length, 2);
  assertEquals(fb.guard.length, 1);
  const loc = await loadVerifyCases<{ cases: unknown[] }>("localization", {
    env: env(DIR),
  });
  assertEquals(loc.cases.length, 3);
});

Deno.test("unset env throws VerifyCasesMissing naming the variable", async () => {
  const err = await assertRejects(
    () => loadVerifyCases("fallback", { env: env(undefined) }),
    VerifyCasesMissing,
  );
  assert(err.message.includes("BOOKNOOK_VERIFY_CASES_DIR"));
});

Deno.test("missing file throws VerifyCasesMissing naming the path", async () => {
  const err = await assertRejects(
    () => loadVerifyCases("fallback", { env: env("/nonexistent-dir/") }),
    VerifyCasesMissing,
  );
  assert(err.message.includes("/nonexistent-dir/fallback.json"));
  assert(err.message.includes("BOOKNOOK_VERIFY_CASES_DIR"));
});

Deno.test("wrong shape names the offending path, without contents", async () => {
  const bad = JSON.stringify({
    expected: [
      { title: "Secret Title A", author: "A", expected: [1] },
      { title: "Secret Title B", author: "B", expected: [2] },
      { title: "Secret Title C", author: "C", expected: [3] },
      { title: 42, author: "D", expected: [4] },
    ],
    guard: [],
    no_decision: [],
    optional: [],
  });
  const err = await assertRejects(
    () => loadVerifyCases("fallback", fromText(bad)),
    Error,
  );
  assert(err.message.includes("expected[3].title"));
  assert(!err.message.includes("Secret Title"));
});

Deno.test("unknown seed name is rejected; invalid JSON hides contents", async () => {
  const bad = JSON.stringify({
    cases: [{ hardcoverId: 1, label: "L", expectedSimania: null, seed: "nope" }],
    seeds: {},
  });
  const err = await assertRejects(
    () => loadVerifyCases("localization", fromText(bad)),
    Error,
  );
  assert(err.message.includes("cases[0].seed"));
  const err2 = await assertRejects(
    () => loadVerifyCases("localization", fromText("{secret-content")),
    Error,
  );
  assert(!err2.message.includes("secret-content"));
});
