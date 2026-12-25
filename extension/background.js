/* malliebun's-accessories — Roblox avatar API, presets, and diagnostics */
"use strict";

const AVATAR_URL = "https://avatar.roblox.com/v4/avatar?selectionTypes=AvatarModel";
const RULES_URL = "https://avatar.roblox.com/v1/avatar-rules";
const THUMBNAILS_URL = "https://thumbnails.roblox.com/v1/assets";
const THUMBNAIL_HOST_ORIGINS = Object.freeze([
  "https://thumbnails.roblox.com/*",
  "https://*.rbxcdn.com/*"
]);
const LOG_KEY = "malliesSlidersDiagnosticLog";
const PRESET_KEY = "malliesSlidersPresets";
const ALLOWED_TYPES = new Set([8, 42, 43, 44, 45, 46]);
const TYPE_NAMES = Object.freeze({
  8: "Hat", 42: "FaceAccessory", 43: "NeckAccessory",
  44: "ShoulderAccessory", 45: "FrontAccessory", 46: "BackAccessory"
});
const TYPE_LABELS = Object.freeze({
  8: "Hat", 42: "Face accessory", 43: "Neck accessory",
  44: "Shoulder accessory", 45: "Front accessory", 46: "Back accessory"
});
const USER_LIMITS = Object.freeze({ position: [-0.25, 0.25], rotation: [-0.30, 0.30], scale: [0.80, 1.20] });
let rulesFailureReported = false, lastSkippedRulesSignature = "", lastThumbnailPermissionLog = "";

function safeJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { return { raw: text.slice(0, 2500) }; }
}
function cloneJson(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }
function finiteNumber(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (value && typeof value === "object") {
    for (const key of ["value", "Value", "amount", "Amount"]) {
      if (key in value && Number.isFinite(Number(value[key]))) return Number(value[key]);
    }
  }
  return fallback;
}
function ruleNumber(object, names, fallback) {
  for (const name of names) {
    if (object && Object.prototype.hasOwnProperty.call(object, name)) return finiteNumber(object[name], fallback);
  }
  return fallback;
}
function firstObject(value, keys) {
  for (const key of keys) if (value?.[key] && typeof value[key] === "object") return value[key];
  return {};
}

async function addLog(level, message, detail = null, source = "extension") {
  const entry = { time: new Date().toISOString(), level, source, message: String(message).slice(0, 1000), detail: detail == null ? null : detail };
  try {
    const stored = await browser.storage.local.get(LOG_KEY);
    const logs = Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [];
    logs.push(entry);
    await browser.storage.local.set({ [LOG_KEY]: logs.slice(-500) });
  } catch { /* Diagnostic storage must never block avatar operations. */ }
  return entry;
}

async function openReportTab(forceNew = false) {
  const reportUrl = browser.runtime.getURL("report.html");
  if (!forceNew) {
    const matches = await browser.tabs.query({ url: reportUrl });
    if (matches.length) { await browser.tabs.update(matches[0].id, { active: true }); return matches[0]; }
  }
  return browser.tabs.create({ url: reportUrl, active: true });
}
async function failWithReport(message, detail, source = "avatar-api") {
  await addLog("error", message, detail, source);
  try { await openReportTab(false); }
  catch (error) { await addLog("error", "Could not open the diagnostic report tab.", String(error), "background"); }
  return { ok: false, error: message, detail };
}
async function fetchText(url, options = {}) {
  const response = await fetch(url, { credentials: "include", cache: "no-store", ...options });
  const text = await response.text();
  return { response, text, data: safeJson(text) };
}

async function getThumbnailPermissionStatus() {
  const permissionsApiAvailable = Boolean(browser.permissions?.contains);
  if (!permissionsApiAvailable) {
    return {
      supported: false,
      granted: false,
      origins: THUMBNAIL_HOST_ORIGINS.map(origin => ({ origin, granted: false })),
      error: "Firefox permissions API is unavailable in this extension context."
    };
  }
  const origins = await Promise.all(THUMBNAIL_HOST_ORIGINS.map(async origin => {
    try {
      const granted = await browser.permissions.contains({ origins: [origin] });
      return { origin, granted: Boolean(granted) };
    } catch (error) {
      return { origin, granted: false, error: String(error) };
    }
  }));
  return { supported: true, model: "optional_host_permissions", granted: origins.every(item => item.granted), origins };
}

function xhrGetJson(url) {
  return new Promise((resolve, reject) => {
    if (typeof XMLHttpRequest !== "function") {
      reject(new Error("XMLHttpRequest is unavailable in the extension background context."));
      return;
    }
    let xhr;
    try {
      xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.timeout = 15000;
      xhr.setRequestHeader("Accept", "application/json");
      xhr.onload = () => {
        const text = String(xhr.responseText || "");
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(`XHR HTTP ${xhr.status}: ${text.slice(0, 800)}`));
          return;
        }
        const data = safeJson(text);
        if (!Array.isArray(data?.data)) {
          reject(new Error("XHR returned an unexpected asset-thumbnail response."));
          return;
        }
        resolve(data.data);
      };
      xhr.onerror = () => reject(new Error(`XHR network error (readyState ${xhr.readyState}, status ${xhr.status}).`));
      xhr.ontimeout = () => reject(new Error("XHR thumbnail request timed out after 15000ms."));
      xhr.onabort = () => reject(new Error("XHR thumbnail request was aborted."));
      xhr.send();
    } catch (error) {
      reject(error);
    }
  });
}

