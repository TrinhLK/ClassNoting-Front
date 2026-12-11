export const DEFAULT_APP_ORIGIN = "https://noting.io.vn";

export function getAllowedAppOrigin(value) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    const matches = chrome.runtime.getManifest().externally_connectable.matches;
    return matches.includes(`${url.origin}/*`) ? url.origin : null;
  } catch {
    return null;
  }
}
