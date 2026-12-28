const NIQQUD = /[\u0591-\u05BD\u05BF-\u05C7]/g;
const QUOTES = /["'`׳״’‘“”]/g;
const SEPARATORS = /[-–—־(),.]/g;
const FINAL_LETTERS = { ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" };

export function normalizePlaceName(value) {
  return String(value ?? "")
    .replace(NIQQUD, "")
    .replace(QUOTES, "")
    .replace(SEPARATORS, " ")
    .replace(/[ךםןףץ]/g, (letter) => FINAL_LETTERS[letter])
    .toLocaleLowerCase("he")
    .replace(/\s+/g, " ")
    .trim();
}

export function skeleton(value) {
  return normalizePlaceName(value)
    .replace(/[וי]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// The query starts at a word boundary and may span several words.
function startsInWord(value, query) {
  return ` ${value}`.includes(` ${query}`);
}

function matchTier(name, query, querySkeleton) {
  const basic = normalizePlaceName(name);
  if (basic === query) return 0;
  if (basic.startsWith(query)) return 1;
  if (startsInWord(basic, query)) return 2;
  if (!querySkeleton) return null;
  const nameSkeleton = skeleton(basic);
  if (nameSkeleton.startsWith(querySkeleton)) return 3;
  if (startsInWord(nameSkeleton, querySkeleton)) return 4;
  return null;
}

export function searchLocalities(query, list, limit = 8) {
  const basicQuery = normalizePlaceName(query);
  if (basicQuery.replace(/\s/g, "").length < 2) return [];
  const querySkeleton = skeleton(basicQuery);
  return list
    .map(([label, latE4, lngE4]) => ({
      label,
      lat: latE4 / 10000,
      lng: lngE4 / 10000,
      tier: matchTier(label, basicQuery, querySkeleton),
    }))
    .filter((entry) => entry.tier !== null)
    .sort((a, b) => a.tier - b.tier
      || a.label.length - b.label.length
      || a.label.localeCompare(b.label, "he"))
    .slice(0, Math.max(0, limit))
    .map(({ label, lat, lng }) => ({ label, lat, lng }));
}
