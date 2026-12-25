const fs = require('fs');
const vm = require('vm');
const path = require('path');
const assert = require('assert');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'bridge.js'), 'utf8');

function makeElement(tag, className = '') {
  return {
    nodeType: 1,
    tagName: tag.toUpperCase(),
    className,
    id: '',
    attributes: [],
    children: [],
    parentElement: null,
    setAttribute(name, value) {
      const stringValue = String(value);
      const previous = this.attributes.find(item => item.name === name);
      if (previous) previous.value = stringValue;
      else this.attributes.push({ name, value: stringValue });
      this[name] = stringValue;
    },
    getAttribute(name) { return this.attributes.find(item => item.name === name)?.value ?? null; },
    matches(selector) {
      return String(selector).split(',').some(part => {
        const s = part.trim();
        if (s === '.item-card') return this.className.split(/\s+/).includes('item-card');
        if (s === '.item-card-thumb-container') return this.className.split(/\s+/).includes('item-card-thumb-container');
        if (s === '.item-card-thumb') return this.className.split(/\s+/).includes('item-card-thumb');
        if (s === '[class*="item-card"]') return this.className.includes('item-card');
        if (s === '[class*="thumbnail"]') return /thumbnail/i.test(this.className);
        if (s === '[class*="thumb"]') return /thumb/i.test(this.className);
        if (s === '[data-testid*="item-card"]') return this.getAttribute('data-testid')?.includes('item-card') || false;
        if (s === '[data-asset-id], [data-item-id], [data-assetid], [data-itemid]') return ['data-asset-id','data-item-id','data-assetid','data-itemid'].some(name => this.getAttribute(name) != null);
        if (s === '[data-thumbnail-target-id]') return this.getAttribute('data-thumbnail-target-id') != null;
        return false;
      });
    },
    append(...nodes) {
      for (const node of nodes) { node.parentElement = this; this.children.push(node); }
    },
    querySelectorAll(selector) {
      const out = [];
      const visit = node => {
        for (const child of node.children || []) {
          if (selector === 'img' && child.tagName === 'IMG') out.push(child);
          else if (selector !== 'img' && child.matches?.(selector)) out.push(child);
          visit(child);
        }
      };
      visit(this);
      return out;
    },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    getRootNode() { return this._root || document; }
  };
}

function runBridge({ locatorCards, documentCards, requestedIds, assetIdForCard = () => null, rootPresent = true }) {
  const sent = [];
  const listeners = new Map();
  const avatarState = { getServerAssets: () => [], refresh: async () => {}, recordFifoEvict() {} };
  const document = {
    getElementById: id => id === 'avatar-react-container' && rootPresent ? {} : null,
    querySelectorAll(selector) {
      if (selector === '*') return documentCards;
      if (selector === 'img') return documentCards.filter(node => node.tagName === 'IMG');
      if (selector.includes('.item-card') || selector.includes('data-testid') || selector.includes('data-asset-id') || selector.includes('data-item-id') || selector.includes('/catalog/') || selector.includes('data-thumbnail-target-id')) {
        return documentCards.filter(node => node.tagName !== 'IMG' && (node.matches?.(selector) || node.className?.includes('item-card')));
      }
      return [];
    }
  };
  const S = {
    AvatarState: avatarState,
    runInSaveLane() {},
    cardLocator: {
      findAllCards: () => locatorCards,
      extractAssetId: node => assetIdForCard(node)
    },
    cardType: {
      getCardSelector: () => '.item-card, [data-testid*="item-card"]',
      extractAssetId: () => null
    },
    warn() {}
  };
  const window = {
    __bun: S,
    addEventListener(type, fn) { const list = listeners.get(type) || []; list.push(fn); listeners.set(type, list); },
    postMessage(message, origin) { sent.push({ message, origin }); }
  };
  const context = {
    window, document, location: { origin: 'https://www.roblox.com', href: 'https://www.roblox.com/my/avatar' },
    URL, Map, Set, Promise, Date, JSON, String, Number, Object, Array, Math,
    setTimeout, clearTimeout, getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
  };
  vm.createContext(context);
  vm.runInContext(source, context);

  const message = {
    source: 'malliebun-sliders', type: 'GET_CATALOG_THUMBNAILS',
    requestId: 'catalog-test', reason: 'regression-test', assetIds: requestedIds
  };
  for (const handler of listeners.get('message') || []) {
    handler({ source: window, origin: 'https://www.roblox.com', data: message });
  }
  const response = sent.find(item => item.message.type === 'CATALOG_THUMBNAILS_MARKED')?.message;
  assert(response, 'MAIN-world bridge must answer catalog thumbnail annotation requests');
  return response.result;
}

