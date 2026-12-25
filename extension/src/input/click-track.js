(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  function _onDocumentClick(event) {
    try {
      const card = S.cardType?.findCardFromTarget?.(event.target) ||
        (event.target?.closest?.("#avatar-react-container .avatar-item-list .item-card") ?? null);
      if (!card) return;

      if (card.closest(".recommendations-container")) return;

      if (S.cardType && S.cardType.isOutfitCard(card)) {
        // Outfit changes belong entirely to Roblox. Arm a short pass-through
        // window so every PATCH in Roblox's outfit-switch request burst is sent
        // unchanged, without FIFO, metadata lookup, asset merging, or rollback.
        if (typeof S.passNextAvatarPatchThrough === "function") {
          S.passNextAvatarPatchThrough();
          S.log("[CLICK] Saved outfit selected; Roblox's avatar request will pass through unchanged.");
        } else {
          S.warn("[CLICK] Saved outfit selected, but the native request bypass is unavailable.");
        }
        return;
      }

      const AS = S.AvatarState;
      if (!AS) return;

      // Capture intent without cancelling React's click. Roblox still performs
      // its normal authenticated UI action; the V4 network layer rewrites the
      // resulting wear list before it can reach the server.
      const assetId = S.cardType ? S.cardType.extractAssetId(card) : null;
      if (!assetId) return;

      const typeId = S.cardType ? S.cardType.extractAssetTypeId(card) : null;

      // Never infer a toggle direction from an empty/uninitialized avatar
      // snapshot. Doing so turns an unequip retry into an equip (or vice versa).
      if (typeof AS.hasReliableServerState === "function" && !AS.hasReliableServerState()) {
        S.warn(`[CLICK] ${assetId} ignored: avatar state is not initialized; requesting an authoritative refresh.`);
        AS.refresh();
        return;
      }

      const serverHasItem = AS.isAssetWorn(assetId);

      // Capture the display name at click time. Roblox's PATCH delta carries no
      // name, and without one the panel falls back to rendering the raw id.
      const nameEl = card.querySelector(".item-card-name, .item-card-name-link, .item-card-caption");
      const name = (nameEl?.textContent || card.getAttribute?.("title") || "").replace(/\s+/g, " ").trim().slice(0, 120) || null;

      if (serverHasItem) {
        AS.recordUnequip(assetId);
        S.log(`[CLICK] ${assetId} → UNEQUIP`);
      } else {
        AS.recordEquip(assetId, typeId, name);
        if (assetId && typeId) {
          const existing = AS.getKnownAssets().get(String(assetId)) || {};
          AS.setKnownAsset(String(assetId), { ...existing, assetType: existing.assetType || { id: typeId } });
        } else {
          S.warn(`[CLICK] ${assetId} → EQUIP has no resolved assetType; inspect the card's React inventory item metadata before trusting the PATCH.`);
        }
        const typeLabel = typeId == null
          ? "unresolved"
          : `${typeId}:${S.TYPE_NAMES?.[typeId] || "unknown"}`;
        S.log(`[CLICK] ${assetId} → EQUIP (assetType=${typeLabel})`);
      }

      requestAnimationFrame(() => {
        try { S.domEnforcer?.forceEnforce?.(); } catch {}
      });
    } catch (e) {
      S.warn(`[CLICK-TRACK] Error: ${e?.message}`);
    }
  }

  document.addEventListener("click", _onDocumentClick, true);

  Object.assign(S, {
    stopClickTrack() {
      document.removeEventListener("click", _onDocumentClick, true);
    }
  });
})();
