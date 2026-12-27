import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.14";
import {
  downloadImages,
  type FileIo,
  type FixClient,
  makeClient,
  postMessage,
} from "../../scripts/lib/fix-reports.ts";
import { main } from "../../scripts/fix-reports.ts";

const KEY = "test-service-key-0123456789";
const RID = "11111111-1111-1111-1111-111111111111";
const UID = "22222222-2222-2222-2222-222222222222";
const memory = new Map<string, Uint8Array>();
const fs: FileIo = {
  readFile: (p) =>
    memory.has(p)
      ? Promise.resolve(memory.get(p)!)
      : Promise.reject(new Error("missing")),
  writeFile: (p, b) => {
    memory.set(p, b);
    return Promise.resolve();
  },
  mkdir: () => Promise.resolve(),
};
const img = (name: string) => {
  memory.set(`/m/${name}`, new Uint8Array(4));
  return `/m/${name}`;
};

interface Call {
  url: string;
  method: string;
  body: unknown;
}
function fake(messages: unknown[] = []): { client: FixClient; calls: Call[] } {
  const calls: Call[] = [];
  const f = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    calls.push({
      url,
      method,
      body: raw && !(raw instanceof Blob) ? JSON.parse(String(raw)) : null,
    });
    const json = (v: unknown, s = 200) =>
      Promise.resolve(new Response(JSON.stringify(v), { status: s }));
    if (url.includes("/storage/") && method === "GET") {
      return Promise.resolve(new Response(new Uint8Array([1])));
    }
    if (url.includes("/storage/")) return json({ Key: "ok" });
    if (url.includes("/rest/v1/fix_messages") && method === "GET") {
      return json(messages);
    }
    if (url.includes("/rest/v1/fix_messages")) return json([{ id: "n" }], 201);
    if (url.includes("/rest/v1/fix_reports") && method === "GET") {
      return json([{ id: RID, user_id: UID, status: "new", kind: "bug" }]);
    }
    return Promise.resolve(new Response(null, { status: 204 }));
  }) as typeof fetch;
  return { client: makeClient({ url: "https://example.test", key: KEY }, f, fs), calls };
}

Deno.test("postMessage uploads 3 images then inserts image_paths", async () => {
  const { client, calls } = fake();
  await postMessage(client, RID, "x", [img("a.png"), img("b.jpg"), img("c.webp")]);
  const uploads = calls.filter((c) => c.url.includes("/storage/"));
  const insert = calls.find((c) =>
    c.method === "POST" && c.url.includes("/rest/v1/fix_messages")
  )!;
  assertEquals(uploads.length, 3);
  const body = insert.body as { image_path: string; image_paths: string[] };
  assertEquals(body.image_paths.length, 3);
  assertEquals(body.image_path, body.image_paths[0]);
  for (const p of body.image_paths) assert(p.startsWith(`${UID}/${RID}/`));
});

Deno.test("invalid image sets send no request", async () => {
  const six = Array.from({ length: 6 }, (_, i) => img(`s${i}.png`));
  const a = fake();
  await assertRejects(() => postMessage(a.client, RID, "x", six));
  assertEquals(a.calls.length, 0);
  const b = fake();
  await assertRejects(() =>
    postMessage(b.client, RID, "x", [img("a.png"), img("bad.gif"), img("c.png")])
  );
  assertEquals(b.calls.length, 0);
});

function run(args: string[], f: ReturnType<typeof fake>) {
  const out: string[] = [];
  const err: string[] = [];
  const env = {
    get: (n: string) =>
      ({ SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: KEY } as Record<string, string>)[n],
  };
  return main(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    fetch: f.client.fetch,
    fs,
    env,
  }).then((code) => ({ code, out, err }));
}

Deno.test("CLI takes repeated --image; 6 is a usage error", async () => {
  const f = fake();
  const ok = await run(
    ["propose", RID, "--text", "t", "--image", img("p1.png"), "--image", img("p2.png")],
    f,
  );
  assertEquals(ok.code, 0);
  const insert = f.calls.find((c) =>
    c.method === "POST" && c.url.includes("/rest/v1/fix_messages")
  )!;
  assertEquals((insert.body as { image_paths: string[] }).image_paths.length, 2);

  const g = fake();
  const args = ["propose", RID, "--text", "t"];
  for (let i = 0; i < 6; i++) args.push("--image", img(`q${i}.png`));
  const bad = await run(args, g);
  assertEquals(bad.code, 1);
  assertEquals(g.calls.length, 0);
});

Deno.test("downloadImages saves image_paths and legacy image_path", async () => {
  const { client } = fake([
    { id: "m1", image_path: `${UID}/${RID}/a.png`, image_paths: [`${UID}/${RID}/a.png`, `${UID}/${RID}/b.png`] },
    { id: "m2", image_path: `${UID}/${RID}/old.png`, image_paths: null },
    { id: "m3", image_path: null },
  ]);
  const saved = await downloadImages(client, RID, "/out");
  assertEquals(saved, [`/out/${RID}/a.png`, `/out/${RID}/b.png`, `/out/${RID}/old.png`]);
});