// Baseline: the normal FIFO locator returns cards inside #avatar-react-container.
const image = makeElement('img');
image.naturalWidth = 256;
image.naturalHeight = 256;
image.src = 'https://tr.rbxcdn.com/existing-catalog-thumb.png';
const thumb = makeElement('div', 'item-card-thumb-container');
thumb.append(image);
const card = makeElement('div', 'item-card');
card.append(thumb);
const unrelatedCard = makeElement('div', 'item-card');
const baseline = runBridge({
  locatorCards: [card, unrelatedCard],
  documentCards: [card, thumb, image, unrelatedCard],
  requestedIds: ['9362035816'],
  assetIdForCard: current => current === card ? '9362035816' : '111222333'
});
assert(card.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '9362035816'));
assert(!unrelatedCard.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id'), 'must only annotate requested equipped asset IDs');
assert(thumb.attributes.some(attr => attr.name === 'data-malliebun-catalog-thumb-id' && attr.value === '9362035816'));
assert(image.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '9362035816'));
assert.strictEqual(baseline.matchedCardCount, 1);
assert.strictEqual(baseline.markedAssetIds[0], '9362035816');
assert.strictEqual(baseline.imageNodeCount, 1);
assert.strictEqual(baseline.thumbnailNodeCount, 1);

// Regression: the real card-locator returns [] when #avatar-react-container is
// absent, but Roblox can still have already-rendered catalog cards elsewhere in
// the document. Empty arrays are truthy; the old `findAllCards() || fallback`
// skipped the fallback and scanned zero cards.
const outsideImage = makeElement('img');
outsideImage.naturalWidth = 256;
outsideImage.naturalHeight = 256;
outsideImage.src = 'https://tr.rbxcdn.com/outside-root-thumb.png';
const outsideCard = makeElement('div', 'item-card');
outsideCard.append(outsideImage);
outsideCard.__reactFiber$example = {
  key: null,
  memoizedProps: { item: { id: '8656672992', assetType: 44 } },
  return: null
};
const outside = runBridge({
  locatorCards: [],
  documentCards: [outsideCard, outsideImage],
  requestedIds: ['8656672992'],
  assetIdForCard: () => null,
  rootPresent: false
});
assert(outsideCard.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '8656672992'),
  'must find a currently rendered catalog card outside #avatar-react-container via its React Fiber item id');
assert(outsideImage.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '8656672992'),
  'must mark the existing thumbnail image itself for the isolated-world copier');
assert.strictEqual(outside.rootPresent, false);
assert.strictEqual(outside.locatorCardCount, 0);
assert.strictEqual(outside.matchedCardCount, 1);
assert.strictEqual(outside.unmatchedAssetIds.length, 0);
assert.strictEqual(outside.imageNodeCount, 1);
assert(outside.documentImageCount >= 1);


// Regression: an empty NodeList is truthy just like an empty array. The root can
// exist while the locator's selector misses a card rendered by a second React
// surface; the document-wide scan must still find that card.
const rootImage = makeElement('img');
rootImage.naturalWidth = 192;
rootImage.naturalHeight = 192;
rootImage.src = 'https://tr.rbxcdn.com/root-present-thumb.png';
const rootCard = makeElement('div', 'roblox-catalog-product');
rootCard.append(rootImage);
rootCard.__reactFiber$root = {
  key: null,
  memoizedProps: { item: { id: '101766747967043' } },
  return: null
};
const emptyNodeList = { length: 0, [Symbol.iterator]: function* () {} };
const rootPresentEmptyLocator = runBridge({
  locatorCards: emptyNodeList,
  documentCards: [rootCard, rootImage],
  requestedIds: ['101766747967043'],
  assetIdForCard: () => null,
  rootPresent: true
});
assert(rootCard.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '101766747967043'),
  'must scan globally when #avatar-react-container exists but the locator returns an empty NodeList');
assert.strictEqual(rootPresentEmptyLocator.rootPresent, true);
assert.strictEqual(rootPresentEmptyLocator.locatorCardCount, 0);
assert.strictEqual(rootPresentEmptyLocator.matchedCardCount, 1);
assert.strictEqual(rootPresentEmptyLocator.unmatchedAssetIds.length, 0);

// A React Fiber can be attached to a thumbnail wrapper instead of the outer
// item card. The image ancestor walk must still find and mark that wrapper.
const wrapperImage = makeElement('img');
wrapperImage.naturalWidth = 128;
wrapperImage.naturalHeight = 128;
wrapperImage.src = 'https://tr.rbxcdn.com/fiber-wrapper-thumb.png';
const fiberWrapper = makeElement('div', 'product-image-shell');
fiberWrapper.append(wrapperImage);
fiberWrapper.__reactFiber$wrapper = { key: null, memoizedProps: { assetId: '89382758782168' }, return: null };
const wrapperMatch = runBridge({
  locatorCards: [],
  documentCards: [fiberWrapper, wrapperImage],
  requestedIds: ['89382758782168'],
  assetIdForCard: () => null,
  rootPresent: false
});
assert(fiberWrapper.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '89382758782168'),
  'must identify React Fiber stored on a thumbnail wrapper without item-card classes');
