/* malliebun's-accessories — avatar editor controls */
(() => {
  "use strict";

  const APP_ID = "mallies-sliders";
  const CANVAS_SELECTOR = 'canvas[data-engine="three.js r137"]';
  const ROUND_PLACES = 2;
  const PREVIEW_TIMEOUT = 1200;
  const PANEL_MAX_WIDTH = 352;

  let host = null, shadow = null, mountedAnchor = null, mountedCanvas = null, mountStrategy = "unmounted", mountVerificationFrame = null;
  let assets = [], assetMap = new Map(), drafts = new Map(), selectedId = null, assetThumbnails = new Map(), assetThumbnailUrls = new Map();
  // Track whether each tile was copied from Roblox's already-loaded catalog
  // DOM or rendered from the optional official API fallback.
  const tileThumbnailStatus = new Map();
  const tileThumbnailSuccessLogged = new Set();
  const catalogThumbnailDiagnosticByAsset = new Map();
  // Prefer reusing thumbnail images Roblox has already loaded in its own
  // avatar/catalog UI. This path does not request another image URL and does
  // not need optional thumbnail-host permissions.
  let catalogThumbnailObserver = null, catalogThumbnailScanTimer = null;
  const catalogThumbnailObservedRoots = new WeakSet();
  const catalogThumbnailObserverInstances = [];
  const catalogThumbnailSourceByAsset = new Map();
  // Main-world card-type can read Roblox React Fiber props. Ask it to annotate
  // the real inventory cards with their asset IDs before catalog image reuse;
  // DOM-only matching in this isolated world cannot see those Fiber props.
  let catalogCardMarkerRequest = null, catalogCardMarkerRequestIdsKey = "", catalogCardMarkerResult = null, catalogCardMarkerLastAt = 0, catalogCardMarkerIdsKey = "";
  let avatarFingerprint = "", scanTimer = null, missingCanvasTimer = null, syncTimer = null;
  let currentRoute = location.pathname, warnedCanvasForRoute = false, busy = false, pendingAvatarRefresh = false;
  let clipboardAdjustment = null, presets = [], bridgeReady = false, previewRequestCounter = 0, previewRevision = 0, previewFrame = null, previewDiagnosticKey = "";
  let dragSnapshots = new Map(), pendingSwitchId = null;
  let initialLoadStarted = false, metadataReady = false, presetsLoaded = false, autoSyncStarted = false, lastSyncStartedAt = 0, lastThumbnailRetryAt = 0, refreshNoticeNeedsCheck = false, avatarRefreshPromise = null;
  let thumbnailPermissionBlocked = false, thumbnailRetryDelayMs = 15000, nextThumbnailRetryAt = 0;
  let lastThumbnailWarningSignature = "", lastThumbnailWarningAt = 0;
  let lastThumbnailReportSignature = "", lastThumbnailReportAt = 0;
  let lastThumbnailConsoleSignature = "", lastThumbnailConsoleAt = 0;

  const send = message => browser.runtime.sendMessage(message);
  const log = (level, message, detail = null) => send({ type: "CONTENT_LOG", level, message, detail }).catch(() => {});
  function writeThumbnailConsole(level, message, detail = null) {
    const payload = {
      product: "malliebun's-accessories",
      level: String(level || "error"),
      version: (() => { try { return browser.runtime.getManifest()?.version || "unknown"; } catch { return "unknown"; } })(),
      time: new Date().toISOString(),
      message: String(message || "Thumbnail diagnostic"),
      detail: detail || null
    };
    const signature = JSON.stringify(payload.detail || {}) + payload.message;
    const now = Date.now();
    if (signature === lastThumbnailConsoleSignature && now - lastThumbnailConsoleAt < 60000) return;
    lastThumbnailConsoleSignature = signature;
    lastThumbnailConsoleAt = now;
    const line = `[malliebun's-accessories][THUMBNAIL ${String(level).toUpperCase()}] ${payload.message}\n${JSON.stringify(payload, null, 2)}`;
    // Ask the MAIN-world bridge to write the diagnostic into the page's own
    // DevTools execution context, where it is visible beside Roblox's logs.
    // Keep an isolated-world fallback in case the bridge is unavailable.
    let posted = false;
    try {
      window.postMessage({ source: "mallies-sliders-content", type: "THUMBNAIL_DIAGNOSTIC", payload }, location.origin);
      posted = true;
    } catch { /* Fall back to this content-script console. */ }
    if (!posted || !bridgeReady) {
      try {
        if (level === "error") console.error(line);
        else if (level === "warning") console.warn(line);
        else console.info(line);
      } catch { /* DevTools logging must never interrupt the avatar editor. */ }
    }
  }
  async function reportFailure(message, detail = null) {
    await log("error", message, detail);
    send({ type: "OPEN_REPORT", forceNew: false }).catch(() => {});
  }
  const clone = value => JSON.parse(JSON.stringify(value));
  const keyFor = (fingerprint, id) => `${fingerprint || "unknown"}:${id}`;
  const round = value => Number(Number(value).toFixed(ROUND_PLACES));
  const nearlyEqual = (a, b) => Number.isFinite(Number(a)) && Number.isFinite(Number(b)) && Math.abs(Number(a) - Number(b)) < 0.00001;

  // Report CSP image blocks explicitly; otherwise an <img> onerror event can
  // only tell us that Firefox refused the image, not which policy blocked it.
  document.addEventListener("securitypolicyviolation", event => {
    const directive = String(event.violatedDirective || event.effectiveDirective || "");
    const blockedUri = String(event.blockedURI || "");
    if (!/img-src|image/i.test(directive) || !/roblox|rbxcdn/i.test(blockedUri)) return;
    writeThumbnailConsole("error", "Roblox's page Content Security Policy blocked an accessory thumbnail image.", {
      stage: "tile-img-csp", violatedDirective: directive,
      effectiveDirective: event.effectiveDirective || null, blockedURI: blockedUri,
      documentURI: event.documentURI || location.href, disposition: event.disposition || null
    });
  }, true);

  function isAvatarPage() { return /^\/my\/avatar(?:\/|$)/i.test(location.pathname); }
  function getCanvas() { return document.querySelector(CANVAS_SELECTOR); }
  function findRefreshNotice() {
    const candidates = [];
    for (const element of document.querySelectorAll("body *")) {
      if (!element || element === host || host?.contains(element) || (host && element.contains(host))) continue;
      const text = String(element.textContent || "").replace(/\s+/g, " ").trim();
      if (text.length < 25 || text.length > 180) continue;
      if (!/avatar/i.test(text) || !/loading/i.test(text) || !/correctly/i.test(text) || !/refresh/i.test(text)) continue;
      const rect = element.getBoundingClientRect();
      if (rect.width < 80 || rect.height < 8 || rect.height > 90) continue;
      const style = window.getComputedStyle(element);
      let hiddenInTree = false;
      for (let ancestor = element; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
        const ancestorStyle = window.getComputedStyle(ancestor);
        if (ancestorStyle.display === "none" || ancestorStyle.visibility === "hidden" || Number(ancestorStyle.opacity) === 0) { hiddenInTree = true; break; }
      }
      if (hiddenInTree || style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      candidates.push({ element, text, rect, display: style.display });
    }
    if (!candidates.length) return null;
    candidates.sort((a, b) => {
      const aBlock = ["block", "flex", "inline-flex", "grid"].includes(a.display) ? 0 : 1;
      const bBlock = ["block", "flex", "inline-flex", "grid"].includes(b.display) ? 0 : 1;
      return a.text.length - b.text.length || aBlock - bBlock || a.rect.height - b.rect.height;
    });
    let notice = candidates[0].element;
    // If Roblox renders the notice as an inline span, mount after its row rather than
    // between the question and its Refresh link.
    while (notice.parentElement) {
      const parent = notice.parentElement;
      const parentStyle = window.getComputedStyle(parent);
      const parentText = String(parent.textContent || "").replace(/\s+/g, " ").trim();
      const parentRect = parent.getBoundingClientRect();
      const gridColumns = String(parentStyle.gridTemplateColumns || "").trim().split(/\s+/).filter(Boolean);
      const horizontalRow = ((parentStyle.display === "flex" || parentStyle.display === "inline-flex") && parentStyle.flexDirection !== "column" && parentStyle.flexDirection !== "column-reverse") || ((parentStyle.display === "grid" || parentStyle.display === "inline-grid") && gridColumns.length > 1);
      const inlineNotice = ["inline", "inline-block"].includes(window.getComputedStyle(notice).display);
      if ((!inlineNotice && !horizontalRow) || parentText.length > 180 || parentRect.height > 100) break;
      notice = parent;
    }
    return notice;
  }

  function isVerticalFlow(element) {
    if (!element) return false;
    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden") return false;
    if (style.display === "flex" || style.display === "inline-flex") return style.flexDirection === "column" || style.flexDirection === "column-reverse";
    if (style.display === "grid" || style.display === "inline-grid") {
      const columns = String(style.gridTemplateColumns || "").trim().split(/\s+/).filter(Boolean);
      return columns.length <= 1;
    }
    return ["block", "flow-root", "list-item", "table", "table-cell"].includes(style.display);
  }

  function clippingAncestor(element) {
    // Return the outermost clipping ancestor. A host appended below any such
    // element can be clipped even when the immediate canvas parent is visible.
    let outermost = null;
    for (let node = element; node && node !== document.body && node !== document.documentElement; node = node.parentElement) {
      const style = window.getComputedStyle(node);
      const overflowX = style.overflowX || style.overflow;
      const overflowY = style.overflowY || style.overflow;
      const clips = /^(hidden|clip)$/.test(overflowX) || /^(hidden|clip)$/.test(overflowY) || /paint/.test(style.contain || "");
      if (clips) outermost = node;
    }
    return outermost;
  }

  function hasClippingAncestor(element) {
    return Boolean(clippingAncestor(element));
  }

  function placementIsAfterSibling(strategy) {
    return strategy === "after-refresh-line" || strategy === "after-preview-clip" || strategy === "after-preview-container";
  }

  function isExtensionOwnedMutation(record) {
    if (!host) return false;
    if (record.target === host || host.contains?.(record.target)) return true;
    if (record.type !== "childList") return false;
    const touched = [...(record.addedNodes || []), ...(record.removedNodes || [])];
    // Suppress only mutations that directly add/remove the extension host or
    // one of its light-DOM children. Do not suppress removal of an ancestor
    // subtree: Roblox may have detached the entire preview column, in which
    // case the host must be mounted again at the new live location.
    return touched.length > 0 && touched.every(node => node === host || host.contains?.(node));
  }

  function chooseMountTarget(canvas) {
    const notice = findRefreshNotice();
    if (notice?.parentElement) {
      const clipping = clippingAncestor(notice.parentElement);
      if (!clipping) return { anchor: notice, strategy: "after-refresh-line" };
      // If the notice is inside a clipped preview viewport, place the controls
      // after that viewport, not inside the clipped subtree.
      if (clipping.parentElement && !hasClippingAncestor(clipping.parentElement)) {
        return { anchor: clipping, strategy: "after-preview-clip" };
      }
    }

    const canvasRect = canvas.getBoundingClientRect();
    const canvasWidth = Math.max(220, canvasRect.width || PANEL_MAX_WIDTH);
    const minWidth = Math.min(260, canvasWidth * 0.72);
    const maxWidth = Math.max(820, canvasWidth + 220);
    let cursor = canvas.parentElement, best = null, depth = 0;
    while (cursor && cursor !== document.body && cursor !== document.documentElement && depth < 14) {
      const rect = cursor.getBoundingClientRect();
      const widthFits = rect.width >= minWidth && rect.width <= maxWidth;
      // Do not trust a wrapper that is only as tall as the canvas. It has no
      // normal-flow room for the injected editor and is often overflow-clipped.
      const containsRoomBelowCanvas = rect.height >= canvasRect.height + 48;
      const safeFlow = isVerticalFlow(cursor) && !hasClippingAncestor(cursor);
      if (widthFits && containsRoomBelowCanvas && safeFlow) {
        const score = Math.abs(rect.width - canvasWidth) + Math.max(0, rect.height - canvasRect.height - 48) * 0.12 + depth * 8;
        if (!best || score < best.score) best = { anchor: cursor, score, strategy: "preview-column" };
      }
      cursor = cursor.parentElement;
      depth++;
    }
    if (best) return best;

    // Less restrictive safe-flow fallback. It is preferable to use a wider
    // normal-flow column than to insert into a 352px overflow:hidden canvas box.
    depth = 0;
    for (cursor = canvas.parentElement; cursor && cursor !== document.body && cursor !== document.documentElement && depth < 14; cursor = cursor.parentElement, depth++) {
      const rect = cursor.getBoundingClientRect();
      if (rect.width >= 220 && rect.width <= 1200 && isVerticalFlow(cursor) && !hasClippingAncestor(cursor)) {
        return { anchor: cursor, strategy: "preview-column" };
      }
    }

    const outerClip = clippingAncestor(canvas.parentElement);
    if (outerClip?.parentElement && !hasClippingAncestor(outerClip.parentElement)) {
      return { anchor: outerClip, strategy: "after-preview-clip" };
    }

    // If the preview itself sits in a horizontal row, insert after that row
    // inside its safe vertical-flow parent so the controls appear underneath,
    // rather than becoming a side-by-side flex item.
    for (cursor = canvas.parentElement; cursor && cursor !== document.body && cursor !== document.documentElement; cursor = cursor.parentElement) {
      if (cursor.parentElement && isVerticalFlow(cursor.parentElement) && !hasClippingAncestor(cursor.parentElement)) {
        return { anchor: cursor, strategy: "after-preview-container" };
      }
    }

    // Last resort: choose a safe vertical-flow ancestor even if Roblox's
    // layout is unusually wide. Never append inside a known clipping subtree.
    for (cursor = canvas.parentElement; cursor && cursor !== document.body && cursor !== document.documentElement; cursor = cursor.parentElement) {
      if (isVerticalFlow(cursor) && !hasClippingAncestor(cursor)) return { anchor: cursor, strategy: "preview-column" };
    }
    return { anchor: document.body, strategy: "body-flow-fallback" };
  }

  function applyHostFlowStyles() {
    const styles = {
      all: "initial", display: "block", position: "relative", visibility: "visible", opacity: "1",
      width: "100%", maxWidth: `${PANEL_MAX_WIDTH}px`, minWidth: "0", minHeight: "1px",
      height: "auto", maxHeight: "none", margin: "8px 0 0", padding: "0",
      border: "0", background: "transparent", boxShadow: "none", color: "inherit", font: "inherit",
      float: "none", clear: "both", overflow: "visible", zIndex: "auto", pointerEvents: "auto", boxSizing: "border-box"
    };
    for (const [property, value] of Object.entries(styles)) host.style.setProperty(property.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`), value, "important");
  }

  function placeHost(target) {
    if (!target?.anchor || !host) return;
    if (placementIsAfterSibling(target.strategy)) {
      target.anchor.insertAdjacentElement("afterend", host);
    } else {
      target.anchor.append(host);
    }
  }

  function hostVisibilityDiagnostics() {
    if (!host?.isConnected) return { visible: false, reason: "host-disconnected" };
    const rect = host.getBoundingClientRect();
    const style = window.getComputedStyle(host);
    const hiddenAncestors = [];
    let clippedBy = null;
    for (let node = host.parentElement; node && node !== document.documentElement; node = node.parentElement) {
      const computed = window.getComputedStyle(node);
      const nodeRect = node.getBoundingClientRect();
      if (computed.display === "none" || computed.visibility === "hidden" || Number(computed.opacity) === 0) {
        hiddenAncestors.push({ tag: node.tagName, id: node.id || null, className: String(node.className?.baseVal || node.className || "").slice(0, 100), display: computed.display, visibility: computed.visibility, opacity: computed.opacity });
      }
      const clipsY = /^(hidden|clip)$/.test(computed.overflowY || computed.overflow);
      const clipsX = /^(hidden|clip)$/.test(computed.overflowX || computed.overflow);
      if (!clippedBy && ((clipsY && (rect.top < nodeRect.top - 1 || rect.bottom > nodeRect.bottom + 1)) || (clipsX && (rect.left < nodeRect.left - 1 || rect.right > nodeRect.right + 1))) && node !== document.body) {
        clippedBy = { tag: node.tagName, id: node.id || null, overflow: `${computed.overflowX}/${computed.overflowY}` };
      }
      if (node === document.body) break;
    }
    const loading = shadow?.querySelector("#loading");
    const editor = shadow?.querySelector("#editor");
    const editorRect = editor?.getBoundingClientRect?.() || { width: 0, height: 0 };
    const hasVisibleEditorContent = Boolean(editor && !editor.classList.contains("hidden") && editorRect.width >= 200 && editorRect.height >= 24);
    const hasVisibleLoadingContent = Boolean(loading && !loading.classList.contains("hidden") && String(loading.textContent || "").trim());
    const visible = rect.width >= 220 && rect.height >= 24 && (hasVisibleEditorContent || hasVisibleLoadingContent) && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0 && hiddenAncestors.length === 0 && !clippedBy;
    return {
      visible, rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      display: style.display, visibility: style.visibility, opacity: style.opacity, editorHeight: Math.round(editorRect.height || 0), hiddenAncestors, clippedBy, strategy: mountStrategy
    };
  }

  function verifyHostPlacement(canvas, rehomes = 0, layoutRetries = 0) {
    if (mountVerificationFrame != null) cancelAnimationFrame(mountVerificationFrame);
    mountVerificationFrame = requestAnimationFrame(() => {
      mountVerificationFrame = requestAnimationFrame(async () => {
        mountVerificationFrame = null;
        const diagnostics = hostVisibilityDiagnostics();
        if (!diagnostics.visible && diagnostics.rect?.height < 24 && !diagnostics.clippedBy && layoutRetries < 3 && canvas?.isConnected) {
          // Wait for Roblox's React column to finish its own layout before
          // deciding that the injected editor failed to render.
          setTimeout(() => verifyHostPlacement(canvas, rehomes, layoutRetries + 1), 220);
          return;
        }
        if (!diagnostics.visible && diagnostics.clippedBy && rehomes < 1 && canvas?.isConnected) {
          const safeTarget = chooseMountTarget(canvas);
          const alreadyThere = mountedAnchor === safeTarget.anchor && mountStrategy === safeTarget.strategy;
          if (!alreadyThere) {
            mountedAnchor = safeTarget.anchor;
            mountStrategy = safeTarget.strategy;
            placeHost(safeTarget);
            verifyHostPlacement(canvas, rehomes + 1);
            return;
          }
        }
        if (diagnostics.visible) {
          await log("success", "Accessory controls are visibly rendered in Roblox's avatar editor.", {
            ...diagnostics, anchorTag: mountedAnchor?.tagName || null,
            refreshLineFound: mountStrategy === "after-refresh-line" || mountStrategy === "after-preview-clip",
            orderVerified: !placementIsAfterSibling(mountStrategy) || mountedAnchor?.nextElementSibling === host
          });
        } else {
          await log("error", "Accessory control host is present but not visibly rendered after metadata loading and safe-flow placement.", diagnostics);
          setStatus("The Roblox page is preventing the controls from being displayed. See the diagnostic report.", "error");
          send({ type: "OPEN_REPORT", forceNew: false }).catch(() => {});
        }
      });
    });
  }

  function clamp(value, min, max) { return Math.min(max, Math.max(min, Number(value))); }
  function fmt(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return "0.00";
    return Math.abs(numeric * 100 - Math.round(numeric * 100)) < 1e-7 ? numeric.toFixed(2) : numeric.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  }
  function getAsset(id = selectedId) { return assetMap.get(Number(id)) || null; }
  function draftKey(id = selectedId) { return keyFor(avatarFingerprint, Number(id)); }
  function getDraft(id = selectedId) { return drafts.get(draftKey(id)) || null; }
  function baselineFromAsset(asset) {
    return {
      position: clone(asset.position), rotation: clone(asset.rotation),
      scale: Number(asset.scale), scaleVector: clone(asset.scaleVector), scaleBounds: clone(asset.bounds.scale)
    };
  }
  function makeDraft(asset) {
    const baseline = baselineFromAsset(asset);
    return {
      baseline,
      value: { position: clone(baseline.position), rotation: clone(baseline.rotation), scale: baseline.scale },
      scaleTouched: false,
      undo: [], redo: [],
      dirty: false
    };
  }
  function ensureDraft(asset) {
    const key = draftKey(asset.id);
    if (!drafts.has(key)) drafts.set(key, makeDraft(asset));
    return drafts.get(key);
  }
  function dirtyFields(draft) {
    const result = [];
    for (const group of ["position", "rotation"]) {
      for (const axis of ["x", "y", "z"]) {
        if (!nearlyEqual(draft.value[group][axis], draft.baseline[group][axis])) result.push(`${group}.${axis}`);
      }
    }
    const baselineUniform = ["x", "y", "z"].every(axis => nearlyEqual(draft.baseline.scaleVector[axis], draft.baseline.scaleVector.x));
    const baselineScaleInRange = ["x", "y", "z"].every(axis => draft.baseline.scaleVector[axis] >= draft.baseline.scaleBounds.min && draft.baseline.scaleVector[axis] <= draft.baseline.scaleBounds.max);
    if (draft.scaleTouched || !nearlyEqual(draft.value.scale, draft.baseline.scale) || (!baselineUniform && baselineScaleInRange && result.length > 0)) result.push("scale");
    return result;
  }
  function hasUnsaved(draft) { return Boolean(draft && dirtyFields(draft).length); }
  function updateDirty(draft) { draft.dirty = hasUnsaved(draft); return draft.dirty; }

  function makeHost() {
    host = document.createElement("div");
    host.id = APP_ID;
    host.setAttribute("data-extension-owned", "true");
    shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host{display:block;width:100%;max-width:352px;box-sizing:border-box;color:inherit;font:inherit}
        *{box-sizing:border-box}
        .panel{display:block;width:100%;margin:0;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;color:inherit;font:inherit}
        .hidden{display:none!important}
        .loading{min-height:14px;margin:0;padding:0;color:inherit;font:inherit;font-size:11px}
        .accessory-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));grid-auto-rows:auto;gap:4px;width:100%;max-height:140px;overflow-y:auto;overflow-x:hidden;margin:0;padding:0;scrollbar-width:thin}
        .accessory-tile{display:grid;place-items:center;position:relative;min-width:0;width:100%;height:auto;aspect-ratio:1;margin:0;padding:2px;border:1px solid color-mix(in srgb,currentColor 28%,transparent);border-radius:4px;background:transparent;color:inherit;cursor:pointer;appearance:none;overflow:hidden;transition:border-color .12s ease,outline-color .12s ease}
        .accessory-tile:hover{border-color:color-mix(in srgb,currentColor 72%,transparent)}
        .accessory-tile[aria-pressed="true"]{outline:2px solid currentColor;outline-offset:-2px;border-color:currentColor}
        .accessory-tile canvas{display:block;width:100%;height:100%;object-fit:contain;object-position:center;pointer-events:none}
        .tile-thumbnail-wrap{display:block;position:relative;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden}.tile-thumbnail-wrap canvas,.tile-thumbnail-wrap .tile-fallback{position:absolute;inset:0}
        .tile-fallback{display:none;align-items:center;justify-content:center;width:100%;height:100%;padding:2px;overflow:hidden;font-size:9px;line-height:1.1;text-align:center;word-break:break-word;overflow-wrap:anywhere;opacity:.75;pointer-events:none}
        .tile-fallback.is-visible{display:flex}
        .grid-separator{height:1px;width:100%;margin:7px 0 8px;background:currentColor;opacity:.24}
        .control-group{margin:0;padding:0}
        .control-group+.control-group{margin-top:3px}
        .group-label{display:block;margin:7px 0 2px;color:inherit;font:inherit;font-size:11px;font-weight:600;line-height:1.3;opacity:.92}
        .axis{display:grid;grid-template-columns:12px minmax(0,1fr) 56px;align-items:center;gap:8px;min-height:28px;user-select:none}
        .axis-name{color:inherit;font-size:10px;font-weight:600;text-align:center;opacity:.75}
        input[type=range]{display:block;width:100%;min-width:0;height:22px;margin:0;padding:0;appearance:none;-webkit-appearance:none;background:transparent;color:inherit;accent-color:currentColor;cursor:pointer;touch-action:none;user-select:none;-webkit-user-drag:none}
        input[type=range]::-moz-range-track{height:3px;border:0;border-radius:999px;background:color-mix(in srgb,currentColor 24%,transparent)}
        input[type=range]::-moz-range-progress{height:3px;border:0;border-radius:999px;background:color-mix(in srgb,currentColor 76%,transparent)}
        input[type=range]::-moz-range-thumb{width:12px;height:12px;border:2px solid currentColor;border-radius:50%;background:currentColor;box-shadow:0 0 0 2px color-mix(in srgb,currentColor 28%,transparent);transition:transform .1s ease,box-shadow .1s ease}
        input[type=range]:hover::-moz-range-thumb{transform:scale(1.12);box-shadow:0 0 0 3px color-mix(in srgb,currentColor 15%,transparent)}
        input[type=range]:active::-moz-range-thumb{transform:scale(1.18)}
        input[type=range]::-webkit-slider-runnable-track{height:3px;border:0;border-radius:999px;background:linear-gradient(to right,color-mix(in srgb,currentColor 76%,transparent) 0 var(--range-fill,50%),color-mix(in srgb,currentColor 24%,transparent) var(--range-fill,50%) 100%)}
        input[type=range]::-webkit-slider-thumb{-webkit-appearance:none;width:12px;height:12px;margin-top:-4.5px;border:2px solid currentColor;border-radius:50%;background:currentColor;box-shadow:0 0 0 2px color-mix(in srgb,currentColor 28%,transparent);transition:transform .1s ease,box-shadow .1s ease}
        input[type=range]:hover::-webkit-slider-thumb{transform:scale(1.12);box-shadow:0 0 0 3px color-mix(in srgb,currentColor 15%,transparent)}
        input[type=range]:active::-webkit-slider-thumb{transform:scale(1.18)}
        input[type=range]:focus-visible{outline:0}
        input[type=range]:focus-visible::-moz-range-thumb{box-shadow:0 0 0 4px color-mix(in srgb,currentColor 22%,transparent)}
        input[type=range]:focus-visible::-webkit-slider-thumb{box-shadow:0 0 0 4px color-mix(in srgb,currentColor 22%,transparent)}
        input[type=number],input[type=text],select{display:block;min-width:0;width:100%;height:23px;margin:0;padding:0 2px;border:0;border-bottom:1px solid color-mix(in srgb,currentColor 36%,transparent);border-radius:0;background:transparent;color:inherit;font:inherit;font-size:10px;font-variant-numeric:tabular-nums;text-align:right;user-select:text}
        input[type=number]{appearance:textfield;-moz-appearance:textfield}
        input[type=number]::-webkit-inner-spin-button,input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
        input[type=number].legacy{border-bottom-style:dashed}
        input:focus-visible,button:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid currentColor;outline-offset:2px}
        .scale-row{display:grid;grid-template-columns:minmax(0,1fr) 56px;align-items:center;gap:8px;min-height:28px;user-select:none}
        .utility-row{display:flex;align-items:center;justify-content:flex-start;gap:4px;margin:9px 0 0;padding:0}
        button{min-height:25px;min-width:25px;margin:0;padding:2px 6px;border:1px solid transparent;border-radius:4px;background:transparent;color:inherit;font:inherit;font-size:11px;cursor:pointer;appearance:none;transition:background-color .12s ease,border-color .12s ease}
        button:hover:not(:disabled){border-color:color-mix(in srgb,currentColor 30%,transparent);background:color-mix(in srgb,currentColor 6%,transparent)}
        button:disabled{opacity:.35;cursor:not-allowed}
        .presets{position:relative;margin-left:auto}
        .presets summary{list-style:none;cursor:pointer;min-width:24px;text-align:center;font-size:16px;line-height:20px}
        .presets summary::-webkit-details-marker{display:none}
        .preset-menu{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:5px;position:absolute;right:0;top:24px;z-index:5;width:280px;padding:7px;border:1px solid color-mix(in srgb,currentColor 35%,transparent);background:Canvas;color:CanvasText}
        .preset-menu select{grid-column:1/-1;text-align:left}
        .preset-menu button{border:1px solid color-mix(in srgb,currentColor 30%,transparent)}
        .status,.sr-only{position:absolute!important;width:1px!important;height:1px!important;padding:0!important;margin:-1px!important;overflow:hidden!important;clip:rect(0,0,0,0)!important;white-space:nowrap!important;border:0!important}
        .switch-cover{position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(0,0,0,.45);padding:12px}
        .dialog{width:min(300px,100%);padding:12px;border:1px solid color-mix(in srgb,currentColor 45%,transparent);border-radius:4px;background:Canvas;color:CanvasText}
        .dialog strong{display:block;font-size:12px;margin-bottom:5px}.dialog p{font-size:11px;margin:0 0 10px}.dialog-actions{display:grid;grid-template-columns:1fr 1fr;gap:5px}.dialog-actions .wide{grid-column:1/-1}
        @media(max-width:380px){.axis{grid-template-columns:12px minmax(0,1fr) 52px}}
      </style>
      <section class="panel" aria-label="Accessory adjustment controls">
        <div id="loading" class="loading" aria-live="polite"></div>
        <div id="editor" class="hidden">
          <div id="accessory-grid" class="accessory-grid" role="group" aria-label="Equipped adjustable accessories"></div>
          <div class="grid-separator" aria-hidden="true"></div>
          <div class="control-group">
            <span class="group-label">Position</span>
            <div class="axis" data-group="position" data-axis="x"><span class="axis-name">X</span><input type="range" data-range min="-0.25" max="0.25" step="0.01" aria-label="Position X slider"><input type="number" data-number step="0.01" aria-label="Position X value"></div>
            <div class="axis" data-group="position" data-axis="y"><span class="axis-name">Y</span><input type="range" data-range min="-0.25" max="0.25" step="0.01" aria-label="Position Y slider"><input type="number" data-number step="0.01" aria-label="Position Y value"></div>
            <div class="axis" data-group="position" data-axis="z"><span class="axis-name">Z</span><input type="range" data-range min="-0.25" max="0.25" step="0.01" aria-label="Position Z slider"><input type="number" data-number step="0.01" aria-label="Position Z value"></div>
          </div>
          <div class="control-group">
            <span class="group-label">Rotation</span>
            <div class="axis" data-group="rotation" data-axis="x"><span class="axis-name">X</span><input type="range" data-range min="-0.30" max="0.30" step="0.01" aria-label="Rotation X slider"><input type="number" data-number step="0.01" aria-label="Rotation X value"></div>
            <div class="axis" data-group="rotation" data-axis="y"><span class="axis-name">Y</span><input type="range" data-range min="-0.30" max="0.30" step="0.01" aria-label="Rotation Y slider"><input type="number" data-number step="0.01" aria-label="Rotation Y value"></div>
            <div class="axis" data-group="rotation" data-axis="z"><span class="axis-name">Z</span><input type="range" data-range min="-0.30" max="0.30" step="0.01" aria-label="Rotation Z slider"><input type="number" data-number step="0.01" aria-label="Rotation Z value"></div>
          </div>
          <div class="control-group">
            <span class="group-label">Scale</span>
            <div class="scale-row"><input id="scale" type="range" min="0.80" max="1.20" step="0.01" aria-label="Uniform accessory scale"><input id="scale-number" type="number" min="0.80" max="1.20" step="0.01" aria-label="Uniform scale value"></div>
          </div>
          <div class="utility-row">
            <button id="undo" type="button" aria-label="Undo" >↶</button>
            <button id="redo" type="button" aria-label="Redo" >↷</button>
            <button id="copy" type="button" aria-label="Copy adjustment" >⧉</button>
            <button id="paste" type="button" aria-label="Paste adjustment" >▣</button>
            <button id="neutralize" type="button" aria-label="Neutralize" >0</button>
            <button id="revert" type="button" aria-label="Revert saved values" >↩</button>
            <details class="presets" id="preset-tools">
              <summary aria-label="Presets" >⋯</summary>
              <div class="preset-menu">
                <input id="preset-name" type="text" maxlength="60" placeholder="Preset name" aria-label="Preset name">
                <button id="save-preset" type="button">Save</button>
                <button id="delete-preset" type="button" disabled>Delete</button>
                <select id="preset-select" aria-label="Saved presets"><option value="">Choose preset</option></select>
                <button id="apply-preset" type="button" style="grid-column:1/-1">Apply preset</button>
              </div>
            </details>
          </div>
        </div>
        <div id="status" class="status" role="status" aria-live="polite"></div>
      </section>
      <div id="dialog-root"></div>
    `;
    bindEvents();
  }

  function setStatus(message, kind = "info") {
    const status = shadow?.querySelector("#status");
    if (!status) return;
    status.textContent = message;
    status.dataset.kind = kind;
  }
  function setPreviewStatus() { /* Preview state is recorded in diagnostics, not printed into the page UI. */ }
  function showDialog(title, description, actions) {
    const root = shadow.querySelector("#dialog-root");
    root.replaceChildren();
    const cover = document.createElement("div"); cover.className = "switch-cover";
    const dialog = document.createElement("div"); dialog.className = "dialog";
    const heading = document.createElement("strong"); heading.textContent = title;
    const body = document.createElement("p"); body.textContent = description;
    const buttons = document.createElement("div"); buttons.className = "dialog-actions";
    for (const action of actions) {
      const button = document.createElement("button"); button.textContent = action.label;
      if (action.wide) button.classList.add("wide");
      if (action.primary) button.classList.add("primary");
      button.addEventListener("click", () => { root.replaceChildren(); action.run(); });
      buttons.append(button);
    }
    dialog.append(heading, body, buttons); cover.append(dialog); root.append(cover);
  }
  function getDirtyFields() { const draft = getDraft(); return draft ? dirtyFields(draft) : []; }
  function currentAdjustment() { const draft = getDraft(); return draft ? clone(draft.value) : null; }
  function previewPayload(asset, draft) {
    return {
      assetId: asset.id,
      assetName: asset.name,
      original: {
        position: clone(draft.baseline.position), rotation: clone(draft.baseline.rotation),
        scale: draft.baseline.scale, scaleVector: clone(draft.baseline.scaleVector)
      },
      adjustment: clone(draft.value),
      normalizeScale: dirtyFields(draft).includes("scale"),
      highlight: true
    };
  }
  function bridgeRequest(type, payload = {}) {
    const requestId = `p${++previewRequestCounter}`;
    return new Promise(resolve => {
      let finished = false;
      const complete = result => { if (finished) return; finished = true; clearTimeout(timer); window.removeEventListener("message", listener); resolve(result); };
      const listener = event => {
        if (event.source !== window || event.origin !== location.origin) return;
        if (event.data?.source === "mallies-sliders-page" && event.data?.type === "PREVIEW_RESULT" && event.data.requestId === requestId) {
          bridgeReady = true;
          complete(event.data.result);
        }
        if (event.data?.source === "mallies-sliders-page" && event.data?.type === "BRIDGE_READY") bridgeReady = true;
      };
      const timer = setTimeout(() => complete({ ok: false, status: "bridge-timeout", reason: "The preview bridge did not answer." }), PREVIEW_TIMEOUT);
      window.addEventListener("message", listener);
      window.postMessage({ source: "mallies-sliders-content", type, requestId, payload }, location.origin);
    });
  }
  async function updateLivePreview() {
    const revision = ++previewRevision;
    if (previewFrame != null) cancelAnimationFrame(previewFrame);
    previewFrame = requestAnimationFrame(async () => {
      previewFrame = null;
      const asset = getAsset(), draft = getDraft();
      if (!asset || !draft) return;
      const payload = previewPayload(asset, draft);
      let result = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        result = await bridgeRequest("PREVIEW_ADJUSTMENT", payload);
        if (revision !== previewRevision) return;
        if (result?.ok || !["scene-unavailable", "accessory-unmatched"].includes(result?.status) || attempt === 3) break;
        await new Promise(resolve => setTimeout(resolve, 300));
      }
      if (revision !== previewRevision) return;
      if (result?.ok) {
        bridgeReady = true;
        setPreviewStatus(result.highlighted === false ? "adjustment applied · highlight unavailable" : "adjustment applied", "success");
        const diagnosticKey = `success:${asset.id}:${result.objectName || "matched"}`;
        if (diagnosticKey !== previewDiagnosticKey) log("success", "Live Three.js accessory preview matched and updated.", { assetId: asset.id, objectName: result.objectName || null });
        previewDiagnosticKey = diagnosticKey;
      } else {
        const status = result?.status === "accessory-unmatched" ? "asset not mapped by Roblox viewer" : result?.status === "scene-unavailable" ? "Roblox viewer scene unavailable" : "viewer adapter unavailable";
        setPreviewStatus(status, "warning");
        const diagnosticKey = `${result?.status || "unknown"}:${asset.id}`;
        if (diagnosticKey !== previewDiagnosticKey) {
          await log("warning", "Live 3D preview could not be attached to the selected accessory.", { assetId: asset.id, status: result?.status || "unknown", reason: result?.reason || null, bridgeReady });
          previewDiagnosticKey = diagnosticKey;
        }
      }
    });
  }

  function updateRangeFill(range) {
    if (!range) return;
    const min = Number(range.min), max = Number(range.max), value = Number(range.value);
    const percent = Number.isFinite(min) && Number.isFinite(max) && max > min && Number.isFinite(value)
      ? clamp((value - min) / (max - min) * 100, 0, 100)
      : 50;
    range.style.setProperty("--range-fill", `${percent}%`);
  }

  function updateSliderBounds(asset) {
    for (const group of ["position", "rotation"]) {
      for (const axis of ["x", "y", "z"]) {
        const row = shadow.querySelector(`.axis[data-group="${group}"][data-axis="${axis}"]`);
        const range = row.querySelector("[data-range]"), numeric = row.querySelector("[data-number]");
        const limit = asset.bounds[group][axis];
        range.min = String(limit.min); range.max = String(limit.max);
        numeric.min = String(limit.min); numeric.max = String(limit.max);
        updateRangeFill(range);
      }
    }
    const scaleRange = asset.bounds.scale;
    const scaleRangeInput = shadow.querySelector("#scale");
    scaleRangeInput.min = String(scaleRange.min); scaleRangeInput.max = String(scaleRange.max);
    updateRangeFill(scaleRangeInput);
    shadow.querySelector("#scale-number").min = String(scaleRange.min); shadow.querySelector("#scale-number").max = String(scaleRange.max);
  }
  function renderDraft() {
    const asset = getAsset(), draft = getDraft();
    if (!asset || !draft) return;
    updateSliderBounds(asset);
    for (const group of ["position", "rotation"]) {
      for (const axis of ["x", "y", "z"]) {
        const row = shadow.querySelector(`.axis[data-group="${group}"][data-axis="${axis}"]`);
        const value = draft.value[group][axis], limit = asset.bounds[group][axis];
        const rangeInput = row.querySelector("[data-range]");
        rangeInput.value = String(clamp(value, limit.min, limit.max));
        updateRangeFill(rangeInput);
        row.querySelector("[data-number]").value = fmt(value);
        row.querySelector("[data-number]").classList.toggle("legacy", value < limit.min || value > limit.max);
      }
    }
    const scaleLimit = asset.bounds.scale;
    const scaleRangeInput = shadow.querySelector("#scale");
    scaleRangeInput.value = String(clamp(draft.value.scale, scaleLimit.min, scaleLimit.max));
    updateRangeFill(scaleRangeInput);
    const scaleNumber = shadow.querySelector("#scale-number");
    scaleNumber.value = fmt(draft.value.scale);
    const scaleAxesInRange = ["x", "y", "z"].every(axis => draft.baseline.scaleVector[axis] >= scaleLimit.min && draft.baseline.scaleVector[axis] <= scaleLimit.max);
    const scaleOutside = !scaleAxesInRange || draft.value.scale < scaleLimit.min || draft.value.scale > scaleLimit.max;
    scaleNumber.classList.toggle("legacy", scaleOutside && !draft.scaleTouched);
    shadow.querySelector("#undo").disabled = draft.undo.length === 0;
    shadow.querySelector("#redo").disabled = draft.redo.length === 0;
    shadow.querySelector("#paste").disabled = !clipboardAdjustment;
    for (const tile of shadow.querySelectorAll(".accessory-tile")) tile.setAttribute("aria-pressed", String(Number(tile.dataset.assetId) === Number(selectedId)));
    updateLivePreview();
  }

  function validateNumber(value, bound) {
    const number = Number(value);
    return Number.isFinite(number) && number >= bound.min - 1e-9 && number <= bound.max + 1e-9;
  }
  function updateOneValue(group, axis, value, source) {
    const asset = getAsset(), draft = getDraft();
    if (!asset || !draft) return false;
    const bounds = group === "scale" ? asset.bounds.scale : asset.bounds[group][axis];
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return false;
    if (source === "number" && !validateNumber(parsed, bounds)) {
      setStatus(`This field must be between ${bounds.min} and ${bounds.max} under the current Roblox rules.`, "warning");
      const field = group === "scale" ? shadow.querySelector("#scale-number") : shadow.querySelector(`.axis[data-group="${group}"][data-axis="${axis}"] [data-number]`);
      if (field && field.dataset.invalidRange !== "pending") field.dataset.invalidRange = "pending";
      return false;
    }
    const normalized = round(source === "range" ? clamp(parsed, bounds.min, bounds.max) : parsed);
    if (group === "scale") { draft.value.scale = normalized; draft.scaleTouched = true; }
    else draft.value[group][axis] = normalized;
    updateDirty(draft);
    const row = group === "scale" ? null : shadow.querySelector(`.axis[data-group="${group}"][data-axis="${axis}"]`);
    if (source === "range" && row) {
      const range = row.querySelector("[data-range]");
      range.value = String(clamp(normalized, bounds.min, bounds.max));
      row.querySelector("[data-number]").value = fmt(normalized);
      updateRangeFill(range);
    }
    if (source === "number" && row) {
      const range = row.querySelector("[data-range]");
      range.value = String(clamp(normalized, bounds.min, bounds.max));
      updateRangeFill(range);
    }
    if (group === "scale") {
      const range = shadow.querySelector("#scale"), number = shadow.querySelector("#scale-number");
      range.value = String(clamp(normalized, bounds.min, bounds.max));
      if (source === "range") number.value = fmt(normalized);
      updateRangeFill(range);
    }
    updateLivePreview();
    return true;
  }
  function snapshotDraft(draft) { return { value: clone(draft.value), scaleTouched: draft.scaleTouched }; }
  function pushUndo(draft, previous) {
    if (!previous) return;
    if (JSON.stringify(previous) === JSON.stringify(snapshotDraft(draft))) return;
    draft.undo.push(previous);
    if (draft.undo.length > 100) draft.undo.shift();
    draft.redo = [];
  }
  function restoreSnapshot(draft, snap) { draft.value = clone(snap.value); draft.scaleTouched = snap.scaleTouched; updateDirty(draft); }
  function applyDraftValue(value, markAll = true) {
    const asset = getAsset(), draft = getDraft();
    if (!asset || !draft) return;
    const previous = snapshotDraft(draft);
    for (const group of ["position", "rotation"]) {
      for (const axis of ["x", "y", "z"]) {
        const limit = asset.bounds[group][axis];
        draft.value[group][axis] = clamp(Number(value[group][axis]), limit.min, limit.max);
      }
    }
    draft.value.scale = clamp(Number(value.scale), asset.bounds.scale.min, asset.bounds.scale.max);
    draft.scaleTouched = markAll;
    pushUndo(draft, previous);
    updateDirty(draft); renderDraft();
  }

  function parseTypeLabel(asset) { return `${asset.name} · ${asset.typeName} · #${asset.id}`; }

  function createFallbackNode(name) {
    const fallback = document.createElement("span");
    fallback.className = "tile-fallback is-visible";
    fallback.textContent = name;
    return fallback;
  }

  function exactAssetIdToken(value, assetId) {
    const text = String(value ?? "").trim();
    const id = String(assetId);
    if (!text) return false;
    if (text === id) return true;
    // Match IDs embedded in Roblox card identifiers such as
    // "catalog-item-12345" without matching a larger numeric ID.
    return new RegExp(`(^|[^0-9])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?=[^0-9]|$)`).test(text);
  }

  function hrefReferencesAssetId(href, assetId) {
    if (!href) return false;
    let parsed;
    try { parsed = new URL(String(href), location.href); }
    catch { return exactAssetIdToken(href, assetId); }
    const id = String(assetId);
    for (const key of ["assetId", "itemId", "targetId", "id"]) {
      if (parsed.searchParams.get(key) === id) return true;
    }
    const pathSegments = parsed.pathname.split("/").filter(Boolean);
    for (let index = 0; index < pathSegments.length - 1; index++) {
      if (/^(catalog|library|asset|assets|item)$/i.test(pathSegments[index]) && pathSegments[index + 1] === id) return true;
    }
    return false;
  }

  function nodeReferencesAssetId(node, assetId) {
    if (!node || node.nodeType !== 1) return false;
    const href = node.getAttribute?.("href") || node.href || "";
    if (hrefReferencesAssetId(href, assetId)) return true;
    if (exactAssetIdToken(node.id, assetId)) return true;
    const attributes = node.attributes ? Array.from(node.attributes) : [];
    for (const attribute of attributes) {
      const name = String(attribute.name || "").toLowerCase();
      if (!/(asset|item|target|catalog|testid|aria-label|title|alt|^id$|^data-id$|content-id|roblox-id)/i.test(name)) continue;
      if (exactAssetIdToken(attribute.value, assetId)) return true;
    }
    return false;
  }

  function composedParentElement(node) {
    if (node?.parentElement) return node.parentElement;
    try { return node?.getRootNode?.()?.host || null; }
    catch { return null; }
  }

  function requestCatalogCardAnnotations(reason = "catalog-thumbnail-lookup", requestedIds = assets.map(asset => asset.id)) {
    const targetIds = [...new Set((requestedIds || []).map(Number).filter(id => Number.isSafeInteger(id) && id > 0))];
    if (!targetIds.length) return Promise.resolve({ ok: true, skipped: "no-equipped-accessory-ids", scannedCardCount: 0, matchedCardCount: 0, markedAssetIds: [] });
    const idsKey = targetIds.slice().sort((a, b) => a - b).join(",");
    if (catalogCardMarkerRequest) {
      if (catalogCardMarkerRequestIdsKey === idsKey) return catalogCardMarkerRequest;
      return catalogCardMarkerRequest.then(() => requestCatalogCardAnnotations(reason, targetIds));
    }
    // A short cache prevents image-load events from repeatedly walking the
    // React card list. A new outfit/asset-ID set always triggers a fresh scan.
    if (catalogCardMarkerResult && catalogCardMarkerIdsKey === idsKey && Date.now() - catalogCardMarkerLastAt < 120) {
      return Promise.resolve(catalogCardMarkerResult);
    }
    const requestId = `catalog-${Date.now()}-${++previewRequestCounter}`;
    catalogCardMarkerRequestIdsKey = idsKey;
    catalogCardMarkerRequest = new Promise(resolve => {
      let finished = false;
      const complete = result => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        window.removeEventListener("message", listener);
        catalogCardMarkerRequest = null;
        catalogCardMarkerLastAt = Date.now();
        catalogCardMarkerIdsKey = idsKey;
        catalogCardMarkerResult = result || { ok: false, error: "The page-world card locator returned no result." };
        resolve(catalogCardMarkerResult);
      };
      const listener = event => {
        if (event.source !== window || event.origin !== location.origin) return;
        if (event.data?.source !== "malliebun-fifo" || event.data?.type !== "CATALOG_THUMBNAILS_MARKED" || event.data?.requestId !== requestId) return;
        complete(event.data.result);
      };
      const timer = setTimeout(() => complete({ ok: false, error: "The React-aware catalog card bridge did not respond within 1200ms." }), 1200);
      window.addEventListener("message", listener);
      window.postMessage({ source: "malliebun-sliders", type: "GET_CATALOG_THUMBNAILS", requestId, reason, assetIds: targetIds }, location.origin);
    });
    return catalogCardMarkerRequest;
  }

  function getComputedBackgroundImage(element, pseudo = null) {
    try {
      const style = window.getComputedStyle(element, pseudo);
      const value = String(style?.backgroundImage || "");
      return value && value !== "none" ? value : "";
    } catch { return ""; }
  }

  function extractFirstRobloxImageUrl(backgroundImage) {
    const value = String(backgroundImage || "");
    const matches = [...value.matchAll(/url\(\s*(["']?)(.*?)\1\s*\)/gi)];
    for (const match of matches) {
      const raw = String(match[2] || "").trim();
      if (!raw || raw.startsWith("data:")) continue;
      try {
        const parsed = new URL(raw, location.href);
        if (parsed.protocol === "https:" && (parsed.hostname === "roblox.com" || parsed.hostname.endsWith(".roblox.com") || parsed.hostname === "rbxcdn.com" || parsed.hostname.endsWith(".rbxcdn.com"))) return parsed.href;
      } catch { /* Ignore a malformed CSS URL and inspect the next one. */ }
    }
    return null;
  }

  function collectCatalogImageSources() {
    const roots = [document];
    const visitedRoots = new Set();
    const images = [];
    const seenImages = new Set();
    const thumbnailNodes = [];
    const seenThumbnailNodes = new Set();
    const shadowRoots = [];
    const frameDocuments = [];
    while (roots.length) {
      const root = roots.shift();
      if (!root || visitedRoots.has(root)) continue;
      visitedRoots.add(root);
      try {
        for (const image of root.querySelectorAll?.("img") || []) {
          if (!seenImages.has(image)) { seenImages.add(image); images.push(image); }
        }
        for (const element of root.querySelectorAll?.("[data-malliebun-catalog-thumb-id], .item-card-thumb-container, .item-card-thumb") || []) {
          if (!seenThumbnailNodes.has(element)) { seenThumbnailNodes.add(element); thumbnailNodes.push(element); }
        }
        for (const element of root.querySelectorAll?.("*") || []) {
          if (element.shadowRoot && !visitedRoots.has(element.shadowRoot)) {
            shadowRoots.push(element.shadowRoot);
            roots.push(element.shadowRoot);
          }
          if (element.tagName === "IFRAME") {
            try {
              const frameDocument = element.contentDocument;
              if (frameDocument && frameDocument.location?.origin === location.origin && !visitedRoots.has(frameDocument)) {
                frameDocuments.push(frameDocument);
                roots.push(frameDocument);
              }
            } catch { /* Cross-origin frames cannot be inspected; the parent page remains searchable. */ }
          }
        }
      } catch { /* A detached or inaccessible subtree is not a fatal scan failure. */ }
    }
    return { images, thumbnailNodes, shadowRoots, frameDocuments };
  }

  function catalogImageDiagnosticSample(images, limit = 10) {
    return images.filter(image => image && Number(image.naturalWidth) > 0 && Number(image.naturalHeight) > 0)
      .slice(0, limit).map(image => {
        const ancestors = [];
        for (let node = image, depth = 0; node && depth < 5; node = composedParentElement(node), depth++) {
          const attrs = {};
          for (const name of ["href", "data-asset-id", "data-assetid", "data-item-id", "data-itemid", "data-target-id", "data-id", "data-testid", "aria-label", "alt", "title"]) {
            const value = node.getAttribute?.(name);
            if (value) attrs[name] = String(value).slice(0, 100);
          }
          ancestors.push({ tag: node.tagName || null, id: String(node.id || "").slice(0, 80), attributes: attrs });
        }
        return {
          src: getImageSourceForDiagnostics(image).slice(0, 240),
          naturalSize: { width: Number(image.naturalWidth) || 0, height: Number(image.naturalHeight) || 0 },
          alt: String(image.getAttribute?.("alt") || "").slice(0, 100),
          ancestors
        };
      });
  }

  function getImageSourceForDiagnostics(image) {
    const direct = image?.currentSrc || image?.src || image?.getAttribute?.("src") ||
      image?.getAttribute?.("data-src") || image?.getAttribute?.("data-lazy-src") ||
      image?.getAttribute?.("data-original") || image?.getAttribute?.("data-image-url");
    if (direct) return String(direct);
    const srcset = String(image?.getAttribute?.("srcset") || image?.getAttribute?.("data-srcset") || "");
    const firstCandidate = srcset.split(",").map(part => part.trim().split(/\s+/)[0]).find(Boolean);
    return String(firstCandidate || "");
  }

  function normalizeCatalogLabel(value) {
    return String(value || "").normalize("NFKC").replace(/[\s\p{P}]+/gu, " ").trim().toLocaleLowerCase();
  }

  function imageHasExactAssetName(image, assetName) {
    const expected = normalizeCatalogLabel(assetName);
    if (!expected) return false;
    for (let node = image, depth = 0; node && depth < 10; node = composedParentElement(node), depth++) {
      const values = [
        node.getAttribute?.("alt"), node.getAttribute?.("title"), node.getAttribute?.("aria-label"),
        node.getAttribute?.("data-name"), node.getAttribute?.("data-item-name"), node.getAttribute?.("data-asset-name")
      ];
      if (values.some(value => normalizeCatalogLabel(value) === expected)) return true;
    }
    return false;
  }

  function findExistingCatalogThumbnail(asset, collected = null) {
    const id = Number(asset?.id);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    // Share one DOM snapshot across all equipped accessories in a grid pass;
    // traversing the whole avatar page once per item would be wasteful.
    collected ||= collectCatalogImageSources();
    const images = collected.images;
    const loadedImages = images.filter(image => Number(image?.naturalWidth) > 0 && Number(image?.naturalHeight) > 0);
    const matches = [];
    for (const image of images) {
      if (!image || host?.contains(image) || image.closest?.("[data-extension-owned='true']")) continue;
      const source = getImageSourceForDiagnostics(image);
      const loaded = Number(image.naturalWidth) > 0 && Number(image.naturalHeight) > 0;
      if (!loaded && !source) continue;
      let matchedNode = null;
      let matchMethod = null;
      for (let node = image, depth = 0; node && depth < 20; node = composedParentElement(node), depth++) {
        if (nodeReferencesAssetId(node, id)) {
          matchedNode = node;
          matchMethod = node.tagName === "A" ? "catalog-link" : (node.hasAttribute?.("data-malliebun-catalog-asset-id") ? "react-card-asset-id" : "asset-id-attribute");
          break;
        }
      }
      if (!matchedNode && (hrefReferencesAssetId(source, id) || exactAssetIdToken(source, id))) {
        matchedNode = image;
        matchMethod = "thumbnail-url-contains-asset-id";
      }
      if (!matchedNode) continue;
      const rect = image.getBoundingClientRect?.() || { width: 0, height: 0 };
      const visibleArea = Math.max(0, Number(rect.width) || 0) * Math.max(0, Number(rect.height) || 0);
      const score = (loaded ? 2000000 : 0) + (visibleArea > 0 ? 1000000 : 0) + Math.min(Number(image.naturalWidth) || 0, 4096) * 100 + Math.min(Number(image.naturalHeight) || 0, 4096);
      matches.push({ image, matchedNode, matchMethod, source, loaded, score });
    }
    // Roblox's item-card-thumb-container can render its artwork as a CSS
    // background rather than an <img>. The React-aware bridge marks the exact
    // card/container with the accessory ID; reuse that background URL too.
    for (const node of collected.thumbnailNodes || []) {
      if (!node || host?.contains(node) || node.closest?.("[data-extension-owned='true']")) continue;
      if (!nodeReferencesAssetId(node, id)) continue;
      const backgroundImage = getComputedBackgroundImage(node) || getComputedBackgroundImage(node, "::before") || getComputedBackgroundImage(node, "::after");
      const source = extractFirstRobloxImageUrl(backgroundImage);
      if (!source) continue;
      const rect = node.getBoundingClientRect?.() || { width: 0, height: 0 };
      const visibleArea = Math.max(0, Number(rect.width) || 0) * Math.max(0, Number(rect.height) || 0);
      matches.push({ image: null, element: node, matchedNode: node, matchMethod: "react-card-css-background", source, backgroundImage, loaded: false, score: (visibleArea > 0 ? 1000000 : 0) + 1 });
    }
    matches.sort((a, b) => b.score - a.score);
    if (matches.length) {
      catalogThumbnailDiagnosticByAsset.set(id, {
        documentImageCount: images.length, loadedImageCount: loadedImages.length,
        thumbnailContainerCount: collected.thumbnailNodes?.length || 0,
        openShadowRootCount: collected.shadowRoots.length, sameOriginFrameCount: collected.frameDocuments.length,
        exactAssetIdMatches: matches.length, exactNameMatches: 0,
        matchMethod: matches[0].matchMethod, sourceLoaded: Boolean(matches[0].loaded), sourceUrl: matches[0].source || null
      });
      return matches[0];
    }

    // Some Roblox item cards expose only the item's accessible label rather
    // than its numeric ID in the DOM. Use an exact-name fallback only when it
    // identifies one unique loaded image; never guess between duplicate names.
    const nameMatches = [];
    for (const image of images) {
      if (!image || host?.contains(image) || image.closest?.("[data-extension-owned='true']")) continue;
      if (!(Number(image.naturalWidth) > 0 && Number(image.naturalHeight) > 0)) continue;
      if (!imageHasExactAssetName(image, asset.name)) continue;
      const rect = image.getBoundingClientRect?.() || { width: 0, height: 0 };
      const visibleArea = Math.max(0, Number(rect.width) || 0) * Math.max(0, Number(rect.height) || 0);
      nameMatches.push({ image, matchedNode: image.parentElement || image, matchMethod: "unique-exact-name", source: getImageSourceForDiagnostics(image), score: visibleArea });
    }
    catalogThumbnailDiagnosticByAsset.set(id, {
      documentImageCount: images.length, loadedImageCount: loadedImages.length,
      thumbnailContainerCount: collected.thumbnailNodes?.length || 0,
      reactCardBridge: catalogCardMarkerResult || null,
      openShadowRootCount: collected.shadowRoots.length, sameOriginFrameCount: collected.frameDocuments.length,
      exactAssetIdMatches: 0, exactNameMatches: nameMatches.length,
      matchMethod: nameMatches.length === 1 ? "unique-exact-name" : null,
      loadedImageSamples: catalogImageDiagnosticSample(loadedImages, 8)
    });
    if (nameMatches.length === 1) return nameMatches[0];
    if (nameMatches.length > 1) {
      writeThumbnailConsole("warning", "Multiple already-loaded Roblox catalog images share this accessory name, and none exposes the asset ID; refusing to guess which image belongs to the equipped accessory.", {
        assetId: id, assetName: asset.name, ambiguousImageCount: nameMatches.length,
        candidateSources: nameMatches.map(item => item.source).slice(0, 8)
      });
    }
    return null;
  }

  function drawExistingCatalogThumbnail(asset, tile, match) {
    if (!match || !tile?.isConnected) return false;
    const canvas = tile.querySelector?.("canvas.tile-thumbnail-canvas");
    const fallback = tile.querySelector?.(".tile-fallback");
    if (!canvas) return false;

    const drawImage = image => {
      if (!tile.isConnected || !canvas.isConnected) return false;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("The tile's 2D canvas context is unavailable.");
      const width = canvas.width || 150, height = canvas.height || 150;
      const ratio = Math.min(width / image.naturalWidth, height / image.naturalHeight);
      const drawWidth = Math.max(1, Math.round(image.naturalWidth * ratio));
      const drawHeight = Math.max(1, Math.round(image.naturalHeight * ratio));
      context.clearRect(0, 0, width, height);
      // Drawing a cross-origin image already loaded by Roblox is allowed. The
      // canvas is never read back or exported; it is display-only.
      context.drawImage(image, Math.round((width - drawWidth) / 2), Math.round((height - drawHeight) / 2), drawWidth, drawHeight);
      tileThumbnailStatus.set(Number(asset.id), "loaded-catalog");
      catalogThumbnailSourceByAsset.set(Number(asset.id), match);
      fallback?.classList.remove("is-visible");
      if (!tileThumbnailSuccessLogged.has(Number(asset.id))) {
        tileThumbnailSuccessLogged.add(Number(asset.id));
        writeThumbnailConsole("info", "Reused Roblox's already-loaded avatar/catalog thumbnail for an equipped accessory.", {
          assetId: Number(asset.id), assetName: asset.name || null,
          matchMethod: match.matchMethod,
          sourceTag: image.tagName || "IMG",
          sourceNaturalSize: { width: image.naturalWidth, height: image.naturalHeight },
          sourceUrl: match.source || null,
          catalogContainer: {
            tag: match.matchedNode?.tagName || null,
            id: match.matchedNode?.id || null,
            className: String(match.matchedNode?.className?.baseVal || match.matchedNode?.className || "").slice(0, 180)
          },
          imageReusedInPage: true,
          additionalNetworkRequest: image === match.image ? false : true,
          permissionRequired: false
        });
      }
      return true;
    };

    try {
      if (match.image && Number(match.image.naturalWidth) > 0 && Number(match.image.naturalHeight) > 0) return drawImage(match.image);
      // A card may be hidden by the FIFO card locator before its lazy image is
      // decoded. Its exact React-Fiber asset ID and src/background URL are still
      // known, so load that same catalog URL into the visible tile.
      const source = String(match.source || extractFirstRobloxImageUrl(match.backgroundImage) || "");
      if (!source) return false;
      tileThumbnailStatus.set(Number(asset.id), "loading-catalog-source");
      const probe = document.createElement("img");
      probe.alt = "";
      probe.decoding = "async";
      probe.referrerPolicy = "strict-origin-when-cross-origin";
      probe.onload = () => {
        try {
          if (drawImage(probe)) tileThumbnailStatus.set(Number(asset.id), "loaded-catalog");
        } catch (error) {
          tileThumbnailStatus.set(Number(asset.id), "catalog-copy-failed");
          writeThumbnailConsole("error", "A Roblox catalog card was matched by asset ID, but its image could not be drawn into the accessory tile.", {
            assetId: Number(asset.id), sourceUrl: source, matchMethod: match.matchMethod,
            stage: "catalog-source-draw", error: String(error)
          });
        }
      };
      probe.onerror = () => {
        tileThumbnailStatus.set(Number(asset.id), "catalog-source-load-failed");
        fallback?.classList.add("is-visible");
        writeThumbnailConsole("error", "The exact Roblox catalog card was found, but its own thumbnail URL failed when reused in the accessory tile.", {
          assetId: Number(asset.id), sourceUrl: source, matchMethod: match.matchMethod,
          stage: "catalog-source-image-load", cardTag: match.matchedNode?.tagName || null,
          cardClass: String(match.matchedNode?.className?.baseVal || match.matchedNode?.className || "").slice(0, 180)
        });
        // The card URL failed, so allow the official API fallback to take over
        // for this one accessory instead of leaving it stuck on the name tile.
        if (avatarFingerprint) setTimeout(() => { void loadAssetThumbnails(avatarFingerprint, [asset.id]); }, 0);
      };
      probe.src = source;
      return true;
    } catch (error) {
      tileThumbnailStatus.set(Number(asset.id), "catalog-copy-failed");
      writeThumbnailConsole("error", "Roblox's catalog thumbnail was found but could not be copied into the accessory tile.", {
        assetId: Number(asset.id), sourceUrl: match.source || null,
        matchMethod: match.matchMethod, stage: "catalog-canvas-draw", error: String(error)
      });
      return false;
    }
  }

  function createCatalogThumbnailNode(asset) {
    const wrap = document.createElement("span");
    wrap.className = "tile-thumbnail-wrap";
    const canvas = document.createElement("canvas");
    canvas.className = "tile-thumbnail-canvas";
    canvas.width = 150;
    canvas.height = 150;
    canvas.setAttribute("aria-hidden", "true");
    const fallback = createFallbackNode(asset.name);
    wrap.append(canvas, fallback);
    // The wrapper is not connected yet, so the actual DOM-image copy is
    // performed by renderAccessoryGrid immediately after insertion.
    tileThumbnailStatus.set(Number(asset.id), "catalog-searching");
    fallback.classList.add("is-visible");
    return wrap;
  }

  async function waitForTileImages(ids, timeoutMs = 1800) {
    const deadline = Date.now() + timeoutMs;
    const isRendered = id => ["loaded", "loaded-catalog", "loaded-background"].includes(tileThumbnailStatus.get(Number(id)));
    const isFailed = id => /failed|not-found/.test(String(tileThumbnailStatus.get(Number(id)) || ""));
    while (Date.now() < deadline && ids.some(id => !isRendered(id) && !isFailed(id))) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return {
      visibleIds: ids.filter(isRendered),
      failedIds: ids.filter(isFailed),
      pendingIds: ids.filter(id => !isRendered(id) && !isFailed(id))
    };
  }

  function refreshCatalogThumbnailTiles(reason = "catalog-dom-update") {
    if (!assets.length || !shadow) return { matched: 0, missingIds: [] };
    let matched = 0;
    const missingIds = [];
    const collected = collectCatalogImageSources();
    for (const asset of assets) {
      const id = Number(asset.id);
      if (["loaded-catalog", "loaded-background", "loading-catalog-source"].includes(tileThumbnailStatus.get(id))) continue;
      const tile = shadow.querySelector(`#accessory-grid .accessory-tile[data-asset-id="${id}"]`);
      if (!tile) continue;
      const match = findExistingCatalogThumbnail(asset, collected);
      if (match && drawExistingCatalogThumbnail(asset, tile, match)) matched++;
      else missingIds.push(id);
    }
    if (matched) {
      log("success", "Reused thumbnails already rendered by Roblox's avatar/catalog UI.", { reason, matched, remainingAssetIds: missingIds });
    }
    return { matched, missingIds };
  }

  function scheduleCatalogThumbnailScan(reason = "catalog-dom-update") {
    if (catalogThumbnailScanTimer) clearTimeout(catalogThumbnailScanTimer);
    catalogThumbnailScanTimer = setTimeout(async () => {
      catalogThumbnailScanTimer = null;
      const cardBridge = await requestCatalogCardAnnotations(reason, assets.map(asset => asset.id));
      observeDiscoveredCatalogRoots();
      const result = refreshCatalogThumbnailTiles(reason);
      if (result.missingIds.length) {
        const signature = result.missingIds.join(",");
        const now = Date.now();
        if (signature !== lastThumbnailWarningSignature || now - lastThumbnailWarningAt > 60000) {
          lastThumbnailWarningSignature = signature;
          lastThumbnailWarningAt = now;
          writeThumbnailConsole("warning", "No already-loaded Roblox catalog thumbnail was found for some equipped accessories; the extension will use the official thumbnail API only for these remaining IDs.", {
            stage: "catalog-dom-lookup", missingAssetIds: result.missingIds,
            reactAwareCardScan: cardBridge,
            perAssetSearch: Object.fromEntries(result.missingIds.map(id => [id, catalogThumbnailDiagnosticByAsset.get(Number(id)) || null])),
            searched: "already-loaded IMG elements in the document, recursively discovered open shadow roots, and same-origin frames; up to 16 composed ancestor levels for /catalog/{id}, /library/{id}, asset/item/target IDs, data-id, test IDs, exact accessible names and ID attributes",
            noCatalogImageCopied: true,
            fallback: "official thumbnails.roblox.com API via extension background"
          });
        }
      }
    }, 160);
  }

  function isRelevantCatalogMutationNode(node) {
    if (!node || node === host || host?.contains(node)) return false;
    if (node.nodeType !== 1) return false;
    if (node.tagName === "IMG" || node.shadowRoot || node.tagName === "IFRAME") return true;
    if (node.matches?.("a[href], [data-asset-id], [data-assetid], [data-item-id], [data-itemid], [data-target-id], [data-id], [data-testid], [id]")) return true;
    return Boolean(node.querySelector?.("img, a[href*='/catalog/'], a[href*='/library/'], [data-asset-id], [data-item-id]"));
  }

  function observeCatalogMutationRoot(root, label = "document") {
    if (!root || catalogThumbnailObservedRoots.has(root) || typeof MutationObserver !== "function") return;
    catalogThumbnailObservedRoots.add(root);
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (host && (record.target === host || host.contains(record.target))) continue;
        if (record.type === "attributes") {
          if (["src", "srcset", "href", "data-src", "data-asset-id", "data-assetid", "data-item-id", "data-itemid", "data-target-id", "data-id", "data-testid", "id"].includes(record.attributeName)) {
            scheduleCatalogThumbnailScan(`${label}:attribute:${record.attributeName}`);
            return;
          }
        }
        if (record.type === "childList") {
          const changed = [...(record.addedNodes || []), ...(record.removedNodes || [])];
          if (changed.some(isRelevantCatalogMutationNode)) {
            scheduleCatalogThumbnailScan(`${label}:catalog-card-or-image-added`);
            return;
          }
        }
      }
    });
    observer.observe(root, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["src", "srcset", "href", "data-src", "data-asset-id", "data-assetid", "data-item-id", "data-itemid", "data-target-id", "data-id", "data-testid", "id"]
    });
    catalogThumbnailObserverInstances.push(observer);
    if (root === document.documentElement) catalogThumbnailObserver = observer;
  }

  function observeDiscoveredCatalogRoots() {
    if (!document.documentElement) return;
    observeCatalogMutationRoot(document.documentElement, "document");
    const collected = collectCatalogImageSources();
    for (const root of collected.shadowRoots) observeCatalogMutationRoot(root, "open-shadow-root");
    for (const root of collected.frameDocuments) observeCatalogMutationRoot(root, "same-origin-frame");
  }

  function startCatalogThumbnailObserver() {
    if (catalogThumbnailObserver || !document.documentElement) return;
    observeDiscoveredCatalogRoots();
    // Image load events do not bubble, so capture them to catch lazy-loaded
    // Roblox catalog cards without observing every unrelated page repaint.
    document.addEventListener("load", event => {
      if ((event.target?.tagName === "IMG" || event.target?.tagName === "IFRAME") && !(host && host.contains(event.target))) {
        scheduleCatalogThumbnailScan(event.target.tagName === "IFRAME" ? "same-origin-frame-loaded" : "catalog-image-loaded");
      }
    }, true);
    scheduleCatalogThumbnailScan("observer-started");
  }

  function thumbnailDataUrlToBlob(dataUrl) {
    const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
    if (!match) throw new Error('Thumbnail payload was not a valid base64 image data URL.');
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type: match[1] });
  }

  async function paintThumbnailCanvas(asset, dataUrl, tile, canvas) {
    let bitmap = null;
    try {
      if (typeof createImageBitmap !== 'function') throw new Error('This Firefox version does not support createImageBitmap.');
      const blob = thumbnailDataUrlToBlob(dataUrl);
      bitmap = await createImageBitmap(blob);
      if (!tile.isConnected || !canvas.isConnected) return;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Could not create a 2D canvas context for the accessory thumbnail.');
      const width = canvas.width, height = canvas.height;
      const ratio = Math.min(width / bitmap.width, height / bitmap.height);
      const drawWidth = Math.max(1, Math.round(bitmap.width * ratio));
      const drawHeight = Math.max(1, Math.round(bitmap.height * ratio));
      context.clearRect(0, 0, width, height);
      context.drawImage(bitmap, Math.round((width - drawWidth) / 2), Math.round((height - drawHeight) / 2), drawWidth, drawHeight);
      tileThumbnailStatus.set(Number(asset.id), "loaded-background");
      tile.querySelector?.(".tile-fallback")?.classList.remove("is-visible");
    } catch (error) {
      if (tile.isConnected) {
        const fallback = tile.querySelector?.(".tile-fallback");
        fallback?.classList.add("is-visible");
        tileThumbnailStatus.set(Number(asset.id), "canvas-decode-failed");
        const catalogMatch = findExistingCatalogThumbnail(asset);
        const reused = catalogMatch ? drawExistingCatalogThumbnail(asset, tile, catalogMatch) : false;
        const detail = { assetId: asset.id, stage: "canvas-decode", error: String(error), catalogReuseRecovered: reused, catalogSource: catalogMatch?.source || null };
        writeThumbnailConsole(reused ? "warning" : "error", reused
          ? "The downloaded image could not be decoded, but the existing Roblox catalog thumbnail was copied into the tile."
          : "The downloaded image could not be decoded and no already-loaded Roblox catalog thumbnail could be matched.", detail);
        await log(reused ? 'warning' : 'error', reused ? 'Canvas thumbnail decoding failed; an existing catalog image recovered the tile.' : 'Canvas thumbnail decoding failed and no catalog image was available.', detail);
      }
    } finally {
      bitmap?.close?.();
    }
  }

  function renderAccessoryGrid() {
    const grid = shadow?.querySelector('#accessory-grid');
    if (!grid) return;
    grid.replaceChildren();
    const collectedCatalogImages = collectCatalogImageSources();
    for (const asset of assets) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'accessory-tile';
      tile.dataset.assetId = String(asset.id);
      tile.setAttribute('aria-label', parseTypeLabel(asset));
      tile.setAttribute('aria-pressed', String(Number(selectedId) === Number(asset.id)));
      const picture = createCatalogThumbnailNode(asset);
      tile.append(picture);
      grid.append(tile);
      const existing = findExistingCatalogThumbnail(asset, collectedCatalogImages);
      if (existing && drawExistingCatalogThumbnail(asset, picture, existing)) {
        // The source pixels were copied from Roblox's own already-loaded item card.
      } else {
        tileThumbnailStatus.set(Number(asset.id), "catalog-not-found");
      }
      const thumbnail = assetThumbnails.get(Number(asset.id));
      if (thumbnail && String(thumbnail).startsWith('data:image/') && tileThumbnailStatus.get(Number(asset.id)) !== 'loaded-catalog') {
        const canvas = picture.querySelector('canvas.tile-thumbnail-canvas');
        void paintThumbnailCanvas(asset, thumbnail, picture, canvas);
      }
    }
    scheduleCatalogThumbnailScan("accessory-grid-rendered");
  }

  function populateAccessoryGrid() { renderAccessoryGrid(); }

  async function loadAssetThumbnails(expectedFingerprint, ids) {
    if (!Array.isArray(ids) || !ids.length) return;
    // First ask the merged extension's MAIN-world React/Fiber card locator to
    // annotate Roblox's actual inventory cards. Only unmatched items should
    // reach the optional thumbnail API/CDN permission path.
    const cardBridge = await requestCatalogCardAnnotations("before-thumbnail-api-fallback", ids);
    if (avatarFingerprint !== expectedFingerprint) return;
    refreshCatalogThumbnailTiles("react-aware-card-scan-before-api-fallback");
    const missingIds = ids.filter(id => !assetThumbnails.has(Number(id)) && !["loaded-catalog", "loaded-background", "loading-catalog-source"].includes(tileThumbnailStatus.get(Number(id))));
    if (!missingIds.length || thumbnailPermissionBlocked || Date.now() < nextThumbnailRetryAt) return;
    lastThumbnailRetryAt = Date.now();
    nextThumbnailRetryAt = lastThumbnailRetryAt + thumbnailRetryDelayMs;
    try {
      const response = await send({ type: "GET_ASSET_THUMBNAILS", ids: missingIds });
      if (["permission", "cdn-permission", "required-host-permission", "optional-host-permission"].includes(response?.stage)) {
        thumbnailPermissionBlocked = true;
        nextThumbnailRetryAt = Number.POSITIVE_INFINITY;
        const detail = {
          stage: response.stage || "permission", permissionStatus: response.permissionStatus || null,
          requested: missingIds.length, requestedIds: missingIds,
          reactAwareCardScan: cardBridge,
          action: "Catalog card thumbnails are matched using the merged add-on's React-aware card locator. Only IDs without an existing card image require the optional thumbnail API/CDN permissions.",
          optionalHostPermissions: ["https://thumbnails.roblox.com/*", "https://*.rbxcdn.com/*"],
          catalogReuse: "Already-loaded Roblox avatar/catalog images are searched and copied before this background permission check. Missing catalog images use the official thumbnail API as a fallback."
        };
        writeThumbnailConsole("error", "Firefox has not granted optional Roblox thumbnail access; click Grant thumbnail access in the malliebun's-accessories toolbar popup.", detail);
        await log("error", "Firefox has not granted optional Roblox thumbnail access; click Grant thumbnail access in the malliebun's-accessories toolbar popup.", detail);
        return;
      }
      if (!response?.ok) {
        const failure = new Error(response?.error || "Roblox did not return accessory thumbnails.");
        failure.thumbnailResponse = response;
        throw failure;
      }
      thumbnailPermissionBlocked = false;
      if (avatarFingerprint !== expectedFingerprint) return;
      let receivedImageBytes = false;
      let receivedImageUrls = false;
      for (const [id, imageUrl] of Object.entries(response.imageUrls || {})) {
        try {
          const parsed = new URL(String(imageUrl || ""));
          if (parsed.protocol === "https:" && (parsed.hostname === "rbxcdn.com" || parsed.hostname.endsWith(".rbxcdn.com"))) {
            assetThumbnailUrls.set(Number(id), parsed.href);
            receivedImageUrls = true;
          }
        } catch { /* Ignore malformed thumbnail URLs from the API response. */ }
      }
      for (const [id, dataUrl] of Object.entries(response.thumbnails || {})) {
        if (String(dataUrl).startsWith('data:image/')) {
          assetThumbnails.set(Number(id), String(dataUrl));
          receivedImageBytes = true;
        }
      }
      if (receivedImageBytes) renderAccessoryGrid();
      const returned = Object.keys(response.thumbnails || {}).length;
      if (response.errors?.length || response.pendingIds?.length || response.imageErrors?.length || response.warnings?.length) {
        const detail = {
          requested: missingIds.length, returned, pendingIds: response.pendingIds || [],
          failedBatches: response.errors || [], imageErrors: response.imageErrors || [],
          states: response.states || {}, transports: response.transports || [],
          fallbackUsed: response.fallbackUsed || [], warnings: response.warnings || [],
          permissionStatus: response.permissionStatus || null
        };
        const signature = JSON.stringify({ failedBatches: detail.failedBatches, imageErrors: detail.imageErrors, pendingIds: detail.pendingIds, fallbackUsed: detail.fallbackUsed, warnings: detail.warnings });
        const tileState = await waitForTileImages(missingIds, 1800);
        const unresolvedTileIds = [...tileState.failedIds, ...tileState.pendingIds];
        if (detail.imageErrors.length || detail.failedBatches.length || detail.pendingIds.length) {
          const diagnostic = {
            stage: "thumbnail-pipeline", requestedIds: missingIds, returned,
            failedBatches: detail.failedBatches, imageErrors: detail.imageErrors,
            pendingIds: detail.pendingIds, states: detail.states, transports: detail.transports,
            permissionStatus: detail.permissionStatus, tileState
          };
          if (!unresolvedTileIds.length) {
            writeThumbnailConsole("warning", "The background thumbnail pipeline reported an issue, but all accessory pictures were reused from Roblox's existing page DOM or rendered from downloaded bytes.", diagnostic);
          } else {
            writeThumbnailConsole("error", "Some accessory tile pictures are still missing after the existing Roblox catalog DOM and official thumbnail API fallback were checked.", diagnostic);
          }
        } else if (detail.fallbackUsed.length || detail.warnings.length) {
          writeThumbnailConsole("warning", "Accessory thumbnails loaded through Roblox's compatibility fallback. The official thumbnail API had a recoverable issue.", {
            requestedIds: missingIds, returned, fallbackUsed: detail.fallbackUsed,
            warnings: detail.warnings, permissionStatus: detail.permissionStatus, tileState
          });
        }
        const now = Date.now();
        if (unresolvedTileIds.length && (signature !== lastThumbnailWarningSignature || now - lastThumbnailWarningAt >= 60000)) {
          lastThumbnailWarningSignature = signature;
          lastThumbnailWarningAt = now;
          await log('warning', 'Some accessory tile images remain unavailable after catalog DOM reuse and official background downloads.', { ...detail, tileState });
        }
        const requestFailures = unresolvedTileIds.length ? [...(response.errors || []), ...(response.imageErrors || []).filter(item => item.stage)] : [];
        if (requestFailures.length && (signature !== lastThumbnailReportSignature || now - lastThumbnailReportAt >= 90000)) {
          lastThumbnailReportSignature = signature;
          lastThumbnailReportAt = now;
          await reportFailure("Some Roblox accessory tile images remain unavailable after all rendering routes were attempted.", {
            stage: "thumbnail-pipeline", requestFailures, permissionStatus: detail.failedBatches?.[0]?.permissionStatus || null,
            requested: missingIds.length, returned, transports: response.transports || [], tileState
          });
        }
        thumbnailRetryDelayMs = Math.min(Math.max(thumbnailRetryDelayMs * 2, 30000), 300000);
        nextThumbnailRetryAt = Date.now() + thumbnailRetryDelayMs;
      } else {
        // Do not call a lookup successful merely because Roblox returned HTTP
        // 200. Verify that each requested tile actually has pixels rendered.
        const tileState = await waitForTileImages(missingIds, 2200);
        const unresolvedTileIds = [...tileState.failedIds, ...tileState.pendingIds];
        if (!unresolvedTileIds.length) {
          writeThumbnailConsole("info", "Every requested accessory tile has a rendered thumbnail.", {
            requestedIds: missingIds, returned, thumbnailUrlCount: response.urlsReturned || 0,
            sourceCounts: {
              catalog: missingIds.filter(id => tileThumbnailStatus.get(Number(id)) === "loaded-catalog").length,
              background: missingIds.filter(id => tileThumbnailStatus.get(Number(id)) === "loaded-background").length
            },
            transports: response.transports || []
          });
          thumbnailRetryDelayMs = 15000;
          nextThumbnailRetryAt = 0;
          lastThumbnailWarningSignature = "";
          await log('success', 'All requested accessory tile images were visibly rendered.', {
            requested: missingIds.length, returned, tileState, urlCount: response.urlsReturned || 0, transports: response.transports || []
          });
        } else {
          const detail = {
            stage: "tile-render-verification", requestedIds: missingIds, returned,
            unresolvedTileIds, tileState, thumbnailStates: Object.fromEntries(missingIds.map(id => [id, tileThumbnailStatus.get(Number(id)) || "not-rendered"])),
            catalogReuse: "The currently loaded Roblox avatar/catalog DOM was searched by asset ID before network fallback."
          };
          writeThumbnailConsole("error", "Roblox returned from thumbnail lookup, but one or more accessory tile images still have no rendered pixels.", detail);
          await log("error", "Accessory thumbnail lookup completed but one or more tiles did not render an image.", detail);
          thumbnailRetryDelayMs = Math.min(Math.max(thumbnailRetryDelayMs * 2, 30000), 300000);
          nextThumbnailRetryAt = Date.now() + thumbnailRetryDelayMs;
        }
      }
    } catch (error) {
      const detail = {
        stage: error?.thumbnailResponse?.stage || "thumbnail-request",
        error: String(error), response: error?.thumbnailResponse || null,
        requestedIds: missingIds
      };
      const signature = JSON.stringify(detail);
      const tileState = await waitForTileImages(missingIds, 1800);
      const renderedIds = tileState.visibleIds;
      if (renderedIds.length === missingIds.length) {
        writeThumbnailConsole("warning", "The background thumbnail API is unavailable, but every accessory picture was copied from Roblox's already-loaded catalog DOM.", {
          stage: detail.stage, requestedIds: missingIds, error: detail.error, tileState,
          source: "existing-page-image", additionalNetworkRequest: false
        });
        await log("warning", "Background thumbnail lookup failed, but existing Roblox catalog images were reused for all tiles.", { ...detail, tileState });
      } else {
        writeThumbnailConsole("error", `Accessory thumbnail loading failed at stage: ${detail.stage}. ${detail.error}`, {
          stage: detail.stage, requestedIds: missingIds, error: detail.error,
          response: detail.response, permissions: detail.response?.permissionStatus || null,
          tileState,
          catalogLookup: "Existing document images were searched for matching asset IDs and unique exact accessory names; missing images could not be reused."
        });
        const now = Date.now();
        if (signature !== lastThumbnailWarningSignature || now - lastThumbnailWarningAt >= 60000) {
          lastThumbnailWarningSignature = signature;
          lastThumbnailWarningAt = now;
          await log("warning", "Some accessory tile images have not rendered; no matching loaded catalog image or successful official API download is available yet.", { ...detail, tileState });
        }
      }
      thumbnailRetryDelayMs = Math.min(Math.max(thumbnailRetryDelayMs * 2, 30000), 300000);
      nextThumbnailRetryAt = Date.now() + thumbnailRetryDelayMs;

    }
  }

  function populatePresets() {
    const select = shadow.querySelector("#preset-select"), previous = select.value;
    select.replaceChildren(); const blank = document.createElement("option"); blank.value = ""; blank.textContent = "Choose a preset…"; select.append(blank);
    for (const preset of presets) { const option = document.createElement("option"); option.value = preset.id; option.textContent = preset.name; select.append(option); }
    if (presets.some(item => item.id === previous)) select.value = previous;
    shadow.querySelector("#delete-preset").disabled = !select.value;
  }
  async function loadPresetList() {
    try {
      const response = await send({ type: "GET_PRESETS" });
      presets = response?.presets || []; populatePresets();
    } catch (error) {
      setStatus("Could not load local presets. A diagnostic report was opened.", "warning");
      await reportFailure("Could not load locally stored presets.", String(error));
    }
  }
  async function refreshAvatarInternal({ force = false } = {}) {
    if (busy) return;
    const loading = shadow.querySelector("#loading"), editor = shadow.querySelector("#editor");
    const previousId = selectedId;
    const hadEditor = assets.length > 0 && !editor.classList.contains("hidden");
    if (!hadEditor) { loading.classList.add("hidden"); editor.classList.add("hidden"); }
    let result;
    try { result = await send({ type: "LOAD_AVATAR" }); }
    catch (error) { result = { ok: false, error: String(error) }; }
    if (!result?.ok) {
      loading.classList.remove("hidden"); loading.textContent = "Could not load avatar";
      setStatus(result?.error || "Avatar loading failed.", "error");
      await reportFailure("The Avatar Editor could not synchronize the current avatar metadata.", result?.detail || result?.error || null);
      metadataReady = true;
      return { ok: false, error: result?.error || "Avatar loading failed." };
    }
    const nextAssets = result.assets || [], nextMap = new Map(nextAssets.map(asset => [Number(asset.id), asset]));
    const nextFingerprint = result.fingerprint || JSON.stringify(nextAssets.map(item => item.id));
    const firstAvatarLoad = !avatarFingerprint;
    const changedAvatar = Boolean(avatarFingerprint && avatarFingerprint !== nextFingerprint);
    if (!firstAvatarLoad && !changedAvatar && !force) {
      const missingThumbnails = assets.map(asset => asset.id).filter(id => !assetThumbnails.has(Number(id)));
      if (!thumbnailPermissionBlocked && missingThumbnails.length && Date.now() >= nextThumbnailRetryAt) {
        void loadAssetThumbnails(avatarFingerprint, missingThumbnails);
      }
      return { ok: true, unchanged: true, fingerprint: nextFingerprint };
    }
    // Outfit changes are automatic. Drafts are keyed by the previous avatar
    // fingerprint, so they remain available for that outfit without blocking or
    // prompting during Roblox's native outfit switch.
    assets = nextAssets; assetMap = nextMap; avatarFingerprint = nextFingerprint;
    if (assets.length === 0) {
      // Clear stale adjustment tiles when switching to an outfit with no supported accessories.
      selectedId = null;
      populateAccessoryGrid();
      loading.classList.remove("hidden"); editor.classList.add("hidden");
      loading.textContent = "No adjustable accessories";
      metadataReady = true;
      setStatus("No supported accessories found.", "warning"); return { ok: true, noAccessories: true };
    }
    selectedId = assets.some(asset => asset.id === previousId) ? previousId : assets[0].id;
    // Always reconcile the grid after an authoritative avatar refresh. The ID fingerprint can remain
    // unchanged while ordering, metadata, or thumbnail state has changed.
    populateAccessoryGrid();
    ensureDraft(getAsset());
    loading.classList.add("hidden"); editor.classList.remove("hidden");
    metadataReady = true;
    void loadAssetThumbnails(nextFingerprint, assets.map(asset => asset.id));
    if (result.rulesWarning) setStatus(`Loaded ${assets.length} accessories with read-only requested ranges. Saving is disabled until Roblox's official bounds can be read.`, "warning");
    else if (result.skipped?.length) setStatus(`Loaded ${assets.length} accessories; ${result.skipped.length} item(s) were excluded because Roblox did not return complete rules. See the report.`, "warning");
    else if (changedAvatar) setStatus(`Detected the new outfit and synchronized ${assets.length} supported accessories.`, "success");
    else setStatus(`Loaded ${assets.length} supported accessories and Roblox's current per-type limits.`, "success");
    renderDraft();
    log("success", firstAvatarLoad ? "Initial avatar metadata loaded and slider editor revealed." : changedAvatar ? "Avatar outfit metadata changed and the slider editor was synchronized." : "Avatar metadata refreshed and the existing editor was retained.", {
      supportedAccessoryCount: assets.length, selectedAssetId: selectedId,
      selectedType: getAsset()?.typeName || null, rulesWarning: result.rulesWarning || null,
      skippedAccessories: result.skipped?.length || 0, editorHidden: editor.classList.contains("hidden")
    });
    if (changedAvatar) log("success", "Automatically synchronized after avatar/outfit metadata changed.", { accessoryCount: assets.length, nextFingerprint });
    return { ok: true, firstAvatarLoad, changedAvatar, fingerprint: nextFingerprint };
  }
  async function refreshAvatar(options = {}) {
    // React updates and outfit click handlers can arrive close together. Share
    // one in-flight read so they can never create parallel metadata reloads,
    // duplicate dialogs, or competing writes to the accessory grid.
    if (avatarRefreshPromise) return avatarRefreshPromise;
    const task = refreshAvatarInternal(options);
    avatarRefreshPromise = task;
    try {
      return await task;
    } finally {
      if (avatarRefreshPromise === task) avatarRefreshPromise = null;
    }
  }

  // Slider saves wait their turn in the same queue as equips.
  function fifoPost(type, detail) { window.postMessage({ source: "malliebun-sliders", type, ...detail }, location.origin); }
  async function saveThroughQueue(message) {
    const ticket = `${Date.now()}-${Math.random()}`;
    let listener, timer, queued = false;
    const turn = new Promise(resolve => {
      listener = event => {
        const data = event.data;
        if (event.source !== window || data?.source !== "malliebun-fifo" || data.ticket !== ticket) return;
        if (data.type === "QUEUED") { queued = true; clearTimeout(timer); timer = setTimeout(() => resolve(false), 65000); }
        if (data.type === "LOCKED") resolve(true);
      };
      window.addEventListener("message", listener);
      timer = setTimeout(() => resolve(false), 1000);
      fifoPost("LOCK", { ticket, assetId: message.assetId });
    });
    const locked = await turn;
    clearTimeout(timer);
    window.removeEventListener("message", listener);
    try {
      if (!locked && queued) return { ok: false, error: "An equip is still saving. Try the slider again in a moment." };
      return await send(message);
    } finally { fifoPost("UNLOCK", { ticket }); }
  }

  function discardEvicted(ids) {
    let lost = 0;
    for (const [key, draft] of [...drafts.entries()]) {
      if (!ids.includes(key.slice(key.lastIndexOf(":") + 1))) continue;
      if (hasUnsaved(draft)) lost++;
      drafts.delete(key);
    }
    if (!lost) return;
    bridgeRequest("CLEAR_PREVIEW").catch(() => {});
    const note = document.createElement("div");
    note.setAttribute("role", "status");
    note.textContent = "An item left your 10 accessories, so its unsaved slider changes were discarded.";
    note.style.cssText = "font-size:12px;padding:6px 0";
    shadow.prepend(note);
    setTimeout(() => note.remove(), 8000);
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.source !== "malliebun-fifo") return;
    if (data.type === "CATALOG_THUMBNAILS_MARKED" && data.requestId && catalogCardMarkerRequest) {
      // requestCatalogCardAnnotations owns its own listener; this branch is
      // intentionally informational and keeps the FIFO bridge observable.
    }
    if (data.type === "EVICTED" && shadow) discardEvicted(data.ids);
    if (data.type === "CHANGED" && shadow) {
      if (busy) pendingAvatarRefresh = true;
      else void refreshAvatar({ force: true });
    }
    if (data.type === "LOG") log("warning", data.message);
  });

  async function saveDraft({ fields = null, explicit = false } = {}) {
    const asset = getAsset(), draft = getDraft();
    if (!asset || !draft || busy) return { ok: false, error: "No editable accessory is selected." };
    const changed = fields || dirtyFields(draft);
    if (!changed.length) return { ok: true, noChanges: true };
    busy = true; setStatus("Saving edited fields to Roblox and verifying the result…"); setControlsBusy(true);
    let result;
    try {
      result = await saveThroughQueue({ type: "APPLY_ADJUSTMENT", assetId: asset.id, adjustment: draft.value, dirtyFields: changed });
    } catch (error) { result = { ok: false, error: String(error) }; }
    busy = false; setControlsBusy(false);
    const shouldRefreshAfterSave = pendingAvatarRefresh;
    pendingAvatarRefresh = false;
    if (shouldRefreshAfterSave) void refreshAvatar({ force: true });
    if (!result?.ok) {
      setStatus(result?.error || "Save failed. See the diagnostic report.", "error");
      await reportFailure("An accessory adjustment could not be saved and verified.", { assetId: asset.id, fields: changed, error: result?.error || null, detail: result?.detail || null });
      return result;
    }
    const saved = result.saved;
    draft.baseline = baselineFromAsset(saved);
    // The scale selection intentionally normalizes a nonuniform source to the saved uniform value.
    draft.value = { position: clone(saved.position), rotation: clone(saved.rotation), scale: saved.scale };
    draft.scaleTouched = false; updateDirty(draft);
    assetMap.set(asset.id, saved); assets = assets.map(item => item.id === asset.id ? saved : item);
    setStatus(explicit ? "All edited fields saved and verified." : "Saved on release and verified with Roblox.", "success");
    log("success", "Accessory draft saved and verified.", { assetId: asset.id, fields: changed });
    renderDraft();
    return result;
  }

  function setControlsBusy(disabled) {
    shadow.querySelectorAll("button,select,input").forEach(control => {
      if (control.id !== "preset-tools") control.disabled = disabled;
    });
    if (!disabled) renderDraft();
  }
  function resolveAccessorySwitch(nextId) {
    const previousId = selectedId, draft = getDraft(previousId);
    if (!hasUnsaved(draft)) { commitAccessorySwitch(nextId); return; }
    pendingSwitchId = nextId;
    showDialog("Unsaved accessory changes", "Save this accessory, discard its draft, or keep editing it before switching?", [
      { label: "Save & switch", primary: true, run: async () => { const result = await saveDraft(); if (result.ok) commitAccessorySwitch(pendingSwitchId); else { renderAccessoryGrid(); } } },
      { label: "Discard & switch", run: () => { drafts.set(draftKey(previousId), makeDraft(getAsset(previousId))); renderDraft(); commitAccessorySwitch(pendingSwitchId); } },
      { label: "Keep editing", wide: true, run: () => { renderAccessoryGrid(); } }
    ]);
  }
  function commitAccessorySwitch(id) {
    selectedId = Number(id); ensureDraft(getAsset()); renderAccessoryGrid();
    setStatus(`Editing ${getAsset()?.name || "accessory"}. Slider changes save when released.`);
    renderDraft();
  }

  async function maybeAutoSave() {
    if (!hasUnsaved(getDraft())) return;
    await saveDraft({ explicit: false });
  }
  function beginControlEdit(key) { const draft = getDraft(); if (draft && !dragSnapshots.has(key)) dragSnapshots.set(key, snapshotDraft(draft)); }
  async function finishControlEdit(key) {
    const draft = getDraft();
    if (!draft) return;
    const previous = dragSnapshots.get(key); dragSnapshots.delete(key); pushUndo(draft, previous);
    updateDirty(draft); await maybeAutoSave();
  }

  function valueFromRangePointer(range, clientX) {
    const min = Number(range.min), max = Number(range.max);
    if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return min || 0;
    const rect = range.getBoundingClientRect();
    const thumbRadius = rect.width > 16 ? 6 : 0;
    const trackStart = rect.left + thumbRadius;
    const trackWidth = Math.max(1, rect.width - thumbRadius * 2);
    const ratio = clamp((clientX - trackStart) / trackWidth, 0, 1);
    const raw = min + ratio * (max - min);
    return clamp(round(raw), min, max);
  }

  function bindRangeDrag(range, group, axis, key) {
    let activePointerId = null;
    let suppressChangeUntil = 0;

    const stopNative = event => { event.stopPropagation(); };
    for (const name of ["mousedown", "mousemove", "mouseup", "dragstart", "selectstart"]) {
      range.addEventListener(name, stopNative);
    }
    range.addEventListener("dragstart", event => event.preventDefault());

    range.addEventListener("pointerdown", event => {
      if (range.disabled || (event.pointerType === "mouse" && event.button !== 0)) return;
      event.preventDefault();
      event.stopPropagation();
      range.focus({ preventScroll: true });
      activePointerId = event.pointerId;
      try { range.setPointerCapture(event.pointerId); } catch { /* ignored */ }
      beginControlEdit(key);
      const next = valueFromRangePointer(range, event.clientX);
      range.value = String(next);
      updateOneValue(group, axis, next, "range");
    });

    range.addEventListener("pointermove", event => {
      if (activePointerId !== event.pointerId) return;
      event.preventDefault();
      event.stopPropagation();
      const next = valueFromRangePointer(range, event.clientX);
      if (Number(range.value) !== next) {
        range.value = String(next);
        updateOneValue(group, axis, next, "range");
      }
    });

    const endDrag = event => {
      if (activePointerId !== event.pointerId) return;
      event.stopPropagation();
      activePointerId = null;
      suppressChangeUntil = Date.now() + 120;
      try {
        if (range.hasPointerCapture?.(event.pointerId)) range.releasePointerCapture(event.pointerId);
      } catch { /* ignored */ }
      if (event.type === "pointerup") {
        const next = valueFromRangePointer(range, event.clientX);
        if (Number(range.value) !== next) {
          range.value = String(next);
          updateOneValue(group, axis, next, "range");
        }
      }
      finishControlEdit(key);
    };

    range.addEventListener("pointerup", endDrag);
    range.addEventListener("pointercancel", endDrag);
    range.addEventListener("focus", () => beginControlEdit(key));
    range.addEventListener("input", () => {
      if (activePointerId !== null) return;
      updateOneValue(group, axis, range.value, "range");
    });
    range.addEventListener("change", () => {
      if (activePointerId !== null || Date.now() < suppressChangeUntil) return;
      finishControlEdit(key);
    });
  }

  function bindEvents() {
    for (const row of shadow.querySelectorAll(".axis")) {
      const group = row.dataset.group, axis = row.dataset.axis, key = `${group}.${axis}`;
      const range = row.querySelector("[data-range]");
      const numeric = row.querySelector("[data-number]");
      bindRangeDrag(range, group, axis, key);

      numeric.addEventListener("focus", () => beginControlEdit(key));
      numeric.addEventListener("input", () => updateOneValue(group, axis, numeric.value, "number"));
      numeric.addEventListener("change", () => {
        if (numeric.value !== "" && !validateNumber(Number(numeric.value), getAsset().bounds[group][axis])) renderDraft();
        finishControlEdit(key);
      });
      numeric.addEventListener("keydown", event => {
        if (event.key === "ArrowUp" || event.key === "ArrowDown") {
          event.preventDefault(); beginControlEdit(key);
          const step = 0.01 * (event.shiftKey ? 10 : 1);
          const next = Number(numeric.value) + (event.key === "ArrowUp" ? step : -step);
          numeric.value = fmt(next); updateOneValue(group, axis, next, "number"); finishControlEdit(key);
        }
      });
    }

    const scaleRange = shadow.querySelector("#scale");
    const scaleNumeric = shadow.querySelector("#scale-number");
    bindRangeDrag(scaleRange, "scale", null, "scale");
    scaleNumeric.addEventListener("focus", () => beginControlEdit("scale"));
    scaleNumeric.addEventListener("input", () => updateOneValue("scale", null, scaleNumeric.value, "number"));
    scaleNumeric.addEventListener("change", () => {
      if (scaleNumeric.value !== "" && !validateNumber(Number(scaleNumeric.value), getAsset().bounds.scale)) renderDraft();
      finishControlEdit("scale");
    });
    scaleNumeric.addEventListener("keydown", event => {
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault(); beginControlEdit("scale");
        const step = 0.01 * (event.shiftKey ? 10 : 1);
        const next = Number(scaleNumeric.value) + (event.key === "ArrowUp" ? step : -step);
        scaleNumeric.value = fmt(next); updateOneValue("scale", null, next, "number"); finishControlEdit("scale");
      }
    });

    shadow.querySelector("#accessory-grid").addEventListener("click", event => {
      const tile = event.target.closest(".accessory-tile[data-asset-id]");
      if (!tile || tile.disabled) return;
      resolveAccessorySwitch(Number(tile.dataset.assetId));
    });
    shadow.querySelector("#neutralize").addEventListener("click", () => {
      const asset = getAsset(); if (!asset) return;
      applyDraftValue({ position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: 1 }, true);
      saveDraft();
    });
    shadow.querySelector("#revert").addEventListener("click", () => {
      const asset = getAsset(), draft = getDraft(); if (!asset || !draft) return;
      const previous = snapshotDraft(draft);
      draft.value = { position: clone(draft.baseline.position), rotation: clone(draft.baseline.rotation), scale: draft.baseline.scale };
      draft.scaleTouched = false; pushUndo(draft, previous); updateDirty(draft); renderDraft(); setStatus("Reverted to the last verified Roblox metadata. No save was needed.", "success");
    });
    shadow.querySelector("#undo").addEventListener("click", () => {
      const draft = getDraft(); if (!draft?.undo.length) return;
      draft.redo.push(snapshotDraft(draft)); restoreSnapshot(draft, draft.undo.pop()); renderDraft(); setStatus("Undid the previous adjustment.");
      if (hasUnsaved(draft)) saveDraft();
    });
    shadow.querySelector("#redo").addEventListener("click", () => {
      const draft = getDraft(); if (!draft?.redo.length) return;
      draft.undo.push(snapshotDraft(draft)); restoreSnapshot(draft, draft.redo.pop()); renderDraft(); setStatus("Restored the undone adjustment.");
      if (hasUnsaved(draft)) saveDraft();
    });
    shadow.querySelector("#copy").addEventListener("click", () => { clipboardAdjustment = currentAdjustment(); shadow.querySelector("#paste").disabled = !clipboardAdjustment; setStatus("Copied this accessory's adjustment values.", "success"); });
    shadow.querySelector("#paste").addEventListener("click", () => { if (!clipboardAdjustment) return; applyDraftValue(clipboardAdjustment, true); saveDraft(); });
    shadow.querySelector("#save-preset").addEventListener("click", async () => {
      const name = shadow.querySelector("#preset-name").value.trim();
      if (!name) { setStatus("Enter a preset name first.", "warning"); return; }
      try {
        const result = await send({ type: "SAVE_PRESET", name, adjustment: currentAdjustment() });
        if (!result?.ok) throw new Error(result?.error || "Could not save preset.");
        presets = result.presets; populatePresets(); shadow.querySelector("#preset-name").value = "";
        setStatus(`Saved preset “${name}” locally.`, "success");
      } catch (error) {
        setStatus("Could not save the preset.", "error");
        await reportFailure("Could not save a named preset locally.", { name, error: String(error) });
      }
    });
    shadow.querySelector("#apply-preset").addEventListener("click", () => {
      const preset = presets.find(item => item.id === shadow.querySelector("#preset-select").value);
      if (!preset) { setStatus("Choose a saved preset first.", "warning"); return; }
      applyDraftValue(preset.adjustment, true); saveDraft();
    });
    shadow.querySelector("#delete-preset").addEventListener("click", async () => {
      const id = shadow.querySelector("#preset-select").value; if (!id) return;
      try {
        const result = await send({ type: "DELETE_PRESET", id });
        if (!result?.ok) throw new Error(result?.error || "Preset deletion failed.");
        presets = result.presets || []; populatePresets(); setStatus("Preset deleted.", "success");
      } catch (error) { setStatus("Could not delete the preset.", "error"); await reportFailure("Could not delete a named preset locally.", { id, error: String(error) }); }
    });
    shadow.querySelector("#preset-select").addEventListener("change", event => { shadow.querySelector("#delete-preset").disabled = !event.target.value; });
  }

  function hostIsInMountedPosition() {
    if (!host?.isConnected || !mountedAnchor?.isConnected) return false;
    if (placementIsAfterSibling(mountStrategy)) return mountedAnchor.nextElementSibling === host;
    return host.parentElement === mountedAnchor;
  }

  function isRefreshNoticeMutation(record) {
    const textOf = node => {
      if (!node) return "";
      const value = node.nodeType === Node.TEXT_NODE ? node.nodeValue : node.textContent;
      return String(value || "").replace(/\s+/g, " ").trim().slice(0, 260);
    };
    const nodes = [record.target, ...(record.addedNodes || []), ...(record.removedNodes || [])];
    return nodes.some(node => {
      const text = textOf(node);
      return text.length >= 25 && text.length <= 260 && /avatar/i.test(text) && /loading/i.test(text) && /correctly/i.test(text) && /refresh/i.test(text);
    });
  }

  function mount(canvas) {
    if (!canvas?.isConnected) return;

    // Keep the first valid mount stable. Recomputing an ancestor from live
    // dimensions after appending the host caused a 600px/1347px anchor toggle,
    // which then generated its own mutations and re-mounted the host forever.
    if (host?.isConnected && mountedCanvas === canvas && hostIsInMountedPosition()) {
      if (!refreshNoticeNeedsCheck) return;
      refreshNoticeNeedsCheck = false;
      if (mountStrategy !== "after-refresh-line") {
        const notice = findRefreshNotice();
        if (notice?.parentElement && notice.nextElementSibling !== host) {
          const clipping = clippingAncestor(notice.parentElement);
          const target = clipping && clipping.parentElement && !hasClippingAncestor(clipping.parentElement)
            ? { anchor: clipping, strategy: "after-preview-clip" }
            : { anchor: notice, strategy: "after-refresh-line" };
          mountedAnchor = target.anchor;
          mountStrategy = target.strategy;
          placeHost(target);
          if (metadataReady) verifyHostPlacement(canvas);
          log("info", "Accessory controls moved once below Roblox's refresh notice.", { strategy: mountStrategy, anchorTag: mountedAnchor.tagName });
        }
      }
      return;
    }

    let target;
    if (host?.isConnected && mountedCanvas === canvas && mountedAnchor?.isConnected) {
      // Roblox may move siblings around the preview. Reattach to the remembered
      // stable anchor rather than selecting a new one from changed dimensions.
      target = { anchor: mountedAnchor, strategy: mountStrategy };
    } else {
      target = chooseMountTarget(canvas);
    }
    const anchor = target.anchor;
    const changedPlacement = !hostIsInMountedPosition() || mountedAnchor !== anchor || mountStrategy !== target.strategy || mountedCanvas !== canvas;
    if (!host) makeHost();
    try {
      applyHostFlowStyles();
      mountedAnchor = anchor;
      mountedCanvas = canvas;
      mountStrategy = target.strategy;
      if (!hostIsInMountedPosition()) placeHost(target);

      if (changedPlacement) {
        log("info", "Accessory control host inserted at a stable normal-flow location.", {
          canvas: CANVAS_SELECTOR, strategy: target.strategy, anchorTag: anchor.tagName,
          anchorWidth: Math.round(anchor.getBoundingClientRect().width), anchorHeight: Math.round(anchor.getBoundingClientRect().height),
          refreshLineFound: placementIsAfterSibling(target.strategy)
        });
      }

      if (!presetsLoaded) {
        presetsLoaded = true;
        loadPresetList();
      }
      startAutoSync();
      if (!initialLoadStarted) {
        initialLoadStarted = true;
        refreshAvatar({ force: true }).finally(() => verifyHostPlacement(canvas));
      } else if (changedPlacement && assets.length) {
        verifyHostPlacement(canvas);
      }
    } catch (error) {
      log("error", "Could not inject accessory controls into the Roblox avatar preview column.", { error: String(error), canvas: CANVAS_SELECTOR, page: location.href });
      send({ type: "OPEN_REPORT", forceNew: true }).catch(() => {});
    }
  }

  function handleAvatarRoutePopstate() { scheduleAvatarSync(0); }

  function startAutoSync() {
    if (autoSyncStarted) return;
    autoSyncStarted = true;
    // Saved-outfit changes are synchronized from the native avatar PATCH
    // completion event. Do not watch outfit clicks or poll the page: Roblox
    // owns the outfit action, and the extension observes only its result.
    window.addEventListener("popstate", handleAvatarRoutePopstate);
  }

  function scheduleAvatarSync(delay = 700) {
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (!isAvatarPage() || !host?.isConnected || busy) return;
      const now = Date.now();
      if (now - lastSyncStartedAt < 2500) return;
      lastSyncStartedAt = now;
      refreshAvatar();
    }, delay);
  }

  function removeHost() {
    if (host?.isConnected) host.remove();
    mountedAnchor = null; mountedCanvas = null;
    initialLoadStarted = false;
    metadataReady = false;
    previewRevision++;
    if (previewFrame != null) { cancelAnimationFrame(previewFrame); previewFrame = null; }
    if (mountVerificationFrame != null) { cancelAnimationFrame(mountVerificationFrame); mountVerificationFrame = null; }
    mountStrategy = "unmounted";
    bridgeRequest("CLEAR_PREVIEW").catch(() => {});
    if (missingCanvasTimer) { clearTimeout(missingCanvasTimer); missingCanvasTimer = null; }
    if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
    if (autoSyncStarted) {
      window.removeEventListener("popstate", handleAvatarRoutePopstate);
      autoSyncStarted = false;
    }
  }
  function scheduleScan() { if (scanTimer) clearTimeout(scanTimer); scanTimer = setTimeout(scan, 350); }
  function scan() {
    const route = location.pathname;
    if (route !== currentRoute) { currentRoute = route; warnedCanvasForRoute = false; }
    if (!isAvatarPage()) { removeHost(); return; }
    const canvas = getCanvas();
    if (canvas) {
      if (missingCanvasTimer) { clearTimeout(missingCanvasTimer); missingCanvasTimer = null; }
      mount(canvas); return;
    }
    if (!missingCanvasTimer && !warnedCanvasForRoute) {
      missingCanvasTimer = setTimeout(() => {
        if (!getCanvas() && isAvatarPage() && !warnedCanvasForRoute) {
          warnedCanvasForRoute = true;
          reportFailure("Could not find the Roblox avatar preview canvas.", { expectedSelector: CANVAS_SELECTOR, currentUrl: location.href });
        }
      }, 20000);
    }
  }

  browser.runtime.onMessage.addListener(message => {
    if (message?.type !== "RETRY_ASSET_THUMBNAILS") return undefined;
    thumbnailPermissionBlocked = false;
    lastThumbnailRetryAt = 0;
    nextThumbnailRetryAt = 0;
    thumbnailRetryDelayMs = 15000;
    lastThumbnailWarningSignature = "";
    lastThumbnailReportSignature = "";
    scheduleCatalogThumbnailScan("manual-thumbnail-retry");
    if (metadataReady && assets.length && avatarFingerprint) {
      void loadAssetThumbnails(avatarFingerprint, assets.map(asset => asset.id));
    }
    return Promise.resolve({ ok: true });
  });

  window.addEventListener("message", event => {
    if (event.source === window && event.origin === location.origin && event.data?.source === "mallies-sliders-page" && event.data.type === "BRIDGE_READY") {
      bridgeReady = true;
      setPreviewStatus("bridge ready · locating accessory");
      if (selectedId != null) updateLivePreview();
    }
  });
  window.addEventListener("error", event => {
    let prefix = ""; try { prefix = browser.runtime.getURL(""); } catch { return; }
    if (event.filename?.startsWith(prefix)) {
      log("error", "An uncaught malliebun's-accessories script error occurred.", { message: event.message, filename: event.filename, line: event.lineno || null, column: event.colno || null });
      send({ type: "OPEN_REPORT", forceNew: true }).catch(() => {});
    }
  });
  window.addEventListener("unhandledrejection", event => {
    const reason = String(event.reason?.stack || event.reason || "Unknown promise rejection");
    if (reason.includes("content.js") || reason.includes("mallies-sliders")) {
      log("error", "An unhandled malliebun's-accessories promise rejection occurred.", { reason: reason.slice(0, 1800) });
      send({ type: "OPEN_REPORT", forceNew: true }).catch(() => {});
    }
  });

  function mutationContainsCanvasOrRefreshNotice(record) {
    // A detached host must be restored even when React removed its containing
    // subtree. Check this before filtering our own direct insertion/removal.
    if (host && !host.isConnected) return true;
    if (isExtensionOwnedMutation(record)) return false;
    if (!host?.isConnected || !mountedCanvas?.isConnected || getCanvas() !== mountedCanvas || !mountedAnchor?.isConnected) return true;

    if (record.type === "childList") {
      const changedNodes = [...(record.addedNodes || []), ...(record.removedNodes || [])];
      for (const node of changedNodes) {
        if (!node || node === host || host.contains?.(node)) continue;
        // Respond only when the actual canvas (or its containing subtree) is
        // added/removed. A sibling React repaint inside a parent that happens
        // to contain the canvas is not an avatar change and must be ignored.
        if (node === mountedCanvas || (node.nodeType === 1 && node.contains?.(mountedCanvas))) return true;
        if (node.nodeType === 1 && (node.matches?.(CANVAS_SELECTOR) || node.querySelector?.(CANVAS_SELECTOR))) return true;
      }
    }
    if (record.type === "attributes" && (record.target === mountedCanvas || record.target === mountedAnchor)) return true;
    if (isRefreshNoticeMutation(record)) {
      refreshNoticeNeedsCheck = true;
      return true;
    }
    return false;
  }

  startCatalogThumbnailObserver();

  const observer = new MutationObserver(records => {
    if (records.some(mutationContainsCanvasOrRefreshNotice)) scheduleScan();
  });
  observer.observe(document.documentElement, {
    childList: true, subtree: true, characterData: true,
    attributes: true, attributeFilter: ["class", "style", "hidden", "aria-hidden"]
  });
  window.addEventListener("popstate", scheduleScan);
  window.addEventListener("pageshow", scheduleScan);
  let extensionVersion = "unknown";
  try { extensionVersion = browser.runtime.getManifest()?.version || extensionVersion; } catch { /* Diagnostics remain optional. */ }
  log("info", "malliebun's-accessories avatar-page integration started.", { version: extensionVersion, route: location.pathname, previewSelector: CANVAS_SELECTOR });
  scheduleScan();
})();
