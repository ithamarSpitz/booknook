import { notifyRecsInputsChanged, notifyShelvesChanged, SHELVES_CHANGED } from "./events.js";
import { promptRating, shouldPromptRating } from "./my-rating.js";
import { FUNCTIONS, SHELF_KINDS } from "./contract.js";
import {
  applyOptimisticBookMove,
  applyOptimisticDeleteShelf,
  applyOptimisticRename,
  applyOptimisticShelfMove,
  bookCountLabel,
  bookDropIndexFromCenters,
  cloneLibrary,
  createCustomShelf,
  deleteShelf,
  libraryTitle,
  moveBook,
  moveShelf,
  renameShelf,
  setGenrePreference,
  shelfIndexById,
} from "./data.js";
import * as addBook from "./add-book.js";
import * as firstRun from "./first-run.js";
import { localizeRecommendations, openRecommendationCard, restoreRecsCardChrome } from "./recs.js";

const EDGE_SVG = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 5.5 8 12l6.5 6.5"/></svg>`;
const EDIT_SVG = `<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg>`;

let chromeWired = false;

export const GENRE_SHELF_LABEL = "מומלצים בשבילך";
export const GENRE_HIDE_LABEL = "הסתר מדף";
export const GENRE_PINNED_LABEL = "נעוץ";
export const GENRE_FEW_NOTE = "אין עדיין מספיק ספרים במדף הזה. דרגו ספרים מהז'אנר הזה כדי לקבל עוד";
export const GENRE_HIDDEN_TOAST = "המדף הוסתר. אפשר להחזיר אותו בהגדרות מדפי ההמלצות";
const GENRE_FEW_BOOKS = 4;
export const GENRE_LOCALIZE_TRIED_KEY = "booknook.genreLocalizeTried";

const GENRE_LOCALIZE_LIMIT = 12;
const GENRE_LOCALIZE_CONCURRENCY = 2;
const GENRE_LOCALIZE_RETRY_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Genre shelves are loaded once per library screen mount (route visit). Redraws
 * call `mount` again while the screen is open; those reuse this data.
 * @type {{ shelves: { genre: string, books: object[] }[] | null } | null}
 */
let genreSession = null;
let genreCardSession = null;
let genreCardGeneration = 0;

/**
 * Drops a work from every genre shelf (it is now on the reader's shelves).
 * Shelves left empty are dropped.
 * @param {{ genre: string, books: { work_id: string }[] }[]} shelves
 * @param {string} workId
 */
export function removeGenreBook(shelves, workId) {
  return shelves
    .map((s) => ({ ...s, books: s.books.filter((b) => b.work_id !== workId) }))
    .filter((s) => s.books.length || s.pinned);
}

/** @param {HTMLElement} row */
export function booksInRow(row) {
  return [...row.querySelectorAll(".book:not(.plus)")];
}

/** @param {HTMLElement} row @param {HTMLElement} bookEl */
export function bookPositionInRow(row, bookEl) {
  return booksInRow(row).indexOf(bookEl);
}

/**
 * RTL drop index: where the book would land among siblings (excluding plus).
 * @param {HTMLElement} row
 * @param {HTMLElement} bookEl
 * @param {number} clientX
 */
export function bookDropIndex(row, bookEl, clientX) {
  const tiles = booksInRow(row).filter((b) => b !== bookEl);
  const centers = tiles.map((t) => {
    const r = t.getBoundingClientRect();
    return r.left + r.width / 2;
  });
  return bookDropIndexFromCenters(centers, clientX);
}

/** @param {HTMLElement} caseEl @param {HTMLElement} shelfEl */
export function shelfPositionInCase(caseEl, shelfEl) {
  const ids = [...caseEl.querySelectorAll(":scope > .shelf:not(.genre-shelf)")].map((s) => s.dataset.shelfId);
  return shelfIndexById(ids, shelfEl.dataset.shelfId ?? "");
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
}

function tileStars(rating) {
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return "";
  const stars = Array.from({ length: 5 }, (_, index) => {
    const on = index < rating ? ' class="on"' : "";
    return `<svg${on} viewBox="0 0 24 24" aria-hidden="true"><path d="m12 2.8 2.8 5.7 6.3.9-4.6 4.5 1.1 6.3-5.6-3-5.6 3 1.1-6.3-4.6-4.5 6.3-.9z"/></svg>`;
  }).join("");
  return `<span class="tile-stars" role="img" aria-label="דירוג: ${rating} מתוך 5">${stars}</span>`;
}

export function bookTile(book) {
  const title = escapeHtml(book.title);
  const author = escapeHtml(book.author || "");
  const stars = tileStars(book.rating);
  const cover = book.cover_url
    ? `<img class="cover" src="${escapeHtml(book.cover_url)}" alt="${title}" loading="lazy" referrerpolicy="no-referrer" draggable="false">`
    : `<span class="cover cover-fallback" dir="auto">${title}</span>`;
  return `<div class="book" tabindex="0" data-simania-id="${book.simania_id}">
    ${stars}
    ${cover}
    <span class="t"><b dir="auto">${title}</b><small dir="auto">${author}</small></span>
  </div>`;
}

