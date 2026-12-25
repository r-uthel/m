# malliebun's-accessories 4.5.0

A 10-item Roblox accessory queue (side panel) and accessory sliders (under the avatar preview/Refresh notice).

## Thumbnail matching

The slider grid first reuses Roblox's own loaded Avatar Editor item-card thumbnails. It combines the add-on's MAIN-world `card-type` / `card-locator` results with a document-wide scan of catalog cards, image ancestors, open shadow roots, and same-origin frames. It does not treat an empty `findAllCards()` result as a successful scan. Matching uses exact equipped asset IDs from DOM attributes, links, and React Fiber props, then marks the matching card and thumbnail containers for the isolated-world renderer. It supports both loaded `<img>` elements and CSS background thumbnails. A hidden/lazy item card can still be reused by its exact image URL.

Only equipped items without a matching usable catalog image use the official `thumbnails.roblox.com` API and `rbxcdn` CDN fallback. Those fallback hosts are optional permissions; click the toolbar icon and grant access only if you need thumbnails for items not present in the currently loaded Avatar Editor catalog. Permissions are scoped to the combined add-on's Firefox ID and do not transfer from the former standalone mallie's-sliders extension.

## Install (Firefox Developer Edition)

1. In `about:debugging#/runtime/this-firefox`, remove the previous temporary build if you are replacing it.
2. Extract the source ZIP, or load the `.xpi` as a temporary add-on.
3. For a source folder install, select `manifest.json`.
4. Reload https://www.roblox.com/my/avatar.
5. If an equipped item has no matching loaded catalog image, click the toolbar icon and choose **Grant thumbnail access** for the official API/CDN fallback.

## Diagnostics

The DevTools console uses `[malliebun's-accessories][THUMBNAIL ...]`. A missing-catalog report now includes the React-aware card scan result: cards inspected, asset IDs matched, thumbnail containers/images found, and per-asset match method. The diagnostic report remains available from the toolbar popup.

## Tests

Run `node tests/<name>.cjs` for each file in `tests/`. These are offline mocks; they do not prove behavior against Roblox's live React tree or current site policy.


## Saved outfit behavior (4.5.0)

Saved outfit selection remains a native Roblox operation. The extension does not extract outfit assets, request outfit/catalog metadata, classify the outfit, run FIFO, rewrite the PATCH body, or roll back the outfit request. It passes avatar PATCHes through the original XHR/fetch call unchanged for a bounded 30-second transition window. Once that window ends and any already-started native requests finish, it performs one read-only avatar refresh and synchronizes the editor. No outfit-specific polling or confirmation dialog is used; failed outfit requests are not modified. The longer bounded window covers delayed Roblox follow-up writes that previously arrived after the five-second window and fell into FIFO with newly loaded, not-yet-classified outfit assets.


## Thumbnail self-match fix (4.4.0)

The MAIN-world catalog scanner explicitly excludes the extension-owned `#mallies-sliders[data-extension-owned="true"]` host and its open shadow root. The extension's own `button.accessory-tile[data-asset-id]` elements must never be treated as Roblox catalog cards. A candidate asset is only reported as a reusable catalog match when it contains an image with an actual source/decoded pixels or a thumbnail container with an actual CSS background image. Asset metadata alone, or an empty thumbnail wrapper/canvas, does not suppress the official thumbnail API fallback. Diagnostics report ignored extension-owned nodes and matched candidates without a usable thumbnail.


## Native outfit request bursts (4.5.0)

Saved outfit selection arms a bounded 30-second native pass-through window rather than a one-shot marker or short quiet timer. Every avatar PATCH inside that period is sent through the original fetch/XHR call with its original input and body. If a native request is still in flight at expiry, the read-only refresh waits for it to finish. The extension does not parse, classify, rewrite, queue, or roll back those outfit requests. Ordinary accessory clicks outside that brief window retain the FIFO path.

## Toolbar popup (4.5.0)

The popup now has a compact warm-dark layout with active Avatar Editor status, separate API/CDN permission indicators, a single contextual thumbnail-access action, an Avatar Editor shortcut, and the diagnostic report link.
