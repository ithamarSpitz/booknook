import { assertEquals } from "jsr:@std/assert@1";
import { cacheDir, repoRootFrom, runsDir } from "../../scripts/lib/run-dirs.ts";

const env = (o: Record<string, string> = {}) => ({ get: (k: string) => o[k] });
const URL_ = "file:///repo/scripts/lib/run-dirs.ts";

Deno.test("runsDir: flag > env > default", () => {
  assertEquals(runsDir(["--runs-dir", "/a"], env({ BOOKNOOK_RUNS_DIR: "/b" }), URL_), "/a");
  assertEquals(runsDir([], env({ BOOKNOOK_RUNS_DIR: "/b" }), URL_), "/b");
  assertEquals(runsDir([], env(), URL_), "/repo/runs");
});

Deno.test("cacheDir: flag, default under runs, --no-cache", () => {
  assertEquals(cacheDir(["--cache-dir", "/c"], env(), URL_), "/c");
  assertEquals(cacheDir([], env({ BOOKNOOK_RUNS_DIR: "/b" }), URL_), "/b/cache");
  assertEquals(cacheDir(["--no-cache", "--cache-dir", "/c"], env(), URL_), null);
});

Deno.test("Windows file URL gives a C: root", () => {
  assertEquals(repoRootFrom("file:///C:/x/scripts/lib/run-dirs.ts"), "C:/x");
  assertEquals(runsDir([], env(), "file:///C:/x/scripts/lib/run-dirs.ts"), "C:/x/runs");
});

Deno.test("percent-escaped file URLs are decoded (spaces, Hebrew)", () => {
  assertEquals(
    repoRootFrom("file:///C:/Users/John%20Doe/booknook/scripts/lib/run-dirs.ts"),
    "C:/Users/John Doe/booknook",
  );
  const hebrew = new URL("file:///C:/Users/איתמר/booknook/scripts/lib/run-dirs.ts").href;
  assertEquals(repoRootFrom(hebrew), "C:/Users/איתמר/booknook");
  assertEquals(
    runsDir([], env(), "file:///home/a%20b/booknook/scripts/lib/run-dirs.ts"),
    "/home/a b/booknook/runs",
  );
  assertEquals(
    cacheDir([], env(), "file:///home/a%20b/booknook/scripts/lib/run-dirs.ts"),
    "/home/a b/booknook/runs/cache",
  );
});
