"use strict";

const THUMBNAIL_ORIGINS = [
  "https://thumbnails.roblox.com/*",
  "https://*.rbxcdn.com/*"
];
const status = document.querySelector("#thumbnail-status");
const actionButton = document.querySelector("#retry-thumbnails");
const apiPermission = document.querySelector("#api-permission");
const cdnPermission = document.querySelector("#cdn-permission");
const thumbnailState = document.querySelector("#thumbnail-state");
const connectionState = document.querySelector("#connection-state");
const openAvatarButton = document.querySelector("#open-avatar");
let latestMissingOrigins = THUMBNAIL_ORIGINS.slice();
let activeAvatarTabId = null;

function setStatePill(element, label, tone = "") {
  element.className = "state" + (tone ? ` ${tone}` : "");
  element.innerHTML = `<span class="state-dot"></span>${label}`;
}

function setPermissionValue(element, granted) {
  element.textContent = granted ? "Granted" : "Not granted";
  element.className = "permission-value" + (granted ? " good" : " bad");
}

async function readPermissionStatus() {
  const origins = await Promise.all(THUMBNAIL_ORIGINS.map(async origin => {
    try { return { origin, granted: await browser.permissions.contains({ origins: [origin] }) }; }
    catch (error) { return { origin, granted: false, error: String(error) }; }
  }));
  return {
    granted: origins.every(item => item.granted),
    origins,
    apiGranted: origins[0]?.granted === true,
    cdnGranted: origins[1]?.granted === true
  };
}

async function readActiveTab() {
  try {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    const url = new URL(tab?.url || "about:blank");
    const onAvatarPage = url.hostname === "www.roblox.com" && /^\/my\/avatar(?:\/|$)/i.test(url.pathname);
    activeAvatarTabId = onAvatarPage ? tab.id : null;
    return { onAvatarPage, tabId: tab?.id ?? null };
  } catch {
    activeAvatarTabId = null;
    return { onAvatarPage: false, tabId: null };
  }
}

function missingAccessText(permissionStatus) {
  const missing = (permissionStatus?.origins || [])
    .filter(item => !item.granted)
    .map(item => item.origin);
  latestMissingOrigins = missing;
  if (!missing.length) return "Fallback access is ready. Existing catalog images do not need these permissions.";
  return `Missing access: ${missing.map(value => value.replace("https://", "")).join(" · ")}`;
}

async function refreshStatus() {
  try {
    const [permissions, tab] = await Promise.all([readPermissionStatus(), readActiveTab()]);
    document.querySelector("#version").textContent = browser.runtime.getManifest().version;

    document.querySelector("#connection-title").textContent = tab.onAvatarPage
      ? "Avatar Editor detected"
      : "Avatar Editor not open";
    document.querySelector("#connection-description").textContent = tab.onAvatarPage
      ? "Your accessory tools are available in the page."
      : "Open Roblox to adjust and manage equipped accessories.";
    setStatePill(connectionState, tab.onAvatarPage ? "Active" : "Inactive", tab.onAvatarPage ? "good" : "");
    openAvatarButton.textContent = tab.onAvatarPage ? "Reload Avatar Editor" : "Open Avatar Editor";

    setPermissionValue(apiPermission, permissions.apiGranted);
    setPermissionValue(cdnPermission, permissions.cdnGranted);
    setStatePill(thumbnailState, permissions.granted ? "Ready" : "Limited", permissions.granted ? "good" : "");
    status.textContent = missingAccessText(permissions);
    actionButton.textContent = permissions.granted ? "Retry missing thumbnails" : "Grant thumbnail access";
    actionButton.dataset.mode = permissions.granted ? "retry" : "grant";
    actionButton.hidden = false;
    return permissions;
  } catch (error) {
    setStatePill(thumbnailState, "Unavailable", "bad");
    status.textContent = `Could not inspect Firefox permissions: ${String(error.message || error)}`;
    actionButton.textContent = "Check thumbnail access";
    actionButton.dataset.mode = "grant";
    actionButton.hidden = false;
    return { granted: false, origins: [] };
  }
}

actionButton.addEventListener("click", async () => {
  actionButton.disabled = true;
  const wantsGrant = latestMissingOrigins.length > 0;
  actionButton.textContent = wantsGrant ? "Waiting for Firefox…" : "Retrying…";
  try {
    // Keep permissions.request() directly in this user-activated click path.
    const request = wantsGrant
      ? browser.permissions.request({ origins: latestMissingOrigins.slice() })
      : Promise.resolve(true);
    const grantedByPrompt = await request;
    const permissionStatus = await readPermissionStatus();
    if (!grantedByPrompt || !permissionStatus.granted) {
      status.textContent = missingAccessText(permissionStatus) + "\nFirefox did not grant all requested hosts. Check this extension's site permissions in about:addons.";
      setStatePill(thumbnailState, "Limited", "");
      actionButton.textContent = "Grant thumbnail access";
      actionButton.hidden = false;
      return;
    }

    const result = await browser.runtime.sendMessage({ type: "THUMBNAIL_PERMISSIONS_UPDATED" });
    const afterStatus = result?.permissionStatus || permissionStatus;
    if (!afterStatus.granted) {
      status.textContent = missingAccessText(afterStatus);
      setStatePill(thumbnailState, "Limited", "");
      actionButton.textContent = "Grant thumbnail access";
      actionButton.hidden = false;
    } else {
      latestMissingOrigins = [];
      status.textContent = result?.notifiedTabs
        ? `Access enabled. Retried thumbnails in ${result.notifiedTabs} Roblox tab(s).`
        : "Access enabled. Reload the Avatar Editor to retry missing pictures.";
      setStatePill(thumbnailState, "Ready", "good");
      setPermissionValue(apiPermission, true);
      setPermissionValue(cdnPermission, true);
      actionButton.textContent = "Retry missing thumbnails";
      actionButton.hidden = false;
    }
  } catch (error) {
    status.textContent = `Firefox could not grant or retry thumbnail access: ${String(error.message || error)}`;
    setStatePill(thumbnailState, "Unavailable", "bad");
    actionButton.textContent = "Grant thumbnail access";
    actionButton.hidden = false;
  } finally {
    actionButton.disabled = false;
  }
});

openAvatarButton.addEventListener("click", async () => {
  try {
    if (activeAvatarTabId != null) await browser.tabs.reload(activeAvatarTabId);
    else await browser.tabs.create({ url: "https://www.roblox.com/my/avatar" });
    window.close();
  } catch (error) {
    status.textContent = `Could not open the Avatar Editor: ${String(error.message || error)}`;
  }
});

document.querySelector("#refresh-status").addEventListener("click", refreshStatus);
document.querySelector("#open-report").addEventListener("click", async () => {
  try { await browser.runtime.sendMessage({ type: "OPEN_REPORT", forceNew: false }); }
  finally { window.close(); }
});

refreshStatus();
