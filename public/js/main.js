import * as api from "./api.js";
import { ROUTES } from "./contract.js";
import { createRouter } from "./router.js";
import * as data from "./data.js";
import * as library from "./library.js";
import { createCard } from "./card.js";
import * as auth from "./auth.js";
import * as settings from "./settings.js";
import * as recs from "./recs.js";
import * as removed from "./removed.js";
import * as genreSettings from "./genre-settings.js";
import * as addBook from "./add-book.js";
import * as invite from "./invite.js";
import * as fix from "./fix.js";
import { createRecsRefresher } from "./recs-refresh.js";
import { createOpenRefresh } from "./app-open-refresh.js";
import { createLive, tablesToScopes } from "./live.js";
import { attachPullRefresh } from "./pull-refresh.js";
import { createUpdateCheck, fetchVersionJson } from "./update-check.js";
import { RECS_INPUTS_CHANGED, SHELVES_CHANGED } from "./events.js";

/** @type {import('./data.js').LibraryState | null} */
let libraryState = null;

const toastEl = document.getElementById("toast");
let toastTimer = 0;

function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 4000);
}

async function refreshLibrary() {
  libraryState = await data.loadLibrary(api.getClient());
  return libraryState;
}

const screens = {
  [ROUTES.LIBRARY]: document.getElementById("screen-library"),
  [ROUTES.RECOMMENDATIONS]: document.getElementById("screen-recs"),
  [ROUTES.REMOVED]: document.getElementById("screen-removed"),
  [ROUTES.GENRES]: document.getElementById("screen-genres"),
  [ROUTES.SEARCH]: document.getElementById("screen-search"),
  [ROUTES.SETTINGS]: document.getElementById("screen-settings"),
  [ROUTES.INVITE]: document.getElementById("screen-invite"),
  [ROUTES.FIX]: document.getElementById("screen-fix"),
  [ROUTES.LOGIN]: document.getElementById("screen-login"),
};

const mounts = {
  [ROUTES.LIBRARY]: library,
  [ROUTES.RECOMMENDATIONS]: recs,
  [ROUTES.REMOVED]: removed,
  [ROUTES.GENRES]: genreSettings,
  [ROUTES.SEARCH]: addBook,
  [ROUTES.SETTINGS]: settings,
  [ROUTES.INVITE]: invite,
  [ROUTES.FIX]: fix,
  [ROUTES.LOGIN]: auth,
};

const ctx = {
  api,
  data,
  router: null,
  card: null,
  getLibrary: () => libraryState,
  setLibrary: (s) => {
    libraryState = s;
  },
  showToast,
  recsRefresh: createRecsRefresher({ callFunction: api.callFunction }),
};

const openRefresh = createOpenRefresh({
  request: () => ctx.recsRefresh.request(),
});

// Any book landing on a shelf regenerates recommendations quietly in the background.
document.addEventListener(SHELVES_CHANGED, () => ctx.recsRefresh.request());
document.addEventListener(RECS_INPUTS_CHANGED, () => ctx.recsRefresh.request());

document.addEventListener("visibilitychange", () => {
  openRefresh.visibility(document.visibilityState === "visible");
});

let currentRoute = null;
let currentUid = null;
let fixCleanup = null;
const ALL_SCOPES = { library: true, recs: true, fix: true };

const live = createLive({
  client: {
    channel: (...a) => api.getClient().channel(...a),
    removeChannel: (ch) => api.getClient().removeChannel(ch),
  },
  getUserId: () => currentUid,
  onChange: (tables) => void softRefresh(tablesToScopes(tables)),
});

function hasDirtyInput(root) {
  if (!root) return false;
  const active = document.activeElement;
  if (active && root.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName)) return true;
  for (const el of root.querySelectorAll("input, textarea, select")) {
    if (el.type === "checkbox" || el.type === "radio") {
      if (el.checked !== el.defaultChecked) return true;
    } else if (el.type === "file") {
      if (el.files?.length) return true;
    } else if (el.value !== el.defaultValue && el.tagName !== "SELECT") return true;
  }
  return false;
}

let softBusy = false;
let softPending = null;
let softRetryTimer = null;

