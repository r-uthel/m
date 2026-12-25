// Dynamic grid-to-viewport positioning regression checks.
"use strict";
const fs = require("fs");
const path = require("path");
const source = fs.readFileSync(path.join(__dirname, "../src/ui/fifo-panel.js"), "utf8");
const css = source.slice(source.indexOf("style.textContent"), source.indexOf("(document.head"));
const grid = source.slice(source.indexOf("function _getInventoryGridRight"), source.indexOf("function _alignWithAvatar"));
const align = source.slice(source.indexOf("function _alignWithAvatar"), source.indexOf("function _render()"));
const checks = [
  ["panel is fixed and not viewport-centered", /position:\s*fixed;/.test(css) && !/left:\s*50%;/.test(css) && !/translateX\(-50%\)/.test(css)],
  ["Roblox inventory grid selectors are inspected", /\[role="grid"\]/.test(grid) && /avatar-item-grid/.test(grid) && /inventory-grid/.test(grid)],
  ["grid right edge is measured from live geometry", /getBoundingClientRect\(\)\.right/.test(grid)],
  ["provided avatar tabs element is the fallback anchor", /rbx-tabs-horizontal-seven-column\.avatar-tabs-scroller/.test(grid)],
  ["panel is centered in the grid-to-viewport gap", /gapWidth/.test(align) && /gridRight/.test(align) && /gapWidth - panelWidth/.test(align)],
  ["panel width adapts to the available gap", /Math\.min\(248, gapWidth - 16\)/.test(align) && /_panel\.style\.width/.test(align)],
  ["resize and layout changes trigger recalculation", /ResizeObserver/.test(source) && /MutationObserver/.test(source) && /addEventListener\("resize", _alignWithAvatar\)/.test(source)],
  ["mutation observer ignores the panel's own style changes", /records\.some\(record => !_panel\?\.contains\(record\.target\)\)/.test(source)],
  ["cards remain centered within the panel", /align-self:\s*center;[\s\S]*width:\s*100%;[\s\S]*margin:\s*0 auto;/.test(css)],
  ["clothing section remains nested with spacing", /bun-fifo-clothing-section[\s\S]*gap:\s*5px;[\s\S]*padding:\s*3px 0 0 14px;[\s\S]*border:\s*0;/.test(css)],
  ["panel has no separate card background, outline, or shadow", /#\$\{PANEL_ID\}\s*\{[\s\S]*background:\s*transparent;[\s\S]*border:\s*0;[\s\S]*box-shadow:\s*none;/.test(css)],
  ["header is visually unframed", /bun-fifo-header[\s\S]*background:\s*transparent;[\s\S]*border:\s*0;/.test(css)],
  ["FIFO rows are transparent and borderless", /bun-fifo-card[\s\S]*background:\s*transparent;[\s\S]*border:\s*0;/.test(css)],
  ["rank and type indicators are not boxed", /bun-fifo-rank[\s\S]*background:\s*transparent;[\s\S]*bun-fifo-type-badge[\s\S]*background:\s*transparent;/.test(css)],
  ["panel inherits Roblox page typography and text color", /font-family:\s*inherit;/.test(css) && /color:\s*inherit;/.test(css)]
];
let failed = 0;
for (const [label, ok] of checks) {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failed++;
}
console.log(`${checks.length - failed}/${checks.length} positioning/UI checks passed`);
process.exitCode = failed ? 1 : 0;