export function shelfSection(shelf) {
  const custom = shelf.kind === SHELF_KINDS.CUSTOM;
  const editBtn = custom
    ? `<button type="button" class="edit" aria-label="שנה שם מדף">${EDIT_SVG}</button><button type="button" class="shelf-delete" aria-label="מחק מדף">×</button>`
    : "";
  const books = shelf.books.map(bookTile).join("");
  return `<section class="shelf" data-shelf-id="${shelf.id}" data-kind="${shelf.kind}">
    <div class="shelf-head"><h2>${escapeHtml(shelf.name)}</h2>${editBtn}<span>${bookCountLabel(shelf.books.length)}</span></div>
    <div class="rowwrap">
      <button type="button" class="edge prev" aria-label="הקודם"><span class="knob">${EDGE_SVG}</span></button>
      <div class="row">${books}<button type="button" class="book plus" aria-label="הוסף ספר למדף" data-shelf-id="${shelf.id}"><span class="cover">+</span></button></div>
      <button type="button" class="edge next" aria-label="הבא"><span class="knob">${EDGE_SVG}</span></button>
    </div>
    <div class="board"></div>
  </section>`;
}

function genreBookContent(book) {
  const title = escapeHtml(book.title ?? "");
  const author = escapeHtml(book.author || "");
  const cover = book.cover_url
    ? `<img class="cover" src="${escapeHtml(book.cover_url)}" alt="${title}" loading="lazy" referrerpolicy="no-referrer" draggable="false">`
    : `<span class="cover cover-fallback" dir="auto">${title}</span>`;
  return `${cover}
    <span class="t"><b dir="auto">${title}</b><small dir="auto">${author}</small></span>
  `;
}

function genreBookTile(book) {
  return `<div class="book" tabindex="0" data-work-id="${escapeHtml(book.work_id)}">
    ${genreBookContent(book)}</div>`;
}

/** @param {{ genre: string, books: object[] }} shelf */
export function genreShelfSection(shelf) {
  const genre = escapeHtml(shelf.genre);
  const key = escapeHtml(shelf.genre_key ?? shelf.genre);
  const pinnedLabel = shelf.pinned ? `<span class="genre-pinned">${GENRE_PINNED_LABEL}</span>` : "";
  const note =
    shelf.pinned && shelf.books.length < GENRE_FEW_BOOKS
      ? `<p class="genre-few-note">${GENRE_FEW_NOTE}</p>`
      : "";
  return `<section class="shelf genre-shelf" data-genre="${genre}" data-genre-key="${key}">
    <div class="shelf-head"><h2>${genre}</h2><span>${GENRE_SHELF_LABEL}</span>${pinnedLabel}<button type="button" class="genre-hide" data-genre-key="${key}" data-genre="${genre}">${GENRE_HIDE_LABEL}</button></div>
    <div class="rowwrap">
      <button type="button" class="edge prev" aria-label="הקודם"><span class="knob">${EDGE_SVG}</span></button>
      <div class="row">${shelf.books.map(genreBookTile).join("")}</div>
      <button type="button" class="edge next" aria-label="הבא"><span class="knob">${EDGE_SVG}</span></button>
    </div>
    <div class="board"></div>
    ${note}
  </section>`;
}

/**
 * Hides one genre shelf for good: the call, then removal and a refresh request.
 * @param {HTMLElement} button
 * @param {HTMLElement} root
 * @param {object} ctx
 */
async function onHideGenreShelf(button, root, ctx) {
  const session = genreSession;
  const key = button.dataset?.genreKey;
  const genre = button.dataset?.genre;
  if (!session?.shelves || !key || button.disabled) return;
  button.disabled = true;
  try {
    await setGenrePreference(ctx.api.getClient(), key, genre, "hidden");
  } catch (error) {
    button.disabled = false;
    ctx.showToast?.(error instanceof Error && error.message ? error.message : "לא הצלחנו להסתיר את המדף");
    return;
  }
  if (genreSession === session) {
    session.shelves = session.shelves.filter((s) => (s.genre_key ?? s.genre) !== key);
    paint(root, ctx);
  }
  ctx.showToast?.(GENRE_HIDDEN_TOAST);
  notifyRecsInputsChanged();
}

/**
 * Applies a localization result to the mount's genre data and its one tile.
 * No row or shelf is rebuilt, so horizontal and page scroll positions remain.
 * @param {HTMLElement} root
 * @param {{ shelves: { books: object[] }[] | null }} session
 * @param {string} workId
 * @param {{ simania_id: number, title: string, author: string|null, cover_url: string|null }} patch
 */
export function updateGenreBookInPlace(root, session, workId, patch) {
  const book = session.shelves?.flatMap((shelf) => shelf.books).find((item) => item.work_id === workId);
  if (!book) return;
  Object.assign(book, patch, { english_only: false });
  const tile = [...root.querySelectorAll(".genre-shelf .book")].find((item) => item.dataset.workId === workId);
  if (tile) tile.innerHTML = genreBookContent(book);
}

