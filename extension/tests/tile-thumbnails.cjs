const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const source = fs.readFileSync(path.join(__dirname, '..', 'content.js'), 'utf8');
const start = source.indexOf('  function exactAssetIdToken(value, assetId) {');
const end = source.indexOf('  function createCatalogThumbnailNode(asset) {', start);
assert(start >= 0 && end > start, 'catalog thumbnail DOM matching helpers must exist');
const helpers = source.slice(start, end);

class FakeClassList {
  constructor() { this.values = new Set(['is-visible']); }
  add(value) { this.values.add(value); }
  remove(value) { this.values.delete(value); }
  contains(value) { return this.values.has(value); }
}
class FakeElement {
  constructor(tag, attrs = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.id = attrs.id || '';
    this._attrs = { ...attrs };
    this.attributes = Object.entries(this._attrs).map(([name, value]) => ({ name, value: String(value) }));
    this.parentElement = null;
    this.children = [];
    this.isConnected = true;
    this.className = attrs.class || '';
    this.classList = new FakeClassList();
    this.naturalWidth = 0;
    this.naturalHeight = 0;
    this.width = 150;
    this.height = 150;
    this.drawCalls = [];
  }
  getAttribute(name) { return this._attrs[name] ?? null; }
  hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this._attrs, name); }
  getRootNode() {
    let node = this;
    while (node.parentElement) node = node.parentElement;
    return node._root || context.document;
  }
  querySelectorAll(selector) {
    if (selector === "img") return this.children.filter(child => child.tagName === "IMG");
    if (selector === "*") return this.children;
    return [];
  }
  append(...nodes) { for (const node of nodes) { node.parentElement = this; this.children.push(node); } }
  closest(selector) { return selector.includes('data-extension-owned') && this._attrs['data-extension-owned'] ? this : null; }
  getBoundingClientRect() { return { width: 90, height: 90 }; }
  querySelector(selector) {
    if (selector.includes('canvas')) return this.children.find(child => child.tagName === 'CANVAS') || null;
    if (selector.includes('tile-fallback')) return this.children.find(child => child.className === 'tile-fallback') || null;
    return null;
  }
  getContext(type) {
    if (type !== '2d') return null;
    return {
      clearRect: (...args) => this.drawCalls.push(['clearRect', ...args]),
      drawImage: (...args) => this.drawCalls.push(['drawImage', ...args])
    };
  }
}

const anchor = new FakeElement('a', { href: '/catalog/123456789/example-accessory' });
const image = new FakeElement('img');
image.naturalWidth = 420;
image.naturalHeight = 420;
image.currentSrc = 'https://tr.rbxcdn.com/existing-catalog-thumb.png';
image.src = image.currentSrc;
anchor.append(image);

const dataCard = new FakeElement('div', { 'data-asset-id': '987654321' });
const dataImage = new FakeElement('img');
dataImage.naturalWidth = 150;
dataImage.naturalHeight = 150;
dataImage.src = 'https://tr.rbxcdn.com/data-asset-thumb.png';
dataCard.append(dataImage);

const namedCatalogCard = new FakeElement('div', { 'aria-label': 'Blue accessory example' });
const namedCatalogImage = new FakeElement('img', { alt: 'Blue accessory example' });
namedCatalogImage.naturalWidth = 150;
namedCatalogImage.naturalHeight = 150;
namedCatalogImage.src = 'https://tr.rbxcdn.com/named-catalog-thumb.png';
namedCatalogCard.append(namedCatalogImage);

const unrelatedImage = new FakeElement('img');
unrelatedImage.naturalWidth = 500;
unrelatedImage.naturalHeight = 500;
unrelatedImage.src = 'https://tr.rbxcdn.com/1234567890-not-the-same-id.png';

