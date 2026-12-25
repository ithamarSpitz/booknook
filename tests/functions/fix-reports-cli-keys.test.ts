import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
} from "jsr:@std/assert@1.0.14";
import { resolveConfig } from "../../scripts/lib/fix-reports.ts";
import { main } from "../../scripts/fix-reports.ts";

const KEY = "fake-cli-service-key-9876543210";
const URL_BASE = "https://cli.example.test";

function env(values: Record<string, string>) {
  return { get: (n: string) => values[n] };
}

function fakeKeys() {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    fn: () => {
      calls++;
      return Promise.resolve({ url: `${URL_BASE}/`, serviceKey: KEY });
    },
  };
}

Deno.test("env with both values does not call projectKeys", async () => {
  const keys = fakeKeys();
  const cfg = await resolveConfig(
    env({ SUPABASE_URL: "https://e.test", SUPABASE_SERVICE_ROLE_KEY: "k" }),
    { projectKeys: keys.fn },
  );
  assertEquals(cfg, { url: "https://e.test", key: "k" });
  assertEquals(keys.calls, 0);
});

Deno.test("file with only other names falls back to projectKeys", async () => {
  const keys = fakeKeys();
  const cfg = await resolveConfig(env({ BOOKNOOK_ENV_FILE: "/x" }), {
    readFile: () => ({ HARDCOVER_API_KEY: "a", TORIMITOR_DB_PASSWORD: "b" }),
    projectKeys: keys.fn,
  });
  assertEquals(cfg, { url: URL_BASE, key: KEY });
  assertEquals(keys.calls, 1);
});

Deno.test("only URL set throws and skips projectKeys", async () => {
  const keys = fakeKeys();
  await assertRejects(
    () =>
      resolveConfig(env({ SUPABASE_URL: "https://e.test" }), {
        projectKeys: keys.fn,
      }),
    Error,
    "SUPABASE_SERVICE_ROLE_KEY is missing",
  );
  assertEquals(keys.calls, 0);
});

Deno.test("projectKeys failure exits 2 without printing the key", async () => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(["list"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: env({}),
    projectKeys: () =>
      Promise.reject(new Error(`Supabase project keys command failed.`)),
  });
  assertEquals(code, 2);
  const output = out.concat(err).join("\n");
  assertStringIncludes(output, "Supabase project keys command failed.");
  assert(!output.includes(KEY));
});

Deno.test("main list uses CLI keys; key only in headers", async () => {
  const keys = fakeKeys();
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const fetchFn = ((input: string | URL | Request, init?: RequestInit) => {
    seen.push({
      url: String(input),
      headers: { ...(init?.headers as Record<string, string>) },
    });
    return Promise.resolve(new Response("[]", { status: 200 }));
  }) as typeof fetch;
  const code = await main(["list"], {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    env: env({}),
    fetch: fetchFn,
    projectKeys: keys.fn,
  });
  assertEquals(code, 0);
  assertEquals(seen.length, 1);
  assertStringIncludes(seen[0].url, `${URL_BASE}/rest/v1/fix_reports`);
  assert(!seen[0].url.includes(KEY));
  assertEquals(seen[0].headers.apikey, KEY);
  assert(!out.concat(err).join("\n").includes(KEY));
});
