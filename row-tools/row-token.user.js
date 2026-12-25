// ==UserScript==
// @name         row Token
// @namespace    row
// @version      1.0.0
// @description  Extract your own Discord token safely (local only, no external API)
// @author       row
// @match        https://discord.com/*
// @match        https://*.discord.com/*
// @run-at       document-idle
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @require      https://cdn.jsdelivr.net/gh/mo7amadps/row-tools@main/row-token.js
// ==/UserScript==

(function () {
  'use strict';
  // Core logic comes from @require (row-token.js).
  // Manual: open discord.com/app → console → __rowToken()
  try {
    console.log('[row] Userscript loaded. Open discord.com/app then run: __rowToken()');
  } catch (e) {}
})();
