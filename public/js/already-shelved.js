import { ROUTES } from "./contract.js";
import {
  applyOptimisticBookMove,
  cloneLibrary,
  moveBook,
} from "./data.js";
import { notifyShelvesChanged } from "./events.js";
import { promptRating, shouldPromptRating } from "./my-rating.js";

export const ALREADY_SHELVED_MESSAGE = "הספר הזה כבר נמצא על מדף";
export const SHOW_BUTTON_LABEL = "הראה לי איפה";
export const MOVE_BUTTON_LABEL = "העבר לכאן";
export const SHOW_START_MARK = "already-shelved-show-start";
export const HIGHLIGHT_START_MARK = "already-shelved-highlight-start";
export const HIGHLIGHT_END_MARK = "already-shelved-highlight-end";
const FIND_TIMEOUT_MS = 700;
const TOTAL_REVEAL_TIMEOUT_MS = 1970;
const MIN_HIGHLIGHT_MS = 710;
const VISIBILITY_POLL_MS = 25;
const UNMEASURABLE_FALLBACK_MS = 650;

function mark(name) {
  if (typeof performance !== "undefined" && typeof performance.mark === "function") {
    performance.mark(name);
  }
}

function escapeSelector(value) {
  return typeof CSS !== "undefined" && typeof CSS.escape === "function"
    ? CSS.escape(String(value))
    : String(value).replace(/["\\]/g, "");
}

function findLocalCopy(state, requested) {
  if (!state || !requested) return null;
  const wantedId = Number(requested.simania_id);
  if (Number.isSafeInteger(wantedId)) {
    for (const shelf of state.shelves ?? []) {
      const book = shelf.books?.find((item) => Number(item.simania_id) === wantedId);
      if (book) return { simania_id: book.simania_id, shelf_id: shelf.id };
    }
  }
  if (requested.work_id != null) {
    for (const shelf of state.shelves ?? []) {
      const book = shelf.books?.find((item) => item.work_id === requested.work_id);
      if (book) return { simania_id: book.simania_id, shelf_id: shelf.id };
    }
  }
  return null;
}

function hasExactLocalCopy(state, existing) {
  if (!state || !existing) return false;
  return (state.shelves ?? []).some((shelf) =>
    String(shelf.id) === String(existing.shelf_id)
    && (shelf.books ?? []).some((book) =>
      Number(book.simania_id) === Number(existing.simania_id)
    )
  );
}

async function reloadMissingExactCopy(ctx, existing, deadline = null) {
  if (hasExactLocalCopy(ctx.getLibrary?.(), existing)) {
    return { present: true, reloaded: false };
  }
  const reload = () => ctx.reloadLibrary?.();
  const reloaded = deadline == null
    ? await Promise.resolve().then(reload).then(() => true, () => false)
    : await beforeDeadline(reload, deadline);
  return {
    present: reloaded && hasExactLocalCopy(ctx.getLibrary?.(), existing),
    reloaded: true,
  };
}

async function resolveExisting(ctx, existing, requested) {
  if (existing && Number.isSafeInteger(Number(existing.simania_id)) && existing.shelf_id) {
    return { simania_id: Number(existing.simania_id), shelf_id: String(existing.shelf_id) };
  }
  try {
    await ctx.reloadLibrary?.();
  } catch {
    return null;
  }
  return findLocalCopy(ctx.getLibrary?.(), requested);
}

function bookSelector({ simaniaId, shelfId }) {
  return `.shelf[data-shelf-id="${escapeSelector(shelfId)}"] .book[data-simania-id="${escapeSelector(simaniaId)}"]`;
}

function scrollToTile(tile, behavior) {
  // "auto" otherwise inherits .row's CSS smooth scrolling. A replacement
  // needs to finish immediately, and reduced motion must remain immediate.
  const styles = [];
  if (behavior === "auto") {
    for (let ancestor = tile.parentElement; ancestor; ancestor = ancestor.parentElement) {
      if (!ancestor.style) continue;
      styles.push([ancestor.style, ancestor.style.scrollBehavior]);
      ancestor.style.scrollBehavior = "auto";
    }
  }
  try {
    tile.scrollIntoView({ block: "center", inline: "nearest", behavior });
  } finally {
    for (const [style, previous] of styles) style.scrollBehavior = previous;
  }
}

function rectOf(node) {
  if (!node || typeof node.getBoundingClientRect !== "function") return null;
  const rect = node.getBoundingClientRect();
  const width = Number(rect.width ?? (rect.right - rect.left));
  const height = Number(rect.height ?? (rect.bottom - rect.top));
  if (!(width > 0) || !(height > 0)) return null;
  return { top: rect.top, right: rect.right, bottom: rect.bottom, left: rect.left, width, height };
}

function tileVisibleFraction(tile) {
  const tileRect = rectOf(tile);
  const row = tile?.closest?.(".row") ?? tile?.parentElement;
  const rowRect = rectOf(row);
  if (!tileRect || !rowRect) return null;
  const viewportWidth = Number(globalThis.innerWidth ?? document.documentElement?.clientWidth);
  const viewportHeight = Number(globalThis.innerHeight ?? document.documentElement?.clientHeight);
  if (!(viewportWidth > 0) || !(viewportHeight > 0)) return null;
  const left = Math.max(tileRect.left, rowRect.left, 0);
  const right = Math.min(tileRect.right, rowRect.right, viewportWidth);
  const top = Math.max(tileRect.top, rowRect.top, 0);
  const bottom = Math.min(tileRect.bottom, rowRect.bottom, viewportHeight);
  return Math.max(0, right - left) * Math.max(0, bottom - top)
    / (tileRect.width * tileRect.height);
}

function waitUntilTileVisible(getTile, initialTile, deadline) {
  let tile = initialTile;
  if ((tileVisibleFraction(tile) ?? 0) >= 0.9) return Promise.resolve(tile);

  return new Promise((resolve) => {
    let observer = null;
    let settled = false;
    const eventTargets = new Set();
    let pollTimer;
    let fallbackTimer;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearInterval(pollTimer);
      clearTimeout(fallbackTimer);
      observer?.disconnect?.();
      for (const target of eventTargets) target.removeEventListener?.("scrollend", check);
      resolve(tile);
    };
    const observe = (next) => {
      if (next === tile) return;
      observer?.unobserve?.(tile);
      tile = next;
      observer?.observe?.(tile);
    };
    const check = () => {
      const current = getTile();
      if (current && current !== tile) {
        observe(current);
        scrollToTile(tile, "auto");
      }
      if ((tileVisibleFraction(tile) ?? 0) >= 0.9) finish();
    };
    if (typeof IntersectionObserver === "function") {
      observer = new IntersectionObserver(check, { threshold: 0.9 });
      observer.observe(tile);
    }
    const row = tile?.closest?.(".row") ?? tile?.parentElement;
    for (const target of [row, document, globalThis]) {
      if (!target || eventTargets.has(target)) continue;
      eventTargets.add(target);
      target.addEventListener?.("scrollend", check);
    }
    pollTimer = setInterval(check, VISIBILITY_POLL_MS);
    fallbackTimer = setTimeout(finish, Math.max(0, deadline - Date.now()));
  });
}

// Every asynchronous preparation shares this deadline, including redraws that
// may load data. A late completion must never start an overdue reveal.
async function beforeDeadline(action, deadline) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(action).then(() => true, () => false),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now()));
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Navigate to the authoritative shelf, reveal its edition and briefly highlight it. */
export async function showBookOnShelf(ctx, { simaniaId, shelfId }) {
  mark(SHOW_START_MARK);
  const startedAt = Date.now();
  const deadline = startedAt + FIND_TIMEOUT_MS;
  const highlightDeadline = startedAt + TOTAL_REVEAL_TIMEOUT_MS - MIN_HIGHLIGHT_MS;
  const endDeadline = startedAt + TOTAL_REVEAL_TIMEOUT_MS;
  if (typeof document === "undefined") return false;
  const exact = { simania_id: Number(simaniaId), shelf_id: String(shelfId) };
  const root = document.getElementById?.("screen-library");
  const navigating = ctx.router?.current?.() !== ROUTES.LIBRARY && ctx.router?.go;
  let present;
  if (navigating) {
    const previousMount = root?.dataset?.libraryMountVersion;
    ctx.router.go(ROUTES.LIBRARY);
    // The library route fetches before mount. Let that be the action's one
    // server refresh instead of reloading here and fetching again on route.
    if (root) {
      while (root.hidden || root.dataset?.libraryMountVersion === previousMount) {
        if (Date.now() >= deadline) return false;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    present = hasExactLocalCopy(ctx.getLibrary?.(), exact);
  } else {
    const local = await reloadMissingExactCopy(ctx, exact, deadline);
    present = local.present;
    if (present && !local.reloaded
      && !await beforeDeadline(() => ctx.redrawLibrary?.(), deadline)) return false;
  }
  if (!present) {
    ctx.showToast?.("הספר כבר בספרייה שלך");
    return false;
  }

  const selector = bookSelector({ simaniaId, shelfId });
  let tile = document.querySelector(selector);
  while (!tile && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
    tile = document.querySelector(selector);
  }
  if (!tile || Date.now() >= deadline) return false;

  const reduced = typeof matchMedia === "function"
    && matchMedia("(prefers-reduced-motion: reduce)").matches;
  scrollToTile(tile, reduced ? "auto" : "smooth");
  const initialVisibleFraction = tileVisibleFraction(tile);
  if (!(reduced && initialVisibleFraction == null)) {
    const visibilityDeadline = initialVisibleFraction == null
      && typeof IntersectionObserver !== "function"
      ? Math.min(highlightDeadline, startedAt + UNMEASURABLE_FALLBACK_MS)
      : highlightDeadline;
    tile = await waitUntilTileVisible(
      () => document.querySelector(selector),
      tile,
      visibilityDeadline,
    );
  }
  tile.classList.add("found-flash");
  mark(HIGHLIGHT_START_MARK);
  const highlightedAt = Date.now();

  await new Promise((resolve) => {
    let done = false;
    let minimumElapsed = false;
    const finish = () => {
      if (done || !minimumElapsed) return;
      done = true;
      clearTimeout(timer);
      clearInterval(repaintTimer);
      tile.removeEventListener?.("animationend", finish);
      tile.classList.remove("found-flash");
      mark(HIGHLIGHT_END_MARK);
      resolve();
    };
    tile.addEventListener?.("animationend", finish, { once: true });
    // Genre loads and shelf events can repaint even after route mount. Transfer
    // the reveal without extending its deadline or restarting smooth scrolling.
    const repaintTimer = setInterval(() => {
      const current = document.querySelector(selector);
      if (!current || current === tile) return;
      tile.removeEventListener?.("animationend", finish);
      tile.classList.remove("found-flash");
      tile = current;
      scrollToTile(tile, "auto");
      tile.classList.add("found-flash");
      tile.addEventListener?.("animationend", finish, { once: true });
    }, 25);
    const timer = setTimeout(() => {
      minimumElapsed = true;
      finish();
    }, Math.max(0, Math.min(highlightedAt + MIN_HIGHLIGHT_MS, endDeadline) - Date.now()));
  });
  return true;
}

/** Move the exact server-reported edition with the card's optimistic rollback semantics. */
export async function moveExistingToShelf(ctx, existing, targetShelfId) {
  const beforeMove = await reloadMissingExactCopy(ctx, existing);
  const state = ctx.getLibrary?.();
  if (!state) return false;
  const snapshot = cloneLibrary(state);
  const data = ctx.data ?? {};
  const optimisticMove = data.applyOptimisticBookMove ?? applyOptimisticBookMove;
  const doMove = data.moveBook ?? moveBook;
  const book = state.shelves
    .flatMap((shelf) => shelf.books ?? [])
    .find((item) => Number(item.simania_id) === Number(existing.simania_id));
  const renderedShelf = state.shelves.find((shelf) =>
    shelf.books?.some((item) => Number(item.simania_id) === Number(existing.simania_id))
  );

  ctx.setLibrary?.(optimisticMove(state, {
    simaniaId: Number(existing.simania_id),
    // The RPC still uses the authoritative server copy. This source is only
    // for removing that same edition from a stale rendered shelf.
    fromShelfId: renderedShelf?.id ?? String(existing.shelf_id),
    toShelfId: targetShelfId,
    toPosition: 0,
  }));
  await ctx.redrawLibrary?.();

  try {
    await doMove(ctx.api?.getClient?.(), Number(existing.simania_id), targetShelfId, 0);
    notifyShelvesChanged();
    if (!beforeMove.present) {
      try {
        await ctx.reloadLibrary?.();
      } catch {
        // The write succeeded. Keep the quiet confirmation even if refreshing
        // the stale client state fails; a later library load will reconcile it.
      }
    }
    const target = ctx.getLibrary?.()?.shelves?.find((shelf) => shelf.id === targetShelfId);
    const movedBook = book ?? target?.books?.find((item) =>
      Number(item.simania_id) === Number(existing.simania_id)
    );
    ctx.showToast?.(target?.name ? `הספר הועבר למדף ${target.name}` : "הספר הועבר למדף");
    if (movedBook && shouldPromptRating(target?.kind, movedBook.rating)) promptRating(ctx, movedBook);
    return true;
  } catch (error) {
    ctx.setLibrary?.(snapshot);
    await ctx.redrawLibrary?.();
    ctx.showToast?.(error instanceof Error ? error.message : "לא הצלחנו להעביר את הספר");
    return false;
  }
}

function removeDialog(dialog) {
  dialog?.remove?.();
}

/** Resolve a duplicate add and either show it directly or offer exactly two actions. */
export async function openAlreadyShelvedDialog({ targetShelfId, existing, requested = null, ctx }) {
  const authoritative = await resolveExisting(ctx, existing, requested);
  if (!authoritative) {
    ctx.showToast?.("הספר כבר בספרייה שלך");
    return null;
  }

  if (String(authoritative.shelf_id) === String(targetShelfId)) {
    ctx.showToast?.("הספר כבר על המדף הזה");
    await showBookOnShelf(ctx, {
      simaniaId: authoritative.simania_id,
      shelfId: authoritative.shelf_id,
    });
    return null;
  }
  if (typeof document === "undefined") return null;

  const currentShelf = ctx.getLibrary?.()?.shelves?.find((shelf) => shelf.id === authoritative.shelf_id);
  const dialog = document.createElement("div");
  dialog.className = "already-shelved";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");

  const box = document.createElement("div");
  box.className = "already-shelved-box";
  const message = document.createElement("p");
  message.className = "already-shelved-msg";
  message.textContent = currentShelf?.name
    ? `${ALREADY_SHELVED_MESSAGE} '${currentShelf.name}'`
    : ALREADY_SHELVED_MESSAGE;
  const actions = document.createElement("div");
  actions.className = "already-shelved-actions";
  const showButton = document.createElement("button");
  showButton.type = "button";
  showButton.textContent = SHOW_BUTTON_LABEL;
  const moveButton = document.createElement("button");
  moveButton.type = "button";
  moveButton.textContent = MOVE_BUTTON_LABEL;
  actions.append(showButton, moveButton);
  box.append(message, actions);
  dialog.append(box);
  document.body.append(dialog);

  let onEscape;
  const close = () => {
    removeDialog(dialog);
    if (typeof removeEventListener === "function" && onEscape) {
      removeEventListener("keydown", onEscape);
    }
  };
  onEscape = (event) => {
    if (event.key !== "Escape") return;
    close();
  };
  if (typeof addEventListener === "function") addEventListener("keydown", onEscape);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) close();
  });
  showButton.addEventListener("click", () => {
    close();
    void showBookOnShelf(ctx, {
      simaniaId: authoritative.simania_id,
      shelfId: authoritative.shelf_id,
    });
  });
  moveButton.addEventListener("click", () => {
    close();
    void moveExistingToShelf(ctx, authoritative, targetShelfId);
  });
  showButton.focus?.();
  return dialog;
}
