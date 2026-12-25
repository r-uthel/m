const rows = document.querySelector("#rows");
let cachedLogs = [];
let thumbnailPermissionStatus = null;

function prettyTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value || "") : date.toLocaleString();
}

function render(logs) {
  cachedLogs = Array.isArray(logs) ? logs : [];
  document.querySelector("#total").textContent = String(cachedLogs.length);
  document.querySelector("#errors").textContent = String(cachedLogs.filter(item => item.level === "error").length);
  document.querySelector("#successes").textContent = String(cachedLogs.filter(item => item.level === "success").length);
  rows.replaceChildren();

  if (cachedLogs.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "empty";
    td.textContent = "No diagnostic events have been recorded yet.";
    tr.append(td);
    rows.append(tr);
    return;
  }

  for (const item of [...cachedLogs].reverse()) {
    const tr = document.createElement("tr");
    const time = document.createElement("td");
    time.textContent = prettyTime(item.time);
    const level = document.createElement("td");
    const badge = document.createElement("span");
    badge.className = `level ${item.level || "info"}`;
    badge.textContent = item.level || "info";
    level.append(badge);
    const source = document.createElement("td");
    source.textContent = item.source || "extension";
    const message = document.createElement("td");
    message.textContent = item.message || "";
    const detail = document.createElement("td");
    detail.className = "detail";
    detail.textContent = item.detail == null ? "—" : JSON.stringify(item.detail, null, 2);
    tr.append(time, level, source, message, detail);
    rows.append(tr);
  }
}

async function refresh() {
  const result = await browser.runtime.sendMessage({ type: "GET_REPORT" });
  thumbnailPermissionStatus = result?.thumbnailPermissionStatus || null;
  render(result?.logs || []);
  const permissionSummary = document.querySelector("#permission-summary");
  if (permissionSummary) {
    const origins = thumbnailPermissionStatus?.origins || [];
    permissionSummary.textContent = thumbnailPermissionStatus?.granted
      ? "Thumbnail permissions: granted for the Roblox thumbnail API and CDN."
      : `Thumbnail permissions: ${origins.filter(item => !item.granted).map(item => item.origin).join(", ") || "unable to verify"} not granted.`;
  }
}

document.querySelector("#refresh").addEventListener("click", refresh);

async function copyTextWithFallback(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return "clipboard-api";
    } catch (error) {
      // Continue to the Firefox extension-page-compatible selection fallback.
    }
  }
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.inset = "0 auto auto 0";
  field.style.width = "2px";
  field.style.height = "2px";
  field.style.opacity = "0";
  field.style.pointerEvents = "none";
  document.body.append(field);
  field.focus();
  field.select();
  field.setSelectionRange(0, field.value.length);
  let copied = false;
  try { copied = document.execCommand("copy"); }
  finally { field.remove(); }
  if (!copied) throw new Error("Firefox did not grant clipboard access. Try Export JSON instead.");
  return "execCommand-fallback";
}

document.querySelector("#copy").addEventListener("click", async event => {
  const button = event.currentTarget;
  const status = document.querySelector("#copy-status");
  button.disabled = true;
  status.textContent = "Preparing report…";
  try {
    await refresh();
    const report = {
      product: "malliebun's-accessories",
      version: browser.runtime.getManifest?.().version || "unknown",
      generatedAt: new Date().toISOString(),
      eventCount: cachedLogs.length,
      errors: cachedLogs.filter(item => item.level === "error").length,
      warnings: cachedLogs.filter(item => item.level === "warning").length,
      thumbnailPermissionStatus,
      events: cachedLogs
    };
    const method = await copyTextWithFallback(JSON.stringify(report, null, 2));
    status.textContent = `Copied ${cachedLogs.length} events to clipboard.`;
    status.dataset.method = method;
    button.textContent = "Copied!";
    window.setTimeout(() => { button.textContent = "Copy report"; }, 1800);
  } catch (error) {
    status.textContent = `Copy failed: ${String(error.message || error)}`;
    status.style.color = "#ffc1b8";
  } finally {
    button.disabled = false;
  }
});

document.querySelector("#export").addEventListener("click", () => {
  const report = {
    product: "malliebun's-accessories",
    version: browser.runtime.getManifest?.().version || "unknown",
    generatedAt: new Date().toISOString(),
    eventCount: cachedLogs.length,
    errors: cachedLogs.filter(item => item.level === "error").length,
    warnings: cachedLogs.filter(item => item.level === "warning").length,
    thumbnailPermissionStatus,
    events: cachedLogs
  };
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `mallies-sliders-report-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  anchor.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
});
document.querySelector("#clear").addEventListener("click", async () => {
  await browser.runtime.sendMessage({ type: "CLEAR_REPORT" });
  await refresh();
});

browser.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.malliesSlidersDiagnosticLog) render(changes.malliesSlidersDiagnosticLog.newValue || []);
});

refresh().catch(error => {
  rows.textContent = `Could not load diagnostics: ${String(error)}`;
});
