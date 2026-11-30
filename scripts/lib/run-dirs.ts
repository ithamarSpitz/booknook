// Runs and cache directory resolution (S54).

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  const v = i >= 0 ? args[i + 1] : undefined;
  return v === undefined || v === "" ? undefined : v;
}

/** Local path of a `file:` URL, percent-escapes decoded (spaces, Hebrew
 * names). Windows `file:///C:/...` keeps its drive letter. No dependency. */
function filePath(moduleUrl: string): string {
  const pathname = decodeURIComponent(new URL(moduleUrl).pathname);
  return /^\/[A-Za-z]:\//.test(pathname) ? pathname.slice(1) : pathname;
}

/** Repo root from a module URL: three levels up from `scripts/lib/<file>`. */
export function repoRootFrom(moduleUrl: string): string {
  const parts = filePath(moduleUrl).replace(/\\/g, "/").split("/");
  return parts.slice(0, -3).join("/");
}

export function runsDir(
  args: string[],
  env: { get(name: string): string | undefined },
  moduleUrl: string = import.meta.url,
): string {
  return flag(args, "--runs-dir") ?? (env.get("BOOKNOOK_RUNS_DIR") || undefined) ??
    `${repoRootFrom(moduleUrl)}/runs`;
}

export function cacheDir(
  args: string[],
  env: { get(name: string): string | undefined },
  moduleUrl: string = import.meta.url,
): string | null {
  if (args.includes("--no-cache")) return null;
  return flag(args, "--cache-dir") ??
    `${runsDir(args, env, moduleUrl)}/cache`;
}
