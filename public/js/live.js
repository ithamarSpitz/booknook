// Realtime: one channel with postgres_changes for the reader's own rows.
// Events are debounced and grouped; the channel is re-created when it drops.

/** Which screens a set of changed tables touches. */
export function tablesToScopes(tables) {
  const has = (...names) => names.some((n) => tables.has(n));
  return {
    library: has("shelves", "shelf_books", "profiles"),
    recs: has("recommendations", "shelf_books"),
    fix: has("fix_reports", "fix_messages"),
  };
}

const WATCHED = ["shelves", "shelf_books", "recommendations", "profiles", "fix_reports", "fix_messages"];

export function createLive({
  client,
  getUserId,
  onChange,
  debounceMs = 400,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (t) => clearTimeout(t),
}) {
  let channel = null;
  let uid = null;
  let stopped = true;
  let pending = new Set();
  let debounceTimer = null;
  let retryTimer = null;
  let backoff = 1000;
  let everSubscribed = false;
  let needCatchup = false;

  function flush() {
    debounceTimer = null;
    const tables = pending;
    pending = new Set();
    if (tables.size) onChange(tables);
  }

  function onEvent(payload) {
    if (payload?.table) pending.add(payload.table);
    if (debounceTimer !== null) clearTimer(debounceTimer);
    debounceTimer = setTimer(flush, debounceMs);
  }

  function catchUp() {
    for (const t of WATCHED) pending.add(t);
    onEvent(null);
  }

  function scheduleRetry() {
    if (stopped || retryTimer !== null) return;
    const wait = backoff;
    backoff = Math.min(backoff * 2, 30000);
    retryTimer = setTimer(() => {
      retryTimer = null;
      resubscribe();
    }, wait);
  }

  function drop() {
    if (channel) {
      const dropped = channel;
      // Unsubscribe may synchronously report CLOSED; ignore the old callback.
      channel = null;
      try { client.removeChannel(dropped); } catch { /* ignore */ }
    }
  }

  function resubscribe() {
    if (stopped) return;
    if (everSubscribed) needCatchup = true;
    drop();
    subscribe();
  }

  function subscribe() {
    const id = uid;
    const ch = client.channel(`booknook-live-${id}`);
    const watch = (table, filter) =>
      ch.on("postgres_changes", { event: "*", schema: "public", table, ...(filter ? { filter } : {}) }, onEvent);
    watch("shelves", `user_id=eq.${id}`);
    watch("shelf_books", `user_id=eq.${id}`);
    watch("recommendations", `user_id=eq.${id}`);
    watch("profiles", `id=eq.${id}`);
    watch("fix_reports", `user_id=eq.${id}`);
    watch("fix_messages");
    channel = ch;
    ch.subscribe((status) => {
      if (channel !== ch) return;
      if (status === "SUBSCRIBED") {
        backoff = 1000;
        everSubscribed = true;
        if (needCatchup) {
          needCatchup = false;
          catchUp();
        }
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        if (everSubscribed) needCatchup = true;
        scheduleRetry();
      }
    });
  }

  return {
    start() {
      const id = getUserId();
      if (!id) return;
      if (!stopped && uid === id) return this.ensure();
      this.stop();
      stopped = false;
      uid = id;
      subscribe();
    },
    ensure() {
      if (stopped) return;
      const state = channel?.state;
      if (!channel || (state !== "joined" && state !== "joining")) resubscribe();
    },
    stop() {
      stopped = true;
      uid = null;
      everSubscribed = needCatchup = false;
      if (debounceTimer !== null) clearTimer(debounceTimer);
      if (retryTimer !== null) clearTimer(retryTimer);
      debounceTimer = retryTimer = null;
      pending = new Set();
      backoff = 1000;
      drop();
    },
  };
}
