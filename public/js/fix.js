import { FIX_BUCKET, RPCS } from "./contract.js";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MIME_EXT = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
const STATUS_LABELS = {
  new: "חדש",
  explained: "הוסבר",
  proposed: "הוצעה הצעה",
  commented: "התקבלה הערה, אצל הצוות",
  approved: "אושר",
  in_progress: "בטיפול",
  done: "הושלם",
};
const KIND_LABELS = { bug: "תקלה", suggestion: "הצעה לשיפור" };

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** @param {{kind?: string, title?: string, body?: string, file?: {type?: string, size?: number} | null}} form */
export function validateFixForm({ kind, title, body, file, files } = {}) {
  if (kind !== "bug" && kind !== "suggestion") return { ok: false, error: "נא לבחור סוג דיווח" };
  const t = String(title ?? "").trim();
  if (!t) return { ok: false, error: "נא להזין כותרת" };
  if (t.length > 120) return { ok: false, error: "הכותרת ארוכה מדי (עד 120 תווים)" };
  const text = String(body ?? "");
  if (text.length > 4000) return { ok: false, error: "הטקסט ארוך מדי (עד 4000 תווים)" };
  const list = Array.isArray(files) ? files : [];
  if (!text.trim() && !file && !list.length) return { ok: false, error: "נא לכתוב טקסט או לצרף תמונה" };
  const fileError = validateImage(file);
  if (fileError) return { ok: false, error: fileError };
  const filesError = validateImages(list);
  if (filesError) return { ok: false, error: filesError };
  return { ok: true, kind, title: t, body: text.trim() };
}

/** @returns {string} Hebrew error, or "" when the file is absent or fine. */
export function validateImage(file) {
  if (!file) return "";
  if (!MIME_EXT[file.type]) return "סוג הקובץ אינו נתמך (PNG, JPEG או WebP בלבד)";
  if (file.size > MAX_IMAGE_BYTES) return "התמונה גדולה מדי (עד 5MB)";
  return "";
}

export const MAX_IMAGES = 5;

/** @returns {string} Hebrew error, or "" when there are at most 5 files and each one is fine. */
export function validateImages(files) {
  const list = Array.from(files ?? []);
  if (list.length > MAX_IMAGES) return "אפשר לצרף עד 5 תמונות";
  for (const f of list) {
    const err = validateImage(f);
    if (err) return err;
  }
  return "";
}

/** Images of a message: `image_paths` if set, else `[image_path]`. */
export function messageImagePaths(m) {
  if (Array.isArray(m?.image_paths) && m.image_paths.length) return m.image_paths;
  return m?.image_path ? [m.image_path] : [];
}

/** @returns {string} `<userId>/<reportId>/<uuid>.<ext>` */
export function imagePath(userId, reportId, file) {
  return `${userId}/${reportId}/${crypto.randomUUID()}.${MIME_EXT[file?.type] ?? "bin"}`;
}

export function waitingCount(reports) {
  let n = 0;
  for (const r of reports ?? []) {
    if (!r?.last_operator_at) continue;
    if (!r.user_seen_at || Date.parse(r.last_operator_at) > Date.parse(r.user_seen_at)) n += 1;
  }
  return n;
}

/** True when the scroller is within `slack` px of its end. */
export function isNearBottom({ scrollTop, clientHeight, scrollHeight }, slack = 120) {
  return scrollHeight - (scrollTop + clientHeight) <= slack;
}

export const statusLabel = (status) => STATUS_LABELS[status] ?? "";
export const canApprove = (report) => report?.status === "proposed";

/** Shows or hides the menu badge with the number of chats waiting for the reader. */
export async function refreshBadge(ctx) {
  const badge = typeof document !== "undefined" ? document.querySelector(".fix-badge") : null;
  try {
    const { data, error } = await ctx.api.getClient()
      .from("fix_reports").select("id,last_operator_at,user_seen_at");
    if (error) throw error;
    const n = waitingCount(data ?? []);
    if (badge) {
      badge.textContent = n > 0 ? String(n) : "";
      badge.hidden = n === 0;
    }
    return n;
  } catch {
    if (badge) badge.hidden = true;
    return 0;
  }
}

const fmtDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? ""
    : d.toLocaleString("he-IL", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

const NO_FILE_TEXT = "לא נבחרה תמונה";
const MAX_LABEL = 32;

/** Display text for the picked image: its name (middle-truncated to 32 chars) or the default. */
export function fileLabel(file) {
  const name = file && typeof file.name === "string" ? file.name : "";
  if (!name) return NO_FILE_TEXT;
  const chars = [...name];
  if (chars.length <= MAX_LABEL) return name;
  const keep = MAX_LABEL - 1;
  const tail = Math.ceil(keep / 2);
  const head = keep - tail;
  return `${chars.slice(0, head).join("")}…${chars.slice(chars.length - tail).join("")}`;
}

/** Display text for the picked images: one name, or a count. */
export function filesLabel(files) {
  const list = Array.from(files ?? []);
  if (list.length === 0) return NO_FILE_TEXT;
  if (list.length === 1) return fileLabel(list[0]);
  return `${list.length} תמונות נבחרו`;
}

const IMAGE_INPUT = `<label class="fix-file">
  <input type="file" name="file" multiple accept="image/png,image/jpeg,image/webp">
  <span class="fix-file-btn fix-secondary">בחירת תמונה</span>
  <span class="fix-file-name">${NO_FILE_TEXT}</span>
  <button type="button" class="fix-file-clear fix-link" data-act="clear-file" hidden>הסרה</button>
</label>`;

/**
 * @param {HTMLElement} root
 * @param {{ api: { getClient: Function, getSession?: Function }, showToast: (m: string) => void }} ctx
 */
export async function mount(root, ctx) {
  const inner = root.querySelector(".screen-inner") ?? root;
  let alive = true;
  let busy = false;
  const client = () => ctx.api.getClient();
  const toast = (m) => ctx.showToast?.(m);
  const fail = (err, fallback) => toast(err instanceof Error && err.message ? err.message : fallback);
  const field = (name) => inner.querySelector(`[name="${name}"]`);
  const pickedFiles = () => Array.from(field("file")?.files ?? []);

  /** @type {(() => Promise<void>) | null} */ let refreshHook = null;
  /** @type {any[]} */ let reports = [];
  /** @type {any | null} */ let current = null;
  /** @type {any[]} */ let messages = [];
  /** @type {Record<string, string>} */ let urls = {};
  /** @type {{ urls: string[], i: number } | null} */ let viewer = null;
  const keyTarget = typeof document !== "undefined" ? document : null;

  // Scroll handling: the window scrolls the thread on this screen.
  let pinned = false; // follow the bottom (image loads re-pin only while true)
  let autoScrolling = false; // a smooth scroll of ours is in flight
  let chipShown = false;
  let scrollBound = false;
  /** @type {{ img: any, fn: () => void }[]} */ let imgWatches = [];
  const getWin = () => (typeof window !== "undefined" && typeof document !== "undefined" && document.documentElement ? window : null);
  const metrics = () => {
    const w = getWin();
    return w ? { scrollTop: w.scrollY, clientHeight: w.innerHeight, scrollHeight: document.documentElement.scrollHeight } : null;
  };
  const nearBottom = () => {
    const m = metrics();
    return !m || isNearBottom(m);
  };
  const chipEl = () => inner.querySelector?.(".fix-new-chip") ?? null;
  function setChip(on) {
    chipShown = on;
    const el = chipEl();
    if (el) el.hidden = !on;
  }
  function scrollToBottom(smooth = false) {
    const w = getWin();
    if (!w) return;
    pinned = true;
    setChip(false);
    const top = document.documentElement.scrollHeight;
    if (w.scrollY + w.innerHeight >= top) return; // already at the very end
    const calm = typeof w.matchMedia === "function" && !w.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (smooth && calm) {
      autoScrolling = true;
      w.scrollTo({ top, behavior: "smooth" });
    } else {
      w.scrollTo(0, top);
    }
  }
  function onScroll() {
    if (!current) return;
    if (nearBottom()) {
      autoScrolling = false;
      pinned = true;
      if (chipShown) setChip(false);
    } else if (!autoScrolling) {
      pinned = false;
    }
  }
  function unwatchImages() {
    for (const { img, fn } of imgWatches) {
      img.removeEventListener?.("load", fn);
      img.removeEventListener?.("error", fn);
    }
    imgWatches = [];
  }
  /** Call after every chat render: re-pins to the bottom when pending images finish loading. */
  function watchChat() {
    unwatchImages();
    if (!scrollBound) {
      getWin()?.addEventListener?.("scroll", onScroll, { passive: true });
      scrollBound = true;
    }
    const imgs = inner.querySelectorAll?.(".fix-thread img") ?? [];
    for (const img of Array.from(imgs)) {
      if (img.complete) continue;
      const fn = () => {
        if (alive && current && pinned) scrollToBottom(false);
      };
      img.addEventListener?.("load", fn);
      img.addEventListener?.("error", fn);
      imgWatches.push({ img, fn });
    }
  }
  /** Leaving the chat: drop listeners and the chip. */
  function leaveChat() {
    unwatchImages();
    if (scrollBound) getWin()?.removeEventListener?.("scroll", onScroll);
    scrollBound = false;
    pinned = false;
    autoScrolling = false;
    chipShown = false;
  }

  async function userId() {
    const session = await ctx.api.getSession?.();
    const id = session?.user?.id;
    if (!id) throw new Error("יש להתחבר מחדש");
    return id;
  }

  async function upload(file, reportId) {
    const path = imagePath(await userId(), reportId, file);
    const { error } = await client().storage.from(FIX_BUCKET).upload(path, file, { contentType: file.type });
    if (error) throw error;
    return path;
  }

  async function uploadAll(files, reportId) {
    const paths = [];
    for (const file of files) paths.push(await upload(file, reportId));
    return paths;
  }

  /** Signed URLs of a message's images that could be loaded, in order. */
  const messageUrls = (m) => messageImagePaths(m).map((p) => urls[p]).filter(Boolean);

  const chevron = (d) => `<svg class="fix-viewer-chevron" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${d}"/></svg>`;
  const CHEVRON_RIGHT = chevron("M9 5l7 7-7 7");
  const CHEVRON_LEFT = chevron("M15 5l-7 7 7 7");

  function viewerHtml() {
    if (!viewer) return "";
    const many = viewer.urls.length > 1;
    return `<div class="fix-viewer-backdrop" data-act="viewer-close"></div>
      <img class="fix-viewer-img" src="${escapeHtml(viewer.urls[viewer.i])}" alt="תמונה מצורפת">
      <button type="button" class="fix-viewer-close" data-act="viewer-close" aria-label="סגירה">✕</button>
      ${many ? `<button type="button" class="fix-viewer-nav fix-viewer-prev" data-act="viewer-prev" aria-label="הקודמת">${CHEVRON_RIGHT}</button>
      <button type="button" class="fix-viewer-nav fix-viewer-next" data-act="viewer-next" aria-label="הבאה">${CHEVRON_LEFT}</button>
      <span class="fix-viewer-count" dir="ltr">${viewer.i + 1} / ${viewer.urls.length}</span>` : ""}`;
  }

  function syncViewer() {
    const host = inner.querySelector?.(".fix-viewer");
    if (!host) return renderChat();
    host.innerHTML = viewerHtml();
    host.hidden = !viewer;
  }

  function onKey(ev) {
    if (!viewer) return;
    if (ev.key === "Escape") {
      viewer = null;
      syncViewer();
    } else if (ev.key === "ArrowLeft") stepViewer(1);
    else if (ev.key === "ArrowRight") stepViewer(-1);
  }

  function stepViewer(d) {
    if (!viewer) return;
    const n = viewer.urls.length;
    viewer.i = (viewer.i + d + n) % n;
    syncViewer();
  }

  async function loadReports() {
    try {
      const { data, error } = await client().from("fix_reports")
        .select("id,kind,title,status,created_at,updated_at,last_operator_at,user_seen_at")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      reports = data ?? [];
    } catch (err) {
      fail(err, "לא הצלחנו לטעון את הדיווחים");
    }
  }

  function renderList() {
    current = null;
    leaveChat();
    const rows = reports.map((r) => `
      <li><button type="button" class="fix-row" data-act="open" data-id="${escapeHtml(r.id)}">
        <span class="fix-row-title">${escapeHtml(r.title)}</span>
        <span class="fix-chip fix-chip-${escapeHtml(r.kind)}">${KIND_LABELS[r.kind] ?? ""}</span>
        <span class="fix-status fix-status-${escapeHtml(r.status)}">${statusLabel(r.status)}</span>
        ${waitingCount([r]) ? `<span class="fix-dot" title="ממתין לך" aria-label="ממתין לך"></span>` : ""}
      </button></li>`).join("");
    inner.innerHTML = `
      <div class="fix-wrap">
        <div class="fix-head"><h1 class="fix-title">תיקונים ושיפורים</h1></div>
        <p class="fix-lead">מצאתם תקלה או יש לכם רעיון? כתבו לנו, ונשיב כאן.</p>
        <button type="button" class="fix-primary" data-act="new">דיווח חדש</button>
        ${rows ? `<ul class="fix-list">${rows}</ul>` : `<p class="fix-empty">עוד לא שלחתם דיווחים.</p>`}
      </div>`;
  }

  function renderForm() {
    leaveChat();
    inner.innerHTML = `
      <div class="fix-wrap">
        <div class="fix-head">
          <button type="button" class="fix-link" data-act="back">‹ חזרה</button>
          <h1 class="fix-title">דיווח חדש</h1>
        </div>
        <div class="fix-form">
          <div class="fix-kinds" role="radiogroup">
            <label><input type="radio" name="kind" value="bug" checked> תקלה</label>
            <label><input type="radio" name="kind" value="suggestion"> הצעה לשיפור</label>
          </div>
          <label class="fix-field"><span>כותרת</span><input type="text" name="title" maxlength="120"></label>
          <label class="fix-field"><span>פירוט</span><textarea name="body" rows="5" maxlength="4000"></textarea></label>
          <div class="fix-field"><span>תמונה (לא חובה)</span>${IMAGE_INPUT}</div>
          <p class="fix-error" role="alert" hidden></p>
          <button type="button" class="fix-primary" data-act="submit">שליחה</button>
        </div>
      </div>`;
  }

  function showFormError(msg) {
    const el = inner.querySelector(".fix-error");
    if (!el) return;
    el.textContent = msg;
    el.hidden = !msg;
  }

  function renderChat() {
    const r = current;
    const msgs = messages.map((m, mi) => {
      const list = messageUrls(m);
      const thumbs = list.length
        ? `<div class="fix-thumbs">${list.map((u, i) => `<button type="button" class="fix-thumb" data-act="thumb" data-m="${mi}" data-i="${i}" aria-label="תמונה ${i + 1}"><img src="${escapeHtml(u)}" alt="תמונה מצורפת" loading="lazy"></button>`).join("")}</div>`
        : "";
      return `
      <div class="fix-msg fix-msg-${m.author === "operator" ? "operator" : "user"} fix-kind-${escapeHtml(m.kind)}">
        ${m.body ? `<p>${escapeHtml(m.body)}</p>` : ""}
        ${thumbs}
        <time>${escapeHtml(fmtDate(m.created_at))}</time>
      </div>`;
    }).join("");
    inner.innerHTML = `
      <div class="fix-wrap">
        <div class="fix-head">
          <button type="button" class="fix-link" data-act="back">‹ חזרה</button>
          <h1 class="fix-title">${escapeHtml(r.title)}</h1>
        </div>
        <p class="fix-meta">
          <span class="fix-chip fix-chip-${escapeHtml(r.kind)}">${KIND_LABELS[r.kind] ?? ""}</span>
          <span class="fix-status fix-status-${escapeHtml(r.status)}">${statusLabel(r.status)}</span>
        </p>
        <div class="fix-thread">${msgs}</div>
        ${canApprove(r) ? `<div class="fix-actions">
          <button type="button" class="fix-primary" data-act="approve">אישור</button>
          <button type="button" class="fix-secondary" data-act="comment">הערה</button>
        </div>` : ""}
        <div class="fix-composer">
          <textarea name="message" rows="3" maxlength="4000" placeholder="כתבו הודעה…"></textarea>
          ${IMAGE_INPUT}
          <button type="button" class="fix-primary" data-act="send">שליחה</button>
        </div>
        <button type="button" class="fix-new-chip" data-act="new-chip"${chipShown ? "" : " hidden"}>הודעה חדשה ↓</button>
        <div class="fix-viewer" role="dialog" aria-modal="true"${viewer ? "" : " hidden"}>${viewerHtml()}</div>
      </div>`;
    watchChat();
  }

  async function loadMessages() {
    const { data, error } = await client().from("fix_messages")
      .select("id,author,kind,body,image_path,image_paths,created_at")
      .eq("report_id", current.id)
      .order("created_at", { ascending: true });
    if (error) throw error;
    messages = data ?? [];
    for (const m of messages) {
      for (const p of messageImagePaths(m)) {
        if (urls[p]) continue;
        try {
          const res = await client().storage.from(FIX_BUCKET).createSignedUrl(p, 3600);
          if (res?.data?.signedUrl) urls[p] = res.data.signedUrl;
        } catch {
          // A missing image should not hide the conversation.
        }
      }
    }
  }

  async function openChat(id) {
    const report = reports.find((r) => r.id === id);
    if (!report) return;
    current = report;
    viewer = null;
    messages = [];
    try {
      await loadMessages();
    } catch (err) {
      fail(err, "לא הצלחנו לטעון את השיחה");
    }
    if (!alive) return;
    chipShown = false;
    renderChat();
    scrollToBottom(false);
    try {
      const { error } = await client().rpc(RPCS.MARK_FIX_REPORT_SEEN.name, { p_report_id: id });
      if (error) throw error;
      report.user_seen_at = new Date().toISOString();
      await refreshBadge(ctx);
    } catch {
      // Marking seen is best effort; the dot simply stays.
    }
  }

  async function submitReport() {
    const files = pickedFiles();
    const kind = inner.querySelector('[name="kind"]:checked')?.value ?? field("kind")?.value;
    const checked = validateFixForm({
      kind,
      title: field("title")?.value,
      body: field("body")?.value,
      files,
    });
    if (!checked.ok) return showFormError(checked.error);
    showFormError("");
    // The image goes under <uid>/pending/ and its path rides along with the report,
    // so the report and its first message are created atomically (also for image-only reports).
    const paths = await uploadAll(files, "pending");
    const { error } = await client().rpc(RPCS.CREATE_FIX_REPORT.name, {
      p_kind: checked.kind,
      p_title: checked.title,
      p_body: checked.body,
      p_image_path: paths[0] ?? null,
      p_image_paths: paths.length ? paths : null,
    });
    if (error) throw error;
    toast("הדיווח נשלח");
    await loadReports();
    if (alive) renderList();
    void refreshBadge(ctx);
  }

  async function sendMessage() {
    const files = pickedFiles();
    const body = String(field("message")?.value ?? "").trim();
    if (!body && !files.length) return toast("נא לכתוב הודעה או לצרף תמונה");
    if (body.length > 4000) return toast("ההודעה ארוכה מדי (עד 4000 תווים)");
    const fileError = validateImages(files);
    if (fileError) return toast(fileError);
    const paths = await uploadAll(files, current.id);
    const { error } = await client().from("fix_messages").insert({
      report_id: current.id,
      author: "user",
      kind: "message",
      body,
      image_path: paths[0] ?? null,
      image_paths: paths.length ? paths : null,
    });
    if (error) throw error;
    // A reader message answers the proposal: hide the buttons at once, then take the server's word.
    if (current.status === "proposed") current.status = "commented";
    const id = current.id;
    await loadReports();
    const fresh = reports.find((r) => r.id === id);
    if (fresh) current = fresh;
    await loadMessages();
    if (alive) {
      renderChat();
      scrollToBottom(true);
    }
  }

  /** Reload whatever view is showing without disturbing a form or composer. */
  async function refresh() {
    if (!alive || busy) return;
    if (current) {
      const id = current.id;
      const lastOp = (list) => list.filter((m) => m.author === "operator").length;
      const opBefore = lastOp(messages);
      const idsBefore = new Set(messages.map((m) => m.id));
      await loadReports();
      const fresh = reports.find((r) => r.id === id);
      if (!fresh || !alive || !current || current.id !== id) return;
      current = fresh;
      try {
        await loadMessages();
      } catch {
        return;
      }
      if (!alive || !current || current.id !== id) return;
      const ta = field("message");
      const fileEl = field("file");
      const draft = {
        value: ta?.value ?? "",
        files: Array.from(fileEl?.files ?? []),
        focus: typeof document !== "undefined" && !!ta && document.activeElement === ta,
        start: ta?.selectionStart,
        end: ta?.selectionEnd,
      };
      const win = getWin();
      const atBottom = nearBottom();
      const gotNew = messages.some((m) => !idsBefore.has(m.id));
      renderChat();
      const ta2 = field("message");
      if (ta2) {
        ta2.value = draft.value;
        if (draft.focus) {
          ta2.focus?.();
          try { ta2.setSelectionRange?.(draft.start, draft.end); } catch { /* ignore */ }
        }
      }
      const fileEl2 = field("file");
      if (fileEl2 && draft.files.length && typeof DataTransfer !== "undefined") {
        try {
          const dt = new DataTransfer();
          for (const f of draft.files) dt.items.add(f);
          fileEl2.files = dt.files;
          syncFileLabel(inner, draft.files);
        } catch { /* ignore */ }
      }
      if (win && atBottom) scrollToBottom(gotNew);
      else if (gotNew) setChip(true);
      if (lastOp(messages) > opBefore) {
        try {
          const { error } = await client().rpc(RPCS.MARK_FIX_REPORT_SEEN.name, { p_report_id: id });
          if (error) throw error;
          fresh.user_seen_at = new Date().toISOString();
          await refreshBadge(ctx);
        } catch { /* best effort */ }
      }
      return;
    }
    if (field("title") || field("kind")) return; // new-report form
    await loadReports();
    if (alive && !current && !field("title")) renderList();
  }
  refreshHook = refresh;

  async function approve() {
    if (!canApprove(current)) return;
    const { error } = await client().rpc(RPCS.APPROVE_FIX_PROPOSAL.name, { p_report_id: current.id });
    if (error) throw error;
    current.status = "approved";
    await loadMessages();
    if (alive) renderChat();
  }

  const actions = {
    new: async () => renderForm(),
    back: async () => {
      await loadReports();
      if (alive) renderList();
    },
    open: async (el) => openChat(el.dataset.id),
    submit: submitReport,
    send: sendMessage,
    approve,
    comment: async () => field("message")?.focus?.(),
    "clear-file": async (el) => {
      const box = el.closest?.(".fix-file");
      const input = box?.querySelector?.('input[type="file"]');
      if (input) input.value = "";
      syncFileLabel(box, []);
    },
    thumb: async (el) => {
      const m = messages[Number(el.dataset.m)];
      const list = m ? messageUrls(m) : [];
      const i = Number(el.dataset.i);
      if (!list[i]) return;
      viewer = { urls: list, i };
      syncViewer();
    },
    "new-chip": async () => scrollToBottom(true),
    "viewer-close": async () => {
      viewer = null;
      syncViewer();
    },
    "viewer-prev": async () => stepViewer(-1),
    "viewer-next": async () => stepViewer(1),
  };

  function syncFileLabel(box, files) {
    const name = box?.querySelector?.(".fix-file-name");
    if (name) name.textContent = filesLabel(files);
    const clear = box?.querySelector?.(".fix-file-clear");
    if (clear) clear.hidden = !files.length;
  }

  function onChange(ev) {
    const input = ev.target;
    if (input?.name !== "file") return;
    syncFileLabel(input.closest?.(".fix-file"), Array.from(input.files ?? []));
  }

  async function onClick(ev) {
    const el = ev.target?.closest?.("[data-act]");
    const run = el && actions[el.dataset.act];
    if (!run) return;
    if (el.dataset.act === "clear-file") ev.preventDefault?.();
    if (busy) return;
    busy = true;
    if ("disabled" in el) el.disabled = true;
    try {
      await run(el);
    } catch (err) {
      fail(err, "הפעולה נכשלה, נסו שוב");
    } finally {
      busy = false;
      if (alive && "disabled" in el) el.disabled = false;
    }
  }

  inner.addEventListener("click", onClick);
  inner.addEventListener("change", onChange);
  keyTarget?.addEventListener("keydown", onKey);
  inner.innerHTML = `<p class="fix-empty" role="status">טוען…</p>`;
  await loadReports();
  if (alive) renderList();

  const cleanup = () => {
    alive = false;
    leaveChat();
    inner.removeEventListener?.("click", onClick);
    inner.removeEventListener?.("change", onChange);
    keyTarget?.removeEventListener("keydown", onKey);
    inner.innerHTML = "";
  };
  cleanup.refresh = () => refreshHook?.();
  return cleanup;
}
