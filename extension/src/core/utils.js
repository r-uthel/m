(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  let _lastFindAssetsTopKeys = null;

  function _pushLogEntry(level, args) {
    try {
      if (S._errorLogEntries) {
        const msg = args.map(function(a) {
          if (typeof a === "object") {
            try { return JSON.stringify(a); } catch { return String(a); }
          }
          return String(a);
        }).join(" ");
        S._errorLogEntries.push({ level: level, message: msg.substring(0, 2000), timestamp: Date.now() });
        if (S._errorLogEntries.length > 300) {
          S._errorLogEntries.splice(0, S._errorLogEntries.length - 300);
        }
      }
    } catch {}
  }

  function log(...args) {
    console.log("[malliebun's-accessories]", ...args);
    _pushLogEntry("log", args);
  }

  function warn(...args) {
    console.warn("[malliebun's-accessories]", ...args);
    _pushLogEntry("warn", args);
  }

  function clone(value) {
    try {
      return structuredClone(value);
    } catch {
      return JSON.parse(JSON.stringify(value));
    }
  }

  // WHITELIST, not a denylist.
  //
  // A PATCH mutation reply is {success, invalidAssets?, validation?} and carries
  // NO avatar model. `invalidAssets` is an array of REJECTED assets whose entries
  // carry an `id`, so the old generic scan ("any array whose items have id", plus
  // blind recursion) matched it and `confirmServerResponse` adopted the
  // REJECTION LIST as the new avatar state — collapsing the avatar, inverting
  // click direction, and spiralling on every following PATCH.
  //
  // A denylist cannot fix that: it enumerates what is known-bad and passes
  // everything else through, so the next unanticipated id-bearing array re-opens
  // the hole. These are the only shapes Roblox has been observed to return
  // (GET /v4/avatar: avatarModel.assets, per diagnostics/diagfiberoutput.txt; axios-wrapped
  // variant: data.avatarModel.assets). Anything else logs "NO assets found" and
  // falls through to the existing refreshServerState() recovery — a loud miss
  // rather than silent state corruption.
  const ASSET_PATHS = [
    ["avatarModel", "assets"],
    ["avatarDefinition", "assets"],
    ["avatarWearing", "assets"],
    ["assets"],
    ["data", "avatarModel", "assets"],
    ["data", "avatarDefinition", "assets"],
    ["data", "avatarWearing", "assets"],
    ["data", "assets"],
  ];

  // An empty array is NOT a valid avatar model: accepting it lets
  // `setServerAssets([])` wipe all state. Every real Roblox response carries at
  // least the body parts, so length 0 means we parsed the wrong thing.
  function _isValidAssetArray(arr) {
    if (!Array.isArray(arr) || arr.length === 0) return false;
    return arr.every(item =>
      item != null &&
      typeof item === "object" &&
      (item.id != null || item.assetId != null || item.AssetId != null)
    );
  }

  function findAssets(value) {
    if (!value || typeof value !== "object") return null;
    if (_lastFindAssetsTopKeys !== Object.keys(value).join(", ")) {
      _lastFindAssetsTopKeys = Object.keys(value).join(", ");
      S.log("findAssets: searching response, top keys:", _lastFindAssetsTopKeys);
    }
    for (const path of ASSET_PATHS) {
      let cur = value;
      let ok = true;
      for (const seg of path) {
        if (!cur || typeof cur !== "object" || !(seg in cur)) { ok = false; break; }
        cur = cur[seg];
      }
      if (ok && _isValidAssetArray(cur)) {
        S.log("findAssets: FOUND at " + path.join(".") + " (" + cur.length + " items)");
        return cur;
      }
    }
    S.log("findAssets: NO assets found in any known model path");
    return null;
  }

  function assetIdSignature(assets) {
    return (assets || [])
      .filter(asset => asset?.id != null)
      .map(asset => String(asset.id))
      .sort()
      .join(",");
  }

  Object.assign(S, {
    log, warn, clone, findAssets
  });
})();