/**
 * Runs the bounded browser localization queue for one mounted genre session.
 * Exported so ordering, persistence and cancellation can be tested without a DOM.
 * @param {{ genre: string, books: object[] }[]} shelves
 * @param {{
 *   callFunction: (name: string, body: Record<string, unknown>) => Promise<unknown>,
 *   isCurrent: () => boolean,
 *   onLinked: (workId: string, patch: object) => void,
 *   storage?: Storage|null,
 *   now?: () => number,
 *   localize?: typeof localizeRecommendations,
 * }} deps
 */
export async function localizeGenreBooks(shelves, deps) {
  const now = deps.now ?? Date.now;
  let storage = deps.storage ?? null;
  if (deps.storage === undefined) {
    try {
      storage = globalThis.localStorage;
    } catch {
      storage = null;
    }
  }
  let storageAvailable = storage != null;
  let tried = {};
  if (storageAvailable) {
    try {
      if (typeof storage.getItem !== "function" || typeof storage.setItem !== "function") {
        throw new Error("Storage unavailable");
      }
      const value = storage.getItem(GENRE_LOCALIZE_TRIED_KEY);
      const parsed = value ? JSON.parse(value) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid tried map");
      tried = parsed;
    } catch {
      storageAvailable = false;
      tried = {};
    }
  }

  const cutoff = now() - GENRE_LOCALIZE_RETRY_MS;
  const queue = shelves
    .flatMap((shelf) => shelf.books)
    .filter((book) => book?.english_only && !(Date.parse(tried[book.work_id]) >= cutoff))
    .slice(0, GENRE_LOCALIZE_LIMIT);
  const localize = deps.localize ?? localizeRecommendations;

  async function one(book) {
    if (storageAvailable) {
      try {
        tried[book.work_id] = new Date(now()).toISOString();
        storage.setItem(GENRE_LOCALIZE_TRIED_KEY, JSON.stringify(tried));
      } catch {
        storageAvailable = false;
      }
    }
    const hint = await deps.callFunction(FUNCTIONS.GENRE_HINT, { work_id: book.work_id });
    if (!deps.isCurrent() || !hint || typeof hint !== "object") return;
    const hebrewHint = hint.hebrew_hint ?? null;
    const hebrewAuthor = hint.hebrew_author ?? null;
    if (!hebrewHint && !hebrewAuthor) return;
    await localize(
      [{
        work_id: book.work_id,
        title: book.title,
        english_only: true,
        hebrew_hint: hebrewHint,
        hebrew_author: hebrewAuthor,
      }],
      {
        callFunction: deps.callFunction,
        isCurrent: deps.isCurrent,
        onLinked: (workId, linkedPatch) => {
          if (deps.isCurrent()) deps.onLinked(workId, linkedPatch);
        },
        concurrency: 1,
      },
    );
  }

  const workers = Array.from({ length: Math.min(GENRE_LOCALIZE_CONCURRENCY, queue.length) }, async () => {
    while (queue.length && deps.isCurrent()) {
      const book = queue.shift();
      try {
        await one(book);
      } catch (err) {
        console.warn(`Could not localize ${book.title}:`, err);
      }
    }
  });
  await Promise.all(workers);
}

function crownHtml(title) {
  return `<div class="crown"><button type="button" class="burger" id="menu-open" aria-label="פתח תפריט"><svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg></button><h1>${escapeHtml(title)}</h1></div>`;
}

function renderCase(root, state) {
  const caseEl = root.querySelector("#case");
  if (!caseEl) return;
  const title = libraryTitle(state.displayName);
  if (state.error) {
    caseEl.innerHTML = `${crownHtml(title)}<p class="empty">${escapeHtml(state.error)}</p>`;
    return;
  }
  const shelvesHtml = state.shelves.map(shelfSection).join("");
  const genreHtml = (genreSession?.shelves ?? []).map(genreShelfSection).join("");
  caseEl.innerHTML = `${crownHtml(title)}
    ${shelvesHtml}
    <button type="button" class="add-slot" id="add-shelf"><span>+ מדף חדש</span></button><div class="board"></div>${genreHtml}`;
}

function wireRowScroll(wrap) {
  const row = wrap.querySelector(".row");
  const prev = wrap.querySelector(".prev");
  const next = wrap.querySelector(".next");
  if (!row || !prev || !next) return;
  const update = () => {
    const pos = Math.abs(row.scrollLeft);
    prev.classList.toggle("on", pos > 2);
    next.classList.toggle("on", pos + row.clientWidth < row.scrollWidth - 2);
  };
  wrap._updateEdges = update;
  const step = () => row.clientWidth * 0.85;
  next.onclick = () => row.scrollBy({ left: -step() });
  prev.onclick = () => row.scrollBy({ left: step() });
  row.addEventListener("scroll", update, { passive: true });
  update();
}

function setMenu(open) {
  document.body.classList.toggle("menu-open", open);
}