async function fetchThumbnailBatch(ids) {
  const query = new URLSearchParams({
    assetIds: ids.join(","),
    returnPolicy: "PlaceHolder",
    size: "150x150",
    format: "Png",
    isCircular: "false"
  });
  const url = `${THUMBNAILS_URL}?${query}`;
  const permissionStatus = await getThumbnailPermissionStatus();
  const apiPermission = permissionStatus.origins.find(item => item.origin === "https://thumbnails.roblox.com/*");
  if (!apiPermission?.granted) {
    return {
      ok: false,
      stage: "permission",
      error: "Firefox has not granted optional thumbnail API access. Open the malliebun's-accessories toolbar popup and click “Grant thumbnail access”; this invokes Firefox's permission prompt.",
      permissionStatus
    };
  }

  let lastFailure = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(url, {
        method: "GET",
        credentials: "omit",
        cache: "no-store",
        headers: { Accept: "application/json" }
      });
      const text = await response.text();
      if (!response.ok) {
        return {
          ok: false, stage: "thumbnail-api-http", status: response.status,
          error: `Roblox asset thumbnail request failed with HTTP ${response.status}: ${text.slice(0, 800)}`,
          endpoint: THUMBNAILS_URL, attempt: attempt + 1, permissionStatus
        };
      }
      const data = safeJson(text);
      if (!Array.isArray(data?.data)) {
        return { ok: false, stage: "thumbnail-api-response", error: "Roblox returned an unexpected asset-thumbnail response.", endpoint: THUMBNAILS_URL, status: response.status, permissionStatus };
      }
      return { ok: true, items: data.data, transport: "fetch", status: response.status, attempt: attempt + 1 };
    } catch (fetchError) {
      let xhrError = null;
      try {
        const items = await xhrGetJson(url);
        return { ok: true, items, transport: "xhr-fallback", status: 200, attempt: attempt + 1, fetchError: { name: fetchError?.name || "Error", message: String(fetchError?.message || fetchError) } };
      } catch (error) {
        xhrError = error;
      }
      lastFailure = {
        stage: "thumbnail-api-network",
        name: fetchError?.name || "Error",
        message: String(fetchError?.message || fetchError),
        xhrFallback: String(xhrError),
        endpoint: THUMBNAILS_URL,
        attempt: attempt + 1,
        permissionStatus
      };
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 300 * (attempt + 1)));
    }
  }
  return { ok: false, stage: "thumbnail-api-network", error: lastFailure?.message || "Thumbnail API network failure.", detail: lastFailure, permissionStatus };
}

function imageBytesToDataUrl(rawBytes, contentType) {
  const bytes = rawBytes instanceof Uint8Array ? rawBytes : new Uint8Array(rawBytes || []);
  const normalizedType = String(contentType || "image/png").split(";")[0].trim().toLowerCase();
  if (!normalizedType.startsWith("image/")) throw new Error(`Unexpected image content-type: ${normalizedType || "missing"}`);
  if (!bytes.length || bytes.length > 5 * 1024 * 1024) throw new Error(`Unexpected thumbnail payload size: ${bytes.length} bytes.`);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return `data:${normalizedType};base64,${btoa(binary)}`;
}

function xhrGetImageDataUrl(url, stage = "image-xhr") {
  return new Promise((resolve, reject) => {
    if (typeof XMLHttpRequest !== "function") {
      reject(new Error("XMLHttpRequest is unavailable in the extension background context."));
      return;
    }
    let xhr;
    try {
      xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.responseType = "arraybuffer";
      xhr.timeout = 20000;
      xhr.onload = () => {
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new Error(`XHR HTTP ${xhr.status} while loading thumbnail (${stage}).`));
          return;
        }
        try {
          const contentType = xhr.getResponseHeader("content-type") || "image/png";
          resolve({
            ok: true,
            dataUrl: imageBytesToDataUrl(xhr.response, contentType),
            stage,
            transport: "xhr",
            status: xhr.status,
            contentType,
            bytes: xhr.response?.byteLength || 0,
            finalUrl: xhr.responseURL || url
          });
        } catch (error) { reject(error); }
      };
      xhr.onerror = () => reject(new Error(`XHR network error while loading thumbnail (${stage}); readyState=${xhr.readyState}, status=${xhr.status}.`));
      xhr.ontimeout = () => reject(new Error(`XHR thumbnail request timed out after 20000ms (${stage}).`));
      xhr.onabort = () => reject(new Error(`XHR thumbnail request was aborted (${stage}).`));
      xhr.send();
    } catch (error) { reject(error); }
  });
}

