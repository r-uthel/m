/* page-protection.js — Safety guards for invasive operations
 * Ensures the extension cannot break the Roblox UI.
 * Load order: 0 (before state.js via content.js, or first in src/)
 *
 * Provides:
 *  - safeGuard(fn, label) — wraps any function in try/catch with logging
 *  - detectNavigation(callback) — fires on SPA route changes
 *  - isAvatarEditorPage() — checks if current page is Avatar Editor
 *  - safeDefineProperty(obj, prop, desc, label) — Object.defineProperty with fallback
 */
(function () {
  "use strict";

  var S = window.__bun || {};
  if (!window.__bun) window.__bun = S;

  var AVATAR_EDITOR_PATTERN = /\/my\/avatar|\/catalog|\/avatar/;

  function _log(level, msg) {
    var prefix = "[bun-protection]";
    if (level === "error") console.error(prefix, msg);
    else if (level === "warn") console.warn(prefix, msg);
    else console.log(prefix, msg);
  }

  function safeGuard(fn, label) {
    if (typeof fn !== "function") return fn;
    return function () {
      try {
        return fn.apply(this, arguments);
      } catch (e) {
        _log("error", "safeGuard caught in '" + label + "': " + (e.message || e));
        return undefined;
      }
    };
  }

  function safeDefineProperty(obj, prop, desc, label) {
    try {
      Object.defineProperty(obj, prop, desc);
      return true;
    } catch (e) {
      _log("warn", "safeDefineProperty failed for '" + label + "': " + e.message);
      return false;
    }
  }

  function detectNavigation(callback) {
    if (S._historyPatched) return;
    S._historyPatched = true;
    let lastUrl = location.href;
    const origPush = history.pushState;
    const origReplace = history.replaceState;
    S._origHistoryPush = origPush;
    S._origHistoryReplace = origReplace;

    const wrappedPush = function () {
      const result = origPush.apply(this, arguments);
      const newUrl = location.href;
      if (newUrl !== lastUrl) {
        lastUrl = newUrl;
        try { callback(newUrl); } catch (e) { _log("warn", "navigation callback error: " + e.message); }
      }
      return result;
    };

    const wrappedReplace = function () {
      const result = origReplace.apply(this, arguments);
      const newUrl = location.href;
      if (newUrl !== lastUrl) {
        lastUrl = newUrl;
        try { callback(newUrl); } catch (e) { _log("warn", "navigation callback error: " + e.message); }
      }
      return result;
    };

    history.pushState = wrappedPush;
    history.replaceState = wrappedReplace;

    function _popstateHandler() {
      const newUrl = location.href;
      if (newUrl !== lastUrl) {
        lastUrl = newUrl;
        try { callback(newUrl); } catch (e) { _log("warn", "navigation callback error: " + e.message); }
      }
    }
    window.addEventListener("popstate", _popstateHandler);
    S._popstateHandler = _popstateHandler;
    S._stopNavigationDetection = function() {
      if (history.pushState === wrappedPush) history.pushState = origPush;
      if (history.replaceState === wrappedReplace) history.replaceState = origReplace;
      window.removeEventListener("popstate", _popstateHandler);
      S._historyPatched = false;
      S._stopNavigationDetection = null;
    };
  }

  function isAvatarEditorPage() {
    return AVATAR_EDITOR_PATTERN.test(location.pathname + location.hash);
  }

  S.safeGuard = safeGuard;
  S.safeDefineProperty = safeDefineProperty;
  S.detectNavigation = detectNavigation;
  S.isAvatarEditorPage = isAvatarEditorPage;
})();
