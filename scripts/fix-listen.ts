/**
 * Long-running operator listener: prints one line per fix report/message
 * INSERT or UPDATE pushed by Supabase Realtime. Config comes from the same
 * env / BOOKNOOK_ENV_FILE / Supabase CLI login fallback as fix-reports.ts.
 * The key is never printed.
 *
 * Usage:
 *   deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/fix-listen.ts
 *
 * Stop with Ctrl+C. Exit 2 on a config error.
 */
import { redact, resolveConfig } from "./lib/fix-reports.ts";
import { listen, realtimeUrl, type SocketLike } from "./lib/fix-listen.ts";

if (import.meta.main) {
  let config: { url: string; key: string };
  try {
    config = await resolveConfig(Deno.env);
  } catch (error) {
    console.error(redact((error as Error)?.message ?? String(error), undefined));
    Deno.exit(2);
  }
  const controller = new AbortController();
  Deno.addSignalListener("SIGINT", () => controller.abort());
  console.log("listening");
  await listen({
    url: realtimeUrl(config.url, config.key),
    key: config.key,
    connect: (url) => new WebSocket(url) as unknown as SocketLike,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as number),
    signal: controller.signal,
  });
  Deno.exit(0);
}
