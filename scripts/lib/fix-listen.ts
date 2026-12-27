import { redact } from "./fix-reports.ts";

export const TOPIC = "realtime:fix-reports";
const HEARTBEAT_MS = 25_000;
const MAX_BACKOFF_S = 60;

export function realtimeUrl(baseUrl: string, key: string): string {
  const base = baseUrl.replace(/\/+$/, "").replace(/^http(s?):\/\//i, (_m, s) =>
    s ? "wss://" : "ws://");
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
          { event: "INSERT", schema: "public", table: "fix_reports" },
          { event: "UPDATE", schema: "public", table: "fix_reports" },
          { event: "INSERT", schema: "public", table: "fix_messages" },
        ],
      },
      access_token: key,
    },
  };
}

// deno-lint-ignore no-explicit-any
type Json = any;

/** One log line for a postgres_changes payload, or null. No body/paths/user ids. */
export function formatChange(payload: Json): string | null {
  const data = payload?.data ?? payload;
  if (!data || typeof data !== "object") return null;
  const table = data.table;
  const type = data.type;
  if (data.schema !== undefined && data.schema !== "public") return null;
  if (table !== "fix_reports" && table !== "fix_messages") return null;
  if (type !== "INSERT" && type !== "UPDATE") return null;
  const rec = data.record ?? {};
  const id = table === "fix_reports" ? rec.id : rec.report_id;
  const time = data.commit_timestamp
    ? new Date(data.commit_timestamp).toISOString()
    : "-";
  const v = (x: unknown) => (x === undefined || x === null || x === "") ? "-" : String(x);
  return `${time} ${table} ${type} report=${v(id)} status=${v(rec.status)} author=${
    v(rec.author)
  } kind=${v(rec.kind)}`;
}

export interface SocketLike {
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  send(data: string): void;
  close(): void;
}

export interface ListenDeps {
  url: string;
  key: string;
  connect: (url: string) => SocketLike;
  out: (line: string) => void;
  err: (line: string) => void;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  signal?: AbortSignal;
}

/** Runs until signal aborts. */
export function listen(deps: ListenDeps): Promise<void> {
  const { key, out, err, setTimer, clearTimer, signal } = deps;
  const safe = (text: string) =>
    redact(redact(text, key), encodeURIComponent(key));
  const errText = (e: unknown) => {
    const m = (e as { message?: unknown })?.message;
    return safe(typeof m === "string" ? m : typeof e === "string" ? e : "socket error");
  };
  return new Promise<void>((resolve) => {
    let backoff = 1;
    let refN = 0;
    let socket: SocketLike | null = null;
    let hb: unknown = null;
    let retry: unknown = null;
    let stopped = false;

    const stopHeartbeat = () => {
      if (hb !== null) clearTimer(hb);
      hb = null;
    };
    const drop = (sock: SocketLike | null) => {
      if (!sock) return;
      sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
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
        sock = deps.connect(deps.url);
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
        let msg: Json;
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
        } else if (msg.event === "postgres_changes") {
          const line = formatChange(msg.payload);
          if (line) out(line);
        }
      };
      sock.onclose = () => reconnect(sock, "socket closed");
      sock.onerror = (e) => reconnect(sock, errText(e));
    };
    const stop = () => {
      if (stopped) return;
      stopped = true;
      stopHeartbeat();
      if (retry !== null) clearTimer(retry);
      retry = null;
      drop(socket);
      socket = null;
      resolve();
    };
    if (signal?.aborted) return stop();
    signal?.addEventListener("abort", stop, { once: true });
    open();
  });
}
