(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const AS = S.AvatarState;
  if (!AS) { S.warn("[avatar-flow] AvatarState not loaded"); return; }

  function isTargetPatch(method, url) {
    if (String(method || "").toUpperCase() !== "PATCH") return false;
    try {
      const parsed = new URL(String(url || ""), location.origin);
      const expected = new URL(S.AVATAR_URL);
      return parsed.origin === expected.origin && parsed.pathname === expected.pathname;
    } catch {
      return false;
    }
  }

  function _aid(asset) {
    return asset?.id != null ? String(asset.id) : null;
  }

  function _cloneArr(assets) {
    return (assets || []).filter(a => _aid(a)).map(a => { try { return JSON.parse(JSON.stringify(a)); } catch { return a; } });
  }

  // Roblox's PATCH `outgoing` entries are deltas and can contain only {id}.
  // Resolve metadata from all durable sources before serializing the final
  // avatar model. This is essential for first-time classic clothing equips:
  // the server cannot apply a new shirt/pants/T-shirt from an untyped id.
  function _preserveMeta(prev, next) {
    const id = _aid(next) || _aid(prev);
    const known = id ? AS.getKnownAssets().get(id) : null;
    const pending = id ? AS.getPendingActions().get(id) : null;
    const out = { ...(known || {}), ...(prev || {}), ...(next || {}) };

    const typeId = AS.normalizeAssetTypeId?.(
      out.assetType?.id ?? out.assetType?.Id ?? out.assetType?.name ?? out.assetType?.Name ?? out.assetType ?? out.meta?.assetTypeId ??
      out.typeId ?? out.assetTypeId ?? pending?.typeId ??
      known?.assetType?.id ?? known?.assetType?.Id ?? known?.assetType?.name ?? known?.meta?.assetTypeId
    ) ?? null;
    if ((!out.assetType || typeof out.assetType !== "object" || out.assetType.id == null) && typeId != null) {
      out.assetType = { id: typeId, name: S.TYPE_NAMES?.[typeId] || "" };
    }
    // assetType/name are local classification and presentation metadata.
    // V4 AssetWearModel only accepts id + optional AssetMetaModel in the wire body.
    if (!out.name) out.name = prev?.name || known?.name || pending?.name || "";
    if (id) S.applySliderEdits?.(id, out);
    return out;
  }

  // Must agree with avatar-state.js `_isAccessory`: every accessory-family
  // type, including layered accessory garments and makeup, shares one 10-item
  // FIFO. Only classic Clothing types 2/11/12 are excluded.
  function _isAccessory(asset) {
    let typeId = AS.normalizeAssetTypeId?.(asset?.assetType?.id ?? asset?.assetType?.Id ?? asset?.assetType?.name ?? asset?.assetType?.Name ?? asset?.assetType ?? asset?.typeId ?? asset?.assetTypeId ?? asset?.meta?.assetTypeId) ?? null;
    const pool = S.ACCESSORY_TYPE_IDS || S.ACCESSORY_ASSET_TYPE_IDS || [];
    if (!pool.includes(typeId)) {
      const id = _aid(asset);
      if (id) { const k = AS.getKnownAssets().get(id); typeId = AS.normalizeAssetTypeId?.(k?.assetType?.id ?? k?.assetType?.Id ?? k?.assetType?.name ?? k?.meta?.assetTypeId) ?? null; }
    }
    if (!pool.includes(typeId)) {
      const id = _aid(asset);
      if (id) { const c = (AS.getServerAssets() || []).find(a => String(a.id) === id); typeId = AS.normalizeAssetTypeId?.(c?.assetType?.id ?? c?.assetType?.Id ?? c?.assetType?.name ?? c?.meta?.assetTypeId) ?? null; }
    }
    if (!pool.includes(typeId)) {
      const id = _aid(asset);
      if (id) { const a = AS.getPendingActions().get(id); if (a?.typeId) typeId = AS.normalizeAssetTypeId?.(a.typeId) ?? null; }
    }
    return pool.includes(typeId);
  }

  // A rejection tombstone prevents a stale client-side inventory snapshot from
  // re-adding an item Roblox just rejected. A deliberate later card-click
  // (`recordEquip`) clears the tombstone, so retries remain possible.
  // Store the action version that failed, not just an ID. A later request may
  // have been queued before the rejection arrived; its snapshot of the old
  // equip action is NOT a deliberate retry. Only a newer equip version is.
  const _rejectedAssetIds = new Map();
  const MAX_REJECTED_ASSET_IDS = 512;
  function _rememberRejected(ids, submittedActions, fallbackVersion) {
    for (const raw of ids || []) {
      if (raw == null) continue;
      const id = String(raw);
      const failedAction = submittedActions?.get(id);
      _rejectedAssetIds.delete(id);
      _rejectedAssetIds.set(id, Number(failedAction?.version ?? fallbackVersion ?? 0));
    }
    while (_rejectedAssetIds.size > MAX_REJECTED_ASSET_IDS) {
      _rejectedAssetIds.delete(_rejectedAssetIds.keys().next().value);
    }
  }

  function _rejectedIdsFromResponse(respJson) {
    const invalid = respJson?.validation?.invalidAssets ?? respJson?.invalidAssets;
    return Array.isArray(invalid)
      ? invalid.map(item => item?.assetId ?? item?.id).filter(id => id != null).map(String)
      : [];
  }

  function _applyFifo(assets) {
    // Normalize by ID before counting. Duplicate entries must never consume a
    // slot twice or make the server snapshot differ from the displayed queue.
    const unique = [];
    const seen = new Set();
    for (const asset of assets || []) {
      const id = _aid(asset);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      unique.push(asset);
    }
    assets = unique;
    const accessories = assets.filter(_isAccessory);
    if (accessories.length <= S.MAX_ACCESSORIES) return assets;
    const excess = accessories.length - S.MAX_ACCESSORIES;
    const ts = AS.getTimestamps();
    const byAge = accessories.slice().sort((a, b) => {
      const ta = ts.get(_aid(a)) ?? 0;
      const tb = ts.get(_aid(b)) ?? 0;
      if (ta !== tb) return ta - tb;
      return String(_aid(a)).localeCompare(String(_aid(b)));
    });
    const removed = new Set(byAge.slice(0, excess).map(_aid));
    if (removed.size > 0 && AS.recordFifoEvict) {
      AS.recordFifoEvict([...removed]);
    }
    S.log("[avatar-flow] FIFO at " + accessories.length + "/" + S.MAX_ACCESSORIES + ": removing " + [...removed].join(", "));
    try { window.dispatchEvent(new CustomEvent("bun-fifo-change", { detail: { action: "evict", removedIds: [...removed], remaining: accessories.length - excess, limit: S.MAX_ACCESSORIES, timestamp: Date.now() } })); } catch {}
    return assets.filter(a => !removed.has(_aid(a)));
  }

  function _typeId(asset) {
    const id = _aid(asset);
    const known = id ? AS.getKnownAssets().get(id) : null;
    const pending = id ? AS.getPendingActions().get(id) : null;
    const server = id ? (AS.getServerAssets() || []).find(a => _aid(a) === id) : null;
    const raw = asset?.assetType?.id ?? asset?.assetType?.Id ?? asset?.assetType?.name ?? asset?.assetType?.Name ?? asset?.assetType ?? asset?.meta?.assetTypeId ??
      asset?.typeId ?? asset?.assetTypeId ?? known?.assetType?.id ?? known?.assetType?.Id ?? known?.assetType?.name ?? known?.meta?.assetTypeId ??
      server?.assetType?.id ?? server?.assetType?.Id ?? server?.assetType?.name ?? server?.meta?.assetTypeId ?? pending?.typeId;
    return AS.normalizeAssetTypeId?.(raw) ?? null;
  }

  function _isClassicClothingType(typeId) {
    return (S.CLOTHING_TYPE_IDS || [2, 11, 12]).includes(Number(typeId));
  }

  function buildServerPatch(outgoing, acknowledgedActionVersion, submittedActions) {
    // Both the action version and action map are captured at XHR.send time; the
    // merge itself runs only at the head of _patchChain. This preserves every
    // distinct equip/unequip intent even when the same ID is clicked repeatedly
    // while earlier network requests are still settling.
    const actionVersion = acknowledgedActionVersion ?? AS.getActionVersion?.() ?? AS.getStateVersion();
    const actions = submittedActions instanceof Map
      ? submittedActions
      : new Map([...AS.getPendingActions()].filter(([, action]) => (action?.version ?? 0) <= actionVersion));

    const currentServerIds = new Set((AS.getServerAssets() || []).map(_aid).filter(Boolean));

    // Only an explicit, click-tracked equip may introduce an ID that is absent
    // from the confirmed server avatar. Roblox can send stale/partial client
    // snapshots containing assets that were already removed server-side;
    // treating those IDs as new equips resurrects them and makes FIFO evict
    // genuinely worn items to stay at ten. recordEquip() stamps click order.
    let newAssetIndex = 0;
    for (const asset of outgoing || []) {
      const id = _aid(asset);
      if (id && !currentServerIds.has(id) && actions.get(id)?.action === "equip" &&
          !AS.getTimestamps().has(id)) {
        AS.setTimestamp(id, Date.now() + newAssetIndex++);
      }
    }

    const base = AS.getInFlightBase() || AS.getServerAssets() || [];
    const baseIds = new Set(_cloneArr(base).map(_aid));
    const finalById = new Map(_cloneArr(base).map(a => [_aid(a), a]));
    const outgoingById = new Map(_cloneArr(outgoing).map(a => [_aid(a), a]));
    const evicted = (AS.getEvictedIds && AS.getEvictedIds()) || new Set();

    // Classic clothing is a one-item-per-slot replacement operation, not an
    // accessory append. Remove the prior type-2/11/12 asset before merging
    // browser deltas, and suppress stale copies of that same slot from the
    // browser snapshot. Other classic slots and every accessory remain intact.
    const replacedClassicIds = new Set();
    for (const [incomingId, action] of actions) {
      if (action?.action !== "equip" || !_isClassicClothingType(action.typeId)) continue;
      const slotType = Number(action.typeId);
      for (const [existingId, existingAsset] of [...finalById]) {
        if (existingId === incomingId) continue;
        if (_typeId(existingAsset) === slotType) {
          finalById.delete(existingId);
          replacedClassicIds.add(existingId);
        }
      }
      for (const [staleId, staleAsset] of outgoingById) {
        if (staleId !== incomingId && _typeId(staleAsset) === slotType) {
          replacedClassicIds.add(staleId);
        }
      }
      if (replacedClassicIds.size) {
        S.log("[avatar-flow] Classic clothing replacement type " + slotType + ": removed " +
          [...replacedClassicIds].join(", ") + " before adding " + incomingId + ".");
      }
    }
    const nowMs = Date.now();
    const _freshUnequip = (action) => action?.action === "unequip" && action.ts != null;

    for (const id of evicted) {
      if (finalById.has(id)) finalById.delete(id);
    }
    for (const [id, action] of actions) {
      if (_freshUnequip(action)) finalById.delete(id);
    }

    for (const [id, asset] of outgoingById) {
      if (replacedClassicIds.has(id)) continue;
      if (evicted.has(id)) continue;
      if (_freshUnequip(actions.get(id))) continue;
      if (!finalById.has(id) && actions.get(id)?.action !== "equip") {
        S.log("[avatar-flow] Ignored stale client-only asset " + id + "; no explicit equip action exists.");
        continue;
      }
      if (!finalById.has(id) && _rejectedAssetIds.has(id)) {
        const rejectedAtVersion = _rejectedAssetIds.get(id);
        const action = actions.get(id);
        if (action?.action === "equip" && Number(action.version ?? 0) > rejectedAtVersion) {
          _rejectedAssetIds.delete(id); // a newer, deliberate user retry
        } else {
          S.warn("[avatar-flow] Suppressed stale client re-add of server-rejected asset " + id + ". Click it again to retry.");
          continue;
        }
      }
      // recordEquip() already stamped deliberate equips at click time. Never
      // overwrite that order with the order of IDs in Roblox's PATCH delta: the
      // client may serialize the same rapid click burst in a different order.
      // The earlier pass above only seeds timestamps for genuinely unknown IDs.
      const merged = _preserveMeta(finalById.get(id), asset);
      if (merged.assetType?.id == null) {
        S.warn("[avatar-flow] Asset " + id + " has no resolved assetType; preserving the item but Roblox may reject the equip.");
      }
      finalById.set(id, merged);
    }

    // The card click is the authoritative intent. Some Roblox UI builds omit
    // the clicked item from their first delta; the click-time known asset is
    // still sufficient to construct the correctly typed replacement.
    for (const [id, action] of actions) {
      if (action?.action !== "equip") continue;
      const known = AS.getKnownAssets().get(id);
      if (!finalById.has(id) && known) {
        const rejectedAtVersion = _rejectedAssetIds.get(id);
        if (rejectedAtVersion != null && Number(action.version ?? 0) <= rejectedAtVersion) {
          S.warn("[avatar-flow] Suppressed stale queued equip " + id + " after server rejection; a newer card click is required.");
          continue;
        }
        if (rejectedAtVersion != null) _rejectedAssetIds.delete(id);
        finalById.set(id, _preserveMeta(null, known));
      }
    }

    const mergedAssets = [...finalById.values()];
    const addedIds = mergedAssets.map(_aid).filter(id => id && !baseIds.has(id));
    _assertNewAssetsTyped(mergedAssets, base);
    const finalAssets = _applyFifo(mergedAssets);
    return { finalAssets, addedIds, actionVersion };
  }

  function _assertNewAssetsTyped(assets, baseAssets) {
    const baseIds = new Set((baseAssets || []).map(_aid).filter(Boolean));
    const unknown = (assets || []).filter(asset => {
      const id = _aid(asset);
      return id && !baseIds.has(id) && _typeId(asset) == null;
    }).map(_aid);
    if (unknown.length) {
      throw new Error("FIFO blocked: cannot classify newly added asset type(s): " + unknown.join(", "));
    }
  }

  function refreshServerState(actionVersion, requestId) {
    // Return the refresh promise so the serialized PATCH queue can wait for an
    // authoritative snapshot after a rejection before constructing the next
    // request. Previously the refresh was fire-and-forget, allowing queued work
    // to reuse a state that the server had already rejected.
    return AS.refresh({ actionVersion, requestId }).then((result) => {
      if (!result) { S.warn("[avatar-flow] Server refresh returned no data."); return null; }
      try {
        window.dispatchEvent(new CustomEvent("bun-avatar-changed", {
          detail: { assetCount: AS.getServerAssets()?.length ?? 0, success: true, timestamp: Date.now() }
        }));
      } catch {}
      S.log("[avatar-flow] Server confirmed " + (AS.getServerAssets()?.length ?? 0) + " avatar assets.");
      return result;
    }).catch(e => {
      S.warn("[avatar-flow] Server refresh failed:", e?.message || e);
      return null;
    });
  }


  // Restore local metadata from the cache before adopting an incomplete server
  // response. These values never leak into the V4 request serializer.
  function _rehydrate(assets) {
    const known = AS.getKnownAssets();
    const previous = new Map((AS.getServerAssets() || []).map(asset => [_aid(asset), asset]));
    const pending = AS.getPendingActions();
    return (assets || []).map(asset => {
      const id = _aid(asset);
      if (!id) return asset;
      const source = known.get(id) || previous.get(id);
      const out = { ...asset };
      if (out.assetType == null && source?.assetType != null) out.assetType = source.assetType;
      if (out.name == null && source?.name != null) out.name = source.name;
      if (out.meta == null && source?.meta != null) out.meta = source.meta;
      const typeId = Number(out.assetType?.id ?? out.assetType?.Id ?? out.assetType ??
        out.meta?.assetTypeId ?? pending.get(id)?.typeId);
      if (out.assetType == null && Number.isInteger(typeId) && typeId > 0) {
        out.assetType = { id: typeId, name: S.TYPE_NAMES?.[typeId] || "" };
      }
      if (out.meta == null && Number.isInteger(typeId) && typeId > 0) {
        out.meta = { assetTypeId: typeId };
      }
      return out;
    });
  }

  function _settle(respJson, assets, requestContext) {
    const accepted = AS.confirmServerResponse(
      _rehydrate(assets), requestContext?.actionVersion, requestContext?.requestId
    );
    if (!accepted) {
      S.warn("[avatar-flow] PATCH confirmation was not a valid avatar snapshot; re-syncing.");
      return refreshServerState(requestContext?.actionVersion, requestContext?.requestId);
    }
    if (AS.getPendingActions().size > 0) {
      S.log("[avatar-flow] Newer click actions preserved after PATCH confirmation: " + AS.getPendingActions().size);
    }
    try {
      window.dispatchEvent(new CustomEvent("bun-avatar-changed", {
        detail: { assetCount: assets.length, success: respJson?.success !== false, timestamp: Date.now() }
      }));
    } catch {}

    const stillUntyped = (assets || []).some(asset => {
      const id = _aid(asset);
      if (!id) return false;
      return (asset.assetType?.id ?? asset.assetType?.Id ?? asset.assetType ?? asset.meta?.assetTypeId) == null &&
        AS.getAssetType(id) == null;
    });
    if (stillUntyped) {
      S.warn("[avatar-flow] " + assets.length + " assets settled without a resolvable type; re-syncing.");
      return refreshServerState(requestContext?.actionVersion, requestContext?.requestId);
    }
    return Promise.resolve(true);
  }

  function _describeValidation(respJson) {
    try {
      const validation = respJson?.validation;
      if (!validation) return null;
      const invalid = validation.invalidAssets || respJson.invalidAssets || null;
      if (Array.isArray(invalid) && invalid.length > 0) {
        const ids = invalid.map(asset => asset?.assetId ?? asset?.id).filter(Boolean);
        return "invalidAssets[" + ids.length + "]: " + ids.join(", ");
      }
      return "validation present, no invalidAssets";
    } catch { return "validation present (unparseable)"; }
  }

  function captureAssetTypesFromResponse(xhr) {
    try {
      const url = xhr.__bunAvatarRequest?.url || "";
      if (!url) return;
      const text = xhr.responseText;
      if (!text || text.length < 20) return;
      const json = JSON.parse(text);
      let items = [];
      if (Array.isArray(json)) items = json;
      else if (json && typeof json === "object") items = json.data ?? json.items ?? json.assets ?? [];
      if (!Array.isArray(items) || items.length === 0) return;
      let captured = 0;
      for (const item of items) {
        if (!item || typeof item !== "object") continue;
        const id = item.id ?? item.assetId ?? item.AssetId;
        if (id == null) continue;
        const type = item.assetType ?? item.AssetType ?? item.wearableAssetType;
        if (type == null) continue;
        const typeId = typeof type === "object" ? (type.id ?? type.Id) : type;
        const numericType = Number(typeId);
        if (!Number.isInteger(numericType) || !Object.prototype.hasOwnProperty.call(S.TYPE_NAMES || {}, numericType)) continue;
        const key = String(id);
        const existing = AS.getKnownAssets().get(key) || {};
        const existingType = Number(existing.assetType?.id ?? existing.assetType?.Id ?? existing.assetType ?? existing.meta?.assetTypeId);
        if (!Number.isInteger(existingType) || existingType <= 0) {
          AS.setKnownAsset(key, {
            ...existing,
            id: key,
            assetType: { id: numericType, name: typeof type === "object" ? (type.name ?? type.Name ?? S.TYPE_NAMES?.[numericType] ?? "") : (S.TYPE_NAMES?.[numericType] ?? "") },
            meta: { ...(existing.meta || {}), assetTypeId: numericType },
          });
          captured++;
        }
      }
      if (captured > 0) S.log("[avatar-flow] Captured " + captured + " asset types from " + url.split("?")[0]);
    } catch {}
  }

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  const nativeFetch = window.fetch;
  let _patchChain = Promise.resolve();
  let _flowStopped = false;
  let _nativeOutfitPassThroughUntil = 0;
  let _nativeOutfitRefreshTimer = null;
  let _nativeOutfitRequestsInFlight = 0;
  let _nativeOutfitHadSuccess = false;
  let _nativeOutfitLastTransport = "unknown";
  // Roblox may emit delayed follow-up avatar PATCHes while applying a saved
  // outfit. Keep the requests native for a bounded transition window instead
  // of consuming a one-shot marker or letting a late PATCH fall into FIFO.
  // Nothing in this window is parsed, rewritten, queued, classified, or rolled back.
  const OUTFIT_PASS_THROUGH_WINDOW_MS = 30000;
  const OUTFIT_PENDING_POLL_MS = 250;
  const WATCHDOG_MS = 30000;

  function _clearNativeOutfitRefreshTimer() {
    if (_nativeOutfitRefreshTimer != null) clearTimeout(_nativeOutfitRefreshTimer);
    _nativeOutfitRefreshTimer = null;
  }

  function _finishNativeOutfitWindow() {
    if (_nativeOutfitRequestsInFlight > 0) {
      _scheduleNativeOutfitFinish(OUTFIT_PENDING_POLL_MS);
      return;
    }
    _clearNativeOutfitRefreshTimer();
    _nativeOutfitPassThroughUntil = 0;
    if (!_nativeOutfitHadSuccess) return;

    _nativeOutfitHadSuccess = false;
    const transport = _nativeOutfitLastTransport;
    S.log("[avatar-flow] Native outfit transition ended; performing one read-only avatar refresh.");
    AS.refresh().then(assets => {
      if (!assets) {
        S.warn("[avatar-flow] Native outfit state refresh failed after " + transport + "; Roblox's requests were left untouched.");
        return;
      }
      AS.clearEvictedIds?.();
      S.sliderEdits?.clear?.();
      try {
        window.dispatchEvent(new CustomEvent("bun-avatar-changed", {
          detail: { assetCount: AS.getServerAssets()?.length ?? 0, success: true, nativeOutfit: true, timestamp: Date.now() }
        }));
      } catch {}
      S.log("[avatar-flow] Observed " + (AS.getServerAssets()?.length ?? 0) + " server avatar assets after native outfit change.");
    }).catch(error => {
      S.warn("[avatar-flow] Native outfit state refresh failed:", error?.message || error);
    });
  }

  function _scheduleNativeOutfitFinish(delay) {
    _clearNativeOutfitRefreshTimer();
    _nativeOutfitRefreshTimer = setTimeout(() => {
      _nativeOutfitRefreshTimer = null;
      if (_nativeOutfitRequestsInFlight > 0) {
        _scheduleNativeOutfitFinish(OUTFIT_PENDING_POLL_MS);
        return;
      }
      if (Date.now() < _nativeOutfitPassThroughUntil) {
        _scheduleNativeOutfitFinish(_nativeOutfitPassThroughUntil - Date.now());
        return;
      }
      _finishNativeOutfitWindow();
    }, Math.max(0, delay));
  }

  // A saved-outfit click grants Roblox a fixed, bounded period to complete its
  // own avatar-write sequence. A fixed window is intentional: resetting a
  // short quiet timer after the first PATCH allowed delayed follow-up writes to
  // fall back into the accessory FIFO. Repeated outfit clicks simply restart
  // the native window; they do not create an outfit action or touch AvatarState.
  function passNextAvatarPatchThrough() {
    const alreadyActive = Boolean(_nativeOutfitRequestsInFlight > 0 || (_nativeOutfitPassThroughUntil && Date.now() <= _nativeOutfitPassThroughUntil));
    if (!alreadyActive) {
      _nativeOutfitHadSuccess = false;
      _nativeOutfitRequestsInFlight = 0;
      _nativeOutfitLastTransport = "unknown";
    }
    _nativeOutfitPassThroughUntil = Date.now() + OUTFIT_PASS_THROUGH_WINDOW_MS;
    _scheduleNativeOutfitFinish(OUTFIT_PASS_THROUGH_WINDOW_MS);
    S.log("[avatar-flow] Roblox outfit transition has a 30-second native pass-through window; avatar PATCH bodies remain untouched.");
  }

  function beginNativeOutfitPatch() {
    if (!_nativeOutfitPassThroughUntil) return false;
    if (Date.now() > _nativeOutfitPassThroughUntil && _nativeOutfitRequestsInFlight === 0) {
      _finishNativeOutfitWindow();
      return false;
    }
    _nativeOutfitRequestsInFlight++;
    _clearNativeOutfitRefreshTimer();
    return true;
  }

  function completeNativeOutfitPatch(status, transport) {
    _nativeOutfitRequestsInFlight = Math.max(0, _nativeOutfitRequestsInFlight - 1);
    _nativeOutfitLastTransport = transport || _nativeOutfitLastTransport;
    const succeeded = Number(status) >= 200 && Number(status) < 300;
    if (succeeded) {
      _nativeOutfitHadSuccess = true;
      S.log("[avatar-flow] Roblox completed a native outfit PATCH (" + transport + "); request was not processed by FIFO.");
    } else {
      S.warn("[avatar-flow] Roblox's native outfit request failed (" + (status || "network error") + "). The original request was left untouched.");
    }
    // Keep the original deadline. If the window has elapsed while a request
    // was in flight, finish as soon as all native requests settle.
    if (_nativeOutfitPassThroughUntil) {
      if (_nativeOutfitRequestsInFlight > 0) {
        _scheduleNativeOutfitFinish(OUTFIT_PENDING_POLL_MS);
      } else {
        _scheduleNativeOutfitFinish(Math.max(0, _nativeOutfitPassThroughUntil - Date.now()));
      }
    }
  }

  S.isNativeOutfitPassThroughActive = () =>
    Boolean(_nativeOutfitPassThroughUntil && (Date.now() <= _nativeOutfitPassThroughUntil || _nativeOutfitRequestsInFlight > 0));

  S.passNextAvatarPatchThrough = passNextAvatarPatchThrough;

  // All avatar writes (whether issued through XHR or fetch) share one FIFO
  // request lane. It serializes the whole request/response/refresh lifecycle,
  // not merely the call to send(), so a later request never merges against a
  // server snapshot that an earlier request has not finished confirming.
  function enqueuePatch(task) {
    const run = _patchChain.then(task, task);
    _patchChain = run.catch(error => {
      S.warn("[avatar-flow] Serialized request lane recovered:", error?.message || error);
    });
    return run;
  }

  S.runInSaveLane = task => enqueuePatch(task);

  function captureSubmission() {
    AS.prunePendingActions?.();
    const actionVersion = AS.getActionVersion?.() ?? AS.getStateVersion();
    const actions = new Map([...AS.getPendingActions()]
      .filter(([, action]) => (action?.version ?? 0) <= actionVersion)
      .map(([id, action]) => [id, {
        ...action,
        ...(Array.isArray(action?.assets) ? { assets: _cloneArr(action.assets) } : {}),
      }]));
    return { actionVersion, actions, submittedAt: Date.now() };
  }

  async function readBodyText(body, request) {
    if (typeof body === "string") return body;
    if (body == null && request && typeof request.clone === "function") {
      return request.clone().text();
    }
    if (typeof Blob !== "undefined" && body instanceof Blob) return body.text();
    if (body instanceof ArrayBuffer) return new TextDecoder().decode(body);
    if (ArrayBuffer.isView(body)) return new TextDecoder().decode(body);
    throw new Error("Unsupported body type for an avatar PATCH; blocked to preserve FIFO integrity.");
  }

  function _assetsLocation(json) {
    const model = json?.avatarDefinition?.updateAvatarModel;
    if (!model || typeof model !== "object") return { present: false, assets: null };
    return {
      present: Object.prototype.hasOwnProperty.call(model, "assets"),
      assets: model.assets,
    };
  }

  // Do not send local classification metadata. Roblox's V4 AssetWearModel is
  // `{ id, meta? }`; synthetic `assetTypeId` is retained only in local state.
  function _serializeWearAssets(assets) {
    return (assets || []).map(asset => {
      const id = _aid(asset);
      if (!id || !/^\d+$/.test(id)) throw new Error("Invalid wearable asset id: " + id);
      const numericId = Number(id);
      if (!Number.isSafeInteger(numericId) || numericId <= 0) throw new Error("Unsafe wearable asset id: " + id);
      const item = { id: numericId };
      if (asset?.meta && typeof asset.meta === "object" && !Array.isArray(asset.meta)) {
        const meta = {};
        for (const key of ["order", "puffiness", "position", "rotation", "scale", "headShape", "staticFacialAnimation", "version"]) {
          if (Object.prototype.hasOwnProperty.call(asset.meta, key)) meta[key] = asset.meta[key];
        }
        if (Object.keys(meta).length) item.meta = meta;
      }
      return item;
    });
  }

  function _validateV4UpdateTypes(json, requiresAssetUpdate) {
    const hasMask = Object.prototype.hasOwnProperty.call(json || {}, "updateTypes");
    if (!hasMask) {
      if (requiresAssetUpdate) {
        throw new Error("V4 avatar PATCH contains an assets update but is missing the required UpdateAssets field mask.");
      }
      return;
    }

    const types = json.updateTypes;
    // Roblox's V4 avatar PATCH uses string field-mask names, not integer IDs.
    // The live Avatar Editor sends ["UpdateAssets"]. Keep the mask intact and
    // only require the matching mask when we rewrite the assets collection.
    // Unknown non-empty string names are passed through unchanged so newer
    // Roblox update masks (for unrelated avatar-config fields) remain usable.
    if (!Array.isArray(types) || types.length === 0 ||
        types.some(value => typeof value !== "string" || value.trim().length === 0)) {
      throw new Error("V4 avatar PATCH has an invalid updateTypes field; expected a non-empty array of string field-mask names.");
    }
    if (requiresAssetUpdate && !types.includes("UpdateAssets")) {
      throw new Error("V4 avatar PATCH contains avatarModel.assets but updateTypes does not include UpdateAssets; request blocked rather than sending an unapplied FIFO rewrite.");
    }
  }

  async function _normalizePatchJson(json, submission, requestId) {
    const location = _assetsLocation(json);
    _validateV4UpdateTypes(json, location.present);
    if (location.present && !AS.hasReliableServerState?.()) {
      throw new Error("FIFO blocked: no reliable typed V4 server baseline is available yet; refresh and retry the click.");
    }
    if (!location.present) {
      return { json, isAssetUpdate: false, context: null };
    }
    if (!Array.isArray(location.assets)) {
      throw new Error("avatarDefinition.updateAvatarModel.assets is present but is not an array; request blocked.");
    }

    const outgoingSnapshot = _cloneArr(location.assets);
    const built = buildServerPatch(outgoingSnapshot, submission.actionVersion, submission.actions);
    const finalAssets = built.finalAssets;
    const wireAssets = _serializeWearAssets(finalAssets);
    json.avatarDefinition.updateAvatarModel.assets = wireAssets;

    const context = {
      requestId,
      actionVersion: built.actionVersion ?? submission.actionVersion,
      finalAssets,
      addedIds: built.addedIds || [],
      submittedActions: submission.actions,
      submittedAt: submission.submittedAt,
      startedAt: Date.now(),
      outgoingCount: outgoingSnapshot.length,
    };
    S.fifoNetworkStatus = "queued";
    S.fifoNetworkLastError = null;
    return { json, isAssetUpdate: true, context };
  }

  async function _handleAvatarResponse(status, statusText, responseText, context) {
    if (!context) return;
    if (status >= 200 && status < 300) {
      let respJson = null;
      try { respJson = responseText ? JSON.parse(responseText) : null; } catch {}
      const envelope = respJson?.data && typeof respJson.data === "object" ? respJson.data : respJson;
      const looksLikeModel = !!envelope && (envelope.avatarModel || envelope.avatarDefinition || envelope.avatarWearing);
      const respAssets = (looksLikeModel && S.findAssets) ? S.findAssets(envelope) : null;
      if (Array.isArray(respAssets) && respAssets.length > 0) {
        await _settle(respJson, respAssets, context);
        S.fifoNetworkStatus = "confirmed";
        return;
      }

      const invalidIds = _rejectedIdsFromResponse(respJson);
      const invalidDesc = _describeValidation(respJson);
      if (respJson?.success === true && invalidIds.length === 0) {
        await _settle(respJson, context.finalAssets, context);
        S.fifoNetworkStatus = "confirmed";
        return;
      }

      if (respJson?.success === false || invalidIds.length > 0) {
        _rememberRejected(invalidIds.length ? invalidIds : context.addedIds,
          context.submittedActions, context.actionVersion);
        S.warn("[avatar-flow] Server rejected part of the update: " +
          (respJson?.success === false ? "success=false " : "") +
          (invalidDesc || "invalid assets") + "; client will reconcile from the server.");
      } else {
        S.warn("[avatar-flow] Avatar PATCH returned HTTP " + status + " without a recognizable success/model payload; reconciling.");
      }
      AS.rollback("PATCH response did not confirm requested avatar", context.actionVersion, context.requestId);
      await refreshServerState(context.actionVersion, context.requestId);
      S.fifoNetworkStatus = "reconciled";
      return;
    }

    _rememberRejected(context.addedIds, context.submittedActions, context.actionVersion);
    S.warn("[avatar-flow] PATCH #" + context.requestId + " failed: HTTP " + status +
      (statusText ? " " + statusText : "") + (responseText ? " · " + String(responseText).slice(0, 240) : ""));
    AS.rollback("PATCH failed: HTTP " + status, context.actionVersion, context.requestId);
    await refreshServerState(context.actionVersion, context.requestId);
    S.fifoNetworkStatus = "reconciled";
  }

  function _requestId() {
    S._patchRequestSequence = (S._patchRequestSequence || 0) + 1;
    return S._patchRequestSequence;
  }

  function _installXhr() {
    if (XMLHttpRequest.prototype.open === wrappedOpen && XMLHttpRequest.prototype.send === wrappedSend) return;
    XMLHttpRequest.prototype.open = wrappedOpen;
    XMLHttpRequest.prototype.send = wrappedSend;
  }

  function wrappedOpen(method, url) {
    this.__bunAvatarRequest = { method, url };
    return nativeOpen.apply(this, arguments);
  }

  async function _sendNativeXhrAndReconcile(xhr, originalArgs, submission, requestId, reason) {
    S.warn("[avatar-flow] PATCH #" + requestId + " is bypassing FIFO and being sent unchanged to Roblox: " + reason);
    S.fifoNetworkStatus = "native-bypass";
    S.fifoNetworkLastError = String(reason || "Request could not be safely inspected");
    AS.rollback("PATCH sent natively after FIFO inspection failure", submission.actionVersion, requestId);
    await new Promise(resolve => {
      let settled = false;
      let timer = null;
      const finish = () => { if (settled) return; settled = true; if (timer != null) clearTimeout(timer); resolve(); };
      xhr.addEventListener("loadend", finish, { once: true });
      xhr.addEventListener("abort", finish, { once: true });
      timer = setTimeout(() => { try { xhr.abort(); } catch {} finish(); }, WATCHDOG_MS);
      try { nativeSend.apply(xhr, originalArgs); }
      catch (error) { S.warn("[avatar-flow] Native fallback dispatch failed:", error?.message || error); finish(); }
    });
    await refreshServerState(submission.actionVersion, requestId);
  }

  function wrappedSend(body) {
    const xhr = this;
    const request = xhr.__bunAvatarRequest;
    const originalArgs = Array.from(arguments);
    if (_flowStopped || !isTargetPatch(request?.method, request?.url)) {
      if (request?.url) {
        xhr.addEventListener("loadend", function() {
          try { captureAssetTypesFromResponse(this); } catch {}
        }, { once: true });
      }
      return nativeSend.apply(xhr, originalArgs);
    }

    if (beginNativeOutfitPatch()) {
      // Do not parse, clone, serialize, queue, validate, or rewrite this body.
      // Every PATCH in the active outfit-switch burst remains Roblox-owned.
      S.log("[avatar-flow] Native outfit PATCH passed through unchanged (XHR).");
      xhr.addEventListener("loadend", function() {
        completeNativeOutfitPatch(this.status, "XHR");
      }, { once: true });
      try { return nativeSend.apply(xhr, originalArgs); }
      catch (error) { completeNativeOutfitPatch(0, "XHR"); throw error; }
    }

    xhr.addEventListener("loadend", function() {
      try { captureAssetTypesFromResponse(this); } catch {}
    }, { once: true });

    const submission = captureSubmission();
    const requestId = _requestId();
    let canceledBeforeDispatch = false;
    let dispatched = false;
    let settlementStarted = false;
    let completed = false;
    let watchdog = null;

    xhr.addEventListener("abort", () => {
      if (!dispatched) canceledBeforeDispatch = true;
    }, { once: true });

    enqueuePatch(async () => {
      if (canceledBeforeDispatch || (typeof xhr.readyState === "number" && xhr.readyState === 0)) {
        AS.rollback("PATCH canceled before dispatch", submission.actionVersion, requestId);
        return;
      }
      let json;
      try {
        const bodyText = await readBodyText(body);
        json = JSON.parse(bodyText);
      } catch (error) {
        await _sendNativeXhrAndReconcile(xhr, originalArgs, submission, requestId, error?.message || error);
        return;
      }

      let normalized;
      try { normalized = await _normalizePatchJson(json, submission, requestId); }
      catch (error) {
        await _sendNativeXhrAndReconcile(xhr, originalArgs, submission, requestId, error?.message || error);
        return;
      }

      if (!normalized.isAssetUpdate) {
        // Non-wearable V4 avatar changes are serialized too, but left intact.
        await new Promise(resolve => {
          let done = false;
          const finish = () => { if (done) return; done = true; clearTimeout(watchdog); resolve(); };
          xhr.addEventListener("loadend", finish, { once: true });
          xhr.addEventListener("abort", finish, { once: true });
          watchdog = setTimeout(() => { try { xhr.abort(); } catch {} finish(); }, WATCHDOG_MS);
          try { dispatched = true; nativeSend.apply(xhr, originalArgs); }
          catch (error) { S.warn("[avatar-flow] Non-asset avatar PATCH dispatch failed:", error?.message || error); finish(); }
        });
        return;
      }

      const context = normalized.context;
      xhr.__bunPatchContext = context;
      AS.setInFlight(context.finalAssets, S.stateVersion, context.actionVersion, requestId);
      const wireBody = JSON.stringify(normalized.json);
      xhr.__bunPatchBody = wireBody;
      const args = originalArgs.slice();
      args[0] = wireBody;

      S.log("[avatar-flow] PATCH #" + requestId + " " + context.outgoingCount + " client assets → " +
        context.finalAssets.length + " server assets (queued " + (context.startedAt - context.submittedAt) + "ms).");
      await new Promise(resolve => {
        const finish = () => {
          if (completed) return;
          completed = true;
          clearTimeout(watchdog);
          resolve();
        };
        xhr.addEventListener("loadend", async () => {
          if (completed || settlementStarted) return;
          settlementStarted = true;
          try { await _handleAvatarResponse(xhr.status, xhr.statusText, xhr.responseText, context); }
          catch (error) {
            S.warn("[avatar-flow] Response settlement failed:", error?.message || error);
            AS.rollback("PATCH response settlement failed", context.actionVersion, requestId);
            await refreshServerState(context.actionVersion, requestId);
          } finally { finish(); }
        }, { once: true });
        xhr.addEventListener("abort", () => {
          if (!dispatched) { finish(); return; }
          if (completed || settlementStarted) return;
          settlementStarted = true;
          _handleAvatarResponse(xhr.status || 0, "aborted", "", context)
            .catch(error => S.warn("[avatar-flow] Abort reconciliation failed:", error?.message || error))
            .finally(finish);
        }, { once: true });
        watchdog = setTimeout(() => {
          if (completed || settlementStarted) return;
          settlementStarted = true;
          S.warn("[avatar-flow] PATCH #" + requestId + " exceeded " + WATCHDOG_MS + "ms; aborting and reconciling.");
          try { xhr.abort(); } catch {}
          _handleAvatarResponse(0, "watchdog timeout", "", context)
            .catch(error => S.warn("[avatar-flow] Timeout reconciliation failed:", error?.message || error))
            .finally(finish);
        }, WATCHDOG_MS);
        try {
          dispatched = true;
          nativeSend.apply(xhr, args);
        } catch (error) {
          S.warn("[avatar-flow] PATCH dispatch failed:", error?.message || error);
          AS.rollback("PATCH dispatch exception", context.actionVersion, requestId);
          refreshServerState(context.actionVersion, requestId).finally(finish);
        }
      });
    }).catch(error => {
      S.warn("[avatar-flow] XHR queue item failed:", error?.message || error);
    });
    return undefined;
  }

  // Abort-aware watchdog for fetch-based avatar writes. The shared queue must
  // not remain occupied forever if Roblox's request stalls. Preserve an
  // external AbortSignal by forwarding its abort to our own controller; using
  // our controller lets the watchdog abort without mutating the caller's init.
  function fetchWithWatchdog(input, init, caller, requestId) {
    const Controller = window.AbortController || globalThis.AbortController;
    if (typeof Controller !== "function") {
      return Promise.reject(new Error("AbortController is unavailable; avatar PATCH was not dispatched."));
    }

    const controller = new Controller();
    const callerSignal = init?.signal || input?.signal || null;
    let externalAbort = null;
    const dispatchInit = { ...(init || {}), signal: controller.signal };

    if (callerSignal) {
      if (callerSignal.aborted) {
        try { controller.abort(callerSignal.reason); } catch { controller.abort(); }
      } else if (typeof callerSignal.addEventListener === "function") {
        externalAbort = () => {
          try { controller.abort(callerSignal.reason); } catch { controller.abort(); }
        };
        callerSignal.addEventListener("abort", externalAbort, { once: true });
      }
    }

    let watchdog = null;
    const request = Promise.resolve().then(() => nativeFetch.call(caller, input, dispatchInit));
    const timeout = new Promise((_, reject) => {
      watchdog = setTimeout(() => {
        const error = new Error("Avatar PATCH #" + requestId + " exceeded " + WATCHDOG_MS + "ms; request aborted for reconciliation.");
        error.name = "TimeoutError";
        try { controller.abort(error); } catch { controller.abort(); }
        reject(error);
      }, WATCHDOG_MS);
    });

    return Promise.race([request, timeout]).finally(() => {
      if (watchdog != null) clearTimeout(watchdog);
      if (externalAbort && callerSignal?.removeEventListener) {
        callerSignal.removeEventListener("abort", externalAbort);
      }
    });
  }

  async function readFetchResponseTextWithWatchdog(response, requestId) {
    if (!response?.clone) return "";
    const cloned = response.clone();
    let watchdog = null;
    const timeout = new Promise((_, reject) => {
      watchdog = setTimeout(() => {
        try { cloned.body?.cancel?.(); } catch {}
        const error = new Error("Avatar PATCH #" + requestId + " response body exceeded " + WATCHDOG_MS + "ms.");
        error.name = "TimeoutError";
        reject(error);
      }, WATCHDOG_MS);
    });
    try {
      return await Promise.race([cloned.text(), timeout]);
    } finally {
      if (watchdog != null) clearTimeout(watchdog);
    }
  }

  function wrappedFetch(input, init) {
    if (_flowStopped) return nativeFetch.apply(this, arguments);
    const requestUrl = typeof input === "string" || input instanceof URL ? String(input) : input?.url;
    const method = init?.method || input?.method || "GET";
    if (!isTargetPatch(method, requestUrl)) return nativeFetch.apply(this, arguments);

    if (beginNativeOutfitPatch()) {
      // Preserve the exact native fetch call and body. Follow-up avatar PATCHes
      // in this same outfit transition use this same pass-through path.
      S.log("[avatar-flow] Native outfit PATCH passed through unchanged (fetch).");
      let nativeResult;
      try { nativeResult = nativeFetch.apply(this, arguments); }
      catch (error) { completeNativeOutfitPatch(0, "fetch"); throw error; }
      return Promise.resolve(nativeResult).then(response => {
        completeNativeOutfitPatch(response?.status, "fetch");
        return response;
      }, error => {
        completeNativeOutfitPatch(0, "fetch");
        throw error;
      });
    }

    const submission = captureSubmission();
    const requestId = _requestId();
    return enqueuePatch(async () => {
      let json;
      try {
        const bodyText = await readBodyText(init?.body, init?.body == null ? input : null);
        json = JSON.parse(bodyText);
      } catch (error) {
        S.fifoNetworkStatus = "native-bypass";
        S.fifoNetworkLastError = error?.message || String(error);
        S.warn("[avatar-flow] fetch PATCH #" + requestId + " is being sent unchanged to Roblox after inspection failure: " + S.fifoNetworkLastError);
        AS.rollback("fetch PATCH sent natively after inspection failure", submission.actionVersion, requestId);
        let response;
        try { response = await nativeFetch.apply(this, arguments); }
        finally { await refreshServerState(submission.actionVersion, requestId); }
        return response;
      }

      let normalized;
      try { normalized = await _normalizePatchJson(json, submission, requestId); }
      catch (error) {
        S.fifoNetworkStatus = "native-bypass";
        S.fifoNetworkLastError = error?.message || String(error);
        S.warn("[avatar-flow] fetch PATCH #" + requestId + " is being sent unchanged to Roblox after normalization failure: " + S.fifoNetworkLastError);
        AS.rollback("fetch PATCH sent natively after normalization failure", submission.actionVersion, requestId);
        let response;
        try { response = await nativeFetch.apply(this, arguments); }
        finally { await refreshServerState(submission.actionVersion, requestId); }
        return response;
      }

      const nextInit = { ...(init || {}), method: "PATCH" };
      let requestInput = input;
      if (normalized.isAssetUpdate) {
        const body = JSON.stringify(normalized.json);
        nextInit.body = body;
        if (typeof Request !== "undefined" && input instanceof Request) {
          requestInput = new Request(input, nextInit);
          delete nextInit.body;
          delete nextInit.method;
        }
      } else if (init?.body == null && typeof Request !== "undefined" && input instanceof Request) {
        requestInput = input;
      }

      if (!normalized.isAssetUpdate) {
        // Other avatar PATCH changes share the lane and watchdog too, so a
        // hung body-only update cannot block later accessory requests.
        return fetchWithWatchdog(requestInput, normalized.isAssetUpdate ? nextInit : init, this, requestId);
      }

      const context = normalized.context;
      AS.setInFlight(context.finalAssets, S.stateVersion, context.actionVersion, requestId);
      S.fifoNetworkStatus = "sent";
      S.log("[avatar-flow] fetch PATCH #" + requestId + " " + context.outgoingCount + " client assets → " + context.finalAssets.length + " server assets.");
      let response;
      try {
        response = await fetchWithWatchdog(requestInput, nextInit, this, requestId);
      } catch (error) {
        _rememberRejected(context.addedIds, context.submittedActions, context.actionVersion);
        AS.rollback("fetch PATCH network exception", context.actionVersion, requestId);
        await refreshServerState(context.actionVersion, requestId);
        S.fifoNetworkStatus = "reconciled";
        throw error;
      }

      try {
        const responseText = await readFetchResponseTextWithWatchdog(response, requestId);
        await _handleAvatarResponse(response.status, response.statusText, responseText, context);
      } catch (error) {
        S.warn("[avatar-flow] fetch response settlement failed:", error?.message || error);
        AS.rollback("fetch PATCH response settlement failed", context.actionVersion, requestId);
        await refreshServerState(context.actionVersion, requestId);
      }
      return response;
    });
  }

  _installXhr();
  if (typeof nativeFetch === "function") {
    window.fetch = wrappedFetch;
  }

  S.stopAvatarPatchFlow = function() {
    _flowStopped = true;
    _nativeOutfitPassThroughUntil = 0;
    _nativeOutfitRequestsInFlight = 0;
    _nativeOutfitHadSuccess = false;
    _clearNativeOutfitRefreshTimer();
    delete S.passNextAvatarPatchThrough;
    delete S.isNativeOutfitPassThroughActive;
    if (XMLHttpRequest.prototype.open === wrappedOpen) XMLHttpRequest.prototype.open = nativeOpen;
    if (XMLHttpRequest.prototype.send === wrappedSend) XMLHttpRequest.prototype.send = nativeSend;
    if (typeof nativeFetch === "function" && window.fetch === wrappedFetch) window.fetch = nativeFetch;
  };

  S.log("[avatar-flow] FIFO active. XHR + fetch avatar writes serialized through one lane.");

})();
