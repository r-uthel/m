(() => {
  "use strict";
  const S = window.__bun;
  if (!S) return;
  S.updateWornBadges = () => { try { S.domEnforcer?.forceEnforce?.(); } catch (e) { S.warn("worn update failed:", e?.message || e); } };
})();
