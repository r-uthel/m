"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const html = fs.readFileSync(path.join(__dirname, "../popup.html"), "utf8");
const js = fs.readFileSync(path.join(__dirname, "../popup.js"), "utf8");
const checks = [
  ["popup has a compact branded header", /class="header"/.test(html) && /class="logo"/.test(html) && /id="version"/.test(html)],
  ["Avatar Editor status is displayed before fallback settings", /class="avatar-card"/.test(html) && html.indexOf("class=\"avatar-card\"") < html.indexOf("id=\"thumbnail-heading\"")],
  ["Avatar Editor button has open and reload behavior", /id="open-avatar"/.test(html) && /browser\.tabs\.reload/.test(js) && /browser\.tabs\.create/.test(js)],
  ["thumbnail fallback has separate API and CDN indicators", /id="api-permission"/.test(html) && /id="cdn-permission"/.test(html)],
  ["thumbnail access action is contextual", /id="retry-thumbnails"/.test(html) && /Grant thumbnail access/.test(html) && /Retry missing thumbnails/.test(js)],
  ["diagnostic report and refresh actions remain available", /id="open-report"/.test(html) && /id="refresh-status"/.test(html)],
  ["all declared thumbnail origins are checked", /https:\/\/thumbnails\.roblox\.com\/\*/.test(js) && /https:\/\/\*\.rbxcdn\.com\/\*/.test(js)],
  ["permission request is invoked directly in the user click handler", /actionButton\.addEventListener\("click", async \(\) => \{[\s\S]{0,500}browser\.permissions\.request/.test(js)],
  ["popup has no remote stylesheets or scripts", !/<script[^>]+src=["']https?:/i.test(html) && !/<link[^>]+stylesheet[^>]+href=["']https?:/i.test(html)]
];
let failed = 0;
for (const [label, ok] of checks) {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  if (!ok) failed++;
}
console.log(`${checks.length - failed}/${checks.length} popup UI checks passed`);
process.exitCode = failed ? 1 : 0;
