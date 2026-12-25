(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const BUN_INDICATOR_CLASS = "bun-worn-indicator";
  const BUN_CARD_CLASS = "bun-card-has-worn";
  let _cssInjected = false;
  let _styleEl = null;

  function _injectHideCSS() {
    if (_cssInjected) return;
    try {
      _styleEl = document.createElement("style");
      _styleEl.id = "bun-card-locator-style";
      _styleEl.textContent = [
      `#avatar-react-container .item-card-equipped[data-item-status="equipped"] {`,
      `  display: none !important;`,
      `}`,
      `.${BUN_INDICATOR_CLASS} {`,
      `  position: absolute !important;`,
      `  top: 4px !important;`,
      `  left: auto !important;`,
      `  right: 4px !important;`,
      `  z-index: 10 !important;`,
      `  pointer-events: none !important;`,
      `}`,
      `.${BUN_INDICATOR_CLASS} .bun-equipped-label {`,
      `  position: absolute !important;`,
      `  top: 0 !important;`,
      `  right: 0 !important;`,
      `  width: 22px !important;`,
      `  height: 22px !important;`,
      `  background: rgba(0, 0, 0, 0.75) !important;`,
      `  border-radius: 4px !important;`,
      `  display: flex !important;`,
      `  align-items: center !important;`,
      `  justify-content: center !important;`,
      `}`,
      `.${BUN_INDICATOR_CLASS} .bun-equipped-check {`,
      `  position: static !important;`,
      `  color: #fff !important;`,
      `  font-size: 14px !important;`,
      `  font-weight: bold !important;`,
      `  line-height: 1 !important;`,
      `  text-shadow: 0 0 2px rgba(0,0,0,0.8) !important;`,
      `  pointer-events: none !important;`,
      `}`,
      `#avatar-react-container .bun-needs-position {`,
      `  position: relative !important;`,
      `}`,
      `#avatar-react-container .${BUN_CARD_CLASS} .item-card-thumb-container::after {`,
      `  content: "" !important;`,
      `  position: absolute !important;`,
      `  inset: 0 !important;`,
      `  background: rgba(0, 0, 0, 0.45) !important;`,
      `  pointer-events: none !important;`,
      `  border-radius: 4px !important;`,
      `}`,
    ].join("\n");
      (document.head || document.documentElement).appendChild(_styleEl);
      _cssInjected = true;
    } catch (e) {
      _cssInjected = false;
      _styleEl = null;
      S.warn("[card-locator] CSS injection failed:", e?.message);
    }
  }

  function findAllCards() {
    const root = document.getElementById("avatar-react-container");
    if (!root) return [];
    const selector = S.cardType?.getCardSelector?.() || ".item-card";
    return root.querySelectorAll(selector);
  }

  function extractAssetId(card) {
    if (S.cardType) return S.cardType.extractAssetId(card);
    return null;
  }

  function _buildIndicator() {
    const el = document.createElement("div");
    el.className = BUN_INDICATOR_CLASS;
    el.setAttribute("data-bun-worn", "true");

    const label = document.createElement("div");
    label.className = "bun-equipped-label";
    el.appendChild(label);

    const check = document.createElement("span");
    check.className = "bun-equipped-check";
    check.textContent = "\u2713";
    label.appendChild(check);

    return el;
  }

  function hasEquippedIndicator(card) {
    if (!card) return false;
    return !!card.querySelector(`.${BUN_INDICATOR_CLASS}[data-bun-worn="true"]`);
  }

  function cloneEquippedIndicator() {
    return _buildIndicator();
  }

  function removeEquippedIndicator(card) {
    if (!card) return false;
    const indicator = card.querySelector(
      `.${BUN_INDICATOR_CLASS}[data-bun-worn="true"]`
    );
    if (indicator) {
      indicator.remove();
      if (!card.querySelector(`.${BUN_INDICATOR_CLASS}`) &&
          !card.querySelector(".bun-worn-badge")) {
        card.classList.remove("bun-needs-position", BUN_CARD_CLASS);
      }
      return true;
    }
    return false;
  }

  function addEquippedIndicator(card) {
    if (!card) return false;
    if (hasEquippedIndicator(card)) return false;

    if (!card.classList.contains("bun-needs-position")) {
      card.classList.add("bun-needs-position");
    }

    const indicator = cloneEquippedIndicator();
    card.classList.add(BUN_CARD_CLASS);
    card.appendChild(indicator);
    return true;
  }

  try {
    _injectHideCSS();
  } catch (e) {
    S.warn("[card-locator] Style injection failed:", e?.message);
  }

  function stop() {
    try {
      for (const card of [...findAllCards()]) {
        removeEquippedIndicator(card);
        card.classList.remove(BUN_CARD_CLASS, "bun-needs-position");
      }
      _styleEl?.remove();
    } catch (e) { S.warn("[card-locator] stop failed:", e?.message || e); }
    _styleEl = null;
    _cssInjected = false;
  }

  Object.assign(S, {
    stopCardLocator: stop,
    cardLocator: {
      findAllCards,
      extractAssetId,
      hasEquippedIndicator,
      removeEquippedIndicator,
      addEquippedIndicator,
      start: _injectHideCSS,
      stop,
      isCssInjected: () => _cssInjected,
    }
  });

  S.log("[card-locator] Card locator module initialized");
})();
