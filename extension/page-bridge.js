/* Runs in Roblox's page world. It only touches the existing preview when a unique accessory match is found. */
(() => {
  "use strict";
  if (window.__malliesSlidersBridgeInstalled) return;
  Object.defineProperty(window, "__malliesSlidersBridgeInstalled", { value: true, configurable: false });

  const CANVAS_SELECTOR = 'canvas[data-engine="three.js r137"]';
  const baseTransforms = new WeakMap();
  const trackedObjects = new Map();
  let cachedScene = null;
  let cachedAt = 0;
  let highlighted = null;
  let highlightHelper = null;

  function safePost(message) {
    window.postMessage({ source: "mallies-sliders-page", ...message }, location.origin);
  }

  function isObject(value) { return value !== null && (typeof value === "object" || typeof value === "function"); }
  function objectLooksLikeScene(value) { return isObject(value) && value.isScene === true && typeof value.traverse === "function"; }

  function pushFiberContents(fiber, seeds, depth = 0) {
    if (!fiber || typeof fiber !== "object") return;
    for (const key of ["stateNode", "memoizedProps", "pendingProps", "ref", "updateQueue"]) {
      try {
        const val = fiber[key];
        if (isObject(val)) seeds.push(val);
        if (val && typeof val === "object" && "current" in val && isObject(val.current)) seeds.push(val.current);
      } catch { /* ignored */ }
    }
    try {
      let hook = fiber.memoizedState;
      let hookSteps = 0;
      while (hook && typeof hook === "object" && hookSteps++ < 40) {
        if (isObject(hook.memoizedState)) {
          seeds.push(hook.memoizedState);
          if ("current" in hook.memoizedState && isObject(hook.memoizedState.current)) {
            seeds.push(hook.memoizedState.current);
          }
        }
        hook = hook.next;
      }
    } catch { /* ignored */ }
    if (depth < 3) {
      try { if (fiber.child) pushFiberContents(fiber.child, seeds, depth + 1); } catch { /* ignored */ }
      try { if (depth > 0 && fiber.sibling) pushFiberContents(fiber.sibling, seeds, depth + 1); } catch { /* ignored */ }
    }
  }

  function collectFiberSeeds(canvas) {
    const seeds = [];
    if (!canvas) return seeds;
    for (const key of Object.getOwnPropertyNames(canvas)) {
      if (/^__react(Fiber|Props|Container|Internal)/.test(key)) {
        try { seeds.push(canvas[key]); } catch { /* inaccessible framework property */ }
      }
    }
    let node = seeds.find(item => item && typeof item === "object" && ("return" in item || "child" in item));
    let depth = 0;
    while (node && depth++ < 40) {
      pushFiberContents(node, seeds, 0);
      node = node.return;
    }
    return seeds;
  }

  function findScene() {
    if (cachedScene && Date.now() - cachedAt < 2500) return cachedScene;
    const canvas = document.querySelector(CANVAS_SELECTOR);
    if (!canvas) return null;
    const queue = collectFiberSeeds(canvas);
    const names = Object.getOwnPropertyNames(window).filter(name => /three|scene|viewer|preview|renderer|avatar/i.test(name)).slice(0, 250);
    for (const name of names) {
      try { queue.push(window[name]); } catch { /* ignored */ }
    }
    const seen = new WeakSet();
    let inspected = 0;
    while (queue.length && inspected < 20000) {
      const value = queue.shift();
      if (!isObject(value) || seen.has(value)) continue;
      seen.add(value); inspected++;
      if (objectLooksLikeScene(value)) {
        cachedScene = value; cachedAt = Date.now(); return value;
      }
      if (value.nodeType || value === window || value === document || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) continue;
      if (typeof WebGLRenderingContext !== "undefined" && value instanceof WebGLRenderingContext) continue;
      if (typeof WebGL2RenderingContext !== "undefined" && value instanceof WebGL2RenderingContext) continue;
      let keys;
      try { keys = Object.keys(value).slice(0, 80); } catch { continue; }
      for (const key of keys) {
        if (/^(__react|_react|return$|alternate$|sibling$|_owner$|_debug|ownerDocument|parentNode|parentElement|children$|childNodes$|window$|document$|context$|_context$|attributes$|array$|index$)/i.test(key)) continue;
        try {
          const child = value[key];
          if (isObject(child)) queue.push(child);
        } catch { /* getters can throw on framework internals */ }
      }
    }
    cachedScene = null; cachedAt = Date.now();
    return null;
  }

  function valueContainsId(value, assetId, depth = 0) {
    if (!isObject(value) || depth > 3) return false;
    const idStr = String(assetId);
    for (const key of ["assetId", "AssetId", "id", "Id", "assetID", "AssetID", "asset_id", "catalogAssetId", "itemId", "targetId", "accessoryId"]) {
      try { if (String(value[key]) === idStr) return true; } catch { /* ignored */ }
    }
    if (depth < 3) {
      for (const key of ["asset", "metadata", "userData", "data", "props", "config", "info", "item"]) {
        try { if (valueContainsId(value[key], assetId, depth + 1)) return true; } catch { /* ignored */ }
      }
    }
    return false;
  }

  function isDescendantOf(object, ancestor) {
    let parent = object?.parent;
    while (parent) { if (parent === ancestor) return true; parent = parent.parent; }
    return false;
  }
  function findAccessory(scene, assetId, assetName) {
    const matches = [];
    const idStr = String(assetId);
    scene.traverse(object => {
      const nameMatch = typeof object.name === "string" && object.name.includes(idStr);
      const metadataMatch = valueContainsId(object.userData, assetId) || valueContainsId(object, assetId);
      if ((nameMatch || metadataMatch) && object !== scene && object.position && object.rotation && object.scale) matches.push(object);
    });
    if (matches.length) {
      const roots = matches.filter(candidate => !matches.some(other => other !== candidate && isDescendantOf(candidate, other)));
      if (roots.length === 1) return roots[0];
      const exact = roots.filter(object => object.name === idStr || object.name === `Accessory_${idStr}`);
      return exact.length === 1 ? exact[0] : null;
    }
    const normalize = s => String(s || "").replace(/^accessory[_\s-]+/i, "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
    const normalizedName = normalize(assetName);
    if (!normalizedName) return null;
    const nameMatches = [];
    scene.traverse(object => {
      if (object !== scene && object.position && object.rotation && object.scale && typeof object.name === "string" && normalize(object.name) === normalizedName) {
        nameMatches.push(object);
      }
    });
    if (!nameMatches.length) return null;
    const nameRoots = nameMatches.filter(candidate => !nameMatches.some(other => other !== candidate && isDescendantOf(candidate, other)));
    return nameRoots.length === 1 ? nameRoots[0] : null;
  }

  function cloneVector(vector) { return { x: vector.x, y: vector.y, z: vector.z }; }
  function getBaseline(object, assetId, original) {
    let entry = baseTransforms.get(object);
    const metadataSignature = JSON.stringify({ position: original.position, rotation: original.rotation, scaleVector: original.scaleVector });
    if (!entry || entry.assetId !== assetId || entry.metadataSignature !== metadataSignature) {
      entry = {
        assetId, metadataSignature,
        position: cloneVector(object.position),
        rotation: { x: object.rotation.x, y: object.rotation.y, z: object.rotation.z },
        scale: cloneVector(object.scale),
        metadata: original
      };
      baseTransforms.set(object, entry);
      trackedObjects.set(assetId, { object, entry });
    }
    return entry;
  }

  function restoreAllPreviews() {
    for (const { object, entry } of trackedObjects.values()) {
      try {
        object.position.set(entry.position.x, entry.position.y, entry.position.z);
        object.rotation.set(entry.rotation.x, entry.rotation.y, entry.rotation.z, object.rotation.order);
        object.scale.set(entry.scale.x, entry.scale.y, entry.scale.z);
        object.updateMatrixWorld?.(true);
      } catch { /* the Roblox scene may have disposed this object already */ }
    }
    trackedObjects.clear();
    clearHighlight();
  }

  function clearHighlight() {
    if (highlightHelper?.parent) highlightHelper.parent.remove(highlightHelper);
    if (highlightHelper?.geometry?.dispose) highlightHelper.geometry.dispose();
    if (highlightHelper?.material?.dispose) highlightHelper.material.dispose();
    highlightHelper = null;
    highlighted = null;
  }

  function setHighlight(object, scene, enabled) {
    if (!enabled) { clearHighlight(); return false; }
    if (highlighted === object && highlightHelper) { highlightHelper.update?.(); return true; }
    clearHighlight();
    const THREE = window.THREE;
    if (!THREE || typeof THREE.BoxHelper !== "function") return false;
    try {
      highlightHelper = new THREE.BoxHelper(object, 0xd9a09a);
      scene.add(highlightHelper);
      highlighted = object;
      return true;
    } catch { clearHighlight(); return false; }
  }

  function applyPreview(payload) {
    const scene = findScene();
    if (!scene) return { ok: false, status: "scene-unavailable", reason: "Could not locate Roblox's Three.js scene through the preview component references." };
    const object = findAccessory(scene, payload.assetId, payload.assetName);
    if (!object) return { ok: false, status: "accessory-unmatched", reason: "The preview scene was found, but no object could be matched uniquely to this accessory asset ID." };

    const original = payload.original || {};
    const draft = payload.adjustment || {};
    const base = getBaseline(object, Number(payload.assetId), original);
    const basePosition = original.position || { x: 0, y: 0, z: 0 };
    const baseRotation = original.rotation || { x: 0, y: 0, z: 0 };
    const baseScale = original.scaleVector || { x: 1, y: 1, z: 1 };
    const position = draft.position || basePosition;
    const rotation = draft.rotation || baseRotation;
    const scale = Number(draft.scale ?? 1);
    const normalizeScale = payload.normalizeScale === true;

    object.position.set(
      base.position.x + (Number(position.x) - Number(basePosition.x)),
      base.position.y + (Number(position.y) - Number(basePosition.y)),
      base.position.z + (Number(position.z) - Number(basePosition.z))
    );
    // Roblox adjustment metadata is passed through unchanged by the controls.
    // Three.js Euler angles are radians, so only the renderer boundary converts degrees to radians.
    const toRadians = value => Number(value) * Math.PI / 180;
    object.rotation.set(
      base.rotation.x + toRadians(Number(rotation.x) - Number(baseRotation.x)),
      base.rotation.y + toRadians(Number(rotation.y) - Number(baseRotation.y)),
      base.rotation.z + toRadians(Number(rotation.z) - Number(baseRotation.z)),
      object.rotation.order
    );
    if (normalizeScale) {
      const ratio = axis => {
        const denominator = Number(baseScale[axis]);
        return denominator && Number.isFinite(denominator) ? scale / denominator : scale;
      };
      object.scale.set(base.scale.x * ratio("x"), base.scale.y * ratio("y"), base.scale.z * ratio("z"));
    } else {
      object.scale.set(base.scale.x, base.scale.y, base.scale.z);
    }
    object.updateMatrixWorld?.(true);
    const highlightedOk = setHighlight(object, scene, payload.highlight !== false);
    return { ok: true, status: "preview-applied", highlighted: highlightedOk, objectName: String(object.name || "(unnamed preview object)") };
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || data.source !== "mallies-sliders-content") return;
    if (data.type === "THUMBNAIL_DIAGNOSTIC") {
      const payload = data.payload && typeof data.payload === "object" ? data.payload : {};
      const level = ["error", "warning", "info"].includes(payload.level) ? payload.level : "error";
      const label = `[malliebun's-accessories][THUMBNAIL ${level.toUpperCase()}]`;
      const message = `${label} ${String(payload.message || "Thumbnail diagnostic")}`;
      try {
        const write = level === "error" ? console.error : level === "warning" ? console.warn : console.info;
        write.call(console, message, payload);
      } catch { /* The page console is diagnostic-only. */ }
    } else if (data.type === "PREVIEW_ADJUSTMENT") {
      try {
        const result = applyPreview(data.payload || {});
        safePost({ type: "PREVIEW_RESULT", requestId: data.requestId, result });
      } catch (error) {
        safePost({ type: "PREVIEW_RESULT", requestId: data.requestId, result: { ok: false, status: "preview-error", reason: String(error) } });
      }
    } else if (data.type === "CLEAR_PREVIEW") {
      restoreAllPreviews();
      safePost({ type: "PREVIEW_RESULT", requestId: data.requestId, result: { ok: true, status: "preview-cleared" } });
    }
  });

  safePost({ type: "BRIDGE_READY" });
})();
