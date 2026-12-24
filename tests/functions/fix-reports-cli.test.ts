import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.14";
import {
  downloadImages,
  type FileIo,
  type FixClient,
  listReports,
  loadConfig,
  makeClient,
  postMessage,
  postProposal,
  postReply,
  setStatus,
} from "../../scripts/lib/fix-reports.ts";
import { main } from "../../scripts/fix-reports.ts";

const KEY = "test-service-key-0123456789";
const URL_BASE = "https://example.test";
const RID = "11111111-1111-1111-1111-111111111111";
const UID = "22222222-2222-2222-2222-222222222222";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function fakeFetch(
  status: string,
  opts: { failWith?: string } = {},
): { client: FixClient; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body = raw instanceof Blob
      ? null
      : raw
      ? JSON.parse(String(raw))
      : null;
    calls.push({
      url,
      method,
      headers: { ...(init?.headers as Record<string, string>) },
      body,
    });
    const json = (v: unknown, s = 200) =>
      Promise.resolve(
        new Response(s === 204 ? null : JSON.stringify(v), { status: s }),
      );
    if (opts.failWith) return json({ message: opts.failWith }, 500);
    if (url.includes("/storage/v1/object/") && method === "GET") {
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
    }
    if (url.includes("/storage/v1/")) return json({ Key: "ok" });
    if (url.includes("/rest/v1/fix_messages") && method === "GET") {
      return json([
        {
          id: "m1",
          report_id: RID,
          author: "user",
          kind: "message",
          body: "hi",
          image_path: `${UID}/${RID}/a.png`,
          created_at: "t1",
        },
        {
          id: "m2",
          report_id: RID,
          author: "operator",
          kind: "message",
          body: "yo",
          image_path: null,
          created_at: "t2",
        },
      ]);
    }
    if (url.includes("/rest/v1/fix_messages")) {
      return json([{ id: "new" }], 201);
    }
    if (url.includes("/rest/v1/fix_reports") && method === "GET") {
      return json([{
        id: RID,
        user_id: UID,
        status,
        kind: "bug",
        title: "t",
        fix_messages: [{ count: 2 }],
      }]);
    }
    return json(null, 204);
  }) as typeof fetch;
  return {
    client: makeClient({ url: URL_BASE, key: KEY }, fetchFn, memoryFs),
    calls,
  };
}

const memory = new Map<string, Uint8Array>();
const memoryFs: FileIo = {
  readFile: (path) => {
    const bytes = memory.get(path);
    return bytes
      ? Promise.resolve(bytes)
      : Promise.reject(new Error("missing"));
  },
  writeFile: (path, bytes) => {
    memory.set(path, bytes);
    return Promise.resolve();
  },
  mkdir: () => Promise.resolve(),
};

function tmpImage(name = "x.png", size = 4): Promise<string> {
  const path = `/mem/${name}`;
  memory.set(path, new Uint8Array(size));
  return Promise.resolve(path);
}

Deno.test("list and show use PostgREST URLs with key only in headers and never in output", async () => {
  const { client, calls } = fakeFetch("new");
  const rows = await listReports(client, { status: "new" });
  assertEquals(rows[0].message_count, 2);
  assertStringIncludes(calls[0].url, "/rest/v1/fix_reports?");
  assertStringIncludes(calls[0].url, "status=eq.new");
  assertStringIncludes(calls[0].url, "order=created_at.desc");

  const out: string[] = [];
  const err: string[] = [];
  const f = fakeFetch("new");
  const env = {
    get: (n: string) =>
      ({ SUPABASE_URL: URL_BASE, SUPABASE_SERVICE_ROLE_KEY: KEY } as Record<
        string,
        string
      >)[n],
  };
  const dl = "/mem/dl";
  const code1 = await main(["list"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env,
    fetch: f.client.fetch,
    fs: memoryFs,
  });
  const code2 = await main(["show", RID, "--download", dl, "--json"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env,
    fetch: f.client.fetch,
    fs: memoryFs,
  });
  assertEquals([code1, code2], [0, 0]);
  for (const c of [...calls, ...f.calls]) {
    assertEquals(c.headers.apikey, KEY);
    assertEquals(c.headers.Authorization, `Bearer ${KEY}`);
    assert(!c.url.includes(KEY));
  }
  assert(!out.join("\n").includes(KEY));
  assert(!err.join("\n").includes(KEY));
});

Deno.test("downloadImages writes files under dir/reportId", async () => {
  const { client } = fakeFetch("new");
  const dir = "/mem/out";
  const paths = await downloadImages(client, RID, dir);
  assertEquals(paths, [`${dir}/${RID}/a.png`]);
  assertEquals(Array.from(memory.get(paths[0])!), [1, 2, 3]);
});

