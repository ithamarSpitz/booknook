import { ROUTES } from "./contract.js";
import { libraryTitle, saveDisplayName } from "./data.js";
import {
  CITIES,
  RADIUS_MAX_KM,
  RADIUS_MIN_KM,
  getLocation,
  getRadiusKm,
  saveLocation,
  saveRadiusKm,
} from "./location.js";
import { normalizePlaceName, searchLocalities } from "./locality-search.js";

/**
 * @param {string | null | undefined} name
 */
export function validateDisplayName(name) {
  const value = String(name ?? "").trim();
  if (!value) {
    return { ok: false, error: "נא להזין שם תצוגה" };
  }
  return { ok: true, value };
}

export function saveCitySelection(value) {
  const city = CITIES[Number(value)];
  return city ? saveLocation({ ...city, kind: "city" }) : false;
}

export function saveDeviceLocation(geolocation, showToast) {
  return new Promise((resolve) => {
    if (!geolocation) {
      showToast?.("לא הצלחנו לקבל מיקום");
      resolve(false);
      return;
    }
    geolocation.getCurrentPosition(
      (position) => resolve(saveLocation({
        label: "המיקום שלי",
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        kind: "gps",
      })),
      () => {
        showToast?.("לא הצלחנו לקבל מיקום");
        resolve(false);
      },
      { timeout: 10000 },
    );
  });
}

/**
 * @param {HTMLElement} root
 * @param {object} ctx
 */
