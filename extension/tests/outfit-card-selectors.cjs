"use strict";
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const source = fs.readFileSync(path.join(__dirname, "..", "src", "core", "card-type.js"), "utf8");
const root = {};
const outfit = {
  matches: selector => selector.includes("[data-outfit-id]"),
  closest: selector => selector === "#avatar-react-container" ? root : null,
  querySelector: () => null,
  getAttribute: name => name === "data-outfit-id" ? "123" : null
};
let selected = null;
const target = { closest: selector => { selected = selector; return outfit; } };
const document = { querySelector: () => null };
const S = { TYPE_NAMES: {}, log() {}, warn() {} };
const window = { __bun: S };
const context = { window, document, console };
vm.createContext(context);
vm.runInContext(source, context);
assert(S.cardType.CARD_SELECTOR.includes("[data-outfit-id]"), "outfit-only tiles must be eligible for click tracking");
assert(S.cardType.CARD_SELECTOR.includes("[data-testid*=\"outfit\"]"), "test-id outfit variants must be eligible");
assert.equal(S.cardType.findCardFromTarget(target), outfit, "outfit tile should resolve as a card inside avatar root");
assert(S.cardType.isOutfitCard(outfit), "data-outfit-id tile must be classified as an outfit");
assert(selected.includes("a[href*=\"/outfits/\"]"), "saved outfit links should be included in card discovery");
console.log("outfit selector regression tests passed: standalone tiles, data attributes, test IDs, and saved-outfit links");
