(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  async function refreshBaseline() {
    const AS = S.AvatarState;
    if (AS) return AS.refresh();

    if (!S.originalFetch && typeof S.tryCaptureFetch === "function") S.tryCaptureFetch();
    if (!S.originalFetch) return null;

    const url = S.AVATAR_GET_URL || (S.AVATAR_URL + "?selectionTypes=AvatarModel");
    const response = await S.originalFetch(url, { method: "GET", credentials: "include" });
    if (!response.ok) throw new Error("GET /v4/avatar returned HTTP " + response.status);
    const json = await response.json();
    const assets = S.findAssets ? S.findAssets(json) : null;
    if (!assets || !S.setCurrentAssets?.(assets, "baseline refresh")) return null;
    return assets;
  }

  S.refreshBaseline = refreshBaseline;
})();
