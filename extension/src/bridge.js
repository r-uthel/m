/* Page-world link between the 10-item queue and the sliders. */
(() => {
  "use strict";
  const S = window.__bun;
  const AS = S?.AvatarState;
  if (!AS || !S.runInSaveLane) return;
  const post = (type, detail = {}) => window.postMessage({ source: "malliebun-fifo", type, ...detail }, location.origin);

  // The merged add-on already has a React-aware card locator. Keep using it,
  // but do not make its #avatar-react-container scope the only source of cards:
  // Roblox can render inventory/catalog cards elsewhere in the page or in an
  // open shadow root. In particular, findAllCards() returns [] when its root is
  // absent; [] is truthy, so `findAllCards() || fallback` silently skipped every
  // document-wide candidate in the previous build.
  const CARD_SELECTORS = [
    ".item-card",
    '[data-testid*="item-card"]',
    '[data-asset-id], [data-item-id], [data-assetid], [data-itemid]',
    '[data-thumbnail-target-id]',
    'a[href*="/catalog/"], a[href*="/library/"], a[href*="/bundles/"]',
    '[class*="item-card"]'
  ];
  const THUMB_SELECTORS = [
    ".item-card-thumb-container", ".item-card-thumb",
    "[data-thumbnail-target-id]", '[class*="thumbnail"]', '[class*="thumb"]'
  ];

  function queryAll(root, selector) {
    try { return [...(root?.querySelectorAll?.(selector) || [])]; }
    catch { return []; }
  }

  function queryFirst(root, selector) {
    try { return root?.querySelector?.(selector) || null; }
    catch { return null; }
  }

  // The isolated-world slider UI is also visible in the shared DOM. Its own
  // buttons carry data-asset-id and its thumbnail wrapper carries "thumbnail"
  // in the class name, so an unrestricted open-shadow-root scan can mistake
  // our empty canvas tiles for Roblox catalog cards. Treat the entire extension
  // host (including its shadow descendants) as an excluded subtree.
  const EXTENSION_HOST_ID = "mallies-sliders";
  function isExtensionOwnedNode(node) {
    let current = node;
    const visited = new Set();
    for (let depth = 0; current && depth < 40 && !visited.has(current); depth++) {
      visited.add(current);
      if (current.nodeType === 1) {
        try {
          if (current.id === EXTENSION_HOST_ID || current.getAttribute?.("data-extension-owned") === "true") return true;
        } catch {}
      }
      let next = current.parentElement || null;
      if (!next) {
        try { next = current.getRootNode?.()?.host || null; } catch {}
      }
      current = next;
    }
    return false;
  }

  function hasImageSource(image) {
    if (!image) return false;
    try {
      if (Number(image.naturalWidth) > 0 && Number(image.naturalHeight) > 0) return true;
      const direct = image.currentSrc || image.src || image.getAttribute?.("src") ||
        image.getAttribute?.("data-src") || image.getAttribute?.("data-lazy-src") ||
        image.getAttribute?.("data-original") || image.getAttribute?.("data-image-url");
      if (direct) return true;
      return Boolean(image.getAttribute?.("srcset") || image.getAttribute?.("data-srcset"));
    } catch { return false; }
  }

  function hasThumbnailBackground(node) {
    if (!node) return false;
    for (const pseudo of [null, "::before", "::after"]) {
      try {
        const style = getComputedStyle(node, pseudo || undefined);
        if (style?.backgroundImage && style.backgroundImage !== "none" && /url\(/i.test(style.backgroundImage)) return true;
      } catch {}
    }
    // Some Roblox lazy-thumbnail components keep the URL in a data attribute
    // until the style/class transition materializes the background image.
    for (const name of ["data-background", "data-bg", "data-thumbnail", "data-image-url", "data-src", "data-lazy-src"]) {
      try { if (node.getAttribute?.(name)) return true; } catch {}
    }
    return false;
  }

  function composedParent(node) {
    if (node?.parentElement) return node.parentElement;
    try { return node?.getRootNode?.()?.host || null; }
    catch { return null; }
  }

  function collectSearchRoots() {
    const roots = [document];
    const visited = new Set();
    const shadowRoots = [];
    const frameDocuments = [];
    let ignoredExtensionOwnedNodeCount = 0;
    while (roots.length) {
      const root = roots.shift();
      if (!root || visited.has(root)) continue;
      visited.add(root);
      for (const element of queryAll(root, "*")) {
        // Do not enter mallies-sliders' own open shadow root. It contains the
        // accessory tiles we are trying to populate and would self-match every
        // equipped asset through the tile's data-asset-id attribute.
        if (isExtensionOwnedNode(element)) {
          if (element.id === EXTENSION_HOST_ID || element.getAttribute?.("data-extension-owned") === "true") ignoredExtensionOwnedNodeCount++;
          continue;
        }
        try {
          if (element.shadowRoot && !visited.has(element.shadowRoot)) {
            shadowRoots.push(element.shadowRoot);
            roots.push(element.shadowRoot);
          }
          if (element.tagName === "IFRAME") {
            const frameDocument = element.contentDocument;
            if (frameDocument && frameDocument.location?.origin === location.origin && !visited.has(frameDocument)) {
              frameDocuments.push(frameDocument);
              roots.push(frameDocument);
            }
          }
        } catch { /* Closed shadow roots and cross-origin frames are inaccessible. */ }
      }
    }
    return { roots: [...visited], shadowRoots, frameDocuments, ignoredExtensionOwnedNodeCount };
  }

  function validRequestedId(value, targetIds) {
    if (value == null) return null;
    const id = String(value).trim();
    return /^\d{1,20}$/.test(id) && targetIds.has(id) ? id : null;
  }

  function idFromHref(value, targetIds) {
    if (!value) return null;
    try {
      const url = new URL(String(value), location.href);
      for (const key of ["assetId", "itemId", "targetId", "id"]) {
        const found = validRequestedId(url.searchParams.get(key), targetIds);
        if (found) return found;
      }
      const parts = url.pathname.split("/").filter(Boolean);
      for (let index = 0; index < parts.length - 1; index++) {
        if (/^(catalog|library|bundles|asset|assets|item)$/i.test(parts[index])) {
          const found = validRequestedId(parts[index + 1], targetIds);
          if (found) return found;
        }
      }
    } catch {}
    return null;
  }

  function idFromReactFiber(node, targetIds) {
    if (!node || typeof node !== "object") return null;
    let fiberKey = null;
    try {
      fiberKey = Object.keys(node).find(key => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) || null;
    } catch {}
    if (!fiberKey) return null;
    try {
      let fiber = node[fiberKey];
      let depth = 0;
      while (fiber && depth++ < 32) {
        const keyId = validRequestedId(fiber.key, targetIds);
        if (keyId) return keyId;
        const props = fiber.memoizedProps || fiber.pendingProps || null;
        if (props && typeof props === "object") {
          const records = [props, props.item, props.asset, props.data, props.itemData,
            props.assetData, props.catalogItem, props.accessory, props.itemViewModel];
          for (const record of records) {
            if (!record || typeof record !== "object") continue;
            for (const name of ["assetId", "AssetId", "itemId", "ItemId", "targetId", "TargetId", "id", "Id"]) {
              const found = validRequestedId(record[name], targetIds);
              if (found) return found;
            }
            const hrefId = idFromHref(record.href, targetIds) || idFromHref(record.url, targetIds);
            if (hrefId) return hrefId;
          }
        }
        fiber = fiber.return;
      }
    } catch { /* React can replace Fiber nodes during a concurrent render. */ }
    return null;
  }

  function extractRequestedAssetId(node, targetIds) {
    if (!node || node.nodeType !== 1) return null;
    // Prefer the merged extension's authoritative card/type resolver.
    try {
      const fromLocator = validRequestedId(S.cardLocator?.extractAssetId?.(node), targetIds);
      if (fromLocator) return fromLocator;
      const fromType = validRequestedId(S.cardType?.extractAssetId?.(node), targetIds);
      if (fromType) return fromType;
    } catch { /* Continue with exact DOM/Fiber matching. */ }

    for (const name of ["data-asset-id", "data-item-id", "data-assetid", "data-itemid", "data-thumbnail-target-id", "data-target-id", "data-id"]) {
      const found = validRequestedId(node.getAttribute?.(name) ?? node.dataset?.[name.replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase())], targetIds);
      if (found) return found;
    }
    const hrefId = idFromHref(node.getAttribute?.("href") || node.href, targetIds);
    if (hrefId) return hrefId;
    return idFromReactFiber(node, targetIds);
  }

  function collectCatalogCandidates(search) {
    const cards = new Set();
    const images = new Set();
    let locatorCardCount = 0;
    let ignoredExtensionOwnedNodeCount = Number(search?.ignoredExtensionOwnedNodeCount) || 0;
    const addCard = candidate => {
      if (candidate?.nodeType !== 1) return;
      if (isExtensionOwnedNode(candidate)) { ignoredExtensionOwnedNodeCount++; return; }
      cards.add(candidate);
    };
    const addImage = image => {
      if (image?.nodeType !== 1) return;
      if (isExtensionOwnedNode(image)) { ignoredExtensionOwnedNodeCount++; return; }
      images.add(image);
    };
    try {
      const located = S.cardLocator?.findAllCards?.();
      if (located) {
        for (const card of located) {
          if (card?.nodeType !== 1) continue;
          if (isExtensionOwnedNode(card)) { ignoredExtensionOwnedNodeCount++; continue; }
          cards.add(card);
          locatorCardCount++;
        }
      }
    } catch { /* The document-wide scan remains available if the FIFO locator fails. */ }

    for (const root of search.roots) {
      if (isExtensionOwnedNode(root?.host || root?.documentElement || root)) continue;
      for (const selector of CARD_SELECTORS) {
        for (const candidate of queryAll(root, selector)) addCard(candidate);
      }
      for (const image of queryAll(root, "img")) {
        if (isExtensionOwnedNode(image)) { ignoredExtensionOwnedNodeCount++; continue; }
        images.add(image);
        // Some current Roblox cards expose their React props on a wrapper, not
        // on the .item-card node. Include a bounded ancestor chain so the Fiber
        // resolver can read the item represented by this particular image.
        let ancestor = image;
        for (let depth = 0; ancestor && depth < 12; depth++, ancestor = composedParent(ancestor)) {
          if (isExtensionOwnedNode(ancestor)) break;
          let hasFiber = false;
          try { hasFiber = Object.keys(ancestor).some(key => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")); }
          catch {}
          const className = String(ancestor.className?.baseVal || ancestor.className || "");
          if (hasFiber || /item-card|thumbnail|thumb/i.test(className) || ancestor.tagName === "A") addCard(ancestor);
        }
      }
    }
    return { cards, images, locatorCardCount, ignoredExtensionOwnedNodeCount };
  }

  function markCatalogThumbnailCards(requestedIds = []) {
    const targetIds = new Set((Array.isArray(requestedIds) ? requestedIds : [])
      .map(value => String(value).trim()).filter(value => /^\d{1,20}$/.test(value)));
    if (!targetIds.size) {
      return { ok: true, skipped: "no-requested-asset-ids", scannedCardCount: 0, matchedCardCount: 0,
        markedAssetIds: [], imageNodeCount: 0, thumbnailNodeCount: 0, unmatchedAssetIds: [] };
    }

    let search;
    try { search = collectSearchRoots(); }
    catch (error) {
      return { ok: false, error: String(error?.message || error), scannedCardCount: 0, matchedCardCount: 0,
        markedAssetIds: [], imageNodeCount: 0, thumbnailNodeCount: 0, unmatchedAssetIds: [...targetIds] };
    }
    const collected = collectCatalogCandidates(search);
    const markedAssetIds = new Set();
    const markedCards = new Set();
    const markedImages = new Set();
    const markedThumbs = new Set();
    const samples = [];

    const mark = (node, name, value) => {
      try { node?.setAttribute?.(name, value); } catch {}
    };
    let matchedCandidatesWithoutThumbnailCount = 0;
    const ignoredExtensionOwnedNodeCount = collected.ignoredExtensionOwnedNodeCount || 0;
    for (const candidate of collected.cards) {
      if (isExtensionOwnedNode(candidate)) continue;
      const id = extractRequestedAssetId(candidate, targetIds);
      if (!id) continue;

      const thumbNodes = new Set();
      try {
        if (candidate.matches?.(THUMB_SELECTORS.join(","))) thumbNodes.add(candidate);
      } catch {}
      for (const selector of THUMB_SELECTORS) {
        for (const thumb of queryAll(candidate, selector)) {
          if (!isExtensionOwnedNode(thumb)) thumbNodes.add(thumb);
        }
        const first = queryFirst(candidate, selector);
        if (first && !isExtensionOwnedNode(first)) thumbNodes.add(first);
      }

      const imageNodes = new Set();
      if (candidate.tagName === "IMG" && hasImageSource(candidate)) imageNodes.add(candidate);
      for (const image of queryAll(candidate, "img")) {
        if (!isExtensionOwnedNode(image) && hasImageSource(image)) imageNodes.add(image);
      }
      for (const thumb of thumbNodes) {
        if (thumb.tagName === "IMG" && hasImageSource(thumb)) imageNodes.add(thumb);
        for (const image of queryAll(thumb, "img")) {
          if (!isExtensionOwnedNode(image) && hasImageSource(image)) imageNodes.add(image);
        }
      }

      const sourceThumbNodes = [...thumbNodes].filter(hasThumbnailBackground);
      const hasReusableImage = imageNodes.size > 0 || sourceThumbNodes.length > 0;
      if (!hasReusableImage) {
        matchedCandidatesWithoutThumbnailCount++;
        if (samples.length < 12) {
          const style = (() => { try { return getComputedStyle(candidate); } catch { return null; } })();
          samples.push({
            assetId: id,
            tag: candidate.tagName || null,
            cardClass: String(candidate.className?.baseVal || candidate.className || "").slice(0, 140),
            cardId: String(candidate.id || "").slice(0, 80),
            display: style?.display || null,
            visibility: style?.visibility || null,
            hasThumbContainer: thumbNodes.size > 0,
            imageCount: imageNodes.size,
            images: [],
            reusableThumbnailFound: false,
            reason: "matched asset metadata, but no image source or CSS thumbnail background exists"
          });
        }
        continue;
      }

      markedCards.add(candidate);
      markedAssetIds.add(id);
      mark(candidate, "data-malliebun-catalog-asset-id", id);

      const reusableThumbNodes = imageNodes.size > 0 ? [...thumbNodes] : sourceThumbNodes;
      for (const thumb of reusableThumbNodes) {
        markedThumbs.add(thumb);
        mark(thumb, "data-malliebun-catalog-thumb-id", id);
        mark(thumb, "data-malliebun-catalog-asset-id", id);
      }
      for (const image of imageNodes) {
        markedImages.add(image);
        mark(image, "data-malliebun-catalog-asset-id", id);
      }

      if (samples.length < 12) {
        const style = (() => { try { return getComputedStyle(candidate); } catch { return null; } })();
        samples.push({
          assetId: id,
          tag: candidate.tagName || null,
          cardClass: String(candidate.className?.baseVal || candidate.className || "").slice(0, 140),
          cardId: String(candidate.id || "").slice(0, 80),
          display: style?.display || null,
          visibility: style?.visibility || null,
          hasThumbContainer: thumbNodes.size > 0,
          imageCount: imageNodes.size,
          images: [...imageNodes].slice(0, 6).map(image => ({
            complete: Boolean(image.complete), naturalWidth: Number(image.naturalWidth) || 0,
            naturalHeight: Number(image.naturalHeight) || 0,
            loading: image.loading || null,
            src: String(image.currentSrc || image.src || image.getAttribute?.("data-src") || "").slice(0, 220)
          })),
          reusableThumbnailFound: true,
          cssBackgroundCount: sourceThumbNodes.length
        });
      }
    }

    const unmatchedAssetIds = [...targetIds].filter(id => !markedAssetIds.has(id));
    return {
      ok: true,
      scannedCardCount: collected.cards.size,
      locatorCardCount: collected.locatorCardCount,
      documentImageCount: collected.images.size,
      matchedCardCount: markedCards.size,
      markedAssetIds: [...markedAssetIds],
      imageNodeCount: markedImages.size,
      thumbnailNodeCount: markedThumbs.size,
      matchedCandidatesWithoutThumbnailCount,
      ignoredExtensionOwnedNodeCount,
      extensionHostExcluded: true,
      rootPresent: Boolean(document.getElementById?.("avatar-react-container")),
      shadowRootCount: search.shadowRoots.length,
      sameOriginFrameCount: search.frameDocuments.length,
      unmatchedAssetIds,
      samples
    };
  }

  // Slider edits made this session: id -> field -> { stale: [older values], value }.
  S.sliderEdits = new Map();
  const FIELDS = ["position", "rotation", "scale"];
  const norm = (field, v) => {
    const d = field === "scale" ? 1 : 0;
    return ["X", "Y", "Z"].map(k => Number(v?.[k] ?? v?.[k.toLowerCase()] ?? d).toFixed(3)).join();
  };
  // Roblox's page can still hold pre-edit values. Replace only those; a value
  // it has never had (e.g. from Roblox's own adjust tool) is left alone.
  S.applySliderEdits = (id, asset) => {
    const edits = S.sliderEdits.get(String(id));
    if (!edits) return;
    for (const [field, edit] of Object.entries(edits)) {
      const now = norm(field, asset.meta?.[field]);
      if (edit.stale.includes(now)) asset.meta = { ...(asset.meta || {}), [field]: { ...edit.value } };
      else if (now !== norm(field, edit.value)) delete edits[field];
    }
  };
  const metaOf = id => (AS.getServerAssets() || []).find(a => String(a.id) === String(id))?.meta || {};
  function remember(id, before, after) {
    const edits = S.sliderEdits.get(String(id)) || {};
    for (const field of FIELDS) {
      if (!after[field] || norm(field, before[field]) === norm(field, after[field])) continue;
      const stale = [...(edits[field]?.stale || []), norm(field, before[field])]
        .filter(v => v !== norm(field, after[field]));
      edits[field] = { stale, value: { ...after[field] } };
    }
    S.sliderEdits.set(String(id), edits);
  }

  const held = new Map();
  function lock(ticket, assetId) {
    let release;
    const done = new Promise(resolve => { release = resolve; });
    held.set(ticket, release);
    post("QUEUED", { ticket });
    S.runInSaveLane(async () => {
      if (!held.has(ticket)) return;
      try { await AS.refresh(); } catch {}
      const before = JSON.parse(JSON.stringify(metaOf(assetId)));
      post("LOCKED", { ticket });
      const timer = setTimeout(release, 90000);
      await done;
      clearTimeout(timer);
      held.delete(ticket);
      try { await AS.refresh(); remember(assetId, before, metaOf(assetId)); } catch (e) { S.warn("refresh after slider save failed:", e?.message || e); }
    });
  }

  window.addEventListener("message", event => {
    const data = event.data;
    if (event.source !== window || event.origin !== location.origin || data?.source !== "malliebun-sliders") return;
    if (data.type === "GET_CATALOG_THUMBNAILS") {
      const result = markCatalogThumbnailCards(data.assetIds || []);
      post("CATALOG_THUMBNAILS_MARKED", { requestId: data.requestId || null, result });
      return;
    }
    if (data.type === "LOCK") lock(data.ticket, data.assetId);
    if (data.type === "UNLOCK") { held.get(data.ticket)?.(); held.delete(data.ticket); }
  });

  const evict = AS.recordFifoEvict;
  AS.recordFifoEvict = function(ids) {
    const list = [...(ids || [])].map(String);
    list.forEach(id => S.sliderEdits.delete(id));
    if (list.length) post("EVICTED", { ids: list });
    return evict.apply(this, arguments);
  };
  window.addEventListener("bun-avatar-changed", () => post("CHANGED"));
  const warn = S.warn;
  S.warn = (...args) => { warn(...args); post("LOG", { message: args.map(String).join(" ").slice(0, 400) }); };
})();