function libraryBusy() {
  if (document.body.classList.contains("dragging")) return true;
  const root = screens[ROUTES.LIBRARY];
  if (!root) return false;
  if (root.querySelector('[contenteditable="true"]')) return true;
  const active = document.activeElement;
  return !!(active && root.contains(active) && /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName));
}

/**
 * Bring visible screens up to date. Live events pass only the scopes that changed;
 * resume and pull-to-refresh pass full: true so the other screens are remounted too
 * (unless they hold typed input). A request that arrives while another refresh is
 * running is merged and re-run once the busy one finishes.
 */
async function softRefresh(scopes, { full = false } = {}) {
  if (!currentUid || !currentRoute) return;
  if (softBusy) {
    softPending = {
      scopes: {
        library: !!(softPending?.scopes.library || scopes.library),
        recs: !!(softPending?.scopes.recs || scopes.recs),
        fix: !!(softPending?.scopes.fix || scopes.fix),
      },
      full: !!(softPending?.full || full),
    };
    return;
  }
  softBusy = true;
  try {
    const route = currentRoute;
    const root = screens[route];
    const same = () => currentRoute === route;
    if (scopes.library) {
      let fresh = null;
      try {
        fresh = await data.loadLibrary(api.getClient());
      } catch {
        fresh = null;
      }
      if (fresh && same()) {
        const changed = JSON.stringify(fresh) !== JSON.stringify(libraryState);
        if (route === ROUTES.LIBRARY) {
          if (changed) {
            if (libraryBusy()) {
              // Mid-drag or mid-rename: keep the old state so the next refresh sees the diff.
              clearTimeout(softRetryTimer);
              softRetryTimer = setTimeout(() => void softRefresh({ library: true }), 3000);
            } else {
              libraryState = fresh;
              await redrawLibrary();
            }
          }
        } else {
          libraryState = fresh;
        }
        updateMenuTitle();
      }
    }
    if (!same()) return;
    if (scopes.fix) {
      void fix.refreshBadge(ctx);
      if (route === ROUTES.FIX) await fixCleanup?.refresh?.();
    }
    if (!same()) return;
    if (route === ROUTES.RECOMMENDATIONS && scopes.recs && root && !hasDirtyInput(root)) {
      await remountCurrent(route);
    } else if (
      full && root && route !== ROUTES.LIBRARY && route !== ROUTES.FIX &&
      route !== ROUTES.RECOMMENDATIONS && route !== ROUTES.LOGIN && !hasDirtyInput(root)
    ) {
      await remountCurrent(route);
    }
  } finally {
    softBusy = false;
    const next = softPending;
    softPending = null;
    if (next) void softRefresh(next.scopes, { full: next.full });
  }
}

async function remountCurrent(route) {
  if (currentRoute !== route) return;
  await routerCtl?.runCleanup();
  if (currentRoute !== route) return;
  const cleanup = await mounts[route]?.mount(screens[route], ctx);
  if (typeof cleanup === "function") routerCtl?.setCleanup(cleanup);
}

let lastResume = 0;
function resume() {
  if (!currentUid) return;
  const t = Date.now();
  if (t - lastResume < 2000) return;
  lastResume = t;
  live.ensure();
  void softRefresh(ALL_SCOPES, { full: true });
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") resume();
});
window.addEventListener("focus", resume);
window.addEventListener("online", resume);

attachPullRefresh(window, {
  onRefresh: async () => {
    lastResume = Date.now();
    live.ensure();
    await softRefresh(ALL_SCOPES, { full: true });
  },
});

async function redrawLibrary() {
  const libRoot = screens[ROUTES.LIBRARY];
  if (libRoot) await library.mount(libRoot, ctx);
  updateMenuTitle();
}

ctx.redrawLibrary = redrawLibrary;
ctx.reloadLibrary = async () => {
  libraryState = await data.loadLibrary(api.getClient());
  await redrawLibrary();
};

ctx.card = createCard(document.getElementById("bk"), {
  api,
  data,
  showToast,
  getLibrary: () => libraryState,
  setLibrary: (s) => {
    libraryState = s;
  },
  onLibraryChange: async () => {
    const libRoot = screens[ROUTES.LIBRARY];
    if (libRoot && !libRoot.hidden) await library.mount(libRoot, ctx);
    updateMenuTitle();
  },
});