async function fetchImageDataUrl(url, stage, allowedHosts) {
  let parsed;
  try { parsed = new URL(String(url || "")); }
  catch { return { ok: false, stage: `${stage}-url`, error: "Roblox returned an invalid thumbnail URL." }; }
  const hostAllowed = hostname => allowedHosts.some(host => hostname === host || hostname.endsWith(`.${host}`));
  if (parsed.protocol !== "https:" || !hostAllowed(parsed.hostname)) {
    return { ok: false, stage: `${stage}-host-validation`, host: parsed.hostname, error: `Thumbnail URL host is not allowed: ${parsed.hostname}` };
  }
  try {
    const response = await fetch(parsed.href, { method: "GET", credentials: "omit", cache: "no-store", redirect: "follow" });
    if (!response.ok) return { ok: false, stage: `${stage}-http`, status: response.status, host: new URL(response.url || parsed.href).hostname, error: `HTTP ${response.status} while loading thumbnail.` };
    const finalUrl = response.url || parsed.href;
    const finalHost = new URL(finalUrl).hostname;
    if (!hostAllowed(finalHost)) return { ok: false, stage: `${stage}-redirect-host`, host: finalHost, error: `Thumbnail redirected to an unapproved host: ${finalHost}` };
    const contentType = String(response.headers.get("content-type") || "image/png").split(";")[0].trim().toLowerCase();
    if (!contentType.startsWith("image/")) return { ok: false, stage: `${stage}-content-type`, status: response.status, host: finalHost, error: `Unexpected content-type: ${contentType}` };
    const bytes = new Uint8Array(await response.arrayBuffer());
    return { ok: true, dataUrl: imageBytesToDataUrl(bytes, contentType), stage, transport: "fetch", status: response.status, host: finalHost, contentType, bytes: bytes.length, finalUrl };
  } catch (fetchError) {
    try {
      const xhrResult = await xhrGetImageDataUrl(parsed.href, `${stage}-xhr`);
      const xhrFinalHost = new URL(xhrResult.finalUrl || parsed.href).hostname;
      if (!hostAllowed(xhrFinalHost)) return { ok: false, stage: `${stage}-xhr-redirect-host`, host: xhrFinalHost, error: `XHR thumbnail redirected to an unapproved host: ${xhrFinalHost}`, fetchError: String(fetchError) };
      return { ...xhrResult, fetchError: String(fetchError), host: xhrFinalHost };
    } catch (xhrError) {
      return {
        ok: false, stage: `${stage}-network`, name: fetchError?.name || "Error",
        host: parsed.hostname, error: String(fetchError), xhrFallback: String(xhrError), url: parsed.href
      };
    }
  }
}

async function fetchThumbnailDataUrl(rawUrl) {
  const permissionStatus = await getThumbnailPermissionStatus();
  const cdnPermission = permissionStatus.origins.find(item => item.origin === "https://*.rbxcdn.com/*");
  if (!cdnPermission?.granted) {
    return { ok: false, stage: "cdn-permission", error: "Firefox has not granted access to the Roblox thumbnail CDN.", permissionStatus };
  }
  const result = await fetchImageDataUrl(rawUrl, "cdn-download", ["rbxcdn.com"]);
  return { ...result, permissionStatus };
}

