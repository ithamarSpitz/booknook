import {
  HIGHLIGHT_END_MARK,
  HIGHLIGHT_START_MARK,
  SHOW_START_MARK,
  openAlreadyShelvedDialog,
} from "../../public/js/already-shelved.js";

const params = new URLSearchParams(location.search);
const targetId = 1099;
const sourceShelfId = "shelf-long";
const targetShelfId = "shelf-target";
const imageCoverSrc = `data:image/svg+xml,${encodeURIComponent(`
  <svg xmlns="http://www.w3.org/2000/svg" width="132" height="198" viewBox="0 0 132 198">
    <defs>
      <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
        <stop stop-color="#71889a"/>
        <stop offset="1" stop-color="#364e63"/>
      </linearGradient>
    </defs>
    <rect width="132" height="198" fill="url(#g)"/>
    <circle cx="66" cy="78" r="30" fill="#9bafbd" opacity=".55"/>
  </svg>
`)}`;
const books = Array.from({ length: 26 }, (_, index) => ({
  simania_id: index === 25 ? targetId : 1000 + index,
  title: index === 25 ? "הספר שבקצה המדף" : `ספר בדיקה ${index + 1}`,
  author: "מחבר מומצא",
  shelf_id: sourceShelfId,
  shelf_name: "המדף הארוך",
  shelf_kind: "reading",
  position: index,
  rating: null,
}));

function libraryState(sourceBooks = books) {
  return {
  displayName: "קורא בדיקה",
  shelves: [
    { id: sourceShelfId, name: "המדף הארוך", kind: "reading", position: 0, books: sourceBooks.map((book) => ({ ...book })) },
    { id: targetShelfId, name: "מדף היעד", kind: "want", position: 1, books: [] },
  ],
  };
}

let state = libraryState();

function tile(book) {
  const cover = params.get("cover") === "image"
    ? `<img class="cover" src="${imageCoverSrc}" alt="">`
    : `<span class="cover cover-fallback">${book.title}</span>`;
  return `<div class="book" tabindex="0" data-simania-id="${book.simania_id}">
    ${cover}
    <span class="t"><b>${book.title}</b><small>${book.author}</small></span>
  </div>`;
}

function draw() {
  document.getElementById("case").innerHTML = state.shelves.map((shelf) => `
    <section class="shelf" data-shelf-id="${shelf.id}" data-kind="${shelf.kind}">
      <div class="shelf-head"><h2>${shelf.name}</h2><span>${shelf.books.length} ספרים</span></div>
      <div class="rowwrap"><div class="row">${shelf.books.map(tile).join("")}</div></div>
      <div class="board"></div>
    </section>`).join("");
}

const ctx = {
  api: { getClient: () => ({}) },
  data: {
    moveBook: async (_client, simaniaId, toShelfId, position) => {
      window.__moveCall = { simaniaId, toShelfId, position };
    },
  },
  getLibrary: () => state,
  setLibrary: (next) => { state = next; },
  redrawLibrary: async () => draw(),
  reloadLibrary: async () => {
    window.__reloadCalls = (window.__reloadCalls ?? 0) + 1;
    await new Promise((resolve) => setTimeout(resolve, 300));
    state = libraryState();
    draw();
  },
  showToast: (message) => { window.__toast = message; },
  router: { current: () => "#library", go: () => {} },
};

function markTime(name) {
  return performance.getEntriesByName(name).at(-1)?.startTime ?? null;
}

function visibleFraction(tile) {
  const tileRect = tile.getBoundingClientRect();
  const rowRect = tile.closest(".row").getBoundingClientRect();
  const left = Math.max(tileRect.left, rowRect.left, 0);
  const right = Math.min(tileRect.right, rowRect.right, innerWidth);
  const top = Math.max(tileRect.top, rowRect.top, 0);
  const bottom = Math.min(tileRect.bottom, rowRect.bottom, innerHeight);
  return Math.max(0, right - left) * Math.max(0, bottom - top)
    / (tileRect.width * tileRect.height);
}

let highlightMetrics = null;

