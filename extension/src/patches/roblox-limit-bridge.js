(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const TARGET_LIMIT = S.MAX_ACCESSORIES || 10;
  const ROOT_SELECTOR = "#avatar-react-container";
  const PATCH_COOLDOWN_MS = 1000;
  const PATCH_COOLDOWN_AFTER_MS = 10000;
  const MAX_RETRIES = 50;
  const RETRY_BASE_MS = 200;
  const RETRY_MAX_MS = 5000;
  const RETRY_BACKOFF = 1.5;

  let observer = null;
  let queued = false;
  let stopped = false;
  let retryTimer = null;
  let retryCount = 0;
  let lastPatchTime = 0;
  let _cachedRoot = null;
  let _cachedRootValid = false;
  let _fullyPatched = false;
  let _serviceWatcher = null;
  let _servicePatch = null;
  const _patchedServices = new WeakMap();

  function fiberKey(node) {
    return Object.keys(node).find(key =>
      key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")
    );
  }

  function patchWearableTypes(wearableAssetTypes) {
    if (!wearableAssetTypes || typeof wearableAssetTypes !== "object") return 0;
    let patched = 0;
    for (const entry of Object.values(wearableAssetTypes)) {
      if (!entry || typeof entry !== "object") continue;
      const typeId = Number(entry.id);
      if (!(S.ACCESSORY_TYPE_IDS || []).includes(typeId)) continue;
      if (typeof entry.maxNumber === "number" && entry.maxNumber < TARGET_LIMIT) {
        entry.maxNumber = TARGET_LIMIT;
        patched++;
      }
    }
    return patched;
  }

  function patchHookLimitMaps(fiber) {
    let patched = 0;
    let hook = fiber.memoizedState;
    let hookCount = 0;
    while (hook && hookCount++ < 20) {
      const queue = hook.queue;
      const state = queue?.lastRenderedState;
      patched += patchWearableTypes(state);
      hook = hook.next;
    }
    return patched;
  }

  function patchFiberTree(rootFiber) {
    const visited = new WeakSet();
    const queue = [rootFiber];
    let queueIndex = 0;
    let patched = 0;
    while (queueIndex < queue.length) {
      const fiber = queue[queueIndex++];
      if (!fiber || visited.has(fiber)) continue;
      visited.add(fiber);

      const props = fiber.memoizedProps || fiber.pendingProps;
      const rules = props?.value?.avatarRules;
      patched += patchWearableTypes(rules?.wearableAssetTypes);
      patched += patchHookLimitMaps(fiber);

      if (fiber.child) queue.push(fiber.child);
      if (fiber.sibling) queue.push(fiber.sibling);
    }
    return patched;
  }

  function findFiberRoot() {
    if (_cachedRootValid && _cachedRoot) {
      try {
        let test = _cachedRoot;
        let depth = 0;
        while (test.return && depth < 50) { test = test.return; depth++; }
        if (depth === 0 && test === _cachedRoot) return _cachedRoot;
        _cachedRootValid = false;
        _cachedRoot = null;
      } catch {
        _cachedRootValid = false;
        _cachedRoot = null;
      }
    }

    const container = document.querySelector(ROOT_SELECTOR);
    if (!container) return null;

    const containerKey = fiberKey(container);
    if (containerKey && container[containerKey]) {
      let fiber = container[containerKey];
      let fiberReturnDepth = 0;
      while (fiber.return && fiberReturnDepth++ < 50) fiber = fiber.return;
      _cachedRoot = fiber;
      _cachedRootValid = true;
      return fiber;
    }

    const candidates = container.querySelectorAll("*");
    for (const el of candidates) {
      const k = fiberKey(el);
      if (k && el[k]) {
        let fiber = el[k];
        let fiberReturnDepth = 0;
        while (fiber.return && fiberReturnDepth++ < 50) fiber = fiber.return;
        _cachedRoot = fiber;
        _cachedRootValid = true;
        return fiber;
      }
    }

    _cachedRootValid = false;
    _cachedRoot = null;
    return null;
  }

  function patchRobloxAccessoryLimits() {
    if (stopped) return 0;

    const rootFiber = findFiberRoot();
    if (!rootFiber) {
      S.clientLimitBridgeStatus = "waiting for Avatar Editor";
      scheduleRetry();
      return 0;
    }

    const patched = patchFiberTree(rootFiber);
    S.clientLimitBridgeStatus = "connected";
    S.clientLimitBridgePatched = (S.clientLimitBridgePatched || 0) + patched;
    if (patched > 0) retryCount = 0;

    if (patched > 0) {
      _fullyPatched = true;
      S.clientLimitsPatched = true;
      lastPatchTime = Date.now();
      S.log(`[limit-bridge] Raised ${patched} Roblox accessory limit entries to ${TARGET_LIMIT}.`);
    } else {
      lastPatchTime = Date.now();
      if (patched === 0 && _fullyPatched) {
        _cachedRootValid = false;
        _cachedRoot = null;
      }
    }

    return patched;
  }

  function scheduleRetry() {
    if (stopped || retryTimer != null) return;
    if (retryCount >= MAX_RETRIES) retryCount = 0;
    retryCount++;
    const delay = Math.min(RETRY_BASE_MS * Math.pow(RETRY_BACKOFF, retryCount - 1), RETRY_MAX_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (!stopped) patchRobloxAccessoryLimits();
    }, delay);
  }

  function schedulePatch() {
    if (queued || stopped) return;
    const cooldown = _fullyPatched ? PATCH_COOLDOWN_AFTER_MS : PATCH_COOLDOWN_MS;
    const elapsed = Date.now() - lastPatchTime;
    if (elapsed < cooldown) {
      if (retryTimer == null) {
        retryTimer = setTimeout(() => { retryTimer = null; schedulePatch(); }, cooldown - elapsed + 50);
      }
      return;
    }
    queued = true;
    queueMicrotask(() => {
      queued = false;
      patchRobloxAccessoryLimits();
    });
  }

  function start() {
    schedulePatch();
    observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        const t = m.target;
        if (t?.id === "bun-fifo-panel" || t?.id === "bun-open-report" || t?.id === "bun-worn-badge-style") return;
        if (t?.closest?.("#bun-fifo-panel, #bun-open-report")) return;
      }
      schedulePatch();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    interceptAvatarAccoutrementService();
  }

  function _patchService(svc) {
    if (!svc || typeof svc !== "object" || _patchedServices.has(svc)) return false;
    const original = svc.getAdvancedAccessoryLimit;
    if (typeof original !== "function") return false;

    const ownDescriptor = Object.getOwnPropertyDescriptor(svc, "getAdvancedAccessoryLimit");
    const wrapper = function(typeId) {
      const tid = Number(typeId);
      if ((S.ACCESSORY_TYPE_IDS || []).includes(tid)) return TARGET_LIMIT;
      return Reflect.apply(original, this, arguments);
    };

    try {
      // Preserve a data descriptor when Roblox exposes one. An accessor
      // descriptor cannot legally be combined with `value`; in that case use
      // a safe own data property only when the property is configurable.
      let descriptor;
      if (ownDescriptor && Object.prototype.hasOwnProperty.call(ownDescriptor, "value")) {
        descriptor = { ...ownDescriptor, value: wrapper };
      } else if (ownDescriptor?.configurable === false) {
        throw new Error("getAdvancedAccessoryLimit is a non-configurable accessor; refusing an unsafe patch.");
      } else {
        descriptor = {
          configurable: ownDescriptor?.configurable ?? true,
          enumerable: ownDescriptor?.enumerable ?? false,
          writable: true,
          value: wrapper,
        };
      }
      Object.defineProperty(svc, "getAdvancedAccessoryLimit", descriptor);
      _servicePatch = { service: svc, wrapper, ownDescriptor };
      _patchedServices.set(svc, true);
      S.log("[limit-bridge] Patched AvatarAccoutrementService.getAdvancedAccessoryLimit.");
      return true;
    } catch (error) {
      S.warn("[limit-bridge] Could not safely patch AvatarAccoutrementService:", error?.message || error);
      return false;
    }
  }

  function _watchRobloxService() {
    const svc = window.Roblox?.AvatarAccoutrementService;
    return _patchService(svc);
  }

  function interceptAvatarAccoutrementService() {
    _watchRobloxService();
    if (_serviceWatcher || _servicePatch) return;
    _serviceWatcher = setInterval(() => {
      if (stopped) {
        clearInterval(_serviceWatcher);
        _serviceWatcher = null;
        return;
      }
      if (_watchRobloxService()) {
        clearInterval(_serviceWatcher);
        _serviceWatcher = null;
      }
    }, 1500);
  }

  function restoreAvatarAccoutrementService() {
    const patch = _servicePatch;
    _servicePatch = null;
    if (!patch) return;
    const { service, wrapper, ownDescriptor } = patch;
    try {
      if (service.getAdvancedAccessoryLimit !== wrapper) return;
      if (ownDescriptor) Object.defineProperty(service, "getAdvancedAccessoryLimit", ownDescriptor);
      else delete service.getAdvancedAccessoryLimit;
    } catch (error) {
      S.warn("[limit-bridge] Could not restore AvatarAccoutrementService:", error?.message || error);
    }
  }

  Object.assign(S, {
    patchRobloxAccessoryLimits,
    stopClientLimitBridge() {
      stopped = true;
      if (retryTimer != null) { clearTimeout(retryTimer); retryTimer = null; }
      if (_serviceWatcher) { clearInterval(_serviceWatcher); _serviceWatcher = null; }
      observer?.disconnect();
      observer = null;
      _cachedRoot = null;
      _cachedRootValid = false;
      _fullyPatched = false;
      restoreAvatarAccoutrementService();
    }
  });

  start();
})();
