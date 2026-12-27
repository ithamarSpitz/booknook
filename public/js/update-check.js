// Detects a newer deploy by comparing version.json with the version this page loaded.
export function createUpdateCheck({
  currentVersion,
  fetchVersion,
  onNewVersion,
  now = () => Date.now(),
  minIntervalMs = 60000,
}) {
  let last = -Infinity;
  let announced = false;
  return {
    async check() {
      if (!currentVersion || announced) return;
      const t = now();
      if (t - last < minIntervalMs) return;
      last = t;
      try {
        const v = await fetchVersion(t);
        if (v && v !== currentVersion && !announced) {
          announced = true;
          onNewVersion(v);
        }
      } catch {
        // Offline: try again at the next trigger.
      }
    },
  };
}

/** Real fetcher: version.json, never from any cache. */
export async function fetchVersionJson(t) {
  const res = await fetch(`version.json?t=${t}`, { cache: "no-store" });
  if (!res.ok) throw new Error("version");
  return (await res.json())?.version ?? null;
}
