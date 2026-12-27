import { ROUTES } from "./contract.js";
import { libraryTitle, saveDisplayName } from "./data.js";
import { CITIES, getLocation, saveLocation } from "./location.js";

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
          <span>או לבחור עיר</span>
          <select class="settings-city">
            <option value="">בחירת עיר</option>
            ${CITIES.map((city, index) => `<option value="${index}">${city.label}</option>`).join("")}
          </select>
        </label>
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
  const citySelect = root.querySelector(".settings-city");

  function showCurrentLocation() {
    const currentLocation = getLocation();
    if (locationCurrent) locationCurrent.textContent = currentLocation.label;
    const cityIndex = CITIES.findIndex((city) => city.label === currentLocation.label);
    if (citySelect && cityIndex >= 0) citySelect.value = String(cityIndex);
  }
  showCurrentLocation();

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

  function onCityChange() {
    if (!saveCitySelection(citySelect?.value)) return;
    showCurrentLocation();
  }

  async function onUseLocation() {
    const geolocation = globalThis.navigator?.geolocation;
    if (useLocationBtn) useLocationBtn.disabled = true;
    if (await saveDeviceLocation(geolocation, ctx.showToast)) showCurrentLocation();
    if (useLocationBtn) useLocationBtn.disabled = false;
  }

  form?.addEventListener("submit", onSubmit);
  logoutBtn?.addEventListener("click", onLogout);
  citySelect?.addEventListener("change", onCityChange);
  useLocationBtn?.addEventListener("click", onUseLocation);

  return () => {
    form?.removeEventListener("submit", onSubmit);
    logoutBtn?.removeEventListener("click", onLogout);
    citySelect?.removeEventListener("change", onCityChange);
    useLocationBtn?.removeEventListener("click", onUseLocation);
  };
}