Deno.test("postMessage with image uploads then inserts an operator message", async () => {
  const { client, calls } = fakeFetch("new");
  await postMessage(client, RID, "hello", await tmpImage());
  const uploads = calls.filter((c) =>
    c.url.includes("/storage/v1/object/fix-images/")
  );
  const inserts = calls.filter((c) =>
    c.method === "POST" && c.url.includes("/rest/v1/fix_messages")
  );
  assertEquals(uploads.length, 1);
  assertEquals(inserts.length, 1);
  assert(uploads[0].url.includes(`/fix-images/${UID}/${RID}/`));
  assert(uploads[0].url.endsWith(".png"));
  assert(calls.indexOf(uploads[0]) < calls.indexOf(inserts[0]));
  const body = inserts[0].body as Record<string, string>;
  assertEquals(body.author, "operator");
  assertEquals(body.kind, "message");
  assert(body.image_path.startsWith(`${UID}/${RID}/`));
});

Deno.test("postMessage rejects bad image types and sizes", async () => {
  const { client } = fakeFetch("new");
  await assertRejects(
    async () => await postMessage(client, RID, "x", await tmpImage("x.gif")),
    Error,
    "png, jpeg or webp",
  );
  await assertRejects(
    async () =>
      await postMessage(
        client,
        RID,
        "x",
        await tmpImage("x.png", 5 * 1024 * 1024 + 1),
      ),
    Error,
    "5 MB",
  );
});

Deno.test("postReply moves new to explained, leaves proposed alone", async () => {
  const a = fakeFetch("new");
  await postReply(a.client, RID, "t");
  const patches = a.calls.filter((c) => c.method === "PATCH");
  assertEquals(patches.length, 1);
  assertEquals(patches[0].body, { status: "explained" });

  const b = fakeFetch("proposed");
  await postReply(b.client, RID, "t");
  assertEquals(b.calls.filter((c) => c.method === "PATCH").length, 0);
});

Deno.test("postProposal without image fails with no request", async () => {
  const { client, calls } = fakeFetch("new");
  await assertRejects(
    async () => await postProposal(client, RID, "t"),
    Error,
    "image",
  );
  assertEquals(calls.length, 0);
});

Deno.test("postProposal inserts a proposal then sets proposed", async () => {
  const { client, calls } = fakeFetch("explained");
  await postProposal(client, RID, "t", await tmpImage());
  const insert = calls.find((c) =>
    c.method === "POST" && c.url.includes("fix_messages")
  )!;
  assertEquals((insert.body as Record<string, string>).kind, "proposal");
  assertEquals(calls.at(-1)!.body, { status: "proposed" });
});

Deno.test("setStatus transitions", async () => {
  const ok = fakeFetch("new");
  await setStatus(ok.client, RID, "explained");
  assertEquals(ok.calls.filter((c) => c.method === "PATCH").length, 1);
  const msg = ok.calls.find((c) => c.method === "POST")!.body as Record<
    string,
    string
  >;
  assertEquals(msg.kind, "status");
  assertEquals(msg.author, "operator");
  assert(msg.body.length > 0);

  const refused = fakeFetch("new");
  await assertRejects(
    async () => await setStatus(refused.client, RID, "done"),
    Error,
    "not allowed",
  );
  assertEquals(refused.calls.filter((c) => c.method !== "GET").length, 0);
  await setStatus(refused.client, RID, "done", { force: true });
  assertEquals(refused.calls.filter((c) => c.method === "PATCH").length, 1);

  const unknown = fakeFetch("new");
  await assertRejects(
    async () => await setStatus(unknown.client, RID, "bogus"),
    Error,
    "Unknown status",
  );
  assertEquals(unknown.calls.length, 0);
});

Deno.test("missing key names the variable; API errors are redacted", async () => {
  const env = {
    get: (n: string) => (n === "SUPABASE_URL" ? URL_BASE : undefined),
  };
  let message = "";
  try {
    loadConfig(env);
  } catch (e) {
    message = (e as Error).message;
  }
  assertEquals(message, "SUPABASE_SERVICE_ROLE_KEY is missing");

  const { client } = fakeFetch("new", { failWith: `bad key ${KEY}` });
  const error = await assertRejects(async () => await listReports(client));
  assert(!(error as Error).message.includes(KEY));
  assertStringIncludes((error as Error).message, "[redacted]");

  const err: string[] = [];
  const f = fakeFetch("new", { failWith: `bad key ${KEY}` });
  const code = await main(["list"], {
    out: () => {},
    err: (l) => err.push(l),
    env: {
      get: (n: string) =>
        ({ SUPABASE_URL: URL_BASE, SUPABASE_SERVICE_ROLE_KEY: KEY } as Record<
          string,
          string
        >)[n],
    },
    fetch: f.client.fetch,
    fs: memoryFs,
  });
  assertEquals(code, 2);
  assert(!err.join("").includes(KEY));
});

Deno.test("usage errors exit 1", async () => {
  const code = await main(["propose", RID, "--text", "x"], {
    out: () => {},
    err: () => {},
    env: { get: () => undefined },
  });
  assertEquals(code, 1);
});