function updateMenuTitle() {
  const doorTitle = document.querySelector(".door-panel h2");
  if (doorTitle) doorTitle.textContent = data.libraryTitle(libraryState?.displayName);
  document.querySelectorAll(".door-panel nav a").forEach((a) => {
    const route = a.getAttribute("href");
    if (route === location.hash) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

const pageMenu = document.getElementById("page-menu");
pageMenu?.addEventListener("click", () => library.openMenu());

function showScreen(route) {
  for (const [hash, el] of Object.entries(screens)) {
    if (!el) continue;
    el.hidden = hash !== route;
  }
  // The library has its own burger in the crown; the other signed-in screens need one too.
  if (pageMenu) pageMenu.hidden = route === ROUTES.LIBRARY || route === ROUTES.LOGIN;
}

let routerCtl = null;

async function onRoute(route) {
  await routerCtl?.runCleanup();

  if (route === ROUTES.LOGIN) {
    const session = await api.getSession();
    if (session) {
      routerCtl?.go(ROUTES.LIBRARY);
      return;
    }
    currentRoute = route;
    currentUid = null;
    live.stop();
    clearTimeout(softRetryTimer);
    showScreen(route);
    const cleanup = await mounts[route].mount(screens[route], ctx);
    if (typeof cleanup === "function") routerCtl?.setCleanup(cleanup);
    updateMenuTitle();
    return;
  }

  const session = await auth.requireSession(api);
  if (!session) return;

  currentUid = session.user?.id ?? currentUid;
  currentRoute = route;
  live.start();
  openRefresh.signedIn();
  void fix.refreshBadge(ctx);

  showScreen(route);
  updateMenuTitle();

  if (route === ROUTES.LIBRARY) {
    const caseEl = document.getElementById("case");
    if (caseEl) {
      caseEl.innerHTML = `<p class="empty" role="status">טוען…</p>`;
    }
    try {
      libraryState = await refreshLibrary();
    } catch (err) {
      showToast(err instanceof Error ? err.message : "לא הצלחנו לטעון את הספרייה");
      libraryState = { displayName: "", shelves: [], error: "לא הצלחנו לטעון את הספרייה" };
    }
  }

  const mod = mounts[route];
  const root = screens[route];
  if (mod && root) {
    const cleanup = await mod.mount(root, ctx);
    fixCleanup = route === ROUTES.FIX && typeof cleanup === "function" ? cleanup : null;
    if (typeof cleanup === "function") routerCtl?.setCleanup(cleanup);
  }
  updateMenuTitle();
}

const router = createRouter({ onRoute });

async function start() {
  // An invite or password-reset link puts the session in the URL fragment.
  // Let supabase-js read it before the router rewrites the hash to a route.
  const redirect = auth.parseAuthRedirect(location.hash);
  if (redirect) {
    const session = await api.getSession();
    history.replaceState(null, "", location.pathname + location.search);
    if (redirect.kind === "error") {
      showToast("הקישור אינו תקף או שפג תוקפו. בקשו קישור חדש בעזרת \"שכחתי סיסמה\".");
    } else if (session && auth.needsNewPassword(redirect)) {
      showScreen(ROUTES.LOGIN);
      await new Promise((resolve) => auth.mountSetPassword(screens[ROUTES.LOGIN], ctx, resolve, {
        askName: redirect.type === "invite",
      }));
    }
  }
  routerCtl = router.start();
  ctx.router = routerCtl;
}

void start();

// Installable as an app (Chrome needs a service worker); offline shell fallback.
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js").catch(() => {});
}

// New deploys: compare version.json with the version this module was loaded at.
const currentVersion = new URL(import.meta.url).searchParams.get("v");
const banner = document.getElementById("update-banner");
const updateCheck = createUpdateCheck({
  currentVersion,
  fetchVersion: fetchVersionJson,
  onNewVersion: () => {
    if (banner) banner.hidden = false;
  },
});
banner?.querySelector(".update-reload")?.addEventListener("click", () => location.reload());
banner?.querySelector(".update-dismiss")?.addEventListener("click", () => {
  banner.hidden = true;
});
function checkForUpdate() {
  if (!currentVersion) return;
  void updateCheck.check();
  void navigator.serviceWorker?.getRegistration?.().then((r) => r?.update()).catch(() => {});
}
setTimeout(checkForUpdate, 5000);
window.addEventListener("focus", checkForUpdate);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkForUpdate();
});
