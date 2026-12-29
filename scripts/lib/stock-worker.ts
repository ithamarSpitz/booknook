/**
 * Serves the Haifa/Tirat lookup queue (public.stock_requests). Outbound only:
 * a Realtime websocket for wake-ups and REST calls for the work. Everything
 * external is injected so tests never touch the network. The key is never
 * logged.
 */
import { redact } from "./fix-reports.ts";
import {
  type CatalogKey,
  type CatalogLookup,
  lookupCatalog,
} from "../../supabase/functions/_shared/haifa-catalog.ts";
import { lookupSimaniaStores } from "../../supabase/functions/_shared/simania-stores.ts";

export const TOPIC = "realtime:stock-requests";
const HEARTBEAT_MS = 25_000;
const MAX_BACKOFF_S = 60;
const SWEEP_MS = 30_000;
const REST_TIMEOUT_MS = 10_000;

export function realtimeUrl(baseUrl: string, key: string): string {
  const base = baseUrl.replace(/\/+$/, "").replace(
    /^http(s?):\/\//i,
    (_m, s) => s ? "wss://" : "ws://",
  );
  return `${base}/realtime/v1/websocket?apikey=${
    encodeURIComponent(key)
  }&vsn=1.0.0`;
}

export function joinMessage(ref: string, key = "") {
  return {
    topic: TOPIC,
    event: "phx_join",
    ref,
    join_ref: ref,
    payload: {
      config: {
        broadcast: { ack: false, self: false },
        presence: { key: "" },
        postgres_changes: [
          { event: "INSERT", schema: "public", table: "stock_requests" },
        ],
      },
      access_token: key,
    },
  };
}