async function getAssetThumbnails(ids) {
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))].slice(0, 30);
  const thumbnails = {}, errors = [], imageErrors = [], states = {}, transports = [], pendingIds = [], warnings = [];
  const permissionStatus = await getThumbnailPermissionStatus();
  const apiPermission = permissionStatus.origins.find(item => item.origin === "https://thumbnails.roblox.com/*");
  const cdnPermission = permissionStatus.origins.find(item => item.origin === "https://*.rbxcdn.com/*");

  if (!cdnPermission?.granted) {
    const missingOrigins = permissionStatus.origins.filter(item => !item.granted).map(item => item.origin);
    const detail = { stage: "optional-host-permission", permissionModel: "optional_host_permissions", missingOrigins, permissionStatus, requested: cleanIds.length, action: "Click the malliebun's-accessories toolbar icon, then click Grant thumbnail access. Firefox requires this permission request to come directly from a user action." };
    await addLog("error", "Firefox has not granted the optional Roblox thumbnail host permissions; background thumbnail downloads cannot start until the user approves them.", detail, "thumbnail-permissions");
    return { ok: false, stage: "optional-host-permission", error: `Firefox has not granted optional thumbnail host access: ${missingOrigins.join(", ") || "unknown host"}. Click Grant thumbnail access in the extension popup.`, permissionStatus, requested: cleanIds.length, missingOrigins };
  }
  const permissionSignature = JSON.stringify(permissionStatus.origins);
  if (permissionSignature !== lastThumbnailPermissionLog) {
    lastThumbnailPermissionLog = permissionSignature;
    await addLog(permissionStatus.granted ? "success" : "warning",
      permissionStatus.granted ? "Firefox granted all optional thumbnail host permissions." : "One or more optional thumbnail host permissions are missing; existing Roblox catalog images are reused before any API fallback is attempted.",
      permissionStatus, "thumbnail-permissions");
  }

  const lookupFailures = [];
  const thumbnailUrls = {};
  const itemLookupIssues = new Map();
  if (!apiPermission?.granted) {
    lookupFailures.push({ ids: cleanIds.slice(), stage: "permission", error: "Firefox has not granted thumbnails.roblox.com access; no remote thumbnail lookup can be performed for these unmatched accessory IDs.", permissionStatus });
  } else {
    function collectBatch(batch, chunk) {
      if (!batch.ok) {
        lookupFailures.push({ ids: chunk, stage: batch.stage || "thumbnail-api", error: batch.error, detail: batch.detail || null, permissionStatus: batch.permissionStatus || permissionStatus, status: batch.status || null });
        for (const id of chunk) itemLookupIssues.set(id, { stage: batch.stage || "thumbnail-api", error: batch.error || "Thumbnail lookup failed." });
        return;
      }
      transports.push({ ids: chunk, transport: batch.transport || "fetch", attempt: batch.attempt || 1, status: batch.status || 200 });
      const seen = new Set();
      for (const item of batch.items) {
        const id = Number(item.targetId);
        if (!Number.isSafeInteger(id) || !chunk.includes(id)) continue;
        seen.add(id);
        states[id] = String(item.state || "Unknown");
        if (item.imageUrl && (item.state === "Completed" || item.state === "Blocked")) {
          thumbnailUrls[id] = String(item.imageUrl);
          itemLookupIssues.delete(id);
        } else if (item.state === "Pending") {
          pendingIds.push(id);
          itemLookupIssues.set(id, { stage: "thumbnail-pending", state: item.state, error: "Roblox is still generating this asset thumbnail." });
        } else {
          itemLookupIssues.set(id, { stage: "thumbnail-state", state: states[id], error: item.errorMessage || "Roblox did not provide an image URL." });
        }
      }
      for (const id of chunk) {
        if (!seen.has(id)) itemLookupIssues.set(id, { stage: "thumbnail-response-missing", state: "Missing", error: "Roblox omitted this asset from the thumbnail response." });
      }
    }

    for (let offset = 0; offset < cleanIds.length; offset += 10) {
      const chunk = cleanIds.slice(offset, offset + 10);
      collectBatch(await fetchThumbnailBatch(chunk), chunk);
    }
    for (let retry = 0; retry < 2 && pendingIds.length; retry++) {
      await new Promise(resolve => setTimeout(resolve, 450 * (retry + 1)));
      const retryIds = [...new Set(pendingIds)];
      pendingIds.length = 0;
      for (let offset = 0; offset < retryIds.length; offset += 10) {
        const chunk = retryIds.slice(offset, offset + 10);
        collectBatch(await fetchThumbnailBatch(chunk), chunk);
      }
    }

    const entries = Object.entries(thumbnailUrls);
    let cursor = 0;
    async function imageWorker() {
      while (cursor < entries.length) {
        const index = cursor++;
        const [rawId, imageUrl] = entries[index];
        const id = Number(rawId);
        const result = await fetchThumbnailDataUrl(imageUrl);
        if (result.ok && result.dataUrl) {
          thumbnails[id] = result.dataUrl;
          itemLookupIssues.delete(id);
        } else {
          itemLookupIssues.set(id, { stage: result.stage || "cdn-download", error: result.error || "Image download failed.", detail: result });
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, entries.length) }, () => imageWorker()));
  }

  const unresolved = cleanIds.filter(id => !thumbnails[id]);
  for (const id of unresolved) {
    imageErrors.push({ id, state: states[id] || "Unknown", stage: itemLookupIssues.get(id)?.stage || "thumbnail-unresolved", error: itemLookupIssues.get(id)?.error || "No thumbnail image bytes were returned by Roblox.", primaryFailure: itemLookupIssues.get(id) || lookupFailures.find(item => item.ids?.includes(id)) || null });
  }

  for (const failure of lookupFailures) {
    const unresolvedIds = failure.ids.filter(id => !thumbnails[id]);
    if (unresolvedIds.length) errors.push({ ...failure, ids: unresolvedIds });
  }

  const result = {
    ok: true, thumbnails, imageUrls: thumbnailUrls, pendingIds: pendingIds.filter(id => !thumbnails[id]),
    errors, imageErrors, states, transports,
    requested: cleanIds.length, returned: Object.keys(thumbnails).length,
    urlsReturned: Object.keys(thumbnailUrls).length,
    fallbackUsed: [], warnings, permissionStatus
  };
  await addLog(imageErrors.length ? "warning" : (warnings.length ? "warning" : "success"),
    imageErrors.length ? "Some equipped accessory thumbnails remain unavailable after the official Roblox thumbnail API and CDN download were attempted."
      : warnings.length ? "Accessory thumbnails loaded with the official Roblox thumbnail API, with some lookup warnings."
      : "Accessory thumbnails loaded successfully from Roblox's official thumbnail API.",
    { requested: cleanIds.length, returned: Object.keys(thumbnails).length, pendingIds: result.pendingIds, errors, imageErrors, transports, permissionStatus },
    "thumbnail-pipeline");
  return result;
}

