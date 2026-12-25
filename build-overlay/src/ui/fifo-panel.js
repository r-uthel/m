(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const PANEL_ID = "bun-fifo-panel";
  const COLLAPSED_CLASS = "bun-fifo-collapsed";
  let _panel = null;
  let _listEl = null;
  let _countEl = null;
  let _updateTimer = null;
  let _collapsed = false;
  let _visibilityInterval = null;
  let _renderInterval = null;
  let _avatarUnsub = null;
  let _renderStateVersion = -1;
  let _layoutObserver = null;
  let _layoutMutationObserver = null;
  let _pendingDomReady = null;

  function _esc(s) {
    if (s == null) return "";
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function _injectStyles() {
    if (document.getElementById("bun-fifo-styles")) return;
    const style = document.createElement("style");
    style.id = "bun-fifo-styles";
    style.textContent = `
      #${PANEL_ID} {
        position: fixed;
        top: 60px;
        left: auto;
        right: auto;
        transform: none;
        width: 248px;
        max-width: calc(100vw - 24px);
        max-height: calc(100vh - 100px);
        background: transparent;
        border: 0;
        border-radius: 0;
        box-shadow: none;
        z-index: 2147483000;
        isolation: isolate;
        contain: layout style;
        font-family: inherit;
        font-size: 13px;
        line-height: 1.35;
        color: inherit;
        display: flex;
        flex-direction: column;
        overflow: visible;
      }
      #${PANEL_ID}.${COLLAPSED_CLASS} {
        max-height: 36px;
        width: 180px;
      }
      #${PANEL_ID} .bun-fifo-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 0 0 8px;
        margin: 0;
        background: transparent;
        border: 0;
        border-radius: 0;
        cursor: pointer;
        user-select: none;
        flex-shrink: 0;
        color: inherit;
      }
      #${PANEL_ID}.${COLLAPSED_CLASS} .bun-fifo-header { padding-bottom: 0; }
      #${PANEL_ID} .bun-fifo-header:hover { background: transparent; }
      #${PANEL_ID} .bun-fifo-header:hover .bun-fifo-title { opacity: .78; }
      #${PANEL_ID} .bun-fifo-title {
        font-weight: 600;
        font-size: 13px;
        color: inherit;
        letter-spacing: 0;
      }
      #${PANEL_ID} .bun-fifo-count {
        font-size: 11px;
        color: inherit;
        opacity: .62;
        margin-left: 7px;
        font-weight: 400;
        white-space: nowrap;
      }
      #${PANEL_ID} .bun-fifo-toggle {
        font-size: 11px;
        line-height: 1;
        color: inherit;
        opacity: .62;
        transition: transform 0.15s, opacity 0.15s;
      }
      #${PANEL_ID} .bun-fifo-header:hover .bun-fifo-toggle { opacity: 1; }
      #${PANEL_ID}.${COLLAPSED_CLASS} .bun-fifo-toggle { transform: rotate(-90deg); }
      #${PANEL_ID} .bun-fifo-list {
        overflow-y: auto;
        overflow-x: hidden;
        overscroll-behavior: contain;
        scrollbar-gutter: stable;
        flex: 1;
        min-height: 0;
        max-height: calc(100vh - 136px);
        padding: 0 0 2px;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 5px;
        box-sizing: border-box;
      }
      #${PANEL_ID}.${COLLAPSED_CLASS} .bun-fifo-list { display: none; }
      #${PANEL_ID} .bun-fifo-card {
        display: flex;
        align-items: center;
        align-self: center;
        width: 100%;
        max-width: 100%;
        min-height: 42px;
        box-sizing: border-box;
        margin: 0 auto;
        padding: 4px 0;
        background: transparent;
        border: 0;
        border-radius: 0;
        gap: 9px;
        color: inherit;
        transition: opacity 0.12s;
      }
      #${PANEL_ID} .bun-fifo-card:hover { background: transparent; opacity: .78; }
      #${PANEL_ID} .bun-fifo-card.bun-fifo-removable,
      #${PANEL_ID} .bun-fifo-card.bun-fifo-newest {
        background: transparent;
        border: 0;
      }
      #${PANEL_ID} .bun-fifo-rank {
        width: 20px;
        min-width: 20px;
        height: 20px;
        display: flex;
        align-items: center;
        justify-content: flex-start;
        border-radius: 0;
        background: transparent;
        font-size: 11px;
        line-height: 1;
        font-weight: 600;
        color: inherit;
        opacity: .52;
        font-variant-numeric: tabular-nums;
        flex-shrink: 0;
      }
      #${PANEL_ID} .bun-fifo-card.bun-fifo-removable .bun-fifo-rank {
        background: transparent;
        color: #c98282;
        opacity: 1;
      }
      #${PANEL_ID} .bun-fifo-card.bun-fifo-newest .bun-fifo-rank {
        background: transparent;
        color: #8fa5d6;
        opacity: 1;
      }
      #${PANEL_ID} .bun-fifo-info { flex: 1; min-width: 0; }
      #${PANEL_ID} .bun-fifo-name {
        font-size: 13px;
        font-weight: 500;
        color: inherit;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        line-height: 17px;
      }
      #${PANEL_ID} .bun-fifo-meta {
        font-size: 11px;
        color: inherit;
        opacity: .62;
        display: flex;
        gap: 6px;
        align-items: center;
        line-height: 14px;
        margin-top: 1px;
      }
      #${PANEL_ID} .bun-fifo-type-badge {
        font-size: 10px;
        font-weight: 600;
        color: inherit;
        opacity: .88;
        background: transparent;
        padding: 0;
        border-radius: 0;
        text-transform: none;
        letter-spacing: 0;
      }
      #${PANEL_ID} .bun-fifo-card.bun-fifo-removable .bun-fifo-type-badge { color: #c98282; }
      #${PANEL_ID} .bun-fifo-age {
        font-size: 11px;
        color: inherit;
        opacity: .54;
        flex-shrink: 0;
        text-align: right;
        min-width: 28px;
        font-weight: 400;
        font-variant-numeric: tabular-nums;
      }
      #${PANEL_ID} .bun-fifo-empty {
        box-sizing: border-box;
        width: 100%;
        margin: 0 auto;
        padding: 10px 0 12px;
        text-align: left;
        color: inherit;
        opacity: .58;
        font-size: 12px;
        background: transparent;
        border: 0;
        border-radius: 0;
      }
      #${PANEL_ID} .bun-fifo-section-label {
        padding: 8px 0 3px;
        font-size: 11px;
        line-height: 15px;
        font-weight: 600;
        color: inherit;
        opacity: .72;
        text-transform: none;
        letter-spacing: 0;
      }
      #${PANEL_ID} .bun-fifo-clothing-section {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 5px;
        width: 100%;
        box-sizing: border-box;
        margin: 0;
        padding: 3px 0 0 14px;
        border: 0;
      }
      #${PANEL_ID} .bun-fifo-clothing-section .bun-fifo-section-label { padding: 7px 0 3px; }
      #${PANEL_ID} .bun-fifo-legend {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 12px;
        padding: 8px 0 0;
        margin: 2px 0 0;
        border: 0;
        font-size: 10px;
        line-height: 13px;
        color: inherit;
        opacity: .64;
        flex-shrink: 0;
      }
      #${PANEL_ID} .bun-fifo-legend-item { display: flex; align-items: center; gap: 5px; }
      #${PANEL_ID} .bun-fifo-legend-dot { width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0; }
      #${PANEL_ID} ::-webkit-scrollbar { width: 4px; }
      #${PANEL_ID} ::-webkit-scrollbar-track { background: transparent; }
      #${PANEL_ID} ::-webkit-scrollbar-thumb { background: rgba(127, 127, 127, .45); border-radius: 4px; }
      #${PANEL_ID} ::-webkit-scrollbar-thumb:hover { background: rgba(127, 127, 127, .7); }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function _formatAge(seconds) {
    if (seconds < 0) return "new";
    if (seconds < 60) return `${seconds}s`;
    if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
    return `${Math.floor(seconds / 3600)}h`;
  }

  function _observeLayoutAnchors() {
    if (!_layoutObserver) return;
    const root = document.getElementById("avatar-react-container");
    const tabs = document.querySelector(".rbx-tabs-horizontal.rbx-tabs-horizontal-seven-column.avatar-tabs-scroller");
    for (const element of [root, tabs]) {
      if (!element) continue;
      try { _layoutObserver.observe(element); } catch {}
    }
  }

  function _buildPanel() {
    _injectStyles();
    _panel = document.createElement("div");
    _panel.id = PANEL_ID;

    _panel.innerHTML = `
      <div class="bun-fifo-header">
        <span>
          <span class="bun-fifo-title">FIFO</span>
          <span class="bun-fifo-count" id="bun-fifo-count"></span>
        </span>
        <span class="bun-fifo-toggle">▾</span>
      </div>
      <div class="bun-fifo-list" id="bun-fifo-list"></div>
    `;

    _panel.querySelector(".bun-fifo-header").addEventListener("click", () => {
      _collapsed = !_collapsed;
      _panel.classList.toggle(COLLAPSED_CLASS, _collapsed);
      if (!_collapsed) _render();
    });

    // Keep the fixed panel outside Roblox's transformed/scrolling app roots.
    (document.documentElement || document.body).appendChild(_panel);
    _listEl = _panel.querySelector("#bun-fifo-list");
    _countEl = _panel.querySelector("#bun-fifo-count");

    _alignWithAvatar();
    window.addEventListener("resize", _alignWithAvatar);
    if (typeof ResizeObserver !== "undefined") {
      _layoutObserver = new ResizeObserver(_alignWithAvatar);
      _observeLayoutAnchors();
    }
    if (typeof MutationObserver !== "undefined") {
      _layoutMutationObserver = new MutationObserver(records => {
        if (records.some(record => !_panel?.contains(record.target))) {
          _observeLayoutAnchors();
          _alignWithAvatar();
        }
      });
      // Only watch structural changes at document scope. Attribute churn across
      // Roblox's entire React tree is frequent and does not improve positioning;
      // ResizeObserver handles geometry changes on the actual layout anchors.
      _layoutMutationObserver.observe(document.documentElement, {
        childList: true, subtree: true
      });
      _observeLayoutAnchors();
    }
    _startVisibilityCheck();
  }

  function _getInventoryGridRight() {
    const root = document.getElementById("avatar-react-container") || document;
    const tabStrip = document.querySelector(
      ".rbx-tabs-horizontal.rbx-tabs-horizontal-seven-column.avatar-tabs-scroller"
    );

    // Prefer the actual inventory-card grid. Roblox has changed its class names
    // across Avatar UI revisions, so inspect a short selector family and choose
    // the visible candidate containing the greatest number of rendered cards.
    const selectors = [
      '[role="grid"]',
      '[data-testid*="avatar-item-grid"]',
      '[class*="avatar-item-grid"]',
      '[class*="inventory-grid"]',
      '[class*="avatar-items-grid"]',
      '[class*="avatar-items-container"]',
      '[class*="item-card-grid"]'
    ];
    let best = null;
    let bestScore = -1;
    for (const selector of selectors) {
      for (const el of root.querySelectorAll(selector)) {
        if (_panel && _panel.contains(el)) continue;
        const rect = el.getBoundingClientRect();
        if (!rect.width || !rect.height || rect.right <= 0 || rect.left >= window.innerWidth) continue;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden") continue;
        const cardCount = el.querySelectorAll(
          '[data-testid*="item"], [class*="item-card"], [class*="avatar-card"]'
        ).length;
        const score = cardCount * 1000 + Math.min(rect.width, window.innerWidth);
        if (score > bestScore) {
          best = el;
          bestScore = score;
        }
      }
    }

    if (best) return best.getBoundingClientRect().right;

    // The supplied Roblox tab strip is the stable layout anchor. If the grid's
    // internal class names are unknown, its right edge is a safe fallback
    // rather than guessing from the viewport or covering the inventory.
    if (tabStrip) return tabStrip.getBoundingClientRect().right;

    // Last-resort fallback for older Avatar pages without the tab strip.
    if (root !== document) return root.getBoundingClientRect().right;
    return Math.max(0, window.innerWidth - 272);
  }

  function _alignWithAvatar() {
    if (!_panel) return;

    const viewportRight = window.innerWidth - 12;
    const gridRight = Math.max(0, Math.min(viewportRight - 1, _getInventoryGridRight()));
    const gapWidth = Math.max(0, viewportRight - gridRight);
    const panelWidth = Math.max(120, Math.min(248, gapWidth - 16));
    const left = gridRight + Math.max(8, (gapWidth - panelWidth) / 2);

    // Center the panel in the free horizontal lane between the inventory grid
    // and the viewport edge. It never sits over the grid when that lane exists.
    _panel.style.left = left + "px";
    _panel.style.right = "auto";
    _panel.style.width = panelWidth + "px";
    _panel.style.transform = "none";

    const avatarEl = document.getElementById("UserAvatar");
    if (avatarEl) {
      const rect = avatarEl.getBoundingClientRect();
      const maxTop = Math.max(50, window.innerHeight - 60);
      _panel.style.top = Math.max(50, Math.min(maxTop, rect.top)) + "px";
    }
  }

  function _render() {
    if (!_panel || !_listEl) return;
    if (_collapsed) return;
    _renderStateVersion = S.AvatarState?.getStateVersion?.() ?? -1;

    const AS = S.AvatarState;
    const assets = AS ? AS.getServerAssets() : (S.currentAssets || []);
    const typeIdOf = a => Number(a?.assetType?.id ?? a?.meta?.assetTypeId ?? AS?.getAssetType?.(a?.id));
    const accessoryTypeIds = S.ACCESSORY_TYPE_IDS || S.ACCESSORY_ASSET_TYPE_IDS || [];
    const classicClothingTypeIds = S.CLOTHING_TYPE_IDS || [2, 11, 12];
    const accessories = AS?.getFifoQueue?.() || assets.filter(a => accessoryTypeIds.includes(typeIdOf(a)));
    const clothing = AS?.getClassicClothing?.() || assets.filter(a => classicClothingTypeIds.includes(typeIdOf(a)));
    const maxAcc = S.MAX_ACCESSORIES || 10;
    const removableIds = new Set(accessories
      .slice()
      .sort((a, b) => {
        const at = AS?.getTimestamps?.().get(String(a.id)) || a._fifoTimestamp || 0;
        const bt = AS?.getTimestamps?.().get(String(b.id)) || b._fifoTimestamp || 0;
        return at - bt || String(a.id).localeCompare(String(b.id));
      })
      .slice(0, Math.max(0, accessories.length - maxAcc))
      .map(a => String(a.id)));
    const newestId = accessories.length ? String(accessories[accessories.length - 1].id) : null;

    function renderItem(a, index, category) {
      const id = String(a.id);
      const typeId = typeIdOf(a);
      const ts = AS?.getTimestamps?.().get(id) || a._fifoTimestamp || 0;
      const age = ts > 0 ? Math.round((Date.now() - ts) / 1000) : -1;
      const isRemovable = category === "accessory" && removableIds.has(id);
      const isNewest = category === "accessory" && id === newestId;
      const cls = isRemovable ? "bun-fifo-removable" : (isNewest ? "bun-fifo-newest" : "");
      const typeName = S.TYPE_NAMES?.[typeId] || "Wearable";
      return `
        <div class="bun-fifo-card ${cls}" data-id="${_esc(id)}">
          <span class="bun-fifo-rank">${category === "accessory" ? index + 1 : "—"}</span>
          <div class="bun-fifo-info">
            <div class="bun-fifo-name" title="${_esc(a.name || id)}">${_esc(a.name || id)}</div>
            <div class="bun-fifo-meta">
              <span class="bun-fifo-type-badge">${_esc(typeName)}</span>
              <span>${category === "accessory" ? "Accessory" : "Classic clothing slot"}</span>
            </div>
          </div>
          <span class="bun-fifo-age">${_formatAge(age)}</span>
        </div>`;
    }

    let html = `<div class="bun-fifo-section-label">Accessories · ${accessories.length}/${maxAcc}</div>`;
    if (!accessories.length) html += `<div class="bun-fifo-empty">No accessories worn</div>`;
    else accessories.forEach((a, i) => { html += renderItem(a, i, "accessory"); });

    // Classic Clothing is a child section beneath Accessories, but has its
    // own three slots and is never ranked, evicted, or counted in the 10 cap.
    html += `<div class="bun-fifo-clothing-section"><div class="bun-fifo-section-label">Clothing · ${clothing.length} equipped</div>`;
    if (!clothing.length) html += `<div class="bun-fifo-empty">No classic clothing worn</div>`;
    else {
      const slotOrder = new Map([[2, 0], [11, 1], [12, 2]]);
      clothing.slice().sort((a, b) => (slotOrder.get(typeIdOf(a)) ?? 99) - (slotOrder.get(typeIdOf(b)) ?? 99))
        .forEach((a, i) => { html += renderItem(a, i, "clothing"); });
    }
    html += `</div>`;

    // Preserve visibility for body parts and other non-FIFO avatar assets.
    // Accessory-family and classic-clothing entries have already been rendered
    // above, so they cannot leak back into this informational section.
    const shownIds = new Set([...accessories, ...clothing].map(a => String(a.id)));
    const remaining = assets.filter(a => !shownIds.has(String(a.id)) && typeIdOf(a) > 0);
    const body = remaining.filter(a => (S.BODY_PART_TYPE_IDS || []).includes(typeIdOf(a)));
    const other = remaining.filter(a => !(S.BODY_PART_TYPE_IDS || []).includes(typeIdOf(a)));
    for (const group of [
      { label: "Body", items: body },
      { label: "Other", items: other },
    ]) {
      if (!group.items.length) continue;
      html += `<div class="bun-fifo-section-label">${group.label} · ${group.items.length}</div>`;
      group.items.forEach(a => {
        const typeId = typeIdOf(a);
        html += `<div class="bun-fifo-card"><span class="bun-fifo-rank">—</span><div class="bun-fifo-info"><div class="bun-fifo-name" title="${_esc(a.name || a.id)}">${_esc(a.name || a.id)}</div><div class="bun-fifo-meta"><span class="bun-fifo-type-badge">${_esc(S.TYPE_NAMES?.[typeId] || "—")}</span></div></div></div>`;
      });
    }

    html += `<div class="bun-fifo-legend">
      <span class="bun-fifo-legend-item"><span class="bun-fifo-legend-dot" style="background:#c98282;"></span>oldest accessory to evict</span>
      <span class="bun-fifo-legend-item"><span class="bun-fifo-legend-dot" style="background:#8fa5d6;"></span>newest</span>
    </div>`;

    _listEl.innerHTML = html;
    if (_countEl) _countEl.textContent = `${accessories.length}/${maxAcc} accessories · ${clothing.length} clothing`;
  }

  function _scheduleUpdate() {
    if (_updateTimer != null) clearTimeout(_updateTimer);
    _updateTimer = setTimeout(() => {
      _updateTimer = null;
      _render();
    }, 200);
  }

  function _updateVisibility() {
    if (!_panel) return;
    const present = !!document.getElementById("avatar-react-container");
    _panel.style.display = present ? "" : "none";
    if (present && !_collapsed) {
      const v = S.AvatarState?.getStateVersion?.() ?? -1;
      if (v !== _renderStateVersion) _render();
    }
  }

  function _startVisibilityCheck() {
    if (_visibilityInterval != null) return;
    _updateVisibility();
    _visibilityInterval = setInterval(_updateVisibility, 1000);
  }

  function start() {
    if (_panel) return;
    _buildPanel();
    _render();

    if (S.AvatarState) {
      _avatarUnsub = S.AvatarState.subscribe(() => { _scheduleUpdate(); });
    }

    _renderInterval = setInterval(() => { if (!_collapsed) _render(); }, 5000);

    S.log("[fifo-panel] Panel started");
  }

  function stop() {
    if (_updateTimer != null) { clearTimeout(_updateTimer); _updateTimer = null; }
    if (_renderInterval != null) { clearInterval(_renderInterval); _renderInterval = null; }
    if (_avatarUnsub) { _avatarUnsub(); _avatarUnsub = null; }
    window.removeEventListener("resize", _alignWithAvatar);
    _layoutObserver?.disconnect();
    _layoutMutationObserver?.disconnect();
    _layoutObserver = null;
    _layoutMutationObserver = null;
    if (_visibilityInterval != null) { clearInterval(_visibilityInterval); _visibilityInterval = null; }
    if (_pendingDomReady) {
      document.removeEventListener("DOMContentLoaded", _pendingDomReady);
      _pendingDomReady = null;
    }
    if (_panel) { _panel.remove(); _panel = null; }
    const style = document.getElementById("bun-fifo-styles");
    if (style) style.remove();
    S.log("[fifo-panel] Panel stopped");
  }

  Object.assign(S, {
    fifoPanel: { start, stop, update: _scheduleUpdate },
  });

  if (document.body) {
    start();
  } else {
    _pendingDomReady = () => {
      _pendingDomReady = null;
      start();
    };
    document.addEventListener("DOMContentLoaded", _pendingDomReady, { once: true });
  }
})();
