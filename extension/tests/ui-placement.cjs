const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'content.js'), 'utf8');
const start = source.indexOf('  function findRefreshNotice() {');
const end = source.indexOf('  function hostVisibilityDiagnostics() {', start);
assert(start >= 0 && end > start, 'refresh notice and placement helpers must remain present');
const helpers = source.slice(start, end) + '\nthis.findRefreshNotice=findRefreshNotice; this.chooseMountTarget=chooseMountTarget; this.placeHost=placeHost; this.clippingAncestor=clippingAncestor; this.isExtensionOwnedMutation=isExtensionOwnedMutation;';

function element(tagName, rect, style, parent = null, textContent = '') {
  return {
    tagName, _rect: rect, _style: style, parentElement: parent, textContent,
    children: [], nextElementSibling: null,
    getBoundingClientRect() { return this._rect; },
    append(node) { node.parentElement = this; this.children.push(node); },
    insertAdjacentElement(position, node) {
      assert.strictEqual(position, 'afterend');
      node.parentElement = this.parentElement;
      this.parentElement.insertedAfter = { anchor: this, node };
      this.nextElementSibling = node;
    }
  };
}

function run(canvas, body, documentElement, allNodes = []) {
  const context = {
    window: { getComputedStyle: node => node._style },
    document: { body, documentElement, querySelectorAll: () => allNodes },
    host: null,
    PANEL_MAX_WIDTH: 352
  };
  vm.createContext(context);
  vm.runInContext(helpers, context);
  return context;
}

const body = element('BODY', { width: 1440, height: 2200, x: 0, y: 0 }, { display: 'block', overflow: 'visible' });
const html = element('HTML', { width: 1440, height: 2200, x: 0, y: 0 }, { display: 'block', overflow: 'visible' }, body);
const row = element('DIV', { width: 1100, height: 900, x: 100, y: 100 }, { display: 'flex', flexDirection: 'row', overflow: 'visible' }, body);
const column = element('DIV', { width: 352, height: 610, x: 120, y: 120 }, { display: 'flex', flexDirection: 'column', overflow: 'visible' }, row);
const wrapper = element('DIV', { width: 352, height: 352, x: 120, y: 120 }, { display: 'block', overflow: 'hidden' }, column);
const canvas = element('CANVAS', { width: 352, height: 352, x: 120, y: 120 }, { display: 'block' }, wrapper);
const notice = element('DIV', { width: 352, height: 26, x: 120, y: 480 }, { display: 'block', overflow: 'visible' }, column, "Avatar isn't loading correctly? Refresh");
const context = run(canvas, body, html, [notice]);
const result = context.chooseMountTarget(canvas);
assert.strictEqual(result.strategy, 'after-refresh-line');
assert.strictEqual(result.anchor, notice);
const host = { parentElement: null, contains: () => false };
context.host = host;
context.placeHost(result);
assert.strictEqual(notice.nextElementSibling, host, 'host must be the immediate next sibling after the notice');
assert.strictEqual(host.parentElement, column);

// Treat the text and Refresh link as a single horizontal row.
const flexLine = element('DIV', { width: 352, height: 26, x: 120, y: 480 }, { display: 'flex', flexDirection: 'row', overflow: 'visible' }, column, "Avatar isn't loading correctly? Refresh");
const inlineText = element('SPAN', { width: 240, height: 22, x: 120, y: 480 }, { display: 'inline', overflow: 'visible' }, flexLine, "Avatar isn't loading correctly? Refresh");
const flexContext = run(canvas, body, html, [inlineText, flexLine]);
const flexTarget = flexContext.chooseMountTarget(canvas);
assert.strictEqual(flexTarget.strategy, 'after-refresh-line');
assert.strictEqual(flexTarget.anchor, flexLine, 'horizontal notice row must be treated as one line');

