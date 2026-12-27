// Pull-to-refresh for standalone PWAs (no browser reload button).
const LABELS = { pull: "משכו לרענון", release: "שחררו לרענון", busy: "מרענן…" };

export function attachPullRefresh(target, { onRefresh, threshold = 70 }) {
  const doc = target.ownerDocument ?? target.document ?? globalThis.document;
  let startY = null;
  let dist = 0;
  let busy = false;
  let el = null;

  const scrollTop = () => (target.scrollY ?? doc?.documentElement?.scrollTop ?? 0);

  function blocked(ev) {
    if (scrollTop() > 0) return true;
    if (doc?.querySelector?.("#bk.on, #bk[open], dialog[open], body.menu-open, .fix-viewer:not([hidden])")) return true;
    for (let n = ev.target; n && n.nodeType === 1; n = n.parentElement) {
      if ((n.scrollTop ?? 0) > 0) return true;
    }
    return false;
  }

  function indicator() {
    if (el || !doc?.createElement) return el;
    el = doc.createElement("div");
    el.className = "pull-refresh";
    el.setAttribute("role", "status");
    doc.body?.appendChild(el);
    return el;
  }

  function show(offset, text) {
    const i = indicator();
    if (!i) return;
    i.textContent = text;
    i.style.transform = `translate(-50%, ${offset - 100}%)`;
    i.classList.add("visible");
  }

  function hide() {
    if (!el) return;
    el.classList.remove("visible");
    el.style.transform = "";
  }

  function onStart(ev) {
    if (busy || ev.touches?.length !== 1 || blocked(ev)) return;
    startY = ev.touches[0].clientY;
    dist = 0;
  }

  function onMove(ev) {
    if (startY === null) return;
    if (doc?.body?.classList?.contains("dragging")) {
      startY = null;
      dist = 0;
      hide();
      return;
    }
    const d = ev.touches[0].clientY - startY;
    if (d <= 0 || scrollTop() > 0) {
      dist = 0;
      hide();
      return;
    }
    dist = d;
    show(Math.min(d, threshold * 1.5) * 0.7, d >= threshold ? LABELS.release : LABELS.pull);
  }

  async function onEnd() {
    if (startY === null) return;
    const fire = dist >= threshold && !doc?.body?.classList?.contains("dragging");
    startY = null;
    dist = 0;
    if (!fire) return hide();
    busy = true;
    show(60, LABELS.busy);
    try {
      await onRefresh();
    } finally {
      busy = false;
      hide();
    }
  }

  target.addEventListener("touchstart", onStart, { passive: true });
  target.addEventListener("touchmove", onMove, { passive: true });
  target.addEventListener("touchend", onEnd);
  target.addEventListener("touchcancel", onEnd);
  return () => {
    target.removeEventListener("touchstart", onStart);
    target.removeEventListener("touchmove", onMove);
    target.removeEventListener("touchend", onEnd);
    target.removeEventListener("touchcancel", onEnd);
    el?.remove?.();
  };
}
