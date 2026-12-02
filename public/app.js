/* Shared site script: theme toggle, API helper, DOM helper, editable site settings. */
(function () {
  var root = document.documentElement;

  /* theme toggle */
  var L = document.getElementById('tLight'), D = document.getElementById('tDark');
  function isDark() { var t = root.getAttribute('data-theme'); return t ? t === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; }
  function sync() { if (!L) return; var d = isDark(); L.setAttribute('aria-pressed', String(!d)); D.setAttribute('aria-pressed', String(d)); }
  function setTheme(t) { root.setAttribute('data-theme', t); try { localStorage.setItem('shubh-theme', t); } catch (e) {} sync(); }
  if (L) { L.onclick = function () { setTheme('light'); }; D.onclick = function () { setTheme('dark'); }; sync(); }

  /* load the tool list (published tools only) */
  window.$tools = function () {
    return fetch('/data/tools.json', { cache: 'no-cache' }).then(function (r) { if (!r.ok) throw new Error('Could not load the tool list.'); return r.json(); })
      .then(function (d) { return (d.tools || []).filter(function (t) { return t.published !== false; }); });
  };

  /* fetch wrapper that returns parsed JSON and throws readable errors */
  window.$api = function (path, opts) {
    opts = opts || {}; opts.credentials = 'same-origin';
    return fetch(path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (!r.ok) { var e = new Error(d.error || 'Request failed (' + r.status + ')'); e.status = r.status; throw e; }
        return d;
      });
    });
  };

  /* tiny element builder: $h('div', {class:'x', onclick:fn}, child, 'text', ...) */
  window.$h = function (tag, attrs) {
    var el = document.createElement(tag);
    for (var k in (attrs || {})) {
      var v = attrs[k]; if (v === false || v == null) continue;
      if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'html') el.innerHTML = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i]; if (c == null || c === false) continue;
      el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(c) : c);
    }
    return el;
  };
  window.$bytes = function (n) { if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(0) + ' KB'; return (n / 1048576).toFixed(1) + ' MB'; };

  /* site settings (links, bio) saved from the admin panel into /data/site.json */
  var cache;
  window.$site = function () {
    return cache || (cache = fetch('/data/site.json', { cache: 'no-cache' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }));
  };
  window.$settings = function () { return $site().then(function (d) { return d && d.settings; }); };
  document.addEventListener('DOMContentLoaded', function () {
    if (!document.querySelector('[data-link],[data-bio],[data-text]')) return;
    $settings().then(function (s) {
      if (!s) return;
      document.querySelectorAll('[data-link]').forEach(function (a) { var v = s[a.getAttribute('data-link')]; if (v) a.href = v; });
      document.querySelectorAll('[data-text]').forEach(function (el) { var v = s[el.getAttribute('data-text')]; if (v) el.textContent = v; });
      document.querySelectorAll('[data-bio]').forEach(function (el) {
        if (!s.bio) return; el.textContent = '';
        String(s.bio).split(/\n{2,}/).forEach(function (p) { if (p.trim()) el.appendChild($h('p', {}, p.trim())); });
      });
    });
  });
})();