export async function mount(root, ctx) {
  const api = ctx.api;
  const client = api.getClient();
  let displayName = "";

  try {
    displayName = await ctx.data.loadProfile(client);
  } catch {
    displayName = ctx.getLibrary?.()?.displayName ?? "";
  }

  root.innerHTML = `
    <div class="settings-wrap">
      <h1 class="settings-title">הגדרות</h1>
      <form class="settings-form" novalidate>
        <label class="settings-field">
          <span>שם תצוגה</span>
          <input type="text" name="displayName" maxlength="120" autocomplete="nickname" value="">
        </label>
        <p class="settings-field-error" role="alert" hidden></p>
        <button type="submit" class="settings-save">שמירה</button>
      </form>
      <section class="settings-location">
        <h2>מיקום למרחקים</h2>
        <p>המרחק מחושב מ: <strong class="settings-location-current"></strong></p>
        <button type="button" class="settings-use-location">להשתמש במיקום שלי</button>
        <label class="settings-field">
          <span>או לבחור יישוב</span>
          <input type="text" class="settings-city" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="settings-city-list" autocomplete="off" enterkeyhint="search" placeholder="הקלידו שם יישוב">
          <ul id="settings-city-list" class="settings-city-list" role="listbox" hidden></ul>
        </label>
        <div class="settings-radius">
          <strong>להציג מקומות עד</strong>
          <div class="settings-radius-controls">
            <input type="range" class="settings-radius-range" min="1" max="100" step="1" aria-label="מרחק מקסימלי בק״מ">
            <input type="number" class="settings-radius-number" min="1" max="100" step="1" inputmode="numeric" aria-label="מרחק בק״מ">
            <span>ק״מ</span>
          </div>
        </div>
        <small>המיקום נשמר רק במכשיר הזה.</small>
      </section>
      <button type="button" class="settings-logout">התנתק</button>
    </div>
  `;

  const form = root.querySelector(".settings-form");
  const nameInput = root.querySelector('input[name="displayName"]');
  const fieldError = root.querySelector(".settings-field-error");
  const saveBtn = root.querySelector(".settings-save");
  const logoutBtn = root.querySelector(".settings-logout");
  const locationCurrent = root.querySelector(".settings-location-current");
  const useLocationBtn = root.querySelector(".settings-use-location");
  const cityInput = root.querySelector(".settings-city");
  const cityList = root.querySelector(".settings-city-list");
  const radiusRange = root.querySelector(".settings-radius-range");
  const radiusNumber = root.querySelector(".settings-radius-number");
  const localityLoader = ctx.loadLocalities ?? (() => import("./localities.js"));
  let localityPromise = null;
  let activeOption = -1;
  let searchVersion = 0;

  function loadLocalities() {
    localityPromise ??= Promise.resolve(localityLoader())
      .then((loaded) => loaded.LOCALITIES ?? loaded);
    return localityPromise;
  }

  function closeCityList() {
    activeOption = -1;
    if (cityList) cityList.hidden = true;
    cityInput?.setAttribute("aria-expanded", "false");
    cityInput?.removeAttribute("aria-activedescendant");
  }

  function cityOptions() {
    return cityList ? Array.from(cityList.querySelectorAll(".settings-city-option")) : [];
  }

  function setActiveOption(index) {
    const options = cityOptions();
    if (!options.length) return;
    activeOption = (index + options.length) % options.length;
    options.forEach((option, optionIndex) => {
      const active = optionIndex === activeOption;
      option.classList.toggle("is-active", active);
      option.setAttribute("aria-selected", active ? "true" : "false");
    });
    cityInput?.setAttribute("aria-activedescendant", options[activeOption].id);
  }

  function pickLocality(option) {
    if (!option) return;
    const location = {
      label: option.textContent,
      lat: Number(option.dataset.lat),
      lng: Number(option.dataset.lng),
      kind: "city",
    };
    if (!saveLocation(location)) return;
    if (cityInput) cityInput.value = location.label;
    closeCityList();
    if (locationCurrent) locationCurrent.textContent = location.label;
  }

  function renderCityResults(results) {
    if (!cityList) return;
    cityList.replaceChildren();
    activeOption = -1;
    if (!results.length) {
      const none = document.createElement("li");
      none.className = "settings-city-none";
      none.textContent = "לא נמצא יישוב בשם הזה";
      cityList.append(none);
    } else {
      results.forEach((result, index) => {
        const option = document.createElement("li");
        option.className = "settings-city-option";
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.id = `settings-city-option-${index}`;
        option.dataset.lat = String(result.lat);
        option.dataset.lng = String(result.lng);
        option.textContent = result.label;
        cityList.append(option);
      });
    }
    cityList.hidden = false;
    cityInput?.setAttribute("aria-expanded", "true");
  }

  function showCurrentLocation() {
    const currentLocation = getLocation();
    if (locationCurrent) locationCurrent.textContent = currentLocation.label;
    if (cityInput && currentLocation.kind === "city") cityInput.value = currentLocation.label;
  }
  showCurrentLocation();

  function showCurrentRadius() {
    const radius = String(getRadiusKm());
    if (radiusRange) radiusRange.value = radius;
    if (radiusNumber) radiusNumber.value = radius;
  }
  showCurrentRadius();

  if (nameInput instanceof HTMLInputElement) {
    nameInput.value = displayName;
  }

  function syncLibraryTitle(name) {
    const doorTitle = document.querySelector(".door-panel h2");
    if (doorTitle) doorTitle.textContent = libraryTitle(name);
    const lib = ctx.getLibrary?.();
    if (lib && ctx.setLibrary) {
      ctx.setLibrary({ ...lib, displayName: name });
    }
    const libScreen = document.getElementById("screen-library");
    if (libScreen && !libScreen.hidden && typeof ctx.redrawLibrary === "function") {
      void ctx.redrawLibrary();
    }
  }

  async function onSubmit(ev) {
    ev.preventDefault();
    if (fieldError) {
      fieldError.textContent = "";
      fieldError.hidden = true;
    }
    const raw = nameInput instanceof HTMLInputElement ? nameInput.value : "";
    const checked = validateDisplayName(raw);
    if (!checked.ok) {
      if (fieldError && checked.error) {
        fieldError.textContent = checked.error;
        fieldError.hidden = false;
      }
      return;
    }

    if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = true;
    const previous = displayName;
    displayName = checked.value;
    syncLibraryTitle(displayName);

    try {
      await saveDisplayName(client, checked.value);
      ctx.showToast?.("השם נשמר");
    } catch (err) {
      displayName = previous;
      syncLibraryTitle(previous);
      if (nameInput instanceof HTMLInputElement) nameInput.value = previous;
      const msg = err instanceof Error ? err.message : "לא הצלחנו לשמור";
      ctx.showToast?.(msg);
    } finally {
      if (saveBtn instanceof HTMLButtonElement) saveBtn.disabled = false;
    }
  }

  async function onLogout() {
    if (logoutBtn instanceof HTMLButtonElement) logoutBtn.disabled = true;
    try {
      await client.auth.signOut();
      if (ctx.setLibrary) ctx.setLibrary(null);
      ctx.router?.go(ROUTES.LOGIN);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "לא הצלחנו להתנתק";
      ctx.showToast?.(msg);
    } finally {
      if (logoutBtn instanceof HTMLButtonElement) logoutBtn.disabled = false;
    }
  }

  function onCityFocus() {
    void loadLocalities().catch(() => {});
  }

  async function onCityInput() {
    const query = cityInput?.value ?? "";
    const version = ++searchVersion;
    const enoughLetters = normalizePlaceName(query).replace(/\s/g, "").length >= 2;
    if (!enoughLetters) closeCityList();
    try {
      const localities = await loadLocalities();
      if (version !== searchVersion || (cityInput?.value ?? "") !== query) return;
      const results = searchLocalities(query, localities, 8);
      if (!enoughLetters) closeCityList();
      else renderCityResults(results);
    } catch {
      if (version === searchVersion) closeCityList();
    }
  }

  function onCityKeydown(event) {
    if (event.key === "Escape") {
      closeCityList();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Enter") return;
    const options = cityOptions();
    if (!options.length || cityList?.hidden) return;
    if (event.key === "Enter") {
      event.preventDefault();
      pickLocality(options[activeOption < 0 ? 0 : activeOption]);
      return;
    }
    event.preventDefault();
    if (activeOption < 0) setActiveOption(event.key === "ArrowDown" ? 0 : options.length - 1);
    else setActiveOption(activeOption + (event.key === "ArrowDown" ? 1 : -1));
  }

  function onCityPointerdown(event) {
    const option = event.target?.closest?.(".settings-city-option");
    if (!option || !cityList?.contains(option)) return;
    event.preventDefault();
    pickLocality(option);
  }

  function onRadiusRangeInput() {
    if (!radiusRange) return;
    if (radiusNumber) radiusNumber.value = radiusRange.value;
    saveRadiusKm(radiusRange.value);
  }

  function validRadiusNumber() {
    const value = Number(radiusNumber?.value);
    return Number.isInteger(value) && value >= RADIUS_MIN_KM && value <= RADIUS_MAX_KM;
  }

  function onRadiusNumberInput() {
    if (!validRadiusNumber()) return;
    if (radiusRange) radiusRange.value = radiusNumber.value;
    saveRadiusKm(radiusNumber.value);
  }

  function restoreInvalidRadius() {
    if (!validRadiusNumber()) showCurrentRadius();
  }

  async function onUseLocation() {
    const geolocation = globalThis.navigator?.geolocation;
    if (useLocationBtn) useLocationBtn.disabled = true;
    if (await saveDeviceLocation(geolocation, ctx.showToast)) showCurrentLocation();
    if (useLocationBtn) useLocationBtn.disabled = false;
  }

  form?.addEventListener("submit", onSubmit);
  logoutBtn?.addEventListener("click", onLogout);
  useLocationBtn?.addEventListener("click", onUseLocation);
  cityInput?.addEventListener("focus", onCityFocus);
  cityInput?.addEventListener("input", onCityInput);
  cityInput?.addEventListener("keydown", onCityKeydown);
  cityList?.addEventListener("pointerdown", onCityPointerdown);
  radiusRange?.addEventListener("input", onRadiusRangeInput);
  radiusNumber?.addEventListener("input", onRadiusNumberInput);
  radiusNumber?.addEventListener("change", restoreInvalidRadius);
  radiusNumber?.addEventListener("blur", restoreInvalidRadius);

  return () => {
    searchVersion += 1;
    form?.removeEventListener("submit", onSubmit);
    logoutBtn?.removeEventListener("click", onLogout);
    useLocationBtn?.removeEventListener("click", onUseLocation);
    cityInput?.removeEventListener("focus", onCityFocus);
    cityInput?.removeEventListener("input", onCityInput);
    cityInput?.removeEventListener("keydown", onCityKeydown);
    cityList?.removeEventListener("pointerdown", onCityPointerdown);
    radiusRange?.removeEventListener("input", onRadiusRangeInput);
    radiusNumber?.removeEventListener("input", onRadiusNumberInput);
    radiusNumber?.removeEventListener("change", restoreInvalidRadius);
    radiusNumber?.removeEventListener("blur", restoreInvalidRadius);
  };
}
