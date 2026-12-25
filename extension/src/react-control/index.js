(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  let _initialized = false;
  let _unsubscribe = null;
  let _stopped = false;
  let _pendingDomReady = null;
  let _initializeTimer = null;

  function _healthCheck() {
    const problems = [];
    if (!S.AvatarState) problems.push("AvatarState missing");
    if (!S.cardLocator) problems.push("cardLocator missing (module crashed at load?)");
    else if (S.cardLocator.isCssInjected && !S.cardLocator.isCssInjected()) {
      problems.push("card-locator CSS not injected (shadow/native-hide styles inactive)");
    }
    if (!document.getElementById("bun-card-locator-style")) {
      problems.push("card-locator <style> element not in DOM");
    }
    if (!S.domEnforcer?.hasObserver?.()) problems.push("dom-enforcer observer not running");
    if (!S.updateWornBadges) problems.push("worn-badge module missing");
    if (problems.length) {
      for (const p of problems) S.warn("[react-control] HEALTH: " + p);
    } else {
      S.log("[react-control] Health check passed");
    }
    return problems.length === 0;
  }

  function initialize() {
    if (_initialized) return;

    try {
      S.domEnforcer.start();
    } catch (e) {
      S.warn("[react-control] domEnforcer.start() failed:", e?.message);
    }

    _initialized = true;
    _healthCheck();

    if (S.AvatarState && S.AvatarState.getServerAssets()?.length > 0) {
      S.log(
        "[react-control] Initialized: " + (S.AvatarState.getWornIds()?.size ?? 0) + " items in worn set"
      );
    } else {
      S.log("[react-control] Initialized: waiting for baseline (no assets yet)");
    }
  }

  function _hookSetCurrentAssets() {
    if (S.AvatarState) {
      _unsubscribe = S.AvatarState.subscribe(() => {
        if (!_initialized || _stopped) return;
        try { requestAnimationFrame(() => { if (!_stopped) S.domEnforcer.forceEnforce(); }); } catch {}
      });
    }
  }

  function stop() {
    _stopped = true;
    _initialized = false;
    if (_pendingDomReady) {
      document.removeEventListener("DOMContentLoaded", _pendingDomReady);
      _pendingDomReady = null;
    }
    if (_initializeTimer != null) {
      clearTimeout(_initializeTimer);
      _initializeTimer = null;
    }
    try {
      if (_unsubscribe) { _unsubscribe(); _unsubscribe = null; }
      if (typeof S.domEnforcer?.stop === "function") S.domEnforcer.stop();
    } catch (e) { S.warn("[react-control] stop error:", e?.message); }
    S.log("[react-control] Stopped");
  }

  S.stopReactControl = stop;
  Object.defineProperty(S, "reactControlInitialized", {
    get() { return _initialized; },
    enumerable: true,
    configurable: true,
  });

  _hookSetCurrentAssets();

  if (document.readyState === "loading") {
    _pendingDomReady = () => {
      _pendingDomReady = null;
      if (!_stopped) initialize();
    };
    document.addEventListener("DOMContentLoaded", _pendingDomReady, { once: true });
  } else {
    _initializeTimer = setTimeout(() => {
      _initializeTimer = null;
      if (!_stopped) initialize();
    }, 100);
  }

  S.log("[react-control] Module loaded, awaiting DOM ready");
})();