export interface SocketLike {
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export type StockSource = CatalogKey | "simania-stores";

export interface StockRequest {
  id: number;
  key: string;
  source: StockSource;
  simania_id: number;
  title: string;
  author: string | null;
}

export interface WorkerDeps {
  /** Supabase project URL. */
  url: string;
  key: string;
  connect: (url: string) => SocketLike;
  fetch: typeof fetch;
  lookup?: (
    source: CatalogKey,
    book: { title: string; author: string | null },
    fetcher: typeof fetch,
  ) => Promise<CatalogLookup>;
  lookupStores?: (
    simaniaId: number,
    fetcher: typeof fetch,
  ) => Promise<CatalogLookup>;
  now?: () => number;
  out: (line: string) => void;
  err: (line: string) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  signal?: AbortSignal;
}

/** Runs until signal aborts. */
export function runWorker(deps: WorkerDeps): Promise<void> {
  const { key, out, err, setTimer, clearTimer, signal } = deps;
  const lookup = deps.lookup ?? lookupCatalog;
  const lookupStores = deps.lookupStores ?? lookupSimaniaStores;
  const now = deps.now ?? Date.now;
  const base = deps.url.replace(/\/+$/, "");
  const socketUrl = realtimeUrl(base, key);
  const safe = (text: string) =>
    redact(redact(text, key), encodeURIComponent(key));
  const errText = (e: unknown) => {
    const m = (e as { message?: unknown })?.message;
    return safe(
      typeof m === "string" ? m : typeof e === "string" ? e : "socket error",
    );
  };

  let stopped = false;
  let draining = false;
  let again = false;
  /** One lane per source: the end of its first-in, first-out chain. */
  const lanes = new Map<StockSource, Promise<void>>();
  /** Ids queued or running, so a reclaimed row is not looked up twice. */
  const held = new Set<number>();

  /** A PostgREST call. The response body of a failure is never reported. */
  async function rest(
    method: string,
    path: string,
    body: unknown,
    prefer?: string,
  ): Promise<string> {
    const response = await deps.fetch(`${base}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REST_TIMEOUT_MS),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(
        `${method} ${path.split("?")[0]}: HTTP ${response.status}`,
      );
    }
    return text;
  }

  async function claim(): Promise<StockRequest | null> {
    const text = await rest("POST", "rpc/claim_stock_request", {});
    return (JSON.parse(text) as StockRequest[])[0] ?? null;
  }

  async function serve(row: StockRequest): Promise<void> {
    const started = now();
    let found: CatalogLookup;
    try {
      found = row.source === "simania-stores"
        ? await lookupStores(row.simania_id, deps.fetch)
        : await lookup(
          row.source,
          { title: row.title, author: row.author },
          deps.fetch,
        );
    } catch {
      found = { status: "unknown", places: [] };
    }
    await rest("POST", "stock_cache?on_conflict=key", {
      key: row.key,
      status: found.status,
      places: found.places,
      fetched_at: new Date(now()).toISOString(),
    }, "resolution=merge-duplicates,return=minimal");
    await rest("PATCH", `stock_requests?id=eq.${row.id}`, {
      done_at: new Date(now()).toISOString(),
    }, "return=minimal");
    out(
      `${
        new Date(now()).toISOString()
      } ${row.source} simania_id=${row.simania_id} status=${found.status} places=${found.places.length} ms=${
        now() - started
      }`,
    );
    // A catalog branch missing from BRANCHES; logged only, never cached.
    if (found.unmapped?.length) {
      err(
        `${row.source} simania_id=${row.simania_id} unmapped=${found.unmapped.length} ${
          safe(found.unmapped.join(" | "))
        }`,
      );
    }
  }

  /** Puts a claimed row at the back of its catalog's lane. */
  function enqueue(row: StockRequest): void {
    if (held.has(row.id)) return;
    held.add(row.id);
    const previous = lanes.get(row.source) ?? Promise.resolve();
    lanes.set(
      row.source,
      previous.then(async () => {
        try {
          if (!stopped) await serve(row);
        } catch (e) {
          // The claim expires, so the row is retried while still wanted.
          err(`request ${row.id} failed: ${errText(e)}`);
        } finally {
          held.delete(row.id);
        }
      }),
    );
  }

  /**
   * One claiming loop at a time; a wake-up during it makes it look again. It
   * never waits for the lanes, so a new row is claimed while lookups run.
   */
  async function drain(): Promise<void> {
    if (draining) {
      again = true;
      return;
    }
    draining = true;
    try {
      do {
        again = false;
        while (!stopped) {
          const row = await claim();
          if (!row) break;
          enqueue(row);
        }
      } while (again && !stopped);
    } catch (e) {
      err(`drain failed: ${errText(e)}`);
    } finally {
      draining = false;
    }
  }

  return new Promise<void>((resolve) => {
    let backoff = 1;
    let refN = 0;
    let socket: SocketLike | null = null;
    let hb: unknown = null;
    let retry: unknown = null;
    let sweep: unknown = null;

    const stopHeartbeat = () => {
      if (hb !== null) clearTimer(hb);
      hb = null;
    };
    const drop = (sock: SocketLike | null) => {
      if (!sock) return;
      sock.onopen =
        sock.onmessage =
        sock.onclose =
        sock.onerror =
          null;
      try {
        sock.close();
      } catch { /* ignore */ }
    };
    const reconnect = (sock: SocketLike | null, reason: string) => {
      if (stopped || (sock && sock !== socket) || retry !== null) return;
      stopHeartbeat();
      drop(sock);
      socket = null;
      const wait = backoff;
      backoff = Math.min(backoff * 2, MAX_BACKOFF_S);
      err(`reconnecting in ${wait}s${reason ? `: ${safe(reason)}` : ""}`);
      retry = setTimer(() => {
        retry = null;
        open();
      }, wait * 1000);
    };
    const open = () => {
      if (stopped) return;
      let sock: SocketLike;
      try {
        sock = deps.connect(socketUrl);
      } catch (e) {
        reconnect(null, errText(e));
        return;
      }
      socket = sock;
      sock.onopen = () => {
        try {
          sock.send(JSON.stringify(joinMessage(String(++refN), key)));
        } catch (e) {
          reconnect(sock, errText(e));
          return;
        }
        const beat = () => {
          try {
            sock.send(JSON.stringify({
              topic: "phoenix",
              event: "heartbeat",
              payload: {},
              ref: String(++refN),
            }));
          } catch (e) {
            reconnect(sock, errText(e));
            return;
          }
          hb = setTimer(beat, HEARTBEAT_MS);
        };
        hb = setTimer(beat, HEARTBEAT_MS);
      };
      sock.onmessage = (ev) => {
        // deno-lint-ignore no-explicit-any
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.event === "phx_reply") {
          const status = msg.payload?.status;
          if (status === "ok") backoff = 1;
          else if (status === "error") {
            const r = msg.payload?.response?.reason ?? "join error";
            reconnect(sock, `reply error: ${String(r)}`);
          }
        } else if (msg.event === "phx_error" || msg.event === "phx_close") {
          if (msg.topic === TOPIC) reconnect(sock, `channel ${msg.event}`);
        } else if (msg.event === "postgres_changes" && msg.topic === TOPIC) {
          drain();
        }
      };
      sock.onclose = () => reconnect(sock, "socket closed");
      sock.onerror = (e) => reconnect(sock, errText(e));
    };
    /** Safety net for wake-ups lost while the socket was down. */
    const scheduleSweep = () => {
      sweep = setTimer(() => {
        scheduleSweep();
        drain();
      }, SWEEP_MS);
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stopHeartbeat();
      if (retry !== null) clearTimer(retry);
      if (sweep !== null) clearTimer(sweep);
      retry = sweep = null;
      drop(socket);
      socket = null;
      resolve();
    };
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
    open();
    scheduleSweep();
    drain();
  });
}