function hangDoor() {
  const door = document.getElementById("drawer");
  const caseEl = document.getElementById("case");
  if (!door || !caseEl) return;
  const r = caseEl.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  if (!r.width) {
    // Opened from another screen: the cabinet is hidden, hang the door on the window edge.
    door.style.right = "0px";
    door.style.top = "0px";
    door.style.width = `${Math.min(340, vw * 0.86)}px`;
    return;
  }
  door.style.right = `${Math.max(0, vw - r.right)}px`;
  door.style.top = `${Math.max(0, r.top)}px`;
  door.style.width = `${Math.min(Math.max(340, r.width / 2), vw * 0.86, 640)}px`;
}

/** Opens the menu door from any screen (the other screens use the page burger). */
export function openMenu() {
  wireChrome();
  hangDoor();
  setMenu(true);
}

function paint(root, ctx) {
  const state = ctx.getLibrary();
  if (!state) return;
  // Redraws rebuild every row; keep each shelf where the reader had scrolled it.
  const rowScroll = new Map();
  const rowKey = (shelf) =>
    shelf.hasAttribute("data-genre") ? `genre:${shelf.getAttribute("data-genre")}` : shelf.getAttribute("data-shelf-id");
  root.querySelectorAll(".shelf[data-shelf-id], .shelf[data-genre]").forEach((shelf) => {
    const row = shelf.querySelector(".row");
    if (row) rowScroll.set(rowKey(shelf), row.scrollLeft);
  });
  const pageY = window.scrollY;
  renderCase(root, state);
  root.querySelectorAll(".shelf[data-shelf-id], .shelf[data-genre]").forEach((shelf) => {
    const row = shelf.querySelector(".row");
    const left = rowScroll.get(rowKey(shelf));
    if (row && left) row.scrollLeft = left;
  });
  if (pageY) window.scrollTo(0, pageY);
  const doorTitle = document.querySelector(".door-panel h2");
  if (doorTitle) doorTitle.textContent = libraryTitle(state.displayName);
  const firstRunHost = root.querySelector(".first-run");
  if (firstRunHost) {
    const show = !state.error && firstRun.shouldShow(state.shelves);
    firstRunHost.hidden = !show;
    if (show) firstRun.mount(firstRunHost, ctx);
  }
  hangDoor();
  root.querySelectorAll(".rowwrap").forEach(wireRowScroll);
}

function restoreGenreCard() {
  restoreRecsCardChrome(genreCardSession);
  genreCardSession = null;
}

function openGenreBookFromEl(bookEl, root, ctx) {
  const session = genreSession;
  const workId = bookEl.dataset.workId;
  const item = session?.shelves?.flatMap((s) => s.books).find((b) => b.work_id === workId);
  const overlay = typeof document !== "undefined" ? document.getElementById("bk") : null;
  if (!item || !overlay || !ctx.card) return;
  const token = ++genreCardGeneration;
  return openRecommendationCard(
    overlay,
    { ...item, can_add: true },
    {
      api: ctx.api,
      getLibrary: ctx.getLibrary,
      setLibrary: ctx.setLibrary,
      data: ctx.data,
      router: ctx.router,
      redrawLibrary: ctx.redrawLibrary,
      reloadLibrary: ctx.reloadLibrary,
      showToast: ctx.showToast,
      card: ctx.card,
      restorePrevious: restoreGenreCard,
      beginSession: (s) => {
        genreCardSession = s;
      },
      isCurrent: () => token === genreCardGeneration && genreSession === session,
      onDismissed: (id) => {
        if (genreSession === session && session.shelves) {
          session.shelves = removeGenreBook(session.shelves, id);
          paint(root, ctx);
        }
      },
      onAdded: async (id, shelfId, added) => {
        // Now on the reader's shelves: drop it from the genre shelf at once.
        if (genreSession === session && session.shelves) {
          session.shelves = removeGenreBook(session.shelves, id);
          paint(root, ctx);
        }
        try {
          if (ctx.reloadLibrary) await ctx.reloadLibrary();
          else {
            ctx.setLibrary(await ctx.data.loadLibrary(ctx.api.getClient()));
            paint(root, ctx);
          }
        } catch (err) {
          ctx.showToast?.(err instanceof Error ? err.message : "לא הצלחנו לטעון את הספרייה");
        }
        const kind = ctx.getLibrary?.()?.shelves.find((s) => s.id === shelfId)?.kind;
        if (added?.simania_id && shouldPromptRating(kind, null)) {
          promptRating(ctx, { simania_id: added.simania_id, title: added.title });
        }
      },
    },
    { englishDetails: true },
  );
}

/** Starts this mount's single genre-shelf load. A failure or empty result shows nothing. */
function startGenreSession(root, ctx) {
  const session = { shelves: null };
  genreSession = session;
  const load = ctx.data?.loadGenreShelves;
  if (typeof load !== "function") return;
  void (async () => {
    let shelves = [];
    try {
      shelves = (await load(ctx.api.getClient())) ?? [];
    } catch {
      shelves = [];
    }
    if (genreSession !== session) return;
    session.shelves = Array.isArray(shelves) ? shelves.filter((s) => s?.books?.length || s?.pinned) : [];
    if (session.shelves.length) {
      paint(root, ctx);
      if (typeof ctx.api?.callFunction === "function") {
        void localizeGenreBooks(session.shelves, {
          callFunction: (name, body) => ctx.api.callFunction(name, body),
          isCurrent: () => genreSession === session,
          onLinked: (workId, patch) => updateGenreBookInPlace(root, session, workId, patch),
        });
      }
    }
  })();
}