// With no refresh notice, use the safe vertical preview column and not the clipped canvas wrapper.
const noNoticeContext = run(canvas, body, html, []);
const fallback = noNoticeContext.chooseMountTarget(canvas);
assert.strictEqual(fallback.strategy, 'preview-column');
assert.strictEqual(fallback.anchor, column);

// A horizontal-only preview row is followed, not used as the editor parent.
const wrapper2 = element('DIV', { width: 352, height: 352, x: 20, y: 80 }, { display: 'flex', flexDirection: 'row', overflow: 'visible' }, body);
const canvas2 = element('CANVAS', { width: 352, height: 352, x: 20, y: 80 }, { display: 'block' }, wrapper2);
const noVertical = noNoticeContext.chooseMountTarget(canvas2);
assert.strictEqual(noVertical.strategy, 'after-preview-container');
assert.strictEqual(noVertical.anchor, wrapper2, 'a horizontal preview row must be followed, not contain the panel');

// A notice inside an overflow-hidden fixed preview is followed outside that clip.
const clipBody = element('BODY', { width: 1440, height: 2200, x: 0, y: 0 }, { display: 'block', overflow: 'visible' });
const clipHtml = element('HTML', { width: 1440, height: 2200, x: 0, y: 0 }, { display: 'block', overflow: 'visible' }, clipBody);
const clipRow = element('DIV', { width: 1100, height: 900, x: 100, y: 100 }, { display: 'flex', flexDirection: 'row', overflow: 'visible' }, clipBody);
const safeColumn = element('DIV', { width: 352, height: 610, x: 120, y: 120 }, { display: 'flex', flexDirection: 'column', overflow: 'visible' }, clipRow);
const clippedViewport = element('DIV', { width: 352, height: 352, x: 120, y: 120 }, { display: 'block', overflow: 'hidden' }, safeColumn);
const clippedCanvas = element('CANVAS', { width: 352, height: 352, x: 120, y: 120 }, { display: 'block' }, clippedViewport);
const clipContext = run(clippedCanvas, clipBody, clipHtml, []);
const clipTarget = clipContext.chooseMountTarget(clippedCanvas);
assert.strictEqual(clipTarget.anchor, safeColumn);
assert.strictEqual(clipTarget.strategy, 'preview-column');
assert.strictEqual(clipContext.clippingAncestor(clipTarget.anchor), null);
const clippedNotice = element('DIV', { width: 352, height: 26, x: 120, y: 480 }, { display: 'block', overflow: 'visible' }, clippedViewport, "Avatar isn't loading correctly? Refresh");
const clipNoticeContext = run(clippedCanvas, clipBody, clipHtml, [clippedNotice]);
const clipNoticeTarget = clipNoticeContext.chooseMountTarget(clippedCanvas);
assert.strictEqual(clipNoticeTarget.strategy, 'after-preview-clip');
assert.strictEqual(clipNoticeTarget.anchor, clippedViewport);

// Direct host add/remove is our own mutation; removing an ancestor containing
// the host is NOT our own mutation and must trigger a remount.
const ownedHost = { contains: node => Boolean(node && node.extensionChild === true) };
const ownMutationContext = run(canvas, body, html, []);
ownMutationContext.host = ownedHost;
const ownedChild = { extensionChild: true };
assert.strictEqual(ownMutationContext.isExtensionOwnedMutation({ type: 'childList', target: column, addedNodes: [ownedHost], removedNodes: [] }), true);
assert.strictEqual(ownMutationContext.isExtensionOwnedMutation({ type: 'childList', target: ownedHost, addedNodes: [ownedChild], removedNodes: [] }), true);
const removedAncestor = { nodeType: 1, contains: node => node === ownedHost };
assert.strictEqual(ownMutationContext.isExtensionOwnedMutation({ type: 'childList', target: body, addedNodes: [], removedNodes: [removedAncestor] }), false);

