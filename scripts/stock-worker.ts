/**
 * Long-running worker for Haifa/Tirat library lookups. Those catalogs accept
 * only Israeli IP addresses, so this runs on the operator's VM and opens only
 * outbound connections. Config comes from the same env / BOOKNOOK_ENV_FILE /
 * Supabase CLI login fallback as fix-reports.ts. The key is never printed.
 * Runbook: docs/stock-worker.md.
 *
 * Usage:
 *   deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/stock-worker.ts
 *
 * Keep-alive (tmux on the VM):
 *   tmux new -d -s stock-worker 'cd /home/ubuntu/projects/booknook && while true; do node_modules/.bin/deno run --allow-net --allow-env --allow-read --allow-run=npx scripts/stock-worker.ts; sleep 5; done'
 *
 * Stop with Ctrl+C. Exit 2 on a config error.
 */
import { redact, resolveConfig } from "./lib/fix-reports.ts";
import { runWorker, type SocketLike } from "./lib/stock-worker.ts";

if (import.meta.main) {
  let config: { url: string; key: string };
  try {
    config = await resolveConfig(Deno.env);
  } catch (error) {
    console.error(
      redact((error as Error)?.message ?? String(error), undefined),
    );
    Deno.exit(2);
  }
  const controller = new AbortController();
  Deno.addSignalListener("SIGINT", () => controller.abort());
  Deno.addSignalListener("SIGTERM", () => controller.abort());
  console.log("listening");
  await runWorker({
    url: config.url,
    key: config.key,
    connect: (url) => new WebSocket(url) as unknown as SocketLike,
    fetch: (input, init) => fetch(input, init),
    out: (line) => console.log(line),
    err: (line) => console.error(redact(line, config.key)),
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as number),
    signal: controller.signal,
  });
  Deno.exit(0);
}
