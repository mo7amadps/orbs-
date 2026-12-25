/**
 * row Token Extractor
 * Safe, local-only — no external API, no token upload.
 * Repo: https://github.com/mo7amadps/row-tools
 *
 * Usage (Via / Tampermonkey):
 *   Load via userscript that @require this file, or paste into Discord console.
 * Manual: on discord.com run  window.__rowToken()
 */
(function (global) {
  'use strict';

  function fromLocalStorage() {
    try {
      var f = document.createElement('iframe');
      f.style.display = 'none';
      (document.body || document.documentElement).appendChild(f);
      var raw = f.contentWindow && f.contentWindow.localStorage
        ? f.contentWindow.localStorage.token
        : null;
      try { f.remove(); } catch (e) {}
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch (e) {
        return String(raw).replace(/^"|"$/g, '');
      }
    } catch (e) {
      return null;
    }
  }

  function fromWebpack() {
    var token = null;
    try {
      if (typeof webpackChunkdiscord_app === 'undefined') return null;
      webpackChunkdiscord_app.push([
        [Symbol()],
        {},
        function (o) {
          try {
            var mods = Object.values(o.c || {});
            for (var i = 0; i < mods.length; i++) {
              var e = mods[i];
              if (!e || !e.exports || e.exports === global) continue;
              if (typeof e.exports.getToken === 'function' && e.exports.setToken) {
                token = e.exports.getToken();
                if (token) return;
              }
              if (e.exports.default && typeof e.exports.default.getToken === 'function') {
                token = e.exports.default.getToken();
                if (token) return;
              }
              for (var k in e.exports) {
                try {
                  var v = e.exports[k];
                  if (
                    v &&
                    typeof v.getToken === 'function' &&
                    v[Symbol.toStringTag] !== 'IntlMessagesProxy'
                  ) {
                    token = v.getToken();
                    if (token) return;
                  }
                } catch (err) {}
              }
            }
          } catch (err) {}
        },
      ]);
    } catch (e) {}
    return token || null;
  }

  function copyText(text) {
    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(String(text));
        return true;
      }
    } catch (e) {}
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(String(text));
        return true;
      }
    } catch (e) {}
    return false;
  }

  function show(token) {
    var copied = copyText(token);
    try {
      console.log('%c[row] Token:', 'font-size:14px;color:#57F287;font-weight:bold');
      console.log(token);
    } catch (e) {}
    try {
      if (copied) {
        alert('[row] Token copied to clipboard.\nPaste it only in the bot (ephemeral /quest).');
      } else {
        prompt('[row] Copy your token:', token);
      }
    } catch (e) {
      try {
        prompt('[row] Token:', token);
      } catch (e2) {}
    }
  }

  function grab() {
    if (!/discord\.com$/i.test(location.hostname) && location.hostname.indexOf('discord.com') === -1) {
      alert('[row] Open discord.com/app first.');
      return null;
    }
    var t = fromLocalStorage() || fromWebpack();
    if (t) {
      show(String(t).trim());
      return String(t).trim();
    }
    alert(
      '[row] Token not found.\nUse Network tab → filter "api" → Headers → authorization\nOr open the help channel in the server.'
    );
    return null;
  }

  global.__rowToken = grab;

  // Auto-run once when loaded as userscript on discord.com (optional soft prompt)
  if (typeof GM_info !== 'undefined' || typeof GM_setClipboard !== 'undefined') {
    // Userscript context: expose only; user runs __rowToken() or we bind a key
    try {
      console.log('%c[row] Token tool ready. Run: __rowToken()', 'color:#57F287');
    } catch (e) {}
  }

  return grab;
})(typeof unsafeWindow !== 'undefined' ? unsafeWindow : window);
