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
export function validateFixForm({ kind, title, body, file } = {}) {
  if (kind !== "bug" && kind !== "suggestion") return { ok: false, error: "נא לבחור סוג דיווח" };
  const t = String(title ?? "").trim();
  if (!t) return { ok: false, error: "נא להזין כותרת" };
  if (t.length > 120) return { ok: false, error: "הכותרת ארוכה מדי (עד 120 תווים)" };
  const text = String(body ?? "");
  if (text.length > 4000) return { ok: false, error: "הטקסט ארוך מדי (עד 4000 תווים)" };
  if (!text.trim() && !file) return { ok: false, error: "נא לכתוב טקסט או לצרף תמונה" };
  const fileError = validateImage(file);
  if (fileError) return { ok: false, error: fileError };
  return { ok: true, kind, title: t, body: text.trim() };
}

/** @returns {string} Hebrew error, or "" when the file is absent or fine. */
export function validateImage(file) {
  if (!file) return "";
  if (!MIME_EXT[file.type]) return "סוג הקובץ אינו נתמך (PNG, JPEG או WebP בלבד)";
  if (file.size > MAX_IMAGE_BYTES) return "התמונה גדולה מדי (עד 5MB)";
  return "";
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

const IMAGE_INPUT = `<label class="fix-file">
  <input type="file" name="file" accept="image/png,image/jpeg,image/webp">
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
  const pickedFile = () => field("file")?.files?.[0] ?? null;

  /** @type {any[]} */ let reports = [];
  /** @type {any | null} */ let current = null;
  /** @type {any[]} */ let messages = [];
  /** @type {Record<string, string>} */ let urls = {};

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
    const msgs = messages.map((m) => {
      const url = m.image_path ? urls[m.image_path] : "";
      return `
      <div class="fix-msg fix-msg-${m.author === "operator" ? "operator" : "user"} fix-kind-${escapeHtml(m.kind)}">
        ${m.body ? `<p>${escapeHtml(m.body)}</p>` : ""}
        ${url ? `<img src="${escapeHtml(url)}" alt="תמונה מצורפת" loading="lazy">` : ""}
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
      </div>`;
  }

  async function loadMessages() {
    const { data, error } = await client().from("fix_messages")
      .select("id,author,kind,body,image_path,created_at")
      .eq("report_id", current.id)
      .order("created_at", { ascending: true });
    if (error) throw error;
    messages = data ?? [];
    for (const m of messages) {
      if (!m.image_path || urls[m.image_path]) continue;
      try {
        const res = await client().storage.from(FIX_BUCKET).createSignedUrl(m.image_path, 3600);
        if (res?.data?.signedUrl) urls[m.image_path] = res.data.signedUrl;
      } catch {
        // A missing image should not hide the conversation.
      }
    }
  }

  async function openChat(id) {
    const report = reports.find((r) => r.id === id);
    if (!report) return;
    current = report;
    messages = [];
    try {
      await loadMessages();
    } catch (err) {
      fail(err, "לא הצלחנו לטעון את השיחה");
    }
    if (!alive) return;
    renderChat();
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
    const file = pickedFile();
    const kind = inner.querySelector('[name="kind"]:checked')?.value ?? field("kind")?.value;
    const checked = validateFixForm({
      kind,
      title: field("title")?.value,
      body: field("body")?.value,
      file,
    });
    if (!checked.ok) return showFormError(checked.error);
    showFormError("");
    // The image goes under <uid>/pending/ and its path rides along with the report,
    // so the report and its first message are created atomically (also for image-only reports).
    const path = file ? await upload(file, "pending") : null;
    const { error } = await client().rpc(RPCS.CREATE_FIX_REPORT.name, {
      p_kind: checked.kind,
      p_title: checked.title,
      p_body: checked.body,
      p_image_path: path,
    });
    if (error) throw error;
    toast("הדיווח נשלח");
    await loadReports();
    if (alive) renderList();
    void refreshBadge(ctx);
  }

  async function sendMessage() {
    const file = pickedFile();
    const body = String(field("message")?.value ?? "").trim();
    if (!body && !file) return toast("נא לכתוב הודעה או לצרף תמונה");
    if (body.length > 4000) return toast("ההודעה ארוכה מדי (עד 4000 תווים)");
    const fileError = validateImage(file);
    if (fileError) return toast(fileError);
    const path = file ? await upload(file, current.id) : null;
    const { error } = await client().from("fix_messages").insert({
      report_id: current.id,
      author: "user",
      kind: "message",
      body,
      image_path: path,
    });
    if (error) throw error;
    // A reader message answers the proposal: hide the buttons at once, then take the server's word.
    if (current.status === "proposed") current.status = "commented";
    const id = current.id;
    await loadReports();
    const fresh = reports.find((r) => r.id === id);
    if (fresh) current = fresh;
    await loadMessages();
    if (alive) renderChat();
  }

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
      syncFileLabel(box, null);
    },
  };

  function syncFileLabel(box, file) {
    const name = box?.querySelector?.(".fix-file-name");
    if (name) name.textContent = fileLabel(file);
    const clear = box?.querySelector?.(".fix-file-clear");
    if (clear) clear.hidden = !file;
  }

  function onChange(ev) {
    const input = ev.target;
    if (input?.name !== "file") return;
    syncFileLabel(input.closest?.(".fix-file"), input.files?.[0] ?? null);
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
  inner.innerHTML = `<p class="fix-empty" role="status">טוען…</p>`;
  await loadReports();
  if (alive) renderList();

  return () => {
    alive = false;
    inner.removeEventListener?.("click", onClick);
    inner.removeEventListener?.("change", onChange);
    inner.innerHTML = "";
  };
}
