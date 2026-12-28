import { FUNCTIONS } from "./contract.js";
import { getRadiusKm as readRadiusKm } from "./location.js";
import { TLV_LIBRARY_POINTS } from "./stock-coverage.js";

const CACHE_MS = 10 * 60 * 1000;
const EVRIT_PRODUCT = /^https:\/\/(www\.)?e-vrit\.co\.il\/product\/\d+(\/|$)/;

export const EVRIT_HOME = "https://www.e-vrit.co.il/";
export const PENDING_DELAYS_MS = Object.freeze([1500, 2500, 3500, 4500]);

export function emptyText(radius) {
  return `לא נמצא במלאי במרחק ${radius} ק״מ ממך. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה`;
}

export function noneCheckableText(radius) {
  return `אין במרחק ${radius} ק״מ ממך מקומות שאפשר לבדוק בהם מלאי. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה`;
}

export function notCheckedNowText() {
  return "לא הצלחנו לבדוק מלאי לספר הזה כרגע. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה";
}

export function cannotCheckText() {
  return "לא ניתן לבדוק מלאי לספר הזה. אפשר להשיג אותו דרך הכפתורים באינטרנט למעלה";
}

export function searchTitle(title) {
  return String(title ?? "")
    .trim()
    .replace(/\[[^\]]*\]|\([^)]*\)/g, "")
    .split(/ : | \/ | ; /, 1)[0]
    .replace(/\s+/g, " ")
    .trim();
}

