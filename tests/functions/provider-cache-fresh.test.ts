import { assertEquals } from "jsr:@std/assert@1";
import {
  cachedFetch,
  type CacheFs,
  type CacheStats,
  isCachedFresh,
  newStats,
} from "../../scripts/lib/provider-cache.ts";

const PAGE =
  "https://simania.co.il/book/4242";
const PAGE_BODY =
  "<html><head><title>ספר מומצא | סימניה</title></head></html>";

function memoryFs() {
  const files = new Map<string, string>();
  let writes = 0;
  const fs: CacheFs = {
    readTextFile: (p) =>
      files.has(p)
        ? Promise.resolve(files.get(p)!)
        : Promise.reject(new Error("ENOENT")),
    writeTextFile: (p, t) => {
      writes++;
      files.set(p, t);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rename: (a, b) => {
      writes++;
      files.set(b, files.get(a)!);
      files.delete(a);
      return Promise.resolve();
    },
  };
  return { files, fs, writes: () => writes };
}

Deno.test("isCachedFresh is true after cachedFetch stores a page", async () => {
  const dir = "/cache";
  const mem = memoryFs();
  const stats = newStats();
  const base = (() =>
    Promise.resolve(new Response(PAGE_BODY, {
      status: 200,
      headers: { "content-type": "text/html" },
    }))) as typeof fetch;
  const f = cachedFetch(base, { dir, fs: mem.fs, stats, now: () => 1000 });
  await f(PAGE);
  assertEquals(
    await isCachedFresh(PAGE, { dir, fs: mem.fs, now: () => 1000 }),
    true,
  );
});

Deno.test("isCachedFresh uses the same canonical URL key as cachedFetch", async () => {
  const dir = "/cache";
  const mem = memoryFs();
  const nonCanonical = "HTTPS://SIMANIA.CO.IL:443/book/4242";
  const base = (() =>
    Promise.resolve(new Response(PAGE_BODY, { status: 200 }))) as typeof fetch;
  await cachedFetch(base, { dir, fs: mem.fs, now: () => 1000 })(nonCanonical);
  assertEquals(
    await isCachedFresh(nonCanonical, { dir, fs: mem.fs, now: () => 1000 }),
    true,
  );
});

Deno.test("isCachedFresh is false for a missing entry", async () => {
  const mem = memoryFs();
  assertEquals(
    await isCachedFresh(PAGE, { dir: "/cache", fs: mem.fs }),
    false,
  );
});

Deno.test("isCachedFresh is false when the entry expired", async () => {
  const dir = "/cache";
  const mem = memoryFs();
  const clock = { t: 1000 };
  const base = (() =>
    Promise.resolve(new Response(PAGE_BODY, { status: 200 }))) as typeof fetch;
  const f = cachedFetch(base, {
    dir,
    fs: mem.fs,
    ttlMs: 100,
    now: () => clock.t,
  });
  await f(PAGE);
  clock.t += 101;
  assertEquals(
    await isCachedFresh(PAGE, { dir, fs: mem.fs, ttlMs: 100, now: () => clock.t }),
    false,
  );
});

Deno.test("isCachedFresh is false for wrong version or non-cached host", async () => {
  const dir = "/cache";
  const mem = memoryFs();
  const base = (() =>
    Promise.resolve(new Response(PAGE_BODY, { status: 200 }))) as typeof fetch;
  await cachedFetch(base, { dir, fs: mem.fs, now: () => 1000 })(PAGE);
  const path = [...mem.files.keys()][0];
  const entry = JSON.parse(mem.files.get(path)!);
  mem.files.set(path, JSON.stringify({ ...entry, v: 1 }));
  assertEquals(
    await isCachedFresh(PAGE, { dir, fs: mem.fs, now: () => 1000 }),
    false,
  );
  assertEquals(
    await isCachedFresh("https://example.com/x", { dir, fs: mem.fs }),
    false,
  );
});

Deno.test("isCachedFresh performs no writes and leaves stats unchanged", async () => {
  const dir = "/cache";
  const mem = memoryFs();
  const stats: CacheStats = newStats();
  const base = (() =>
    Promise.resolve(new Response(PAGE_BODY, { status: 200 }))) as typeof fetch;
  const f = cachedFetch(base, { dir, fs: mem.fs, stats, now: () => 1000 });
  await f(PAGE);
  const beforeWrites = mem.writes();
  const snapshot = { ...stats };
  assertEquals(
    await isCachedFresh(PAGE, { dir, fs: mem.fs, stats, now: () => 1000 }),
    true,
  );
  assertEquals(mem.writes(), beforeWrites);
  assertEquals(stats, snapshot);
});