// Visual contract: transparent native-flow editor, 5×2 grid, one hairline,
// circular thumb for Firefox and WebKit, with no extension header/card styling.
assert.match(source, /grid-template-columns:repeat\(5,minmax\(0,1fr\)\)/);
assert.match(source, /grid-auto-rows:auto;gap:4px/);
assert.match(source, /aspect-ratio:1/);
assert.match(source, /\.grid-separator\{height:1px/);
assert.match(source, /background:transparent;box-shadow:none/);
assert.match(source, /id="accessory-grid"/);
assert.doesNotMatch(source, /id="accessory"\s+aria-label="Choose an accessory"/);
assert.doesNotMatch(source, /malliebun's-accessories<\/h2>/);
assert.doesNotMatch(source, /tile\.title/);
assert.match(source, /GET_ASSET_THUMBNAILS/);
assert.match(source, /createImageBitmap\(blob\)/, 'background-downloaded thumbnails may be decoded into canvas');
assert.match(source, /getContext\('2d'\)/, 'background-downloaded thumbnail pixels may be painted into canvas');
assert.match(source, /\.accessory-tile canvas/, 'the accessory tile must render a catalog-reuse or downloaded-image canvas');
assert.match(source, /findExistingCatalogThumbnail\(asset\)/, 'the selector must search Roblox catalog images before network access');
assert.match(source, /drawImage\(match\.image/, 'the selector must copy an already-loaded catalog image into its canvas');
assert.doesNotMatch(source, /directRobloxThumbnailUrls|Thumbs\/Asset\.ashx/, 'obsolete direct image routes must stay removed');
assert.match(source, /::-moz-range-thumb\{[^}]*border-radius:50%/);
assert.match(source, /::-webkit-slider-thumb\{[^}]*border-radius:50%/);
assert.match(source, /background:transparent;box-shadow:none/);

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
assert.strictEqual(manifest.version, '4.5.0');
assert(manifest.optional_host_permissions.includes('https://thumbnails.roblox.com/*'));
assert(manifest.optional_host_permissions.includes('https://*.rbxcdn.com/*'));
assert(!manifest.host_permissions.includes('https://thumbnails.roblox.com/*'));
assert(!manifest.host_permissions.includes('https://*.rbxcdn.com/*'));
assert.match(fs.readFileSync(path.join(root, 'popup.js'), 'utf8'), /browser\.permissions\.request\(\{ origins: latestMissingOrigins\.slice\(\) \}\)/, 'popup must request missing thumbnail hosts during a user click');
assert.match(source, /insertAdjacentElement\("afterend", host\)/);
assert.match(source, /mountedCanvas === canvas && hostIsInMountedPosition\(\)/, 'mount must remain stable after its first valid placement');
assert.doesNotMatch(source, /setInterval\(/, 'avatar state must not be polled during outfit selection');
assert.doesNotMatch(source, /looksLikeOutfitControl|handlePossibleOutfitClick/, 'outfit clicks must not trigger an isolated-world extension sync');
assert.doesNotMatch(source, /continueSync|Keep drafts & sync|Discard & sync/, 'outfit changes must not be blocked by a dirty-draft confirmation dialog');
assert.match(source, /window\.addEventListener\("popstate", handleAvatarRoutePopstate\)/, 'route navigation may still trigger a page-state refresh');
assert.doesNotMatch(source, /bodyObserver\.observe\(document\.body/, 'broad body mutation sync must stay removed');
assert.match(source, /avatarRefreshPromise/, 'concurrent metadata requests must be coalesced');
assert.match(source, /function mutationContainsCanvasOrRefreshNotice\(record\)/);
assert.doesNotMatch(source, /node\.contains\?\.\(host\)/, 'ancestor removal must not be misclassified as an extension-only mutation');
assert.match(source, /function updateRangeFill\(range\)/);
assert.doesNotMatch(source, /background:#292322|box-shadow:0 7px 24px/);

console.log('UI placement, loop-prevention, and native-style circle-slider tests passed');
