(() => {
  "use strict";

  const S = window.__bun;

  let domReadyListener = null;
  let reinitTimer = null;
  let initialized = false;

  const publicApi = {
    get assets() {
      try { return S.currentAssets ? S.currentAssets.map(S.clone) : null; } catch { return null; }
    },
    get desired() {
      try { return S.desiredAssets ? [...S.desiredAssets.values()] : null; } catch { return null; }
    },
    get autoRemoved() {
      try { return [...S.autoRemovedAssets]; } catch { return []; }
    },
    refresh: S.refreshBaseline,
    stop() {
      try {
        if (domReadyListener) {
          document.removeEventListener("DOMContentLoaded", domReadyListener);
          domReadyListener = null;
        }
        if (reinitTimer != null) {
          clearTimeout(reinitTimer);
          reinitTimer = null;
        }

        // Remove the diagnostic wrapper layer first. It was installed above
        // avatar-patch-flow, so the underlying XHR/fetch hooks can then restore
        // their real native predecessors instead of being resurrected on stop.
        if (typeof S.stopDiagnosticCapture === "function") {
          try { S.stopDiagnosticCapture(); } catch {}
        }

        try { S._stopNavigationDetection?.(); } catch {}
        if (typeof S.stopClientLimitBridge === "function") {
          try { S.stopClientLimitBridge(); } catch {}
        }
        if (typeof S.stopAvatarPatchFlow === "function") {
          try { S.stopAvatarPatchFlow(); } catch {}
        }
        if (typeof S.stopCardLocator === "function") {
          try { S.stopCardLocator(); } catch {}
        }
        if (typeof S.stopWornBadgeObserver === "function") {
          try { S.stopWornBadgeObserver(); } catch {}
        }
        if (typeof S.stopReactControl === "function") {
          try { S.stopReactControl(); } catch {}
        }
        if (typeof S.stopClickTrack === "function") {
          try { S.stopClickTrack(); } catch {}
        }
        if (typeof S.fifoPanel?.stop === "function") {
          try { S.fifoPanel.stop(); } catch {}
        }
        if (typeof S.AvatarState?.destroy === "function") {
          try { S.AvatarState.destroy(); } catch {}
        }

        delete window.__bun;
        console.log("[malliebun's-accessories] Hook removed.");
      } catch (e) {
        console.error("[malliebun's-accessories] Error during stop():", e);
      }
    }
  };

  function _setupPublicApi() {
    const descriptors = Object.getOwnPropertyDescriptors(publicApi);
    for (const [key, desc] of Object.entries(descriptors)) {
      try {
        Object.defineProperty(S, key, desc);
      } catch (e) {
        S.warn("Failed to set public API property:", key, e?.message);
      }
    }
  }

  function init() {
    if (initialized) return;
    initialized = true;
    // Wait for Roblox to mount its Avatar Rules context.
    setTimeout(() => {
      try { S.patchRobloxAccessoryLimits(); } catch (e) { S.warn("client limit bridge failed:", e?.message); }
    }, 1000);

    // Establish the initial server-authoritative state. Later successful
    // avatar PATCH requests are reconciled by avatar-patch-flow.js.
    setTimeout(() => {
      try { S.refreshBaseline()?.catch?.(e => S.warn("initial server refresh failed:", e?.message)); } catch (e) { S.warn("initial server refresh failed:", e?.message); }
    }, 1500);

    // Re-check after Roblox has mounted the Avatar Editor. The bridge only
    // changes Roblox's client-side accessory limit map; Roblox still owns
    // clicks, rendering, requests, and server-side validation.
    reinitTimer = setTimeout(() => {
      try { S.patchRobloxAccessoryLimits(); } catch {}
    }, 5000);
  }

  _setupPublicApi();

  // Roblox is a single-page application. Re-read the server snapshot and
  // retry the client-only limit bridge when the user navigates into the
  // Avatar Editor without a full document reload.
  try {
    S.detectNavigation?.((newUrl) => {
      let path = "";
      try { path = new URL(newUrl, location.origin).pathname; } catch {}
      if (/\/my\/avatar(?:\/|$)/i.test(path)) {
        setTimeout(() => {
          try { S.patchRobloxAccessoryLimits?.(); } catch {}
          try { S.refreshBaseline?.()?.catch?.(error => S.warn("SPA avatar refresh failed:", error?.message)); } catch (error) {
            S.warn("SPA avatar refresh failed:", error?.message);
          }
        }, 250);
      }
    });
  } catch (error) { S.warn("Navigation detection could not start:", error?.message); }

  if (document.readyState === "loading") {
    domReadyListener = init;
    document.addEventListener("DOMContentLoaded", domReadyListener);
  } else {
    init();
  }

  console.log("[malliebun's-accessories] Active. Waiting for Roblox Avatar Editor limits...");
})();
