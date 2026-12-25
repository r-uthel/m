(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  let _observer = null;
  let _rafId = null;
  let _delayTimer = null;
  let _enforcing = false;
  let _dirty = false;
  let _lastEnforceTime = 0;
  const ENFORCE_COOLDOWN_MS = 50;
  let _enforceCount = 0;
  let _stopped = false;
  let _warnedNoLocator = false;
  let _pendingStartListener = null;

  const OBSERVER_CONFIG = {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "data-asset-id", "data-item-id", "href"]
  };

  function _cardSelector() {
    return S.cardType?.getCardSelector?.() || ".item-card";
  }

  function _containsCard(node) {
    const selector = _cardSelector();
    return !!(node?.matches?.(selector) || node?.querySelector?.(selector));
  }

  function enforceWornState() {
    if (_stopped) return;
    if (_enforcing) { _dirty = true; return; }
    if (!document.getElementById("avatar-react-container")) return;
    if (!S.cardLocator) {
      if (!_warnedNoLocator) {
        _warnedNoLocator = true;
        S.warn("[dom-enforcer] S.cardLocator missing — indicators/shadow disabled");
      }
      return;
    }

    const currentAssets = S.AvatarState ? S.AvatarState.getServerAssets() : S.currentAssets;
    if (!currentAssets || !currentAssets.length) return;

    const now = Date.now();
    if (now - _lastEnforceTime < ENFORCE_COOLDOWN_MS) {
      _scheduleEnforce(ENFORCE_COOLDOWN_MS - (now - _lastEnforceTime));
      return;
    }

    _enforcing = true;
    _dirty = false;
    _lastEnforceTime = now;

    try {
      const allCards = S.cardLocator.findAllCards();
      const cards = S.cardType
        ? [...allCards].filter(c => S.cardType.isAssetCard(c))
        : [...allCards];

      const currentIds = S.AvatarState
        ? S.AvatarState.getWornIds()
        : (S.buildCurrentWornIds ? S.buildCurrentWornIds() : null);

      if (cards.length === 0) {
        _enforceCount++;
        return;
      }
      if (!currentIds) {
        _enforceCount++;
        return;
      }

      let added = 0;
      let removed = 0;
      let skipped = 0;

      for (const card of cards) {
        const assetId = S.cardLocator.extractAssetId(card);
        // Unreadable card (mid re-render): skip. Never delete indicators
        // based on missing data — only on a positive "not worn" answer.
        if (!assetId) { skipped++; continue; }

        const shouldBeWorn = currentIds.has(assetId);
        const hasIndicator = S.cardLocator.hasEquippedIndicator(card);

        if (shouldBeWorn && !hasIndicator) {
          S.cardLocator.addEquippedIndicator(card);
          added++;
        } else if (!shouldBeWorn && hasIndicator) {
          S.cardLocator.removeEquippedIndicator(card);
          removed++;
        }
      }

      _enforceCount++;
      if (added > 0 || removed > 0) {
        S.log(
          `[dom-enforcer] #${_enforceCount}: ${added} added, ${removed} removed, ${skipped} skipped, ${cards.length} cards, ${currentIds.size} worn`
        );
      }
    } catch (e) {
      S.warn("[dom-enforcer] Error during enforcement:", e?.message);
    } finally {
      _enforcing = false;
      if (_dirty && !_stopped) {
        _dirty = false;
        _scheduleEnforce();
      }
    }
  }

  function _scheduleEnforce(delay = 0) {
    if (_stopped) return;
    if (delay > 0) {
      if (_delayTimer != null) return;
      _delayTimer = setTimeout(() => {
        _delayTimer = null;
        _scheduleEnforce();
      }, delay);
      return;
    }
    if (_rafId != null) return;
    _rafId = requestAnimationFrame(() => {
      _rafId = null;
      enforceWornState();
    });
  }

  function _onMutation(mutations) {
    if (_stopped) return;
    if (_enforcing) { _dirty = true; return; }

    let needsEnforce = false;
    for (const mutation of mutations) {
      if (mutation.type === "childList") {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === 1) {
            if (_containsCard(node)) {
              if (S.cardType) {
                const selector = _cardSelector();
                const cardEls = node.matches?.(selector)
                  ? [node]
                  : [...(node.querySelectorAll?.(selector) || [])];
                if (cardEls.length > 0 && cardEls.every(el => S.cardType.isOutfitCard(el))) continue;
              }
              needsEnforce = true;
              break;
            }
          }
        }
        if (!needsEnforce) {
          for (const node of mutation.removedNodes) {
            if (node.nodeType === 1) {
              if (_containsCard(node)) {
                needsEnforce = true;
                break;
              }
            }
          }
        }
      }
      if (mutation.type === "attributes" && mutation.attributeName === "class") {
        const target = mutation.target;
        if (target.matches?.(_cardSelector())) {
          needsEnforce = true;
        }
      }
      if (needsEnforce) break;
    }

    if (needsEnforce) {
      _scheduleEnforce();
    }
  }

  function start() {
    if (_observer) return;
    _stopped = false;
    if (!document.body) {
      if (!_pendingStartListener) {
        _pendingStartListener = () => {
          _pendingStartListener = null;
          if (!_stopped) start();
        };
        document.addEventListener("DOMContentLoaded", _pendingStartListener, { once: true });
      }
      return;
    }

    _observer = new MutationObserver(_onMutation);
    _observer.observe(document.documentElement || document.body, OBSERVER_CONFIG);
    S.log("[dom-enforcer] Observer started on document root");
  }

  function stop() {
    _stopped = true;
    if (_pendingStartListener) {
      document.removeEventListener("DOMContentLoaded", _pendingStartListener);
      _pendingStartListener = null;
    }
    if (_observer) {
      _observer.disconnect();
      _observer = null;
    }
    if (_rafId != null) {
      cancelAnimationFrame(_rafId);
      _rafId = null;
    }
    if (_delayTimer != null) {
      clearTimeout(_delayTimer);
      _delayTimer = null;
    }
    _dirty = false;
    S.log("[dom-enforcer] Observer stopped");
  }

  function forceEnforce() {
    if (_stopped) return;
    _lastEnforceTime = 0;
    enforceWornState();
  }

  Object.assign(S, {
    domEnforcer: {
      start, stop, forceEnforce, enforceWornState,
      isEnforcing: () => _enforcing,
      getEnforceCount: () => _enforceCount,
      getLastEnforceTime: () => _lastEnforceTime,
      isStopped: () => _stopped,
      hasObserver: () => !!_observer,
      hasPendingRaf: () => _rafId != null || _delayTimer != null,
      isDirty: () => _dirty,
    }
  });
})();
