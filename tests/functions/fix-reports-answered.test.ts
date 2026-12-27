import { assertEquals, assertRejects } from "jsr:@std/assert@1.0.14";
import { postProposal, setStatus } from "../../scripts/lib/fix-reports.ts";
import type { FixClient } from "../../scripts/lib/fix-reports.ts";

const RID = "11111111-1111-1111-1111-111111111111";
const UID = "22222222-2222-2222-2222-222222222222";

function fake(status: string) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body = raw && typeof raw === "string" ? JSON.parse(raw) : null;
    calls.push({ url, method, body });
    const json = (v: unknown, s = 200) =>
      Promise.resolve(new Response(s === 204 ? null : JSON.stringify(v), { status: s }));
    if (url.includes("/storage/v1/object/")) return json({ Key: "k" });
    if (method === "GET") {
      return json([{
        id: RID, user_id: UID, kind: "bug", title: "t", status,
        created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
        last_operator_at: null, user_seen_at: null,
      }]);
    }
    if (method === "POST") return json([{ id: "m", report_id: RID }], 201);
    return json([], 204);
  }) as typeof fetch;
  const fs = {
    readFile: () => Promise.resolve(new Uint8Array([1, 2, 3])),
    writeFile: () => Promise.resolve(),
    mkdir: () => Promise.resolve(),
  };
  const client: FixClient = { url: "https://example.test", key: "test-key-0123456789", fetch: fetchFn, fs };
  return { client, calls };
}

Deno.test("commented can move to proposed, explained, in_progress, done", async () => {
  for (const to of ["proposed", "explained", "in_progress", "done"]) {
    const { client, calls } = fake("commented");
    const r = await setStatus(client, RID, to);
    assertEquals(r, { from: "commented", to });
    assertEquals(calls.filter((c) => c.method === "PATCH").length, 1);
  }
});

Deno.test("commented -> new needs --force", async () => {
  const { client, calls } = fake("commented");
  await assertRejects(async () => await setStatus(client, RID, "new"), Error, "not allowed");
  assertEquals(calls.filter((c) => c.method !== "GET").length, 0);
  await setStatus(client, RID, "new", { force: true });
  assertEquals(calls.filter((c) => c.method === "PATCH").length, 1);
});

Deno.test("postProposal on a commented report sets proposed", async () => {
  const { client, calls } = fake("commented");
  const res = await postProposal(client, RID, "t", "img.png");
  assertEquals(res.status, "proposed");
  assertEquals(calls.at(-1)!.method, "PATCH");
  assertEquals(calls.at(-1)!.body, { status: "proposed" });
});