function formatRect(rect) {
  return [rect.x, rect.y, rect.width, rect.height]
    .map((value) => value.toFixed(2))
    .join(",");
}

function readHighlightMetrics() {
  const highlighted = document.querySelector(".book.found-flash");
  if (!highlighted) return null;
  const coverRect = highlighted.querySelector(".cover").getBoundingClientRect();
  const ringRect = formatRect(coverRect);
  highlightMetrics = {
    visible: visibleFraction(highlighted),
    ringRect,
  };
  document.getElementById("timings").dataset.ringRect = ringRect;
  document.title = `ring-rect=${ringRect}`;
  window.__highlightMetrics = highlightMetrics;
  return highlightMetrics;
}

const highlightObserver = new MutationObserver(() => readHighlightMetrics());
highlightObserver.observe(document.documentElement, {
  attributes: true,
  attributeFilter: ["class"],
  subtree: true,
});
document.addEventListener("scroll", readHighlightMetrics, true);

function report() {
  const start = markTime(SHOW_START_MARK);
  const highlightStart = markTime(HIGHLIGHT_START_MARK);
  const end = markTime(HIGHLIGHT_END_MARK);
  const metrics = highlightStart == null ? null : readHighlightMetrics();
  const text = start == null
    ? "ממתין"
    : `scroll=${highlightStart == null ? "…" : Math.round(highlightStart - start)}ms total=${end == null ? "…" : Math.round(end - start)}ms${metrics ? ` visible=${metrics.visible.toFixed(2)} ring-rect=${metrics.ringRect}` : ""}`;
  document.getElementById("timings").textContent = text;
  document.title = text;
  if (end == null) requestAnimationFrame(report);
}

draw();
const flow = params.get("flow") ?? "show";
const staleFlow = flow === "show-stale" || flow === "move-stale";
const actionFlow = flow.replace("-stale", "");
const step = params.get("step") ?? "dialog";
if (staleFlow) {
  state = libraryState(books.map((book) => book.simania_id === targetId
    ? { ...book, simania_id: targetId + 100, title: "מהדורת בדיקה ישנה" }
    : book));
  draw();
}
// Reproduce the production ordering: screen visibility, asynchronous refresh,
// final mount, then a later genre repaint. No network is involved.
if (params.get("route") === "delayed") {
  const root = document.getElementById("screen-library");
  root.dataset.libraryMountVersion = "1";
  root.hidden = true;
  ctx.router = {
    current: () => "#recs",
    go: () => {
      root.hidden = false;
      window.__routeFetches = (window.__routeFetches ?? 0) + 1;
      setTimeout(() => {
        state = libraryState();
        draw();
        root.dataset.libraryMountVersion = "2";
      }, 300);
      setTimeout(draw, 550);
    },
  };
}
const existing = {
  simania_id: targetId,
  shelf_id: actionFlow === "same" ? targetShelfId : sourceShelfId,
};

if (actionFlow === "same") {
  state.shelves[0].books = state.shelves[0].books.filter((book) => book.simania_id !== targetId);
  state.shelves[1].books.push({ ...books.at(-1), shelf_id: targetShelfId, shelf_name: "מדף היעד", shelf_kind: "want" });
  state.shelves = [state.shelves[1], state.shelves[0]];
  draw();
}

if (step !== "before") {
  if (actionFlow === "same") report();
  const dialog = await openAlreadyShelvedDialog({ targetShelfId, existing, ctx });
  if (step === "after" && dialog) {
    const buttons = dialog.querySelectorAll("button");
    buttons[actionFlow === "move" ? 1 : 0].click();
  }
  if (step === "after" && actionFlow === "show") report();
  if (step === "after" && actionFlow === "move") {
    const deadline = performance.now() + 2000;
    const reportMove = () => {
      if (!window.__moveCall && performance.now() < deadline) {
        requestAnimationFrame(reportMove);
        return;
      }
      const text = window.__moveCall ? "move=ok" : "move=missing";
      document.getElementById("timings").textContent = text;
      document.title = text;
    };
    reportMove();
  }
}