export function searchAuthor(author) {
  return String(author ?? "")
    .replace(/\([^)]*\)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function onlineLinks(book) {
  const title = searchTitle(book?.title);
  const titleAndAuthor = `${title} ${searchAuthor(book?.author)}`.trim();
  return {
    steimatzky: `https://www.steimatzky.co.il/catalogsearch/result/?q=${encodeURIComponent(titleAndAuthor)}`,
    booknet: `https://www.booknet.co.il/%D7%97%D7%99%D7%A4%D7%95%D7%A9?q=${encodeURIComponent(title)}`,
    evrit: EVRIT_HOME,
    simania: Number(book?.simania_id) > 0
      ? `https://simania.co.il/bookdetails.php?item_id=${book.simania_id}`
      : null,
  };
}

export function distanceKm(a, b) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const lat1 = radians(a.lat);
  const lat2 = radians(b.lat);
  const dLat = lat2 - lat1;
  const dLng = radians(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export function formatDistance(km) {
  if (km < 1) return `${Math.ceil(km * 1000 / 50) * 50} מ׳`;
  return `${km.toFixed(1)} ק״מ`;
}

export function sortByDistance(places, from) {
  return places
    .map((place) => ({ ...place, distanceKm: distanceKm(from, place) }))
    .sort((a, b) => a.distanceKm - b.distanceKm);
}

function validPlace(place) {
  return place && typeof place === "object"
    && (typeof place.id === "string" || Number.isFinite(place.id))
    && (typeof place.code === "string" || Number.isFinite(place.code))
    && typeof place.name === "string" && place.name.length > 0
    && (place.type === "library" || place.type === "store")
    && typeof place.address === "string"
    && (place.phone === null || typeof place.phone === "string")
    && (place.website === null || typeof place.website === "string")
    && Number.isFinite(place.lat) && Number.isFinite(place.lng);
}

function validatedPlaces(response, source) {
  if (!response || response.source !== source || response.status !== "ok"
    || !Array.isArray(response.places) || !response.places.every(validPlace)) return null;
  return response.places;
}

function withTimeout(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    Promise.resolve(promise).then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}

const SVG_NS = "http://www.w3.org/2000/svg";

const ICONS = {
  call: [["path", { d: "M6.6 3.5h3l1.6 4.2-2 1.3a10.5 10.5 0 0 0 5.8 5.8l1.3-2 4.2 1.6v3a1.6 1.6 0 0 1-1.7 1.6A15.6 15.6 0 0 1 5 5.2a1.6 1.6 0 0 1 1.6-1.7z" }]],
  website: [
    ["circle", { cx: "12", cy: "12", r: "8.5" }],
    ["path", { d: "M3.5 12h17M12 3.5c2.6 2.8 2.6 14.2 0 17M12 3.5c-2.6 2.8-2.6 14.2 0 17" }],
  ],
  navigate: [["path", { d: "M4 11.5 20 4l-7.5 16-1.8-6.7z" }]],
};

function svgElement(tag, attributes) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

function iconLink(label, href, icon, external = false) {
  const link = document.createElement("a");
  link.className = "where-icon";
  link.href = href;
  link.setAttribute("aria-label", label);
  const svg = svgElement("svg", {
    viewBox: "0 0 24 24",
    "aria-hidden": "true",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": "2",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  svg.append(...ICONS[icon].map(([tag, attributes]) => svgElement(tag, attributes)));
  link.append(svg);
  if (external) {
    link.target = "_blank";
    link.rel = "noopener";
  }
  return link;
}

export function createWhereToGet(sectionEl, {
  callFunction,
  getLocation,
  getRadiusKm = readRadiusKm,
  timeoutMs = 3500,
  now = () => Date.now(),
  coverage = TLV_LIBRARY_POINTS,
  resolveEvrit = null,
  extraSources = [],
  pendingDelaysMs = PENDING_DELAYS_MS,
}) {
  const links = sectionEl.querySelectorAll("[data-online]");
  const simaniaLink = sectionEl.querySelector(".where-simania");
  const caption = sectionEl.querySelector(".where-location-label");
  const list = sectionEl.querySelector(".where-list");
  const cache = new Map();
  const evritCache = new Map();
  const timers = new Set();
  let token = 0;
  let shownId = null;

  const sources = [{ name: FUNCTIONS.WHERE_TO_GET, points: coverage }, ...extraSources];

  function fillOnline(book) {
    const urls = onlineLinks(book);
    for (const link of links) link.href = urls[link.dataset.online];
    if (simaniaLink) {
      simaniaLink.hidden = !urls.simania;
      if (urls.simania) simaniaLink.href = urls.simania;
    }
  }

  function appendSkeletons(target, count) {
    for (let i = 0; i < count; i += 1) {
      const item = document.createElement("li");
      item.className = "where-skeleton";
      item.setAttribute("aria-busy", "true");
      const name = document.createElement("span");
      name.className = "where-sk-name";
      const line = document.createElement("span");
      line.className = "where-sk-line";
      const icons = document.createElement("span");
      icons.className = "where-sk-icons";
      for (let j = 0; j < 3; j += 1) {
        const icon = document.createElement("span");
        icon.className = "where-sk-icon";
        icons.append(icon);
      }
      item.append(name, line, icons);
      target.append(item);
    }
  }

  function skeletons(target) {
    target.replaceChildren();
    appendSkeletons(target, 2);
  }

  function cancelTimers() {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  }

  function schedule(callback, delayMs) {
    const timer = setTimeout(() => {
      timers.delete(timer);
      callback();
    }, delayMs);
    timers.add(timer);
  }

  function renderEmpty(book, message) {
    list.replaceChildren();
    const empty = document.createElement("div");
    empty.className = "where-empty";
    const icon = document.createElement("span");
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "↑";
    const text = document.createElement("span");
    text.textContent = message;
    const sellersHref = onlineLinks(book).simania;
    if (sellersHref) {
      text.append(document.createTextNode(", או "));
      const sellers = document.createElement("a");
      sellers.className = "where-empty-sellers";
      sellers.target = "_blank";
      sellers.rel = "noopener";
      sellers.href = sellersHref;
      sellers.textContent = "לראות אצל אילו מוכרים יש את הספר";
      text.append(sellers, document.createTextNode("."));
    } else {
      text.append(document.createTextNode("."));
    }
    empty.append(icon, text);
    list.append(empty);
  }

  function placesInRange(places, from, radius) {
    return sortByDistance(places, from).filter((place) => place.distanceKm <= radius);
  }

  function renderPlaces(target, places, from, radius) {
    target.replaceChildren();
    for (const place of placesInRange(places, from, radius)) {
      const item = document.createElement("li");
      item.className = "where-place";

      const heading = document.createElement("div");
      heading.className = "where-place-heading";
      const name = document.createElement("span");
      name.className = "where-place-name";
      name.textContent = place.name;
      const type = document.createElement("span");
      type.className = "where-type";
      type.textContent = place.type === "library" ? "ספרייה" : "חנות";
      heading.append(name, type);

      const second = document.createElement("div");
      second.className = "where-place-line";
      const detail = document.createElement("small");
      const address = document.createElement("span");
      address.className = "where-address";
      address.textContent = place.address;
      const distance = document.createElement("bdi");
      distance.className = "where-distance";
      distance.textContent = formatDistance(place.distanceKm);
      detail.append(address, document.createTextNode(" · "), distance);
      const icons = document.createElement("span");
      icons.className = "where-icons";
      if (place.phone) {
        const digits = place.phone.replace(/\D/g, "");
        if (digits) icons.append(iconLink("חיוג", `tel:${digits}`, "call"));
      }
      if (place.website) icons.append(iconLink("אתר", place.website, "website", true));
      const destination = encodeURIComponent(`${place.name}, ${place.address}`);
      icons.append(iconLink(
        "ניווט",
        `https://www.google.com/maps/dir/?api=1&destination=${destination}`,
        "navigate",
        true,
      ));
      second.append(detail, icons);
      item.append(heading, second);
      target.append(item);
    }
  }

  function setEvritHref(href) {
    for (const link of links) {
      if (link.dataset.online === "evrit") link.href = href;
    }
  }

  // Only the store link depends on this; a failure leaves the home page in place.
  async function linkEvrit(simaniaId) {
    let url = evritCache.get(simaniaId);
    if (url === undefined) {
      try {
        url = await resolveEvrit(simaniaId);
      } catch {
        return;
      }
      evritCache.set(simaniaId, url);
    }
    if (shownId === simaniaId && typeof url === "string" && EVRIT_PRODUCT.test(url)) {
      setEvritHref(url);
    }
  }

  function clear() {
    cancelTimers();
    token += 1;
    shownId = null;
    sectionEl.hidden = true;
    list.replaceChildren();
  }

  function show(book) {
    cancelTimers();
    const mine = ++token;
    const from = getLocation();
    const radius = getRadiusKm();
    sectionEl.hidden = false;
    fillOnline(book);
    if (caption) caption.textContent = `${from.label} · עד ${radius} ק״מ`;

    const simaniaId = Number(book?.simania_id);
    shownId = simaniaId;
    if (!Number.isFinite(simaniaId) || simaniaId <= 0) {
      renderEmpty(book, cannotCheckText());
      return;
    }
    if (resolveEvrit) void linkEvrit(simaniaId);

    const states = sources
      .filter((source) => source.points.some(([latE4, lngE4]) => (
        distanceKm(from, { lat: latE4 / 1e4, lng: lngE4 / 1e4 }) <= radius
      )))
      .map((source) => {
        const key = JSON.stringify([simaniaId, source.name, source.body ?? null]);
        const cached = cache.get(key);
        const fresh = Boolean(cached) && now() - cached.at < CACHE_MS;
        return {
          source,
          key,
          places: fresh ? cached.places : [],
          settled: fresh,
          validated: fresh,
          pending: false,
        };
      });
    if (!states.length) {
      renderEmpty(book, noneCheckableText(radius));
      return;
    }

    // All sources share one distance-sorted list; skeletons stay until there is something to say.
    function render() {
      const places = states.flatMap((state) => state.places);
      if (placesInRange(places, from, radius).length) {
        renderPlaces(list, places, from, radius);
        appendSkeletons(list, states.filter((state) => state.pending && !state.settled).length);
      } else if (states.every((state) => state.settled)) {
        const allValidated = states.every((state) => state.validated);
        renderEmpty(book, allValidated ? emptyText(radius) : notCheckedNowText());
      }
    }

    skeletons(list);
    render();
    const pending = states.filter((state) => !state.settled);
    if (!pending.length) return;

    function settle(state, places = null) {
      if (mine !== token) return;
      if (places !== null) {
        state.places = places;
        state.validated = true;
        cache.set(state.key, { at: now(), places });
      }
      state.pending = false;
      state.settled = true;
      render();
    }

    async function lookup(state, retryIndex) {
      const expectedSource = state.source.body?.source ?? "tlv-libraries";
      const body = { simania_id: simaniaId, ...state.source.body };
      try {
        const response = await withTimeout(
          callFunction(state.source.name, body),
          timeoutMs,
        );
        if (mine !== token) return;
        if (response?.source === expectedSource && response.status === "pending") {
          state.pending = true;
          render();
          if (retryIndex < pendingDelaysMs.length) {
            schedule(() => void lookup(state, retryIndex + 1), pendingDelaysMs[retryIndex]);
          } else {
            settle(state);
          }
          return;
        }
        settle(state, validatedPlaces(response, expectedSource));
      } catch {
        settle(state);
      }
    }

    schedule(() => {
      if (mine !== token) return;
      for (const state of pending) {
        void lookup(state, 0);
      }
    }, 0);
  }

  return { show, clear };
}