// Roblox may render parts of the avatar/catalog UI inside an open shadow root.
const shadowHost = new FakeElement('roblox-item-grid');
const shadowRoot = {
  host: shadowHost,
  querySelectorAll(selector) { return selector === 'img' ? [shadowImage] : []; }
};
shadowHost.shadowRoot = shadowRoot;
const shadowCard = new FakeElement('a', { href: '/catalog/333222111/shadow-example' });
shadowCard._root = shadowRoot;
const shadowImage = new FakeElement('img');
shadowImage._root = shadowRoot;
shadowImage.naturalWidth = 256;
shadowImage.naturalHeight = 256;
shadowImage.src = 'https://tr.rbxcdn.com/shadow-root-thumbnail.png';
shadowCard.append(shadowImage);

const canvas = new FakeElement('canvas');
const fallback = new FakeElement('span');
fallback.className = 'tile-fallback';
const tile = new FakeElement('span');
tile.append(canvas, fallback);

const consoleEvents = [];
const context = {
  document: {
    documentElement: {},
    querySelectorAll: selector => selector === 'img' ? [image, dataImage, namedCatalogImage, unrelatedImage] : selector === '*' ? [shadowHost] : []
  },
  location: { href: 'https://www.roblox.com/my/avatar' },
  URL, Number, String, Array, Map, Set, Math, Object, RegExp,
  host: null,
  tileThumbnailStatus: new Map(),
  catalogThumbnailSourceByAsset: new Map(),
  catalogThumbnailDiagnosticByAsset: new Map(),
  tileThumbnailSuccessLogged: new Set(),
  catalogCardMarkerResult: { ok: true, scannedCardCount: 1, matchedCardCount: 1, markedAssetIds: [123456789] },
  window: { getComputedStyle: element => ({ backgroundImage: element?._attrs?.['data-bg'] || 'none' }) },
  writeThumbnailConsole: (...args) => consoleEvents.push(args),
  log: () => Promise.resolve()
};
vm.createContext(context);
vm.runInContext(`${helpers}\nthis.exactAssetIdToken=exactAssetIdToken; this.hrefReferencesAssetId=hrefReferencesAssetId; this.findExistingCatalogThumbnail=findExistingCatalogThumbnail; this.drawExistingCatalogThumbnail=drawExistingCatalogThumbnail;`, context);

assert(context.exactAssetIdToken('catalog-item-123456789', 123456789));
assert(!context.exactAssetIdToken('catalog-item-1234567890', 123456789), 'numeric suffix must not match a different asset');
assert(context.hrefReferencesAssetId('/catalog/123456789/example', 123456789));
assert(context.hrefReferencesAssetId('/library/123456789', 123456789));
assert(!context.hrefReferencesAssetId('/catalog/1234567890/example', 123456789));

const foundByLink = context.findExistingCatalogThumbnail({ id: 123456789, name: 'Example accessory' });
assert(foundByLink, 'must find an already-loaded Roblox catalog image through its catalog link');
assert.strictEqual(foundByLink.image, image);
assert.strictEqual(foundByLink.matchMethod, 'catalog-link');

const foundByDataAttribute = context.findExistingCatalogThumbnail({ id: 987654321, name: 'Another accessory' });
assert(foundByDataAttribute, 'must find an already-loaded image through data-asset-id');
assert.strictEqual(foundByDataAttribute.image, dataImage);
const foundByUniqueName = context.findExistingCatalogThumbnail({ id: 444444, name: 'Blue accessory example' });
assert(foundByUniqueName, 'a unique exact Roblox catalog accessible-name match may be reused when no numeric ID is exposed');
assert.strictEqual(foundByUniqueName.matchMethod, 'unique-exact-name');
const foundInShadowRoot = context.findExistingCatalogThumbnail({ id: 333222111, name: 'Shadow example' });
assert(foundInShadowRoot, 'must search existing thumbnails inside open shadow roots');
assert.strictEqual(foundInShadowRoot.image, shadowImage);
assert.strictEqual(foundInShadowRoot.matchMethod, 'catalog-link');