function endGenreSession(session) {
  if (genreSession !== session) return;
  genreSession = null;
  genreCardGeneration += 1;
  restoreGenreCard();
}

function openBookFromEl(bookEl, ctx) {
  restoreGenreCard();
  const lib = ctx.getLibrary();
  if (!lib) return;
  const id = Number(bookEl.dataset.simaniaId);
  const shelf = lib.shelves.find((s) => s.books.some((b) => b.simania_id === id));
  const cardBook = shelf?.books.find((b) => b.simania_id === id);
  if (cardBook) ctx.card.open(cardBook, lib.shelves);
}

async function onAddShelf(root, ctx) {
  const btn = root.querySelector("#add-shelf");
  if (btn instanceof HTMLButtonElement) btn.disabled = true;
  try {
    const shelf = await createCustomShelf(ctx.api.getClient(), "מדף חדש");
    const next = cloneLibrary(ctx.getLibrary());
    next.shelves.push({ ...shelf, books: [] });
    ctx.setLibrary(next);
    paint(root, ctx);
    const editBtn = root.querySelector(`[data-shelf-id="${shelf.id}"] .edit`);
    if (editBtn) startRename(editBtn, root, ctx);
  } catch (err) {
    if (btn instanceof HTMLButtonElement) btn.disabled = false;
    ctx.showToast(err instanceof Error ? err.message : "לא הצלחנו ליצור מדף");
  }
}

function startRename(editBtn, root, ctx) {
  const h = editBtn.parentNode?.querySelector("h2");
  if (!(h instanceof HTMLElement)) return;
  h.contentEditable = "true";
  h.focus();
  getSelection()?.selectAllChildren(h);
  h.onblur = async () => {
    h.removeAttribute("contenteditable");
    const section = h.closest(".shelf");
    const shelfId = section?.dataset.shelfId;
    const newName = h.textContent?.trim() || "";
    const snapshot = cloneLibrary(ctx.getLibrary());
    const shelf = snapshot.shelves.find((s) => s.id === shelfId);
    if (!shelfId || !shelf) return;
    if (!newName) {
      h.textContent = shelf.name;
      return;
    }
    if (shelf.name === newName) return;
    ctx.setLibrary(applyOptimisticRename(snapshot, shelfId, newName));
    try {
      await renameShelf(ctx.api.getClient(), shelfId, newName);
    } catch (err) {
      ctx.setLibrary(snapshot);
      paint(root, ctx);
      ctx.showToast(err instanceof Error ? err.message : "לא הצלחנו לשנות שם");
    }
  };
  h.onkeydown = (k) => {
    if (k.key === "Enter") {
      k.preventDefault();
      h.blur();
    }
  };
}

async function onDeleteShelf(delBtn, root, ctx) {
  const section = delBtn.closest(".shelf");
  const shelfId = section?.dataset.shelfId;
  if (!shelfId) return;
  const snapshot = cloneLibrary(ctx.getLibrary());
  ctx.setLibrary(applyOptimisticDeleteShelf(snapshot, shelfId));
  paint(root, ctx);
  try {
    await deleteShelf(ctx.api.getClient(), shelfId);
    notifyShelvesChanged();
    const fresh = await ctx.data.loadLibrary(ctx.api.getClient());
    ctx.setLibrary(fresh);
    paint(root, ctx);
  } catch (err) {
    ctx.setLibrary(snapshot);
    paint(root, ctx);
    ctx.showToast(err instanceof Error ? err.message : "לא הצלחנו למחוק מדף");
  }
}

function wireChrome() {
  if (chromeWired) return;
  chromeWired = true;
  document.getElementById("menu-close")?.addEventListener("click", () => setMenu(false));
  document.getElementById("door-handle")?.addEventListener("click", () => setMenu(false));
  document.getElementById("scrim")?.addEventListener("click", () => setMenu(false));
  document.querySelector(".door-panel nav")?.addEventListener("click", (e) => {
    if (e.target.closest("a")) setMenu(false);
  });
  addEventListener("keydown", (e) => {
    if (e.key === "Escape") setMenu(false);
  });
  addEventListener("resize", () => {
    hangDoor();
    document.querySelectorAll(".rowwrap").forEach((w) => w._updateEdges?.());
  });
}

/**
 * @param {HTMLElement} root
 * @param {{
 *   api: { getClient: () => import('@supabase/supabase-js').SupabaseClient },
 *   data: typeof import('./data.js'),
 *   card: { open: Function },
 *   getLibrary: () => import('./data.js').LibraryState | null,
 *   setLibrary: (s: import('./data.js').LibraryState) => void,
 *   showToast: (msg: string) => void,
 *   router: { go: (r: string) => void },
 * }} ctx
 */
