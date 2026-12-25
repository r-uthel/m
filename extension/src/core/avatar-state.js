(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const TAG = "[avatar-state]";
  const REFRESH_DEBOUNCE_MS = 250;
  const REFRESH_TIMEOUT_MS = 30000;
  const ACTION_TTL_MS = 30000; // failsafe only; normal settlement is request-versioned
  const MAX_KNOWN_ASSETS = 1000;
  const MAX_EVICTION_TOMBSTONES = 4096;

  let _serverAssets = [];
  let _pendingActions = new Map();
  let _wearTimestamps = new Map();
  let _knownAssets = new Map();
  let _desiredAssets = null;
  let _pendingAddIds = new Set();
  let _pendingRemoveIds = new Set();
  let _autoRemovedAssets = new Set();
  let _evictedIds = new Set();
  let _stateVersion = 0;
  let _actionVersion = 0;
  let _lastReconciliationTime = 0;
  let _lastWearTimestamp = 0;
  let _subscribers = new Set();
  let _inFlightBase = null;
  let _inFlightVersion = null;
  let _inFlightActionVersion = null;
  let _inFlightRequestId = null;
  let _refreshTimer = null;
  let _refreshPromise = null;
  let _pendingRefreshResolvers = [];
  let _baselineReadyResolve = null;
  const _baselineReady = new Promise(r => { _baselineReadyResolve = r; });

  // ── Pure helpers ─────────────────────────────────────────────────────

  function normalizeAssetTypeId(value) {
    if (value && typeof value === "object") {
      const direct = value.id ?? value.Id ?? value.assetTypeId ?? value.AssetTypeId ?? value.typeId ?? value.TypeId;
      const fromId = normalizeAssetTypeId(direct);
      if (fromId != null) return fromId;
      value = value.name ?? value.Name ?? value.assetTypeName ?? value.AssetTypeName ?? value.typeName ?? value.TypeName;
    }
    const numeric = Number(value);
    if (value != null && value !== "" && Number.isInteger(numeric) && numeric > 0) return numeric;
    if (typeof value !== "string" || !value.trim()) return null;

    // Roblox surfaces the same enum as numeric IDs in catalog REST responses
    // and enum-name strings in some AvatarEditorService/React payloads.
    const key = value.replace(/[^a-z0-9]/gi, "").toLowerCase();
    for (const [id, name] of Object.entries(S.TYPE_NAMES || {})) {
      if (String(name).replace(/[^a-z0-9]/gi, "").toLowerCase() === key) return Number(id);
    }
    const aliases = { teeshirt: 2, tshirt: 2, teeshirtaccessory: 64, tshirtaccessory: 64 };
    return aliases[key] ?? null;
  }

  function _assetTypeId(asset) {
    const raw = asset?.assetType?.id ?? asset?.assetType?.Id ?? asset?.assetType ??
      asset?.AssetType?.id ?? asset?.AssetType?.Id ?? asset?.AssetType ??
      asset?.meta?.assetTypeId ?? asset?.Meta?.assetTypeId ??
      asset?.typeId ?? asset?.assetTypeId;
    const direct = normalizeAssetTypeId(raw);
    if (direct != null) return direct;

    const id = _assetId(asset);
    if (!id) return null;
    const known = _knownAssets.get(id);
    const knownRaw = known?.assetType?.id ?? known?.assetType?.Id ?? known?.assetType ??
      known?.AssetType?.id ?? known?.AssetType?.Id ?? known?.AssetType ??
      known?.meta?.assetTypeId ?? known?.Meta?.assetTypeId ?? known?.typeId ?? known?.assetTypeId;
    const knownType = normalizeAssetTypeId(knownRaw);
    if (knownType != null) return knownType;

    return normalizeAssetTypeId(_pendingActions.get(id)?.typeId);
  }

  // Every accessory-family type (classic accessories, layered accessory
  // garments, and makeup) shares one 10-item FIFO. Classic T-Shirt/Shirt/Pants
  // (2/11/12) are separate clothing slots and never enter this budget.
  function _isAccessory(asset) {
    const typeId = _assetTypeId(asset);
    // All accessory-family types share one Accessories FIFO and one 10-item
    // budget. Classic T-Shirt/Shirt/Pants (2/11/12) are deliberately excluded.
    return (S.ACCESSORY_TYPE_IDS || S.ACCESSORY_ASSET_TYPE_IDS || []).includes(typeId);
  }

  function _isClassicClothing(asset) {
    const typeId = _assetTypeId(asset);
    return (S.CLOTHING_TYPE_IDS || []).includes(typeId);
  }

  function _classicSlotType(typeId) {
    const id = Number(typeId);
    return (S.CLOTHING_TYPE_IDS || [2, 11, 12]).includes(id) ? id : null;
  }

  function _prunePendingActions(now = Date.now()) {
    for (const [id, action] of [..._pendingActions]) {
      if (action?.ts && now - action.ts > ACTION_TTL_MS) _pendingActions.delete(id);
    }
  }

  function _pruneKnownAssets() {
    if (_knownAssets.size <= MAX_KNOWN_ASSETS) return;
    const protectedIds = new Set(_serverAssets.map(a => _assetId(a)).filter(Boolean));
    for (const id of _pendingActions.keys()) protectedIds.add(id);
    for (const asset of (_inFlightBase || [])) {
      const id = _assetId(asset);
      if (id) protectedIds.add(id);
    }
    for (const id of _knownAssets.keys()) {
      if (_knownAssets.size <= MAX_KNOWN_ASSETS) break;
      if (!protectedIds.has(id)) _knownAssets.delete(id);
    }
  }

  function _assetId(asset) {
    const id = asset?.id ?? asset?.assetId ?? asset?.AssetId;
    return id != null ? String(id) : null;
  }

  // Preserve real click order even when several clicks land in the same
  // millisecond or the system clock moves backwards.
  function _nextWearTimestamp(minimum = 0) {
    const now = Date.now();
    _lastWearTimestamp = Math.max(now, _lastWearTimestamp + 1, Number(minimum) || 0);
    return _lastWearTimestamp;
  }

  function _clone(v) {
    if (!v || typeof v !== "object") return v;
    try { return JSON.parse(JSON.stringify(v)); } catch { return v; }
  }

  function applyFifo(assets, timestamps, limit) {
    const accessories = assets.filter(_isAccessory);
    if (accessories.length <= limit) return assets;
    const excess = accessories.length - limit;
    const byAge = accessories.slice().sort((a, b) => {
      const ta = timestamps.get(_assetId(a)) ?? 0;
      const tb = timestamps.get(_assetId(b)) ?? 0;
      if (ta !== tb) return ta - tb;
      return String(_assetId(a)).localeCompare(String(_assetId(b)));
    });
    const removeIds = new Set(byAge.slice(0, excess).map(_assetId));
    return assets.filter(a => !removeIds.has(_assetId(a)));
  }

  // ── KnownAssets helpers ──────────────────────────────────────────────

  function _ensureKnownAssets(assets) {
    for (const asset of (assets || [])) {
      const rawType = asset?.assetType?.id ?? asset?.assetType?.Id ?? asset?.assetType ??
        asset?.AssetType?.id ?? asset?.AssetType?.Id ?? asset?.AssetType ??
        asset?.meta?.assetTypeId ?? asset?.Meta?.assetTypeId ?? asset?.typeId ?? asset?.assetTypeId;
      const typeId = normalizeAssetTypeId(rawType);
      if (asset?.id != null && typeId != null) {
        const id = String(asset.id);
        const existing = _knownAssets.get(id);
        const normalized = {
          ..._clone(asset),
          assetType: asset.assetType && typeof asset.assetType === "object"
            ? _clone(asset.assetType)
            : { id: typeId, name: S.TYPE_NAMES?.[typeId] ?? "" },
        };
        if (!existing) {
          _knownAssets.set(id, normalized);
        } else {
          _knownAssets.set(id, {
            ...existing,
            ...normalized,
            assetType: existing.assetType ?? normalized.assetType,
            meta: asset.meta != null ? _clone(asset.meta) : existing.meta,
          });
        }
      }
    }
  }

  function _resolvePendingAdds() {
    if (_pendingAddIds.size === 0 || !_desiredAssets) return;
    for (const id of [..._pendingAddIds]) {
      if (_desiredAssets.has(id)) { _pendingAddIds.delete(id); continue; }
      const known = _knownAssets.get(id);
      if (known) {
        _desiredAssets.set(id, _clone(known));
        _pendingAddIds.delete(id);
      }
    }
  }

  function _initDesiredAssets(assets) {
    if (_desiredAssets) return;
    _desiredAssets = new Map();
    _pendingAddIds.clear();
    _pendingRemoveIds.clear();
    _autoRemovedAssets.clear();
    let idx = 0;
    for (const asset of (assets || [])) {
      if (asset?.id != null) {
        const id = String(asset.id);
        _desiredAssets.set(id, _clone(asset));
        _knownAssets.set(id, _clone(asset));
        const stamp = _nextWearTimestamp(idx);
        _wearTimestamps.set(id, stamp);
        idx++;
      }
    }
  }

  // ── Read methods ─────────────────────────────────────────────────────

  function getServerAssets() { return _serverAssets; }
  function hasReliableServerState() {
    // A FIFO cannot safely count an avatar if even one worn asset is
    // unclassifiable. V4 GET supplies assetType metadata; if that contract is
    // incomplete, block toggles until a refresh/type lookup resolves it.
    return _serverAssets.length > 0 && _serverAssets.every(asset =>
      _assetId(asset) != null && _assetTypeId(asset) != null
    );
  }
  function getPendingActions() { return _pendingActions; }
  function getStateVersion() { return _stateVersion; }
  function getActionVersion() { return _actionVersion; }
  function isPending() { _prunePendingActions(); return _pendingActions.size > 0; }
  function getInFlightBase() { return _inFlightBase; }
  function getInFlightVersion() { return _inFlightVersion; }
  function getTimestamps() { return _wearTimestamps; }
  function getKnownAssets() { return _knownAssets; }

  function getDesiredAssets() {
    _resolvePendingAdds();
    return _desiredAssets ? [..._desiredAssets.values()] : null;
  }

  function getWornIds() {
    _prunePendingActions();
    const ids = new Set();
    for (const a of _serverAssets) {
      if (a?.id != null) ids.add(String(a.id));
    }
    const now = Date.now();
    for (const [id, action] of _pendingActions) {
      if (action?.ts && now - action.ts <= ACTION_TTL_MS) {
        if (action.action === "equip") {
          // Optimistic slot replacement: the prior classic garment is no
          // longer shown as worn as soon as its replacement is requested.
          for (const replacedId of (action.replaceIds || [])) ids.delete(String(replacedId));
          ids.add(id);
        }
        if (action.action === "unequip") ids.delete(id);
      }
    }
    const assetArr = [...ids].map(id => {
      const server = (_serverAssets || []).find(a => String(a?.id) === id);
      if (server) return server;
      const known = _knownAssets.get(id);
      const pendingType = _pendingActions.get(id)?.typeId;
      if (!known && pendingType == null) return null;
      return {
        id,
        ...(known?.assetType ? { assetType: known.assetType } :
            pendingType != null ? { assetType: { id: Number(pendingType) } } : {}),
        ...(known?.meta ? { meta: known.meta } : {}),
        ...(known?.name ? { name: known.name } : {}),
      };
    }).filter(Boolean);
    const capped = applyFifo(assetArr, _wearTimestamps, S.MAX_ACCESSORIES);
    const cappedIds = new Set(capped.map(a => String(a.id)));
    const result = new Set();
    for (const id of ids) {
      if (cappedIds.has(id)) result.add(id);
    }
    return result;
  }

  function getAccessories() {
    return _getTrackedAssets(_isAccessory);
  }

  // Accessories alone participate in FIFO order and the shared 10-item cap.
  // Classic clothing has a separate, non-FIFO slot list beneath Accessories.
  function _getTrackedAssets(predicate) {
    const ids = getWornIds();
    const byId = new Map((_serverAssets || []).map(a => [_assetId(a), a]));
    const queue = [];
    for (const id of ids) {
      const asset = byId.get(id) || _knownAssets.get(id);
      if (!asset || !predicate(asset)) continue;
      const typeId = _assetTypeId(asset);
      queue.push({
        ...asset,
        id,
        assetType: asset.assetType || (typeId != null ? { id: typeId } : undefined),
        meta: asset.meta || (typeId != null ? { assetTypeId: typeId } : undefined),
        _fifoTimestamp: _wearTimestamps.get(id) ?? 0,
      });
    }
    return queue.sort((a, b) =>
      (a._fifoTimestamp - b._fifoTimestamp) || String(a.id).localeCompare(String(b.id))
    );
  }

  function getFifoQueue() { return _getTrackedAssets(_isAccessory); }
  function getClassicClothing() { return _getTrackedAssets(_isClassicClothing); }

  function getNonAccessories() {
    const ids = getWornIds();
    return (_serverAssets || []).filter(a => ids.has(String(a?.id)) && !_isAccessory(a));
  }

  function isAssetWorn(id) { return getWornIds().has(String(id)); }

  function getAssetType(id) {
    const known = _knownAssets.get(String(id));
    const raw = known?.assetType?.id ?? known?.assetType?.Id ?? known?.assetType ??
      known?.meta?.assetTypeId ?? known?.typeId ?? known?.assetTypeId;
    return normalizeAssetTypeId(raw);
  }

  // ── Write methods ────────────────────────────────────────────────────

  function recordEquip(id, typeId, name) {
    _prunePendingActions();
    const sid = String(id);
    typeId = normalizeAssetTypeId(typeId);
    const slotType = _classicSlotType(typeId);
    const replaceIds = slotType == null ? [] : _serverAssets
      .filter(asset => _assetId(asset) !== sid && _assetTypeId(asset) === slotType)
      .map(asset => _assetId(asset)).filter(Boolean);
    if (slotType != null) {
      // If the user changes the same classic slot several times before a
      // request is submitted, only the latest selection is the live intent.
      // Already-submitted request snapshots remain immutable in the network queue.
      for (const [pendingId, pending] of [..._pendingActions]) {
        if (pendingId !== sid && pending?.action === "equip" && Number(pending.slotType ?? pending.typeId) === slotType) {
          _pendingActions.delete(pendingId);
          S.log(TAG + " Superseded pending classic clothing selection " + pendingId + " with " + sid + " for slot " + slotType + ".");
        }
      }
    }
    _pendingActions.set(sid, {
      action: "equip", typeId: typeId || null, slotType,
      replaceIds, ts: Date.now(), version: ++_actionVersion,
      ...(name ? { name: String(name).slice(0, 120) } : {}),
    });
    if (replaceIds.length) {
      S.log(TAG + " Classic clothing slot " + slotType + " replacement: " + replaceIds.join(", ") + " → " + sid);
    }
    // Seed the type store immediately. Without this the click-time type is
    // discarded after the pending action's TTL, leaving a first-time equip in
    // no map at all — permanently unclassifiable for the FIFO and the panel.
    // The name matters too: the panel renders `name || id`, so an asset with a
    // type but no name still shows up as a bare numeric id.
    if (typeId != null) {
      const tid = Number(typeId);
      if (!Number.isNaN(tid)) {
        setKnownAsset(sid, {
          id: sid,
          assetType: { id: tid, name: S.TYPE_NAMES?.[tid] ?? "" },
          meta: { assetTypeId: tid },
          ...(name ? { name: String(name).slice(0, 120) } : {}),
        });
      }
    }
    _wearTimestamps.set(sid, _nextWearTimestamp());
    _evictedIds.delete(sid);
    _pruneKnownAssets();
    _stateVersion++;
    _notify();
  }

  function recordUnequip(id) {
    _prunePendingActions();
    _pendingActions.set(String(id), { action: "unequip", ts: Date.now(), version: ++_actionVersion });
    _stateVersion++;
    _notify();
  }

  function setTimestamp(id, ts) {
    const requested = Number(ts);
    const stamp = Number.isFinite(requested) ? _nextWearTimestamp(requested) : _nextWearTimestamp();
    _wearTimestamps.set(String(id), stamp);
    return stamp;
  }

  function setKnownAsset(id, data) {
    const sid = String(id);
    const existing = _knownAssets.get(sid);
    _knownAssets.delete(sid); // refresh insertion order: Map acts as a small LRU
    if (existing && data && typeof data === "object") {
      _knownAssets.set(sid, { ...existing, ...data });
    } else {
      _knownAssets.set(sid, data);
    }
    _pruneKnownAssets();
  }

  function setServerAssets(assets, reason) {
    // Roblox avatars always contain at least body-part assets. An empty array
    // is therefore a malformed/partial response, not a valid new avatar state.
    // Reject it before replacing the last known-good state.
    if (!Array.isArray(assets) || assets.length === 0 ||
        !assets.every(a => a && typeof a === "object" && a.id != null)) {
      S.warn(TAG + " Refused invalid/empty server asset snapshot; keeping " + _serverAssets.length + " known-good assets.");
      return false;
    }
    _serverAssets = assets.map(_clone);
    let idx = 0;
    for (const asset of _serverAssets) {
      if (asset?.id != null) {
        const id = String(asset.id);
        if (!_wearTimestamps.has(id)) {
          _wearTimestamps.set(id, _nextWearTimestamp(idx));
          idx++;
        }
      }
    }
    _ensureKnownAssets(_serverAssets);
    const currentIds = new Set(_serverAssets.map(a => a?.id != null ? String(a.id) : null));
    for (const id of [..._evictedIds]) {
      if (currentIds.has(id)) _evictedIds.delete(id);
    }
    const pendingEquipIds = new Set();
    for (const [id, action] of _pendingActions) {
      if (action?.action === "equip") pendingEquipIds.add(id);
    }
    for (const [id] of _wearTimestamps) {
      if (!currentIds.has(id) && !pendingEquipIds.has(id)) _wearTimestamps.delete(id);
    }
    _resolvePendingAdds();
    if (!_desiredAssets) _initDesiredAssets(_serverAssets);
    _pruneKnownAssets();
    _stateVersion++;
    if (_baselineReadyResolve) { _baselineReadyResolve(); _baselineReadyResolve = null; }
    if (reason) S.log(TAG + " Server assets updated (" + _serverAssets.length + " items): " + reason);
    _notify();
    return true;
  }

  function setInFlight(base, version, actionVersion, requestId) {
    _inFlightBase = (base || []).map(_clone);
    _inFlightVersion = version;
    _inFlightActionVersion = actionVersion ?? _actionVersion;
    _inFlightRequestId = requestId ?? null;
  }

  function _clearPendingThrough(actionVersion) {
    if (actionVersion == null) {
      _pendingActions.clear();
      return;
    }
    for (const [id, action] of [..._pendingActions]) {
      if ((action?.version ?? 0) <= actionVersion) _pendingActions.delete(id);
    }
  }

  function _clearInFlight(requestId) {
    if (requestId != null && _inFlightRequestId !== requestId) return false;
    _inFlightBase = null;
    _inFlightVersion = null;
    _inFlightActionVersion = null;
    _inFlightRequestId = null;
    return true;
  }

  function confirmServerResponse(assets, acknowledgedActionVersion, requestId) {
    if (!Array.isArray(assets) || assets.length === 0 ||
        !assets.every(a => a && typeof a === "object" && a.id != null)) {
      S.warn(TAG + " Refused invalid PATCH confirmation; pending actions and last good state retained.");
      return false;
    }
    _clearPendingThrough(acknowledgedActionVersion);
    _clearInFlight(requestId);
    const accepted = setServerAssets(assets, "PATCH confirmed");
    if (accepted) _notify();
    return accepted;
  }

  function rollback(reason, actionVersion, requestId) {
    S.log(TAG + " Rolling back pending actions: " + reason);
    _clearPendingThrough(actionVersion);
    _clearInFlight(requestId);
    _notify();
  }

  // ── Eviction tombstones + settlement ─────────────────────────────────

  function recordFifoEvict(ids) {
    let changed = false;
    for (const id of ids || []) {
      const sid = String(id);
      if (sid && !_evictedIds.has(sid)) { _evictedIds.add(sid); changed = true; }
    }
    // Roblox can keep sending stale IDs after FIFO eviction. Retain enough
    // history to suppress normal session drift, but never let the tombstone
    // Set grow without bound during long equip/unequip sessions.
    while (_evictedIds.size > MAX_EVICTION_TOMBSTONES) {
      const oldest = _evictedIds.values().next().value;
      _evictedIds.delete(oldest);
      S.warn(TAG + " Eviction history reached its cap; discarded oldest tombstone " + oldest + ".");
    }
    if (changed) { _stateVersion++; _notify(); }
  }

  function releaseFifoEvictions(ids) {
    let changed = false;
    for (const id of ids || []) changed = _evictedIds.delete(String(id)) || changed;
    if (changed) { _stateVersion++; _notify(); }
  }

  function clearEvictedIds() {
    if (_evictedIds.size === 0) return;
    _evictedIds.clear();
    _stateVersion++;
    _notify();
  }

  function getEvictedIds() { return _evictedIds; }
  function isEvicted(id) { return _evictedIds.has(String(id)); }

  function settleState(actionVersion, requestId) {
    const before = _pendingActions.size;
    if (actionVersion != null) _clearPendingThrough(actionVersion);
    _prunePendingActions();
    const changed = before !== _pendingActions.size;
    if (requestId != null) _clearInFlight(requestId);
    if (changed) _notify();
  }

  // ── Subscriber pattern ───────────────────────────────────────────────

  function subscribe(fn) {
    _subscribers.add(fn);
    return function unsubscribe() { _subscribers.delete(fn); };
  }

  function _notify() {
    for (const fn of _subscribers) {
      try { fn(); } catch (e) { S.warn(TAG + " Subscriber error:", e?.message); }
    }
  }

  // ── Refresh (debounced) ──────────────────────────────────────────────

  async function _doRefresh(actionVersion, requestId) {
    let watchdog = null;
    let controller = null;
    try {
      const Controller = window.AbortController || globalThis.AbortController;
      if (typeof Controller === "function") controller = new Controller();
      const request = (async () => {
        const response = await S.originalFetch(
          S.AVATAR_GET_URL || (S.AVATAR_URL + "?selectionTypes=AvatarModel"),
          { method: "GET", credentials: "include", ...(controller ? { signal: controller.signal } : {}) }
        );
        if (!response.ok) throw new Error("GET /v4/avatar returned HTTP " + response.status);
        return response.json();
      })();
      const timeout = new Promise((_, reject) => {
        watchdog = setTimeout(() => {
          try { controller?.abort(); } catch {}
          const error = new Error("GET /v4/avatar exceeded " + REFRESH_TIMEOUT_MS + "ms");
          error.name = "TimeoutError";
          reject(error);
        }, REFRESH_TIMEOUT_MS);
      });
      const json = await Promise.race([request, timeout]);
      const assets = S.findAssets ? S.findAssets(json) : null;
      if (!assets) throw new Error("Could not find assets in GET /v4/avatar");
      if (!setServerAssets(assets, "baseline refresh")) return null;
      settleState(actionVersion, requestId);
      return assets;
    } catch (e) {
      S.warn(TAG + " Refresh failed:", e?.message || e);
      return null;
    } finally {
      if (watchdog != null) clearTimeout(watchdog);
    }
  }

  function refresh(options = {}) {
    const actionVersion = options.actionVersion ?? _actionVersion;
    const requestId = options.requestId ?? null;
    if (_refreshTimer != null) clearTimeout(_refreshTimer);
    return new Promise((resolve) => {
      _pendingRefreshResolvers.push(resolve);
      _refreshTimer = setTimeout(() => {
        _refreshTimer = null;
        const resolvers = _pendingRefreshResolvers;
        _pendingRefreshResolvers = [];
        const work = _doRefresh(actionVersion, requestId);
        _refreshPromise = work;
        work.then((result) => {
          if (_refreshPromise === work) _refreshPromise = null;
          for (const r of resolvers) r(result);
        }).catch(() => {
          if (_refreshPromise === work) _refreshPromise = null;
          for (const r of resolvers) r(null);
        });
      }, REFRESH_DEBOUNCE_MS);
    });
  }

  // ── Lifecycle ────────────────────────────────────────────────────────

  function destroy() {
    if (_refreshTimer != null) { clearTimeout(_refreshTimer); _refreshTimer = null; }
    for (const r of _pendingRefreshResolvers) r(null);
    _pendingRefreshResolvers = [];
    _subscribers.clear();
    _serverAssets = [];
    _pendingActions.clear();
    _wearTimestamps.clear();
    _knownAssets.clear();
    _evictedIds.clear();
    _desiredAssets = null;
    _inFlightBase = null;
    _inFlightVersion = null;
    _inFlightActionVersion = null;
    _inFlightRequestId = null;
    _lastWearTimestamp = 0;
  }

  // ── Expose on S ──────────────────────────────────────────────────────

  const AvatarState = {
    getServerAssets, hasReliableServerState, getPendingActions, getStateVersion, getActionVersion, isPending,
    getInFlightBase, getInFlightVersion, getTimestamps, getKnownAssets,
    getDesiredAssets, getWornIds, getAccessories, getFifoQueue, getClassicClothing,
    isAssetWorn, getAssetType, normalizeAssetTypeId,
    applyFifo,
    recordEquip, recordUnequip,
    recordFifoEvict, releaseFifoEvictions, clearEvictedIds, getEvictedIds, isEvicted,
    settleState,
    setTimestamp, setKnownAsset, setServerAssets, setInFlight,
    confirmServerResponse, rollback,
    subscribe, refresh, destroy,
    prunePendingActions: _prunePendingActions,
  };

  S.AvatarState = AvatarState;

  // ── Backward-compatible shims ────────────────────────────────────────

  let _capturedFetch = null;
  function tryCaptureFetch() {
    if (_capturedFetch) return _capturedFetch;
    try {
      if (typeof window.fetch === "function") {
        _capturedFetch = window.fetch.bind(window);
        return _capturedFetch;
      }
    } catch {}
    try {
      if (document.documentElement) {
        const _f = document.createElement("iframe");
        _f.style.display = "none";
        document.documentElement.appendChild(_f);
        if (typeof _f.contentWindow.fetch === "function") {
          _capturedFetch = _f.contentWindow.fetch.bind(_f.contentWindow);
        }
        _f.remove();
      }
    } catch {}
    try {
      if (typeof globalThis !== "undefined" && typeof globalThis.fetch === "function") {
        _capturedFetch = globalThis.fetch.bind(globalThis);
      }
    } catch {}
    return _capturedFetch;
  }
  try { tryCaptureFetch(); } catch {}
  const origDefineProperty = Object.defineProperty;

  let patchedAvatarFunctions = [];
  let clientLimitsPatched = false;
  const patchedServices = new WeakSet();

  function buildCurrentWornIds() { return getWornIds(); }

    function _defProp(name, getter, setter) {
    const desc = { enumerable: true, configurable: true };
    if (getter) desc.get = getter;
    if (setter) desc.set = setter;
    Object.defineProperty(S, name, desc);
  }

  _defProp("currentAssets", function() { return getServerAssets(); });
  _defProp("refreshPromise", function() { return _refreshPromise; }, function(v) { _refreshPromise = v; });
  _defProp("stateVersion", function() { return getStateVersion(); });
  _defProp("lastReconciliationTime", function() { return _lastReconciliationTime; }, function(v) { _lastReconciliationTime = v; });
  _defProp("desiredAssets",
    function() { return _desiredAssets; },
    function(v) { _desiredAssets = v; });
  _defProp("autoRemovalReportEnabled", function() { return false; }, function(v) {});
  _defProp("baselineReadyResolve",
    function() { return _baselineReadyResolve; },
    function(v) { _baselineReadyResolve = v; });
  _defProp("originalFetch",
    function() { return _capturedFetch || tryCaptureFetch(); },
    function(v) { _capturedFetch = v; });
  _defProp("patchedAvatarFunctions",
    function() { return patchedAvatarFunctions; },
    function(v) { patchedAvatarFunctions = v; });
  _defProp("clientLimitsPatched",
    function() { return clientLimitsPatched; },
    function(v) { clientLimitsPatched = v; });
  _defProp("knownAssets", function() { return _knownAssets; });
  _defProp("pendingAddIds", function() { return _pendingAddIds; });
  _defProp("pendingRemoveIds", function() { return _pendingRemoveIds; });
  _defProp("autoRemovedAssets", function() { return _autoRemovedAssets; });
  _defProp("wearTimestamps", function() { return _wearTimestamps; });
  _defProp("evictedIds", function() { return _evictedIds; });
  _defProp("pendingUnequips", function() {
    return {
      get size() { return _pendingActions.size; },
      set(k, v) { _pendingActions.set(k, v); },
      delete(k) { return _pendingActions.delete(k); },
      has(k) { return _pendingActions.has(k); },
      clear() { _pendingActions.clear(); },
      get(k) { return _pendingActions.get(k); },
      entries() { return _pendingActions.entries(); },
    };
  });
  _defProp("patchedServices", function() { return patchedServices; });
  _defProp("baselineReady", function() { return _baselineReady; });
  _defProp("refreshPromisePending", function() { return _refreshPromise != null; });
  _defProp("ACTION_TTL_MS", function() { return ACTION_TTL_MS; });

  _defProp("isAvatarEditorPresent",
    function() { return !!document.getElementById("avatar-react-container"); });
  _defProp("isAvatarPage",
    function() {
      try {
        return window.location.href.includes("/my/avatar") ||
          window.location.href.includes("avatar-editor") ||
          !!document.getElementById("avatar-react-container");
      } catch { return false; }
    });

  Object.assign(S, {
    AVATAR_URL: "https://avatar.roblox.com/v4/avatar",
    AVATAR_GET_URL: "https://avatar.roblox.com/v4/avatar?selectionTypes=AvatarModel",
    ASSET_TYPES: { TShirt:2,Hat:8,Shirt:11,Pants:12,Head:17,Face:18,Gear:19,Torso:27,RightArm:28,LeftArm:29,LeftLeg:30,RightLeg:31,HairAccessory:41,FaceAccessory:42,NeckAccessory:43,ShoulderAccessory:44,FrontAccessory:45,BackAccessory:46,WaistAccessory:47,EarAccessory:57,EyeAccessory:58,TShirtAccessory:64,ShirtAccessory:65,PantsAccessory:66,JacketAccessory:67,SweaterAccessory:68,ShortsAccessory:69,LeftShoeAccessory:70,RightShoeAccessory:71,DressSkirtAccessory:72,EyebrowAccessory:76,EyelashAccessory:77,DynamicHead:79,FaceMakeup:88,LipMakeup:89,EyeMakeup:90 },
    ACCESSORY_ASSET_TYPE_IDS: [8,41,42,43,44,45,46,47,57,58,64,65,66,67,68,69,70,71,72,76,77,88,89,90],
    LAYERED_ASSET_TYPE_IDS: [64,65,66,67,68,69,70,71,72,76,77,88,89,90],
    BODY_PART_TYPE_IDS: [17,18,27,28,29,30,31,79],
    CLOTHING_TYPE_IDS: [2,11,12],
    GEAR_TYPE_IDS: [19],
    MAKEUP_TYPE_IDS: [88,89,90],
    MAX_ACCESSORIES: 10,
    RECONCILIATION_COOLDOWN_MS: 2000,
    ACCESSORY_TYPE_IDS: [8,41,42,43,44,45,46,47,57,58,64,65,66,67,68,69,70,71,72,76,77,88,89,90],
    PER_TYPE_SLOT_LIMITS: { 8:3,41:1,42:1,43:1,44:1,45:1,46:1,47:1,57:1,58:1,88:6,89:6,90:6 },
    TYPE_NAMES: { 2:"T Shirt",8:"Hat",11:"Shirt",12:"Pants",17:"Head",18:"Face",19:"Gear",27:"Torso",28:"Right Arm",29:"Left Arm",30:"Left Leg",31:"Right Leg",41:"Hair Accessory",42:"Face Accessory",43:"Neck Accessory",44:"Shoulder Accessory",45:"Front Accessory",46:"Back Accessory",47:"Waist Accessory",57:"Ear Accessory",58:"Eye Accessory",64:"TShirt Accessory",65:"Shirt Accessory",66:"Pants Accessory",67:"Jacket Accessory",68:"Sweater Accessory",69:"Shorts Accessory",70:"Left Shoe Accessory",71:"Right Shoe Accessory",72:"Dress Skirt Accessory",76:"Eyebrow Accessory",77:"Eyelash Accessory",79:"Dynamic Head",88:"Face Makeup",89:"Lip Makeup",90:"Eye Makeup" },
    buildCurrentWornIds,
    tryCaptureFetch,
    origDefineProperty,
    setCurrentAssets: setServerAssets,
    resolvePendingAdds: _resolvePendingAdds,
    getDesiredAssetsList: getDesiredAssets,
  });

  let _errorLogEntries = [];
  let _patchMergeLog = [];
  S._errorLogEntries = _errorLogEntries;

  S.pushMergeEvent = function(entry) {
    try {
      _patchMergeLog.push({ ...entry, timestamp: Date.now() });
      if (_patchMergeLog.length > 100) _patchMergeLog.splice(0, _patchMergeLog.length - 100);
    } catch {}
  };
  _defProp("patchMergeLog", function() { return _patchMergeLog; });

  S.logFIFOQueue = function() {
    const now = Date.now();
    const queue = getFifoQueue();
    const clothing = getClassicClothing();
    console.group("%c[ACCESSORIES-FIFO] Accessories (classic clothing is separate)", "color:#e67e22;font-weight:bold;font-size:13px;");
    console.log("Accessories FIFO: " + queue.length + "/" + S.MAX_ACCESSORIES + " | separate classic Clothing slots: " + clothing.length);
    queue.forEach((item, i) => {
      const id = _assetId(item);
      const ts = _wearTimestamps.get(id) || 0;
      const age = ts > 0 ? Math.round((now - ts) / 1000) + "s ago" : "no timestamp";
      console.log("  " + (i+1) + ". " + id + " (type " + (_assetTypeId(item) || "?") + ") " + age);
    });
    if (clothing.length) {
      console.group("Classic Clothing (not in Accessories FIFO)");
      clothing.forEach(item => console.log("  type " + _assetTypeId(item) + ": " + item.id));
      console.groupEnd();
    }
    console.groupEnd();
    return queue;
  };

  S.log(TAG + " Initialized. Single source of truth active.");
})();