// The merged extension's MAIN-world card locator can resolve an asset ID from
// React Fiber even when the card exposes no href/data-asset-id in its DOM.
const reactCard = new FakeElement('div', { 'data-malliebun-catalog-asset-id': '555666777' });
const reactImage = new FakeElement('img');
reactImage.naturalWidth = 256;
reactImage.naturalHeight = 256;
reactImage.src = 'https://tr.rbxcdn.com/react-fiber-card-image.png';
reactCard.append(reactImage);
context.document.querySelectorAll = selector => {
  if (selector === 'img') return [image, dataImage, namedCatalogImage, unrelatedImage, reactImage];
  if (selector === '*') return [shadowHost, reactCard];
  if (selector.includes('data-malliebun-catalog-thumb-id')) return [];
  return [];
};
const foundByReactFiber = context.findExistingCatalogThumbnail({ id: 555666777, name: 'Fiber-only accessory' });
assert(foundByReactFiber, 'must match card asset IDs supplied by the MAIN-world React-aware locator');
assert.strictEqual(foundByReactFiber.image, reactImage);
assert.strictEqual(foundByReactFiber.matchMethod, 'react-card-asset-id');

const backgroundCard = new FakeElement('div', { 'data-malliebun-catalog-thumb-id': '777888999', 'data-bg': 'url(https://tr.rbxcdn.com/css-background-thumb.png)' });
context.document.querySelectorAll = selector => {
  if (selector === 'img') return [image, dataImage, namedCatalogImage, unrelatedImage, reactImage];
  if (selector === '*') return [shadowHost, reactCard, backgroundCard];
  if (selector.includes('data-malliebun-catalog-thumb-id')) return [backgroundCard];
  return [];
};
const foundByCssBackground = context.findExistingCatalogThumbnail({ id: 777888999, name: 'CSS background accessory' });
assert(foundByCssBackground, 'must reuse a Roblox catalog thumbnail rendered as a CSS background');
assert.strictEqual(foundByCssBackground.matchMethod, 'react-card-css-background');
assert.strictEqual(foundByCssBackground.source, 'https://tr.rbxcdn.com/css-background-thumb.png');

assert(context.drawExistingCatalogThumbnail({ id: 123456789, name: 'Example accessory' }, tile, foundByLink));
assert(canvas.drawCalls.some(call => call[0] === 'drawImage' && call[1] === image), 'must draw the existing page-owned img directly to the tile canvas');
assert.strictEqual(context.tileThumbnailStatus.get(123456789), 'loaded-catalog');
assert(!fallback.classList.contains('is-visible'), 'hide name fallback when catalog image was copied');
assert(consoleEvents.some(event => String(event[1]).includes('already-loaded avatar/catalog thumbnail')));
const log = consoleEvents.find(event => String(event[1]).includes('already-loaded avatar/catalog thumbnail'))[2];
assert.strictEqual(log.additionalNetworkRequest, false);
assert.strictEqual(log.permissionRequired, false);

assert(source.includes('startCatalogThumbnailObserver();'), 'catalog lazy-load observer must start with the extension');
assert(source.includes('requestCatalogCardAnnotations("before-thumbnail-api-fallback", ids)'), 'React-aware catalog card matching must run before thumbnail API permissions are checked');
assert(source.includes('GET_CATALOG_THUMBNAILS'), 'isolated-world tiles must query the MAIN-world React card locator');
assert(source.includes('document.addEventListener("load", event =>'), 'captured image load events must retry catalog lookup');
assert(source.includes('additionalNetworkRequest: false'), 'catalog reuse should prove no extra image request is made');
assert(source.includes('data-malliebun-catalog-asset-id'), 'React-aware card IDs must be exposed to the isolated-world matcher');
assert(source.includes('react-card-css-background'), 'CSS background item-card thumbnails must be reusable');
assert(!source.includes('www.roblox.com/asset-thumbnail/image?assetId='), 'obsolete direct image route must not be requested from tile DOM');
assert(!source.includes('www.roblox.com/Thumbs/Asset.ashx?'), 'obsolete Thumbs route must not be requested from tile DOM');
console.log('existing Roblox catalog thumbnail matching, open-shadow-root reuse, cross-origin canvas reuse, asset-ID exactness, and lazy-load observer tests passed');
