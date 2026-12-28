export const DEFAULT_LOCATION = Object.freeze({
  label: "תל אביב",
  lat: 32.0809,
  lng: 34.7806,
  kind: "default",
});

export const CITIES = Object.freeze([
  { label: "תל אביב", lat: 32.0809, lng: 34.7806 },
  { label: "ירושלים", lat: 31.7683, lng: 35.2137 },
  { label: "חיפה", lat: 32.7940, lng: 34.9896 },
  { label: "באר שבע", lat: 31.2520, lng: 34.7915 },
  { label: "רמת גן", lat: 32.0684, lng: 34.8248 },
  { label: "גבעתיים", lat: 32.0722, lng: 34.8125 },
  { label: "חולון", lat: 32.0158, lng: 34.7874 },
  { label: "בת ים", lat: 32.0171, lng: 34.7454 },
  { label: "ראשון לציון", lat: 31.9730, lng: 34.7925 },
  { label: "פתח תקווה", lat: 32.0840, lng: 34.8878 },
  { label: "הרצליה", lat: 32.1663, lng: 34.8433 },
  { label: "רעננה", lat: 32.1848, lng: 34.8713 },
  { label: "כפר סבא", lat: 32.1750, lng: 34.9069 },
  { label: "נתניה", lat: 32.3215, lng: 34.8532 },
  { label: "רחובות", lat: 31.8928, lng: 34.8113 },
  { label: "מודיעין", lat: 31.8980, lng: 35.0104 },
  { label: "אשדוד", lat: 31.8014, lng: 34.6435 },
]);

const STORAGE_KEY = "booknook.location";
const RADIUS_STORAGE_KEY = "booknook.radius";

export const RADIUS_MIN_KM = 1;
export const RADIUS_MAX_KM = 100;
export const DEFAULT_RADIUS_KM = 20;

function validStoredLocation(value) {
  return value && typeof value === "object"
    && typeof value.label === "string" && value.label.trim()
    && Number.isFinite(value.lat) && Number.isFinite(value.lng)
    && (value.kind === "city" || value.kind === "gps");
}

export function getLocation() {
  try {
    const value = JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? "null");
    if (validStoredLocation(value)) return value;
  } catch {
    // Storage is optional (private browsing and locked-down browsers can reject it).
  }
  return { ...DEFAULT_LOCATION };
}

export function saveLocation(location) {
  if (!validStoredLocation(location)) return false;
  const saved = {
    label: location.label.trim(),
    lat: Math.round(location.lat * 1000) / 1000,
    lng: Math.round(location.lng * 1000) / 1000,
    kind: location.kind,
  };
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(saved));
    return true;
  } catch {
    return false;
  }
}

export function getRadiusKm() {
  try {
    const value = Number(globalThis.localStorage?.getItem(RADIUS_STORAGE_KEY));
    if (Number.isInteger(value) && value >= RADIUS_MIN_KM && value <= RADIUS_MAX_KM) {
      return value;
    }
  } catch {
    // Storage is optional (private browsing and locked-down browsers can reject it).
  }
  return DEFAULT_RADIUS_KM;
}

export function saveRadiusKm(value) {
  const number = typeof value === "string" && value.trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(number)) return false;
  const rounded = Math.round(number);
  if (rounded < RADIUS_MIN_KM || rounded > RADIUS_MAX_KM) return false;
  try {
    globalThis.localStorage?.setItem(RADIUS_STORAGE_KEY, String(rounded));
    return true;
  } catch {
    return false;
  }
}