async function fetchAvatarModel() {
  const { response, data, text } = await fetchText(AVATAR_URL, { method: "GET", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Roblox avatar read failed with HTTP ${response.status}: ${(text.slice(0, 1200) || response.statusText)}`);
  const model = data?.avatarModel;
  if (!model || !Array.isArray(model.assets)) throw new Error("Roblox returned an unexpected avatar response; avatarModel.assets was missing.");
  return model;
}
async function fetchAvatarRules() {
  const { response, data, text } = await fetchText(RULES_URL, { method: "GET", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`Roblox avatar-rules read failed with HTTP ${response.status}: ${(text.slice(0, 1000) || response.statusText)}`);
  if (!data || typeof data !== "object") throw new Error("Roblox returned malformed avatar rules.");
  return data;
}

function intersectBounds(userMin, userMax, officialMin, officialMax) {
  if (!Number.isFinite(officialMin) || !Number.isFinite(officialMax)) {
    throw new Error("Roblox's avatar rules are missing a required lower or upper bound.");
  }
  const min = Math.max(userMin, officialMin);
  const max = Math.min(userMax, officialMax);
  if (min > max) throw new Error(`Roblox's official bounds (${officialMin}…${officialMax}) do not intersect the extension's requested range.`);
  return { min, max };
}
function getOfficialRefinementTypes(rules) {
  const list = rules?.accessoryRefinementTypes ?? rules?.AccessoryRefinementTypes;
  if (!Array.isArray(list)) return null;
  const ids = new Set(list.map(item => Number(item && typeof item === "object" ? (item.id ?? item.Id ?? item.value ?? item.Value) : item)).filter(Number.isSafeInteger));
  return ids;
}
function isOfficiallyRefinable(typeId, rules) {
  const types = getOfficialRefinementTypes(rules);
  return types === null ? true : types.has(Number(typeId));
}
function getFallbackBounds() {
  const range = (min, max) => ({ min, max });
  const axis = (kind) => Object.fromEntries(["x", "y", "z"].map(name => [name, range(...USER_LIMITS[kind])]));
  return { position: axis("position"), rotation: axis("rotation"), scale: range(...USER_LIMITS.scale), source: "Roblox rules unavailable · requested limits only · saving disabled" };
}
function getAccessoryBounds(typeId, rules) {
  const typeName = TYPE_NAMES[typeId];
  if (!typeName) throw new Error(`Unsupported accessory type ${typeId}.`);
  if (!isOfficiallyRefinable(typeId, rules)) throw new Error(`Roblox does not currently list ${typeName} as an adjustable accessory type.`);
  const lowerRoot = firstObject(rules, ["accessoryRefinementLowerBounds", "AccessoryRefinementLowerBounds"]);
  const upperRoot = firstObject(rules, ["accessoryRefinementUpperBounds", "AccessoryRefinementUpperBounds"]);
  const typeKey = `${typeName[0].toLowerCase()}${typeName.slice(1)}`;
  const lowerEntry = lowerRoot[typeName] || lowerRoot[typeKey];
  const upperEntry = upperRoot[typeName] || upperRoot[typeKey];
  if (!lowerEntry || !upperEntry) throw new Error(`Roblox did not publish complete refinement bounds for ${typeName}.`);
  const loPos = firstObject(lowerEntry, ["position", "Position"]), hiPos = firstObject(upperEntry, ["position", "Position"]);
  const loRot = firstObject(lowerEntry, ["rotation", "Rotation"]), hiRot = firstObject(upperEntry, ["rotation", "Rotation"]);
  const loScale = firstObject(lowerEntry, ["scale", "Scale"]), hiScale = firstObject(upperEntry, ["scale", "Scale"]);
  const axisBounds = (lo, hi, suffix, user) => {
    const key = axis => `${axis}${suffix}`;
    return Object.fromEntries(["x", "y", "z"].map(axis => {
      const low = ruleNumber(lo, [key(axis), key(axis).toUpperCase()], NaN);
      const high = ruleNumber(hi, [key(axis), key(axis).toUpperCase()], NaN);
      return [axis, intersectBounds(USER_LIMITS[user][0], USER_LIMITS[user][1], low, high)];
    }));
  };
  const scaleLower = ["x", "y", "z"].map(axis => ruleNumber(loScale, [`${axis}Scale`, `${axis.toUpperCase()}Scale`], NaN));
  const scaleUpper = ["x", "y", "z"].map(axis => ruleNumber(hiScale, [`${axis}Scale`, `${axis.toUpperCase()}Scale`], NaN));
  if (scaleLower.some(value => !Number.isFinite(value)) || scaleUpper.some(value => !Number.isFinite(value))) {
    throw new Error(`Roblox did not publish complete XYZ scale bounds for ${typeName}.`);
  }
  return {
    position: axisBounds(loPos, hiPos, "Position", "position"),
    rotation: axisBounds(loRot, hiRot, "Rotation", "rotation"),
    scale: intersectBounds(USER_LIMITS.scale[0], USER_LIMITS.scale[1], Math.max(...scaleLower), Math.min(...scaleUpper)),
    source: "Roblox avatar rules ∩ extension limits"
  };
}
function readVector(meta, key, fallback) {
  const vector = meta?.[key] && typeof meta[key] === "object" ? meta[key] : {};
  return {
    X: finiteNumber(vector.X ?? vector.x, fallback),
    Y: finiteNumber(vector.Y ?? vector.y, fallback),
    Z: finiteNumber(vector.Z ?? vector.z, fallback)
  };
}
function normalizeAsset(asset, rules, { fallbackBounds = false } = {}) {
  const typeId = Number(asset?.assetType?.id), meta = asset?.meta || {};
  const position = readVector(meta, "position", 0), rotation = readVector(meta, "rotation", 0), scale = readVector(meta, "scale", 1);
  const scaleVector = { x: scale.X, y: scale.Y, z: scale.Z };
  return {
    id: Number(asset.id), name: String(asset.name || `Asset ${asset.id}`), typeId,
    typeName: TYPE_LABELS[typeId] || String(asset?.assetType?.name || "Accessory"),
    ruleKey: TYPE_NAMES[typeId],
    position: { x: position.X, y: position.Y, z: position.Z },
    rotation: { x: rotation.X, y: rotation.Y, z: rotation.Z },
    scale: (scale.X + scale.Y + scale.Z) / 3,
    uniformScale: Math.abs(scale.X - scale.Y) < 0.0001 && Math.abs(scale.Y - scale.Z) < 0.0001,
    scaleVector,
    bounds: fallbackBounds ? getFallbackBounds() : getAccessoryBounds(typeId, rules)
  };
}
function avatarFingerprint(assets) {
  return JSON.stringify(assets.map(asset => ({ id: Number(asset.id), type: Number(asset.assetType?.id), meta: asset.meta || {} })).sort((a, b) => a.id - b.id));
}

async function loadAvatar() {
  try {
    const [model, rulesResult] = await Promise.allSettled([fetchAvatarModel(), fetchAvatarRules()]);
    if (model.status === "rejected") throw model.reason;
    let rules, rulesWarning = null;
    const rulesAvailable = rulesResult.status === "fulfilled";
    if (rulesAvailable) {
      rules = rulesResult.value;
      rulesFailureReported = false;
    } else {
      rules = {};
      rulesWarning = String(rulesResult.reason);
    }
    const supported = [], skipped = [];
    for (const asset of model.value.assets) {
      const typeId = Number(asset?.assetType?.id);
      if (!ALLOWED_TYPES.has(typeId) || !Number.isSafeInteger(Number(asset?.id)) || Number(asset.id) <= 0) continue;
      try {
        const normalized = normalizeAsset(asset, rules, { fallbackBounds: !rulesAvailable });
        supported.push(normalized);
      } catch (error) {
        skipped.push({ assetId: Number(asset.id), typeId, error: String(error) });
      }
    }
    const fingerprint = avatarFingerprint(model.value.assets);
    if (rulesWarning) {
      await addLog("error", "Roblox's official accessory bounds could not be read. Displaying requested ranges for reference, but saving is disabled until rules are available.", rulesWarning, "avatar-rules");
      if (!rulesFailureReported) { rulesFailureReported = true; try { await openReportTab(false); } catch { /* diagnostics must not block UI */ } }
    }
    const skippedSignature = JSON.stringify(skipped.map(item => ({ assetId: item.assetId, typeId: item.typeId, error: item.error })).sort((a, b) => a.assetId - b.assetId));
    if (skipped.length && skippedSignature !== lastSkippedRulesSignature) {
      lastSkippedRulesSignature = skippedSignature;
      await addLog("warning", "Some otherwise supported accessory types were omitted because Roblox did not publish complete matching refinement rules.", skipped, "avatar-rules");
    } else if (!skipped.length) lastSkippedRulesSignature = "";
    return { ok: true, assets: supported, fingerprint, rulesWarning, skipped };
  } catch (error) {
    return failWithReport("Could not load the current Roblox avatar.", String(error));
  }
}

function validateChangedFields(input, dirtyFields, bounds) {
  const changes = {};
  const check = (value, label, limit) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error(`${label} must be a finite number.`);
    if (parsed < limit.min - 1e-9 || parsed > limit.max + 1e-9) throw new Error(`${label} must be between ${limit.min} and ${limit.max}.`);
    return parsed;
  };
  for (const group of ["position", "rotation"]) {
    const groupChanges = {};
    for (const axis of ["x", "y", "z"]) {
      if (dirtyFields.includes(`${group}.${axis}`)) groupChanges[axis] = check(input?.[group]?.[axis], `${group} ${axis.toUpperCase()}`, bounds[group][axis]);
    }
    if (Object.keys(groupChanges).length) changes[group] = groupChanges;
  }
  if (dirtyFields.includes("scale")) changes.scale = check(input?.scale, "Uniform scale", bounds.scale);
  if (!dirtyFields.length) throw new Error("There are no modified fields to save.");
  return changes;
}
async function patchWithCsrf(body) {
  const url = "https://avatar.roblox.com/v4/avatar";
  const headers = { Accept: "application/json", "Content-Type": "application/json" };
  const request = { method: "PATCH", headers, body: JSON.stringify(body) };
  let result = await fetchText(url, request);
  if (result.response.status === 403) {
    const token = result.response.headers.get("x-csrf-token");
    if (!token) throw new Error("Roblox returned HTTP 403 but did not expose an X-CSRF-Token for the retry.");
    result = await fetchText(url, { ...request, headers: { ...headers, "x-csrf-token": token } });
  }
  if (!result.response.ok) throw new Error(`Roblox rejected the accessory update with HTTP ${result.response.status}: ${(result.text.slice(0, 1500) || result.response.statusText)}`);
  if (result.data?.success === false) throw new Error(`Roblox reported that the avatar update did not succeed: ${JSON.stringify(result.data).slice(0, 1500)}`);
  const invalid = result.data?.invalidAssets || result.data?.validation?.invalidAssets || [];
  if (Array.isArray(invalid) && invalid.length) throw new Error(`Roblox reported invalid assets while saving: ${JSON.stringify(invalid).slice(0, 1500)}`);
  return result.data;
}
function nearlyEqual(a, b, tolerance = 0.001) { return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= tolerance; }

async function applyAdjustment(message) {
  const assetId = Number(message?.assetId);
  try {
    if (!Number.isSafeInteger(assetId) || assetId <= 0) throw new Error("The selected accessory ID is invalid.");
    const dirtyFields = Array.isArray(message.dirtyFields) ? [...new Set(message.dirtyFields)] : [];
    const [model, rules] = await Promise.all([fetchAvatarModel(), fetchAvatarRules()]);
    const target = model.assets.find(asset => Number(asset.id) === assetId);
    if (!target) throw new Error(`Accessory ${assetId} is no longer worn. Reload the accessory list and try again.`);
    const typeId = Number(target.assetType?.id);
    if (!ALLOWED_TYPES.has(typeId)) throw new Error("This item is not a supported rigid accessory. Hair, Waist, layered clothing, and other categories are excluded.");
    if (!isOfficiallyRefinable(typeId, rules)) throw new Error("Roblox's current rules do not list this accessory type as adjustable.");
    const limits = getAccessoryBounds(typeId, rules);
    const changes = validateChangedFields(message.adjustment, dirtyFields, limits);
    const sourceMeta = cloneJson(target.meta || {});
    const nextMeta = { ...sourceMeta };
    const writeVector = (key, groupChanges, existingFallback) => {
      const old = readVector(sourceMeta, key, existingFallback);
      return {
        X: groupChanges.x ?? old.X,
        Y: groupChanges.y ?? old.Y,
        Z: groupChanges.z ?? old.Z
      };
    };
    if (changes.position) nextMeta.position = writeVector("position", changes.position, 0);
    if (changes.rotation) nextMeta.rotation = writeVector("rotation", changes.rotation, 0);
    if (Object.hasOwn(changes, "scale")) nextMeta.scale = { X: changes.scale, Y: changes.scale, Z: changes.scale };

    const requestAssets = model.assets.map(asset => {
      const item = { id: Number(asset.id) };
      if (asset.meta && typeof asset.meta === "object") item.meta = cloneJson(asset.meta);
      if (Number(asset.id) === assetId) item.meta = nextMeta;
      return item;
    });
    const requestBody = { updateTypes: ["UpdateAssets"], avatarDefinition: { updateAvatarModel: { assets: requestAssets } } };
    await addLog("info", "Saving changed fields while preserving every untouched metadata field and worn asset.", {
      assetId, type: TYPE_LABELS[typeId], dirtyFields, changes, untouchedFieldsPreserved: true,
      nonUniformScaleWillNormalize: Object.hasOwn(changes, "scale"), preservedWornAssetCount: requestAssets.length
    }, "avatar-api");
    const patchResponse = await patchWithCsrf(requestBody);
    await addLog("success", "Roblox accepted the avatar update request.", { assetId, response: patchResponse }, "avatar-api");

    const verifiedModel = await fetchAvatarModel();
    const savedAsset = verifiedModel.assets.find(asset => Number(asset.id) === assetId);
    if (!savedAsset) throw new Error("Roblox accepted the update, but the accessory was missing from the verification read-back.");
    const savedMeta = savedAsset.meta || {};
    const saved = normalizeAsset(savedAsset, rules);
    const mismatches = [];
    for (const field of dirtyFields) {
      if (field === "scale") {
        const sv = saved.scaleVector;
        if (![sv.x, sv.y, sv.z].every(value => nearlyEqual(value, changes.scale, 0.002))) mismatches.push({ field, expected: changes.scale, actual: sv });
      } else {
        const [group, axis] = field.split(".");
        const expected = changes[group]?.[axis];
        if (expected !== undefined && !nearlyEqual(saved[group][axis], expected)) mismatches.push({ field, expected, actual: saved[group][axis] });
      }
    }
    if (mismatches.length) {
      const detail = { assetId, dirtyFields, mismatches, readBack: { position: saved.position, rotation: saved.rotation, scaleVector: saved.scaleVector } };
      await addLog("error", "Roblox accepted the request but changed one or more edited values.", detail, "verification");
      await openReportTab(true);
      return { ok: false, error: "Roblox changed or clamped one or more requested values. Untouched fields were preserved.", detail, saved };
    }
    await addLog("success", "Verified every edited field against a fresh Roblox avatar read-back.", { assetId, dirtyFields, saved: { position: saved.position, rotation: saved.rotation, scaleVector: saved.scaleVector } }, "verification");
    return { ok: true, saved, savedMeta: cloneJson(savedMeta), dirtyFields };
  } catch (error) {
    return failWithReport("Accessory adjustment failed.", { assetId: Number.isFinite(assetId) ? assetId : null, error: String(error) });
  }
}

async function getPresets() {
  const stored = await browser.storage.local.get(PRESET_KEY);
  return Array.isArray(stored[PRESET_KEY]) ? stored[PRESET_KEY] : [];
}
async function savePreset(message) {
  const name = String(message.name || "").trim().slice(0, 60);
  if (!name) return { ok: false, error: "Enter a name for this preset." };
  const preset = { id: crypto.randomUUID(), name, createdAt: new Date().toISOString(), adjustment: cloneJson(message.adjustment) };
  const presets = await getPresets();
  const existing = presets.findIndex(item => item.name.toLocaleLowerCase() === name.toLocaleLowerCase());
  if (existing >= 0) presets[existing] = { ...preset, id: presets[existing].id };
  else presets.push(preset);
  await browser.storage.local.set({ [PRESET_KEY]: presets.slice(-100) });
  await addLog("success", "Saved a named adjustment preset locally.", { name }, "presets");
  return { ok: true, presets: await getPresets() };
}
async function deletePreset(id) {
  const presets = (await getPresets()).filter(item => item.id !== id);
  await browser.storage.local.set({ [PRESET_KEY]: presets });
  return { ok: true, presets };
}

async function notifyThumbnailPermissionChange() {
  const status = await getThumbnailPermissionStatus();
  await addLog(status.granted ? "success" : "warning", status.granted ? "Thumbnail host permissions are now available." : "Thumbnail host permissions are still incomplete.", status, "thumbnail-permissions");
  if (!status.granted) return { ok: false, permissionStatus: status };
  let notified = 0;
  try {
    const tabs = await browser.tabs.query({ url: "https://www.roblox.com/my/avatar*" });
    for (const tab of tabs) {
      try {
        await browser.tabs.sendMessage(tab.id, { type: "RETRY_ASSET_THUMBNAILS" });
        notified++;
      } catch { /* The matching tab may not have the content script loaded yet. */ }
    }
  } catch (error) {
    await addLog("warning", "Could not notify the open Roblox tab to retry accessory thumbnails.", String(error), "thumbnail-permissions");
  }
  return { ok: true, permissionStatus: status, notifiedTabs: notified };
}

browser.runtime.onMessage.addListener(async message => {
  if (!message || typeof message !== "object") return undefined;
  switch (message.type) {
    case "LOAD_AVATAR": return loadAvatar();
    case "GET_THUMBNAIL_PERMISSION_STATUS": return { ok: true, permissionStatus: await getThumbnailPermissionStatus() };
    case "THUMBNAIL_PERMISSIONS_UPDATED": return notifyThumbnailPermissionChange();
    case "GET_ASSET_THUMBNAILS": return getAssetThumbnails(message.ids);
    case "FETCH_THUMBNAIL_DATA_URL": return fetchThumbnailDataUrl(message.url);
    case "APPLY_ADJUSTMENT": return applyAdjustment(message);
    case "GET_PRESETS": return { ok: true, presets: await getPresets() };
    case "SAVE_PRESET": return savePreset(message);
    case "DELETE_PRESET": return deletePreset(message.id);
    case "CONTENT_LOG":
      await addLog(message.level || "info", String(message.message || "Avatar page event"), message.detail ?? null, "avatar-page");
      return { ok: true };
    case "OPEN_REPORT": await openReportTab(Boolean(message.forceNew)); return { ok: true };
    case "GET_REPORT": {
      const stored = await browser.storage.local.get(LOG_KEY);
      return {
        ok: true,
        logs: Array.isArray(stored[LOG_KEY]) ? stored[LOG_KEY] : [],
        thumbnailPermissionStatus: await getThumbnailPermissionStatus()
      };
    }
    case "CLEAR_REPORT":
      await browser.storage.local.set({ [LOG_KEY]: [] });
      await addLog("info", "Diagnostic log cleared.", null, "report");
      return { ok: true };
    default: return undefined;
  }
});