export async function mount(root, ctx) {
  let state = ctx.getLibrary();
  if (!state) {
    try {
      state = await ctx.data.loadLibrary(ctx.api.getClient());
      ctx.setLibrary(state);
    } catch (err) {
      state = {
        displayName: "",
        shelves: [],
        error: err instanceof Error ? err.message : "לא הצלחנו לטעון את הספרייה",
      };
      ctx.setLibrary(state);
      ctx.showToast?.(state.error);
    }
  }

  // A route mount (screen shown, no genre session yet) loads the genre shelves
  // once, after the library; redraws while the screen stays open reuse them.
  if (!genreSession && !root.hidden) startGenreSession(root, ctx);
  const session = genreSession;
  const cleanup = () => {
    setMenu(false);
    if (session) endGenreSession(session);
  };

  paint(root, ctx);
  // Reveal navigation waits for the post-refresh mount, not screen visibility.
  root.dataset.libraryMountVersion = String(Number(root.dataset.libraryMountVersion ?? 0) + 1);

  if (root.dataset.libraryWired === "1") {
    return cleanup;
  }
  root.dataset.libraryWired = "1";
  wireChrome();
  setupDrag(root, ctx);
  document.addEventListener(SHELVES_CHANGED, () => {
    if (!root.hidden) paint(root, ctx);
  });

  const overlay = typeof document !== "undefined" ? document.getElementById("bk") : null;
  if (overlay && typeof MutationObserver !== "undefined") {
    new MutationObserver(() => {
      if (!overlay.classList.contains("on")) restoreGenreCard();
    }).observe(overlay, { attributes: true, attributeFilter: ["class"] });
  }

  root.addEventListener("click", (e) => {
    if (e.target.closest("#menu-open")) {
      hangDoor();
      setMenu(true);
      return;
    }
    if (e.target.closest("#add-shelf")) {
      void onAddShelf(root, ctx);
      return;
    }
    const plus = e.target.closest(".plus");
    if (plus) {
      const shelfId = plus.dataset.shelfId;
      if (shelfId) void addBook.open(shelfId, ctx);
      return;
    }
    const hideBtn = e.target.closest(".genre-hide");
    if (hideBtn) {
      void onHideGenreShelf(hideBtn, root, ctx);
      return;
    }
    const genreBook = e.target.closest(".genre-shelf .book");
    if (genreBook) {
      void openGenreBookFromEl(genreBook, root, ctx);
      return;
    }
    if (e.target.closest(".genre-shelf")) return;
    const book = e.target.closest(".book:not(.plus)");
    if (book) {
      openBookFromEl(book, ctx);
      return;
    }
    const head = e.target.closest(".shelf-head");
    root.querySelectorAll(".shelf-head.tapped").forEach((x) => {
      if (x !== head) x.classList.remove("tapped");
    });
    if (head) head.classList.add("tapped");
    const ed = e.target.closest(".edit");
    if (ed) startRename(ed, root, ctx);
    const delBtn = e.target.closest(".shelf-delete");
    if (delBtn) void onDeleteShelf(delBtn, root, ctx);
  });

  root.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const genreBook = e.target.closest?.(".genre-shelf .book");
    if (genreBook) {
      e.preventDefault();
      void openGenreBookFromEl(genreBook, root, ctx);
      return;
    }
    const book = e.target.closest?.(".book:not(.plus)");
    if (book) {
      e.preventDefault();
      openBookFromEl(book, ctx);
    }
  });

  return cleanup;
}

/**
 * @param {HTMLElement} root
 * @param {object} ctx
 */
