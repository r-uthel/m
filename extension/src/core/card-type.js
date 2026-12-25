(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const OUTFIT_SELECTOR = [
    ".outfit-card",
    "[class*=\"outfit-card\"]",
    "[data-testid*=\"outfit\"]",
    "[data-outfit-id]",
    "[data-outfitid]",
    "a[href*=\"/outfits/\"]",
    "a[href*=\"/outfit/\"]",
  ].join(",");

  const CARD_SELECTOR = [
    ".item-card",
    "[data-testid*=\"item-card\"]",
    "[data-asset-id][role=\"button\"]",
    OUTFIT_SELECTOR,
  ].join(",");

  function isOutfitCard(cardEl) {
    if (!cardEl) return false;
    // Outfit tiles are not consistently rendered as item-card elements.
    // Recognize both dedicated outfit tiles and an outfit marker nested in
    // a generic card wrapper, without treating ordinary catalog links as outfits.
    return !!cardEl.matches?.(OUTFIT_SELECTOR) ||
      !!cardEl.closest?.(OUTFIT_SELECTOR) ||
      !!cardEl.querySelector?.(OUTFIT_SELECTOR);
  }

  function findCardFromTarget(target) {
    let element = target;
    if (!element || typeof element.closest !== "function") element = element?.parentElement;
    if (!element || typeof element.closest !== "function") return null;
    const card = element.closest(CARD_SELECTOR);
    if (!card) return null;
    const avatarRoot = card.closest?.("#avatar-react-container");
    return avatarRoot ? card : null;
  }

  function isAssetCard(cardEl) {
    if (!cardEl) return false;
    return !isOutfitCard(cardEl);
  }

  let _fiberKeySuffix = null;
  function _detectFiberKeySuffix() {
    if (_fiberKeySuffix) return _fiberKeySuffix;
    const card = document.querySelector(".item-card");
    if (!card) return null;
    const key = Object.keys(card).find(
      k => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$")
    );
    if (key) {
      _fiberKeySuffix = key.startsWith("__reactFiber$")
        ? "__reactFiber$"
        : "__reactInternalInstance$";
    }
    return _fiberKeySuffix;
  }

  function extractAssetId(card) {
    if (!card) return null;

    for (const attr of ["data-asset-id", "data-item-id", "data-assetid", "data-thumbnail-target-id"]) {
      const raw = card.getAttribute?.(attr) ?? card.dataset?.[attr.replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase())];
      if (raw != null && /^\d+$/.test(String(raw))) return String(raw);
    }

    const thumbLink = card.querySelector(
      '.item-card-thumb-container[href], a.item-card-thumb-container'
    );
    if (thumbLink && thumbLink.href) {
      const m = thumbLink.href.match(/\/(?:catalog|library|bundles)\/(\d+)/);
      if (m) return m[1];
    }

    const thumbDiv = card.querySelector("[data-thumbnail-target-id]");
    if (thumbDiv) {
      const id = thumbDiv.getAttribute("data-thumbnail-target-id");
      if (id) return id;
    }

    const anyLink = card.querySelector(
      'a[href*="/catalog/"], a[href*="/bundles/"], a[href*="/library/"]'
    );
    if (anyLink) {
      const m = anyLink.href.match(/\/(?:catalog|library|bundles)\/(\d+)/);
      if (m) return m[1];
    }

    const suffix = _detectFiberKeySuffix();
    if (suffix) {
      const key = Object.keys(card).find(k => k.startsWith(suffix));
      if (key) {
        try {
          let fiber = card[key];
          let depth = 0;
          while (fiber && depth < 20) {
            const props = fiber.memoizedProps || fiber.pendingProps;
            if (props) {
              if (props.assetId != null) return String(props.assetId);
              if (props.itemId != null) return String(props.itemId);
              if (props.data?.assetId != null) return String(props.data.assetId);
              if (props.data?.itemId != null) return String(props.data.itemId);
              if (props.item?.id != null) return String(props.item.id);
              if (props.asset?.id != null) return String(props.asset.id);
              if (typeof props.href === "string") {
                const hm = props.href.match(/\/(?:catalog|library|bundles)\/(\d+)/);
                if (hm) return hm[1];
              }
              if (props.children?.props?.href) {
                const cm = props.children.props.href.match(
                  /\/(?:catalog|library|bundles)\/(\d+)/
                );
                if (cm) return cm[1];
              }
            }
            fiber = fiber.return;
            depth++;
          }
        } catch (e) { S.warn("[card-type] fiber walk failed:", e?.message); }
      }
    }

    const nameLink = card.querySelector(".item-card-name-link[href]");
    if (nameLink) {
      const m = nameLink.href.match(/\/(?:catalog|library|bundles)\/(\d+)/);
      if (m) return m[1];
    }

    return null;
  }

  function _normalizeTypeId(value) {
    const raw = value && typeof value === "object"
      ? (value.id ?? value.Id ?? value.assetTypeId ?? value.AssetTypeId)
      : value;
    const id = Number(raw);
    return Number.isInteger(id) && id > 0 && S.TYPE_NAMES?.[id] != null ? id : null;
  }

  function _typeIdFromRecord(record) {
    if (!record || typeof record !== "object") return null;
    const candidates = [
      record.assetType, record.AssetType,
      record.assetTypeId, record.AssetTypeId,
      record.typeId, record.TypeId,
      record.wearableAssetType, record.WearableAssetType,
      record.item?.assetType, record.asset?.assetType,
      record.data?.assetType, record.itemData?.assetType,
      record.assetData?.assetType,
    ];
    for (const candidate of candidates) {
      const id = _normalizeTypeId(candidate);
      if (id != null) return id;
    }
    return null;
  }

  function _recordId(record) {
    if (!record || typeof record !== "object") return null;
    const value = record.id ?? record.Id ?? record.assetId ?? record.AssetId ??
      record.itemId ?? record.ItemId ?? record.asset?.id ?? record.data?.id;
    return value == null ? null : String(value);
  }

  function _typeFromItemCollection(items, assetId) {
    if (!items || typeof items !== "object" || !assetId) return null;
    // React versions can retain the same collection as either an array or a
    // numeric-key object. Match by asset ID so a neighboring card can never
    // donate its type to the clicked card.
    const records = Array.isArray(items) ? items : Object.values(items);
    for (const item of records) {
      if (_recordId(item) !== String(assetId)) continue;
      const typeId = _typeIdFromRecord(item);
      if (typeId != null) return typeId;
    }
    return null;
  }

  function extractAssetTypeId(card) {
    if (!card) return null;
    const id = extractAssetId(card);

    // 1. Known/current state is authoritative when it has a real type.
    if (id) {
      const known = S.knownAssets?.get?.(id);
      const knownType = _normalizeTypeId(known?.assetType ?? known?.meta?.assetTypeId);
      if (knownType != null) return knownType;
      const current = (S.currentAssets || []).find(a => String(a.id) === id);
      const currentType = _normalizeTypeId(current?.assetType ?? current?.meta?.assetTypeId);
      if (currentType != null) return currentType;
    }

    // 2. React card props and its inventory owner's `items` array.
    // The live fiber dump showed the card itself has no assetType. Its parent
    // inventory component carries props.items = [{ id, assetType }, ...].
    const suffix = _detectFiberKeySuffix();
    if (suffix) {
      const key = Object.keys(card).find(k => k.startsWith(suffix));
      if (key) {
        try {
          let fiber = card[key];
          let depth = 0;
          while (fiber && depth < 30) {
            const props = fiber.memoizedProps || fiber.pendingProps || {};
            const direct = _typeIdFromRecord(props) ??
              _typeIdFromRecord(props.item) ??
              _typeIdFromRecord(props.asset) ??
              _typeIdFromRecord(props.assetData) ??
              _typeIdFromRecord(props.data);
            if (direct != null) {
              // Only accept direct props when they refer to this card (or are
              // the card's own asset payload with no conflicting item ID).
              const propId = _recordId(props) ?? _recordId(props.item) ??
                _recordId(props.asset) ?? _recordId(props.assetData) ?? _recordId(props.data);
              if ((propId && id && propId === String(id)) || (!propId && !id && depth === 0)) return direct;
            }

            const collections = [props.items, props.data?.items, props.inventoryItems,
              props.assetItems, props.catalogItems];
            for (const items of collections) {
              const fromCollection = _typeFromItemCollection(items, id);
              if (fromCollection != null) return fromCollection;
            }

            fiber = fiber.return;
            depth++;
          }
        } catch (e) {
          S.warn("[card-type] React item metadata lookup failed:", e?.message || e);
        }
      }
    }

    // 3. Inventory category context, useful when the card item record is
    // genuinely incomplete. Only a single declared itemSubType is unambiguous.
    if (suffix) {
      const key = Object.keys(card).find(k => k.startsWith(suffix));
      if (key) {
        try {
          let fiber = card[key];
          let depth = 0;
          while (fiber && depth < 40) {
            const props = fiber.memoizedProps || fiber.pendingProps || {};
            const contexts = [props.value, props.context, props.inventoryContext];
            for (const ctx of contexts) {
              const cats = ctx?.selectedSubcategory?.avatarInventoryRequest?.itemCategories;
              if (Array.isArray(cats) && cats.length === 1) {
                const subtype = _normalizeTypeId(cats[0]?.itemSubType);
                if (subtype != null) return subtype;
              }
            }
            let hook = fiber.memoizedState;
            let hookIdx = 0;
            while (hook && hookIdx < 20) {
              const state = hook.memoizedState || hook.queue?.lastRenderedState;
              const cats = state?.selectedSubcategory?.avatarInventoryRequest?.itemCategories;
              if (Array.isArray(cats) && cats.length === 1) {
                const subtype = _normalizeTypeId(cats[0]?.itemSubType);
                if (subtype != null) return subtype;
              }
              hook = hook.next;
              hookIdx++;
            }
            fiber = fiber.return;
            depth++;
          }
        } catch {}
      }
    }

    return null;
  }

  function getFiberKeySuffix() {
    if (!_fiberKeySuffix) _detectFiberKeySuffix();
    return _fiberKeySuffix;
  }

  Object.assign(S, {
    cardType: {
      CARD_SELECTOR,
      getCardSelector: () => CARD_SELECTOR,
      findCardFromTarget,
      isOutfitCard,
      isAssetCard,
      extractAssetId,
      extractAssetTypeId,
      getFiberKeySuffix,
    }
  });

  S.log("[card-type] Card type module initialized");
})();
