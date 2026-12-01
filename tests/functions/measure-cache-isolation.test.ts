import type { Sql } from "npm:postgres@3.4.5";
import { assertEquals } from "jsr:@std/assert@1.0.14";
import {
  cliOverrides,
  type InUseWork,
  main,
  runDefaults,
  type RunDeps,
  type UnlinkedEvidenceProviders,
} from "../../scripts/measure-links.ts";
import { cachedFetch, type CacheFs } from "../../scripts/lib/provider-cache.ts";
import { simaniaPageUrl } from "../../scripts/lib/simania-page.ts";

const HEBREW_AUTHOR = "כותב בדוי";

const env = (runsDir?: string) => ({
  get: (name: string) => name === "BOOKNOOK_RUNS_DIR" ? runsDir : undefined,
});

Deno.test("runDefaults resolves only an explicit cache directory", () => {
  assertEquals(runDefaults.resolveCacheDir(["--all"], env("/real/runs")), null);
  assertEquals(
    runDefaults.resolveCacheDir(
      ["--all", "--cache-dir", "/tmp/invented"],
      env(),
    ),
    "/tmp/invented",
  );
  assertEquals(
    runDefaults.resolveCacheDir(
      ["--all", "--cache-dir", "/tmp/invented", "--no-cache"],
      env(),
    ),
    null,
  );
});

Deno.test("cliOverrides keeps the default runs cache behavior", () => {
  const resolve = cliOverrides().resolveCacheDir!;
  assertEquals(resolve(["--all"], env("/some/dir")), "/some/dir/cache");
  assertEquals(resolve(["--all", "--no-cache"], env("/some/dir")), null);
});

const work = (id: number): InUseWork => ({
  id: `invented-work-${id}`,
  original_title: `Invented Work ${id}`,
  original_authors: [`Imaginary Writer ${id}`],
  has_hebrew: false,
  simania_id: null,
});

function harness(ids: number[]) {
  const works = ids.map(work);
  const providers: UnlinkedEvidenceProviders = {
    hebrewAuthor: (name) =>
      Promise.resolve(`${HEBREW_AUTHOR} ${name.replace(/\D/g, "")}`),
    searchBooks: (author) => {
      const id = Number(author.replace(/\D/g, ""));
      return Promise.resolve([{
        id,
        title: `ספר בדוי ${id}`,
        author,
      }]);
    },
    nliOriginal: () => Promise.resolve(null),
    wikidataOriginal: () => Promise.resolve(null),
    wikidataWork: () => Promise.resolve(null),
  };
  const logs: string[] = [];
  const deps: Partial<RunDeps> = {
    openProdDb:
      (() => Promise.resolve({ end: () => {} } as unknown as Sql)) as RunDeps[
        "openProdDb"
      ],
    loadInUseWorks: () => Promise.resolve(works),
    loadAllWorks: () => Promise.resolve(works),
    loadLinkedSimaniaIds: () => Promise.resolve(new Set()),
    loadEditionWork: () => Promise.resolve(null),
    providers,
    pageOriginal: () => Promise.resolve(null),
    pageSpacingMs: 0,
    log: (message) => logs.push(message),
    error: () => {},
  };
  return { deps, logs };
}

Deno.test("main test path never reads the default runs cache", async () => {
  const h = harness([910_000_001, 910_000_002]);
  let resolverCalls = 0;
  h.deps.resolveCacheDir = (args, environment) => {
    resolverCalls++;
    const dir = runDefaults.resolveCacheDir(args, environment);
    assertEquals(dir, null);
    return dir;
  };

  assertEquals(await main(["--all"], h.deps), 0);
  assertEquals(resolverCalls, 1);
  const summary = JSON.parse(h.logs.at(-1)!);
  assertEquals(summary.page_fetches, 2);
  assertEquals(summary.page_calls, 2);
});

Deno.test("main uses an explicitly selected cache directory", async () => {
  const ids = [920_000_001, 920_000_002];
  const dir = "/invented/measure-cache";
  const files = new Map<string, string>();
  const fs: CacheFs = {
    readTextFile: (path) =>
      files.has(path)
        ? Promise.resolve(files.get(path)!)
        : Promise.reject(new Error("ENOENT")),
    writeTextFile: (path, text) => {
      files.set(path, text);
      return Promise.resolve();
    },
    mkdir: () => Promise.resolve(),
    rename: (from, to) => {
      files.set(to, files.get(from)!);
      files.delete(from);
      return Promise.resolve();
    },
  };
  const originalReadTextFile = Deno.readTextFile;
  const readTextFile: typeof Deno.readTextFile = (path) =>
    fs.readTextFile(String(path));
  try {
    const stubFetch = (() =>
      Promise.resolve(
        new Response(
          "<html><head><title>ספר בדוי | סימניה</title></head></html>",
          { status: 200, headers: { "content-type": "text/html" } },
        ),
      )) as typeof fetch;
    await cachedFetch(stubFetch, { dir, fs })(simaniaPageUrl(ids[0]));
    Deno.readTextFile = readTextFile;

    const h = harness(ids);
    assertEquals(await main(["--all", "--cache-dir", dir], h.deps), 0);
    const summary = JSON.parse(h.logs.at(-1)!);
    assertEquals(summary.page_fetches, 1);
    assertEquals(summary.page_calls, 2);
  } finally {
    Deno.readTextFile = originalReadTextFile;
  }
});