function setupDrag(root, ctx) {
  // Short hold that tolerates a resting thumb's wobble (touch) but not a scroll.
  const HOLD = 260;
  const slopFor = (e) => (e.pointerType === "mouse" ? 6 : 18);
  const caseEl = root.querySelector("#case");
  if (!caseEl) return;

  let press = null;
  let drag = null;
  let swallowClick = false;
  let dragSnapshot = null;
  let dragFrom = null;

  const cancelPress = () => {
    if (!press) return;
    clearTimeout(press.timer);
    press.cue.classList.remove("pressing");
    press = null;
  };

  const pickUp = (x, y) => {
    const { el, kind, cue } = press;
    cue.classList.remove("pressing");
    press = null;
    const r = el.getBoundingClientRect();
    const ghost = el.cloneNode(true);
    ghost.classList.add("ghost", kind === "book" ? "ghost-book" : "ghost-shelf");
    ghost.querySelectorAll(".pressing").forEach((n) => n.classList.remove("pressing"));
    Object.assign(ghost.style, {
      left: `${r.left}px`,
      top: `${r.top}px`,
      width: `${r.width}px`,
      height: `${r.height}px`,
    });
    document.body.appendChild(ghost);
    el.classList.add("placeholder");
    dragFrom = {
      shelfId: el.closest(".shelf")?.dataset.shelfId,
      position:
        kind === "book"
          ? bookPositionInRow(el.parentElement, el)
          : shelfPositionInCase(caseEl, el),
    };
    dragSnapshot = cloneLibrary(ctx.getLibrary());
    drag = {
      el,
      kind,
      ghost,
      from: el.closest(".shelf"),
      dx: x - r.left,
      dy: y - r.top,
      x,
      y,
      ox: r.left,
      oy: r.top,
    };
    document.body.classList.add("dragging");
    if (navigator.vibrate) navigator.vibrate(12);
    requestAnimationFrame(tick);
  };

  // Neighbours glide to their new places instead of jumping (FLIP).
  const SLIDE_MS = 180;
  const slide = (nodes, mutate) => {
    const before = new Map(nodes.map((n) => [n, n.getBoundingClientRect()]));
    mutate();
    for (const [n, r] of before) {
      if (!n.isConnected) continue;
      const now = n.getBoundingClientRect();
      const dx = r.left - now.left;
      const dy = r.top - now.top;
      if (!dx && !dy) continue;
      n.style.transition = "none";
      n.style.transform = `translate(${dx}px, ${dy}px)`;
      void n.offsetWidth;
      n.style.transition = `transform ${SLIDE_MS}ms ease`;
      n.style.transform = "";
      setTimeout(() => {
        if (!n.style.transform) n.style.transition = "";
      }, SLIDE_MS + 20);
    }
  };

  // Where a node sits in the layout, ignoring a slide in progress, so placement
  // can run every frame without chasing books that are still gliding.
  const layoutRect = (n) => {
    const r = n.getBoundingClientRect();
    const m = new DOMMatrixReadOnly(getComputedStyle(n).transform);
    return { left: r.left - m.e, right: r.right - m.e, top: r.top - m.f, bottom: r.bottom - m.f, width: r.width, height: r.height };
  };

  const shelfAt = (y) =>
    [...caseEl.querySelectorAll(":scope > .shelf:not(.genre-shelf)")].find((s) => {
      const r = layoutRect(s);
      return y >= r.top && y < r.bottom;
    });

  const center = (r) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const nearest = (nodes, x) =>
    nodes.reduce((best, n) => {
      const d = Math.abs(center(layoutRect(n)).x - x);
      return !best || d < best.d ? { n, d } : best;
    }, null)?.n;

  // Placement follows the dragged item, not the finger, so it is the same in
  // both directions wherever the item was grabbed: a neighbour gives way once
  // the dragged item covers half of it.
  const place = () => {
    if (!drag) return;
    const { el, kind, ghost, x, y } = drag;
    const g = ghost.getBoundingClientRect();
    const gc = center(g);
    if (kind === "shelf") {
      const prev = el.previousElementSibling?.classList.contains("shelf") ? el.previousElementSibling : null;
      const next = el.nextElementSibling?.classList.contains("shelf") ? el.nextElementSibling : null;
      let before = null;
      if (prev && g.top < center(layoutRect(prev)).y) before = prev;
      else if (next && g.bottom > center(layoutRect(next)).y) before = next.nextElementSibling;
      if (before) {
        slide([...caseEl.querySelectorAll(":scope > .shelf, :scope > .add-slot")], () => caseEl.insertBefore(el, before));
      }
      return;
    }
    // The shelf is picked by the item's height, so the board, the shelf label
    // and gaps between covers all count as that shelf.
    const wrap = (shelfAt(gc.y) ?? shelfAt(y))?.querySelector(".rowwrap");
    if (!wrap || document.elementFromPoint(x, y)?.closest(".edge")) return;
    const row = wrap.querySelector(".row");
    const plus = row.querySelector(":scope > .plus");
    const target = nearest([...row.querySelectorAll(":scope > .book")], gc.x);
    if (!target || target === el) return;
    let before;
    if (target === plus) before = plus;
    else if (el.parentElement === row) {
      // Same row: take the target's slot (slots are equal width).
      const books = [...row.children];
      before = books.indexOf(target) > books.indexOf(el) ? target.nextElementSibling : target;
    } else {
      // Rows run right to left: right of the target's middle goes before it.
      before = gc.x > center(layoutRect(target)).x ? target : target.nextElementSibling;
    }
    if (before && before !== el && el.nextElementSibling !== before) {
      const fromRow = el.parentElement;
      const nodes = [...row.querySelectorAll(":scope > .book")];
      if (fromRow && fromRow !== row) nodes.push(...fromRow.querySelectorAll(":scope > .book"));
      slide(nodes, () => row.insertBefore(el, before));
    }
  };

  const moveGhost = () => {
    if (!drag) return;
    const { ghost, x, y, dx, dy, ox, oy } = drag;
    ghost.style.transform = `translate(${x - dx - ox}px, ${y - dy - oy}px)`;
  };

  const tick = () => {
    if (!drag) return;
    const { kind, x, y } = drag;
    const edge = 70;
    moveGhost();
    if (y < edge) scrollBy(0, -(edge - y) / 5);
    else if (y > innerHeight - edge) scrollBy(0, (y - innerHeight + edge) / 5);
    if (kind === "book") {
      const wrap = shelfAt(y)?.querySelector(".rowwrap");
      if (wrap) {
        const row = wrap.querySelector(".row");
        const r = wrap.getBoundingClientRect();
        if (x < r.left + 56) row.scrollLeft -= 9;
        else if (x > r.right - 56) row.scrollLeft += 9;
      }
    }
    place();
    requestAnimationFrame(tick);
  };

  const recountShelf = (shelf) => {
    const span = shelf.querySelector(".shelf-head span");
    if (span) span.textContent = bookCountLabel(shelf.querySelectorAll(".book:not(.plus)").length);
  };

  const drop = async () => {
    if (!drag) return;
    // End the drag now, before the save: later pointer moves must not move the
    // dropped book, and the next book can be picked up while this one saves.
    const done = drag;
    const snapshot = dragSnapshot;
    const from = dragFrom;
    drag = null;
    dragSnapshot = null;
    dragFrom = null;
    const { el, ghost, kind, ox, oy } = done;
    const r = el.getBoundingClientRect();
    ghost.style.transition = "transform .18s ease";
    ghost.style.transform = `translate(${r.left - ox}px, ${r.top - oy}px)`;
    setTimeout(() => {
      ghost.remove();
      // The same book may already be picked up again.
      if (drag?.el !== el) el.classList.remove("placeholder");
    }, 180);
    document.body.classList.remove("dragging");
    swallowClick = true;
    setTimeout(() => {
      swallowClick = false;
    }, 350);

    const client = ctx.api.getClient();
    try {
      if (kind === "shelf") {
        const shelfId = el.dataset.shelfId;
        const toPosition = shelfPositionInCase(caseEl, el);
        if (shelfId && from && toPosition !== from.position) {
          ctx.setLibrary(applyOptimisticShelfMove(snapshot, { shelfId, toPosition }));
          await moveShelf(client, shelfId, toPosition);
        }
      } else {
        const simaniaId = Number(el.dataset.simaniaId);
        const toShelfEl = el.closest(".shelf");
        const toShelfId = toShelfEl?.dataset.shelfId;
        const row = el.parentElement;
        const toPosition = bookPositionInRow(row, el);
        if (
          simaniaId &&
          from?.shelfId &&
          toShelfId &&
          (toShelfId !== from.shelfId || toPosition !== from.position)
        ) {
          ctx.setLibrary(
            applyOptimisticBookMove(snapshot, {
              simaniaId,
              fromShelfId: from.shelfId,
              toShelfId,
              toPosition,
            }),
          );
          await moveBook(client, simaniaId, toShelfId, toPosition);
          if (toShelfId !== from.shelfId) {
            notifyShelvesChanged();
            const book = snapshot?.shelves.flatMap((s) => s.books).find((b) => b.simania_id === simaniaId);
            if (book && shouldPromptRating(toShelfEl?.dataset.kind, book.rating)) promptRating(ctx, book);
          }
        }
        if (done.from) recountShelf(done.from);
        if (toShelfEl) recountShelf(toShelfEl);
      }
    } catch (err) {
      ctx.setLibrary(snapshot);
      paint(root, ctx);
      ctx.showToast(err instanceof Error ? err.message : "לא הצלחנו לשמור");
    }
    root.querySelectorAll(".row").forEach((row) => row.dispatchEvent(new Event("scroll")));
  };

  root.addEventListener("pointerdown", (e) => {
    if (
      e.button > 0 ||
      drag ||
      document.body.classList.contains("menu-open") ||
      e.target.closest(".bk") ||
      e.target.closest(".genre-shelf")
    ) {
      return;
    }
    const book = e.target.closest(".book:not(.plus)");
    const head = !book && e.target.closest(".shelf-head");
    if (!book && !head) return;
    if (head && (e.target.closest(".edit") || e.target.closest(".shelf-delete") || e.target.isContentEditable)) {
      return;
    }
    const cue = book || head;
    cue.classList.add("pressing");
    press = {
      el: book || head.closest(".shelf"),
      kind: book ? "book" : "shelf",
      cue,
      x: e.clientX,
      y: e.clientY,
      slop: slopFor(e),
    };
    press.timer = setTimeout(() => {
      if (press) pickUp(press.x, press.y);
    }, HOLD);
  });

  addEventListener("pointermove", (e) => {
    if (drag) {
      drag.x = e.clientX;
      drag.y = e.clientY;
      moveGhost();
      place();
      return;
    }
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > press.slop) cancelPress();
  });
  addEventListener("pointerup", () => {
    cancelPress();
    if (drag) void drop();
  });
  addEventListener("pointercancel", () => {
    cancelPress();
    if (drag) void drop();
  });
  document.addEventListener(
    "touchmove",
    (e) => {
      if (drag) e.preventDefault();
    },
    { passive: false },
  );
  document.addEventListener("contextmenu", (e) => {
    if (press || drag) e.preventDefault();
  });
  document.addEventListener("dragstart", (e) => e.preventDefault());
  root.addEventListener(
    "click",
    (e) => {
      if (swallowClick) {
        e.stopPropagation();
        e.preventDefault();
      }
    },
    true,
  );
}