assert(wrapperImage.attributes.some(attr => attr.name === 'data-malliebun-catalog-asset-id' && attr.value === '89382758782168'));
assert.strictEqual(wrapperMatch.matchedCardCount, 1);
assert.strictEqual(wrapperMatch.imageNodeCount, 1);

// A non-empty scoped locator must be UNIONED with document-wide matches rather
// than suppressing catalog cards rendered by a second Roblox root.
const secondImage = makeElement('img');
secondImage.naturalWidth = 150;
secondImage.naturalHeight = 150;
secondImage.src = 'https://tr.rbxcdn.com/second-root-thumb.png';
const secondCard = makeElement('div', 'item-card');
secondCard.append(secondImage);
secondCard.__reactFiber$second = { key: null, memoizedProps: { assetId: '97798353802376' }, return: null };
const union = runBridge({
  locatorCards: [card],
  documentCards: [card, image, secondCard, secondImage],
  requestedIds: ['9362035816', '97798353802376'],
  assetIdForCard: current => current === card ? '9362035816' : null,
  rootPresent: true
});
assert(union.markedAssetIds.includes('9362035816'));
assert(union.markedAssetIds.includes('97798353802376'), 'must union locator cards with cards discovered elsewhere in the document');
assert.strictEqual(union.matchedCardCount, 2);
assert.strictEqual(union.unmatchedAssetIds.length, 0);


// Regression: the isolated-world slider grid lives in an open shadow root on
// #mallies-sliders. Its own accessory buttons carry data-asset-id and their
// thumbnail wrappers contain "thumbnail" in the class name. The MAIN-world
// scan must never enter that extension-owned tree or count its empty canvases
// as Roblox catalog matches.
const extensionHost = makeElement('div');
extensionHost.id = 'mallies-sliders';
extensionHost.setAttribute('data-extension-owned', 'true');
const extensionShadowRoot = {
  host: extensionHost,
  querySelectorAll(selector) {
    if (selector === '*') return [extensionTile, extensionThumb];
    if (selector === 'img') return [];
    if (selector.includes('data-asset-id')) return [extensionTile];
    if (selector.includes('thumbnail') || selector.includes('thumb')) return [extensionThumb];
    return [];
  }
};
const extensionTile = makeElement('button', 'accessory-tile');
extensionTile.setAttribute('data-asset-id', '17243728528');
extensionTile._root = extensionShadowRoot;
const extensionThumb = makeElement('div', 'tile-thumbnail-wrap');
extensionThumb._root = extensionShadowRoot;
extensionTile.append(extensionThumb);
extensionHost.shadowRoot = extensionShadowRoot;
const selfMatch = runBridge({
  locatorCards: [extensionTile],
  documentCards: [extensionHost],
  requestedIds: ['17243728528'],
  assetIdForCard: node => node === extensionTile ? '17243728528' : null,
  rootPresent: true
});
assert.strictEqual(selfMatch.matchedCardCount, 0, 'the bridge must not count its own accessory tile as a Roblox catalog card');
assert.strictEqual(selfMatch.imageNodeCount, 0);
assert.strictEqual(selfMatch.thumbnailNodeCount, 0);
assert.strictEqual(selfMatch.markedAssetIds.length, 0);
assert.strictEqual(selfMatch.unmatchedAssetIds.join(','), '17243728528', 'self-matches must remain unmatched so the genuine fallback can run');
assert(selfMatch.ignoredExtensionOwnedNodeCount >= 1);
assert.strictEqual(selfMatch.shadowRootCount, 0, 'the bridge must not recursively enter mallies-sliders open shadow root');

// Regression: a real card ID without any usable img source or CSS background
// is not a reusable thumbnail and must not suppress the API fallback.
const sourceLessCard = makeElement('div', 'item-card');
sourceLessCard.setAttribute('data-asset-id', '140380435332070');
const emptyThumb = makeElement('div', 'item-card-thumb-container');
sourceLessCard.append(emptyThumb);
const noImageSource = runBridge({
  locatorCards: [sourceLessCard],
  documentCards: [sourceLessCard, emptyThumb],
  requestedIds: ['140380435332070'],
  assetIdForCard: node => node === sourceLessCard ? '140380435332070' : null,
  rootPresent: true
});
assert.strictEqual(noImageSource.matchedCardCount, 0, 'card metadata alone must not count as a reusable thumbnail');
assert.strictEqual(noImageSource.matchedCandidatesWithoutThumbnailCount, 1);
assert.strictEqual(noImageSource.unmatchedAssetIds.join(','), '140380435332070');

console.log('MAIN-world catalog bridge tests passed: locator matching, global fallback, React Fiber, unioned roots, extension-self exclusion, and usable-thumbnail validation');
