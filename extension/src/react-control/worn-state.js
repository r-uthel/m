(() => {
  "use strict";

  const S = window.__bun;
  if (!S) return;

  const AS = S.AvatarState;

  Object.assign(S, {
    controlledWorn: {
      add(id, typeId) {
        if (!AS) return;
        const sid = String(id);
        AS.setTimestamp(sid, Date.now());
        if (typeId) AS.setKnownAsset(sid, { assetType: { id: typeId } });
      },
      remove(id) {
        if (AS) AS.recordUnequip(String(id));
      },
      has(id) {
        return AS ? AS.isAssetWorn(String(id)) : (S.buildCurrentWornIds ? S.buildCurrentWornIds().has(String(id)) : false);
      },
      getSize() {
        return AS ? AS.getWornIds().size : (S.buildCurrentWornIds ? S.buildCurrentWornIds().size : 0);
      },
    }
  });

  S.log("[controlled-worn] Initialized (delegates to AvatarState)");
})();
