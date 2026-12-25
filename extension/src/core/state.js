(() => {
  "use strict";

  if (!window.__bun) window.__bun = {};
  const S = window.__bun;

  // Logging helpers — used by all modules before avatar-state.js loads.
  S.log = function() {
    try { console.log("[malliebun's-accessories]", ...arguments); } catch {}
  };
  S.warn = function() {
    try { console.warn("[malliebun's-accessories]", ...arguments); } catch {}
  };

  // All runtime state, constants, shims, and methods are defined in
  // avatar-state.js which loads immediately after this file.
})();
