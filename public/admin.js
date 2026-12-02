/* Admin panel. No server: it saves tools and settings straight into your GitHub repo with the GitHub API.
   Cloudflare then redeploys the site from the new commit. */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var API = window.GH_API || 'https://api.github.com';
  var TOOLS = 'public/data/tools.json', SITE = 'public/data/site.json';
  var LIMITS = { zip: 25 * 1024 * 1024, file: 25 * 1024 * 1024, files: 1000, total: 80 * 1024 * 1024, thumb: 2 * 1024 * 1024 };
  var TEXT = /\.(html?|css|m?js|json|svg|txt|md|xml|csv|webmanifest|map)$/i;
  var DEFAULT_SITE = { settings: { github: 'https://github.com', telegram: 'https://t.me/', bio: '', contact_intro: '' }, skills: [] };
  var cfg = null, tools = [], site = null, editing = null, kind = 'zip', zipFile = null, thumbFile = null, busy = false;

  /* ---------- small helpers ---------- */
  function toast(msg, bad) {
    var host = $('#toasts'); if (!host) { host = $h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(host); }
    var t = $h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, msg); host.appendChild(t);
    setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 300); }, bad ? 6000 : 3200);
  }
  function show(sel, on) { $(sel).hidden = !on; }
  function fail(msg) { var e = new Error(msg); e.friendly = true; return e; }
  function slugify(s) { return s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').replace(/-+/g, '-').slice(0, 50) || 'tool'; }
  function utf8(s) { return new TextEncoder().encode(s); }
  function b64ToText(b) { var bin = atob(b.replace(/\s/g, '')), u = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new TextDecoder().decode(u); }
  function bytesToB64(u8) { var s = '', n = 0x8000; for (var i = 0; i < u8.length; i += n) s += String.fromCharCode.apply(null, u8.subarray(i, i + n)); return btoa(s); }
  function mapLimit(items, n, fn) {
    var i = 0, out = new Array(items.length);
    return Promise.all(Array.from({ length: Math.min(n, items.length) }, function () {
      return (function next() { if (i >= items.length) return Promise.resolve(); var k = i++; return fn(items[k], k).then(function (r) { out[k] = r; return next(); }); })();
    })).then(function () { return out; });
  }

  /* ---------- GitHub API ---------- */
  function gh(path, opts) {
    opts = opts || {};
    var headers = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', Authorization: 'Bearer ' + cfg.token };
    if (opts.body) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.body); }
    return fetch(API + path, { method: opts.method || 'GET', headers: headers, body: opts.body, cache: 'no-store' }).then(function (r) {
      if (r.status === 204) return null;
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.ok) return d;
        var m = d && d.message ? d.message : 'GitHub error ' + r.status;
        if (r.status === 401) m = 'GitHub rejected the token. It may have expired. Reconnect with a new token.';
        else if (r.status === 403 && /rate limit/i.test(m)) m = 'GitHub is rate limiting this token. Wait a minute and try again.';
        else if (r.status === 403 || r.status === 404) m = 'GitHub says no access (' + m + '). Check the repository name and that the token has Contents: Read and write.';
        var e = new Error(m); e.status = r.status; e.friendly = true; throw e;
      });
    });
  }
  function repo(p) { return '/repos/' + cfg.repo + p; }
  function readJson(path, fallback) {
    return gh(repo('/contents/' + path + '?ref=' + encodeURIComponent(cfg.branch))).then(function (d) { return JSON.parse(b64ToText(d.content)); })
      .catch(function (e) { if (e.status === 404) return fallback; throw e; });
  }
  /* One atomic commit: files = [{path, text|bytes}], deletes = [path] */
  function commit(message, files, deletes, onProgress) {
    var head, base;
    return gh(repo('/git/ref/heads/' + encodeURIComponent(cfg.branch))).then(function (ref) { head = ref.object.sha; return gh(repo('/git/commits/' + head)); })
      .then(function (c) {
        base = c.tree.sha; var done = 0;
        return mapLimit(files, 6, function (f) {
          if (typeof f.text === 'string') { done++; return Promise.resolve({ path: f.path, mode: '100644', type: 'blob', content: f.text }); }
          return gh(repo('/git/blobs'), { method: 'POST', body: { content: bytesToB64(f.bytes), encoding: 'base64' } }).then(function (b) {
            done++; if (onProgress) onProgress(done, files.length); return { path: f.path, mode: '100644', type: 'blob', sha: b.sha };
          });
        });
      })
      .then(function (entries) {
        (deletes || []).forEach(function (p) { entries.push({ path: p, mode: '100644', type: 'blob', sha: null }); });
        return gh(repo('/git/trees'), { method: 'POST', body: { base_tree: base, tree: entries } });
      })
      .then(function (t) { return gh(repo('/git/commits'), { method: 'POST', body: { message: message, tree: t.sha, parents: [head] } }); })
      .then(function (c) { return gh(repo('/git/refs/heads/' + encodeURIComponent(cfg.branch)), { method: 'PATCH', body: { sha: c.sha } }); });
  }
  function pathsUnder(prefix) {
    return gh(repo('/git/ref/heads/' + encodeURIComponent(cfg.branch))).then(function (r) { return gh(repo('/git/commits/' + r.object.sha)); })
      .then(function (c) { return gh(repo('/git/trees/' + c.tree.sha + '?recursive=1')); })
      .then(function (t) { return t.tree.filter(function (x) { return x.type === 'blob' && x.path.indexOf(prefix) === 0; }).map(function (x) { return x.path; }); });
  }

  /* ---------- ZIP reading (in the browser) ---------- */
  function parseZip(buf) {
    var u8 = new Uint8Array(buf), dv = new DataView(buf), eocd = -1;
    for (var i = u8.length - 22; i >= Math.max(0, u8.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw fail('That is not a valid ZIP file.');
    var total = dv.getUint16(eocd + 10, true), p = dv.getUint32(eocd + 16, true);
    if (total === 0xffff || p === 0xffffffff) throw fail('ZIP64 archives are not supported.');
    if (total > 5000) throw fail('That ZIP has too many entries.');
    var entries = [], dec = new TextDecoder();
    for (var n = 0; n < total; n++) {
      if (p + 46 > u8.length || dv.getUint32(p, true) !== 0x02014b50) throw fail('That ZIP file looks damaged.');
      var nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
      entries.push({ name: dec.decode(u8.subarray(p + 46, p + 46 + nl)), flags: dv.getUint16(p + 8, true), method: dv.getUint16(p + 10, true),
        csize: dv.getUint32(p + 20, true), usize: dv.getUint32(p + 24, true), lho: dv.getUint32(p + 42, true) });
      p += 46 + nl + el + cl;
    }
    return { u8: u8, dv: dv, entries: entries };
  }
  function extract(z, e) {
    if (e.flags & 1) throw fail('Password-protected ZIPs are not supported.');
    if (z.dv.getUint32(e.lho, true) !== 0x04034b50) throw fail('That ZIP file looks damaged.');
    var start = e.lho + 30 + z.dv.getUint16(e.lho + 26, true) + z.dv.getUint16(e.lho + 28, true), raw = z.u8.subarray(start, start + e.csize);
    if (raw.length !== e.csize) throw fail('That ZIP file looks damaged.');
    if (e.method === 0) return Promise.resolve(raw.slice());
    if (e.method !== 8) throw fail('That ZIP uses an unsupported compression method.');
    var ds = new DecompressionStream('deflate-raw'), w = ds.writable.getWriter(), reader = ds.readable.getReader(), parts = [], n = 0;
    var writing = w.write(raw).then(function () { return w.close(); }); writing.catch(function () {});
    return (function pump() {
      return reader.read().then(function (r) {
        if (r.done) return writing.then(function () { var out = new Uint8Array(n), o = 0; parts.forEach(function (c) { out.set(c, o); o += c.length; }); return out; });
        n += r.value.length; if (n > e.usize + 1) throw fail('A file in the ZIP unpacks larger than declared.'); parts.push(r.value); return pump();
      });
    })().catch(function (err) { throw err.friendly ? err : fail('That ZIP file looks damaged.'); });
  }
  function junk(segs) { return segs.some(function (s) { return s.charAt(0) === '.' || s === '__MACOSX' || s === 'node_modules'; }) || /^(thumbs\.db|desktop\.ini)$/i.test(segs[segs.length - 1]); }
  /* returns [{rel, bytes}] with the index.html folder as root */
  function unpack(buf, onProgress) {
    var z = parseZip(buf), files = [];
    z.entries.forEach(function (e) {
      var segs = e.name.replace(/\\/g, '/').split('/').filter(function (s) { return s && s !== '.'; });
      if (!segs.length || /\/$/.test(e.name) || segs.indexOf('..') > -1 || junk(segs)) return;
      files.push({ e: e, segs: segs });
    });
    var roots = files.filter(function (f) { return f.segs[f.segs.length - 1].toLowerCase() === 'index.html'; }).sort(function (a, b) { return a.segs.length - b.segs.length; });
    if (!roots.length) throw fail('The ZIP needs an index.html (the page that opens first).');
    var base = roots[0].segs.slice(0, -1);
    files = files.filter(function (f) { return base.every(function (s, i) { return f.segs[i] === s; }); });
    if (files.length > LIMITS.files) throw fail('Too many files (limit ' + LIMITS.files + ').');
    var total = 0; files.forEach(function (f) { if (f.e.usize > LIMITS.file) throw fail('"' + f.segs.join('/') + '" is larger than 25 MB.'); total += f.e.usize; });
    if (total > LIMITS.total) throw fail('The unpacked tool is larger than 80 MB.');
    var done = 0;
    return mapLimit(files, 8, function (f) {
      return extract(z, f.e).then(function (bytes) { done++; if (onProgress) onProgress(done, files.length); return { rel: f.segs.slice(base.length).join('/'), bytes: bytes }; });
    });
  }
  function toFile(path, bytes) {
    if (TEXT.test(path)) { try { return { path: path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }; } catch (e) {} }
    return { path: path, bytes: bytes };
  }
  function zipUrl(u) {
    var m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^?#]+))?\/?$/.exec(u);
    return m ? 'https://api.github.com/repos/' + m[1] + '/' + m[2] + '/zipball' + (m[3] ? '/' + m[3] : '') : u;
  }

  /* ---------- connect / boot ---------- */
  function boot() {
    try { cfg = JSON.parse(localStorage.getItem('shubh-gh') || 'null'); } catch (e) { cfg = null; }
    show('#connect', !cfg); show('#app', !!cfg);
    if (cfg) { $('#connInfo').textContent = 'Connected to ' + cfg.repo + ' (branch ' + cfg.branch + ').'; loadAll(); }
  }
  $('#connectForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var repoName = $('#c_repo').value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '');
    var msg = $('#connectMsg'), btn = ev.target.querySelector('button'); msg.textContent = '';
    if (!/^[\w.-]+\/[\w.-]+$/.test(repoName)) { msg.textContent = 'Write the repository as owner/name, for example shubh/website.'; return; }
    cfg = { repo: repoName, branch: $('#c_branch').value.trim() || 'main', token: $('#c_token').value.trim() };
    btn.disabled = true; btn.textContent = 'Checking…';
    gh(repo('')).then(function (r) {
      if (r.permissions && !r.permissions.push) throw fail('This token can read the repo but not write to it. Set Contents to Read and write.');
      return gh(repo('/git/ref/heads/' + encodeURIComponent(cfg.branch))).catch(function () { throw fail('Branch "' + cfg.branch + '" was not found in ' + cfg.repo + '.'); });
    }).then(function () { localStorage.setItem('shubh-gh', JSON.stringify(cfg)); $('#c_token').value = ''; boot(); })
      .catch(function (e) { cfg = null; msg.textContent = e.message; })
      .then(function () { btn.disabled = false; btn.textContent = 'Connect'; });
  });
  $('#disconnect').addEventListener('click', function () { try { localStorage.removeItem('shubh-gh'); } catch (e) {} location.reload(); });

  function tab(name) {
    document.querySelectorAll('.tabs button').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
    document.querySelectorAll('.tabpane').forEach(function (p) { p.hidden = p.id !== 'tab-' + name; });
    try { history.replaceState(null, '', '#' + name); } catch (e) {}
  }
  document.querySelectorAll('.tabs button').forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.tab === 'add' && !editing) resetForm(); tab(b.dataset.tab); }); });

  function loadAll() {
    var h = location.hash.slice(1);
    tab(['tools', 'add', 'skills', 'settings', 'conn'].indexOf(h) > -1 ? h : 'tools');
    $('#toolRows').textContent = 'Loading from GitHub…';
    return Promise.all([readJson(TOOLS, { tools: [] }), readJson(SITE, DEFAULT_SITE)]).then(function (r) {
      tools = r[0].tools || []; site = r[1]; site.settings = site.settings || DEFAULT_SITE.settings; site.skills = site.skills || [];
      renderTools(); renderStats(); fillCategories(); renderSkills(); fillSettings();
    }).catch(function (e) { $('#toolRows').textContent = ''; toast(e.message, true); if (e.status === 401) { show('#connect', true); show('#app', false); } });
  }
  function renderStats() {
    var host = $('#stats'); host.textContent = '';
    var files = 0, size = 0; tools.forEach(function (t) { files += t.fileCount || 0; size += t.size || 0; });
    [['Tools', tools.length], ['Published', tools.filter(function (t) { return t.published; }).length], ['Hosted files', files], ['Hosted size', $bytes(size)], ['Skills', site.skills.length]].forEach(function (x) {
      host.appendChild($h('div', { class: 'stat-card' }, $h('b', {}, String(x[1])), $h('span', {}, x[0])));
    });
  }

  /* ---------- tool list ---------- */
  function renderTools() {
    var host = $('#toolRows'); host.textContent = '';
    if (!tools.length) { host.appendChild($h('div', { class: 'empty' }, $h('h3', {}, 'No tools yet'), $h('p', {}, 'Upload a ZIP or link to a tool to get started.'),
      $h('button', { class: 'btn primary sm', type: 'button', onclick: function () { resetForm(); tab('add'); } }, 'Add your first tool'))); return; }
    tools.forEach(function (t) {
      var meta = [t.kind === 'zip' ? 'Hosted · ' + t.fileCount + ' files · ' + $bytes(t.size) : 'External link', t.category].join(' · ');
      var sw = $h('label', { class: 'switch' }, $h('input', { type: 'checkbox', checked: t.published, onchange: function (e) { patch(t, { published: e.target.checked }, e.target.checked ? 'Published' : 'Hidden'); } }), $h('i'), $h('span', {}, t.published ? 'Live' : 'Draft'));
      host.appendChild($h('div', { class: 'row-item' },
        t.thumb ? $h('img', { class: 'rthumb', src: t.thumb, alt: '', onerror: function (e) { var ph = $h('div', { class: 'rthumb ph', title: 'The thumbnail appears once your site finishes publishing' }, t.name.slice(0, 1).toUpperCase()); e.target.replaceWith(ph); } }) : $h('div', { class: 'rthumb ph' }, t.name.slice(0, 1).toUpperCase()),
        $h('div', { class: 'rmain' }, $h('b', {}, t.name, t.featured ? $h('em', {}, 'Featured') : null), $h('small', {}, meta)), sw,
        $h('div', { class: 'ract' },
          $h('a', { class: 'mini', href: t.kind === 'zip' ? '/tools/' + t.slug + '/' : t.url, target: '_blank', rel: 'noopener' }, 'Open'),
          $h('button', { class: 'mini', type: 'button', onclick: function () { edit(t); } }, 'Edit'),
          $h('button', { class: 'mini danger', type: 'button', onclick: function () { remove(t); } }, 'Delete'))));
    });
  }
  function fillCategories() { var dl = $('#catlist'); dl.textContent = ''; Array.from(new Set(tools.map(function (t) { return t.category; }))).forEach(function (c) { dl.appendChild($h('option', { value: c })); }); }
  function lock(on) { busy = on; document.querySelectorAll('#app button, #app input').forEach(function (el) { if (on) { el.dataset.was = el.disabled ? '1' : ''; el.disabled = true; } else if (el.dataset.was !== undefined) { el.disabled = el.dataset.was === '1'; delete el.dataset.was; } }); }
  function savedMsg() { toast('Saved to GitHub. Your site updates in about a minute.'); }

  /* change only the tool list (switches, featured) */
  function patch(t, change, label) {
    if (busy) return; lock(true);
    readJson(TOOLS, { tools: [] }).then(function (d) {
      var cur = d.tools.filter(function (x) { return x.slug === t.slug; })[0]; if (!cur) throw fail('That tool no longer exists.');
      Object.assign(cur, change, { updatedAt: Date.now() });
      return commit(label + ': ' + cur.name, [{ path: TOOLS, text: JSON.stringify(d, null, 2) + '\n' }], []).then(function () { tools = d.tools; });
    }).then(function () { savedMsg(); }).catch(function (e) { toast(e.message, true); })
      .then(function () { lock(false); renderTools(); renderStats(); });
  }
  function remove(t) {
    if (busy || !confirm('Delete "' + t.name + '"? Its files are removed from your repo. You can still restore them from GitHub history.')) return;
    lock(true);
    Promise.all([readJson(TOOLS, { tools: [] }), t.kind === 'zip' ? pathsUnder('public/tools/' + t.slug + '/') : Promise.resolve([])]).then(function (r) {
      var d = r[0], dels = r[1]; if (t.thumb) dels.push(t.thumb.replace(/^\//, 'public/'));
      d.tools = d.tools.filter(function (x) { return x.slug !== t.slug; });
      return commit('Delete tool: ' + t.name, [{ path: TOOLS, text: JSON.stringify(d, null, 2) + '\n' }], dels).then(function () { tools = d.tools; });
    }).then(function () { savedMsg(); }).catch(function (e) { toast(e.message, true); })
      .then(function () { lock(false); renderTools(); renderStats(); fillCategories(); });
  }

  /* ---------- add / edit form ---------- */
  var form = $('#toolForm');
  function setKind(k) {
    kind = k;
    document.querySelectorAll('.kinds button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.kind === k)); });
    $('#fZip').hidden = k !== 'zip'; $('#fUrl').hidden = k === 'zip' || k === 'keep'; $('#fEmbed').hidden = k !== 'link'; $('#fWarn').hidden = k === 'link';
    $('#urlLabel').textContent = k === 'zipurl' ? 'Link to a ZIP file or a public GitHub repository' : 'Link to the tool';
    $('#url').placeholder = k === 'zipurl' ? 'https://github.com/you/your-tool' : 'https://example.com/my-tool';
    $('#urlHelp').textContent = k === 'zipurl' ? 'Downloaded in your browser, then saved into your repo. If the other site blocks the download, save the ZIP and use Upload a ZIP.' : 'The tool stays on its own website. Visitors open it from your Tools page.';
  }
  document.querySelectorAll('.kinds button').forEach(function (b) { b.addEventListener('click', function () { setKind(b.dataset.kind); }); });
  var drop = $('#drop'), fileIn = $('#zipFile');
  function pickZip(f) {
    if (!f) return; if (!/\.zip$/i.test(f.name)) { toast('Please choose a .zip file', true); return; }
    if (f.size > LIMITS.zip) { toast('That ZIP is larger than 25 MB', true); return; }
    zipFile = f; $('#dropName').textContent = f.name + ' · ' + $bytes(f.size); drop.classList.add('has');
  }
  fileIn.addEventListener('change', function () { pickZip(fileIn.files[0]); });
  ['dragenter', 'dragover'].forEach(function (e) { drop.addEventListener(e, function (ev) { ev.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (e) { drop.addEventListener(e, function (ev) { ev.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (ev) { pickZip(ev.dataTransfer.files[0]); });
  $('#thumbFile').addEventListener('change', function (ev) { thumbFile = ev.target.files[0] || null; });

  function resetForm() {
    editing = null; zipFile = null; thumbFile = null; form.reset();
    $('#published').checked = true; $('#dropName').textContent = 'Drop a .zip here or click to choose'; drop.classList.remove('has');
    $('#formTitle').textContent = 'Add a tool'; $('#submitBtn').textContent = 'Add tool'; $('#cancelEdit').hidden = true; $('#keepKind').hidden = true; $('#fRemoveThumb').hidden = true;
    setKind('zip'); progress(null);
  }
  function edit(t) {
    resetForm(); editing = t;
    $('#formTitle').textContent = 'Edit "' + t.name + '"'; $('#submitBtn').textContent = 'Save changes'; $('#cancelEdit').hidden = false;
    $('#name').value = t.name; $('#description').value = t.description || ''; $('#category').value = t.category || ''; $('#tags').value = (t.tags || []).join(', ');
    $('#published').checked = !!t.published; $('#featured').checked = !!t.featured; $('#embed').checked = !!t.embed; $('#fRemoveThumb').hidden = !t.thumb;
    if (t.kind === 'link') { setKind('link'); $('#url').value = t.url; } else { $('#keepKind').hidden = false; setKind('keep'); $('#dropName').textContent = 'Drop a .zip here to replace the files'; }
    tab('add'); window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  $('#cancelEdit').addEventListener('click', function () { resetForm(); tab('tools'); });
  function progress(p, label) { var bar = $('#prog'); bar.hidden = p === null; if (p === null) return; bar.firstElementChild.firstElementChild.style.width = p + '%'; $('#progLabel').textContent = label || ''; }
  function readFile(f) { return new Promise(function (res, rej) { var r = new FileReader(); r.onload = function () { res(r.result); }; r.onerror = function () { rej(fail('Could not read that file.')); }; r.readAsArrayBuffer(f); }); }
  function httpUrl(v) { var u; try { u = new URL(v.trim()); } catch (e) { throw fail('Paste a full link, like https://example.com'); } if (!/^https?:$/.test(u.protocol)) throw fail('The link must start with http:// or https://'); return u.toString(); }

  form.addEventListener('submit', function (ev) {
    ev.preventDefault(); if (busy) return;
    var name = $('#name').value.trim(); if (!name) { toast('Give the tool a name', true); $('#name').focus(); return; }
    if (kind === 'zip' && !zipFile) { toast('Choose a ZIP file first', true); return; }
    if ((kind === 'zipurl' || kind === 'link') && !$('#url').value.trim()) { toast('Paste the link first', true); $('#url').focus(); return; }
    var old = editing, k = kind, pending = null;
    lock(true); progress(4, 'Starting…');
    var opts = { thumb: thumbFile, removeThumb: $('#removeThumb').checked };
    Promise.resolve().then(function () {
      var linkUrl = k === 'link' ? httpUrl($('#url').value) : '';
      if (opts.thumb) {
        if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(opts.thumb.type)) throw fail('Thumbnail must be a PNG, JPG, WebP, GIF or AVIF image.');
        if (opts.thumb.size > LIMITS.thumb) throw fail('Thumbnail is larger than 2 MB.');
      }
      if (k === 'zip') { progress(8, 'Reading ZIP…'); return readFile(zipFile).then(function (b) { return { buf: b, linkUrl: linkUrl }; }); }
      if (k === 'zipurl') {
        progress(8, 'Downloading ZIP…');
        return fetch(zipUrl(httpUrl($('#url').value))).then(function (r) { if (!r.ok) throw fail('That link answered with an error (' + r.status + ').'); return r.arrayBuffer(); })
          .catch(function (e) { throw e.friendly ? e : fail('Could not download that link from the browser. The site may block it. Save the ZIP to your computer and use Upload a ZIP instead.'); })
          .then(function (b) { if (b.byteLength > LIMITS.zip) throw fail('That ZIP is larger than 25 MB.'); return { buf: b, linkUrl: linkUrl }; });
      }
      return { buf: null, linkUrl: linkUrl };
    }).then(function (st) {
      pending = st;
      return st.buf ? unpack(st.buf, function (d, n) { progress(10 + Math.round(d / n * 30), 'Unpacking ' + d + ' of ' + n + '…'); }) : null;
    }).then(function (unpacked) {
      progress(42, 'Checking your repo…');
      return Promise.all([readJson(TOOLS, { tools: [] }), old && old.kind === 'zip' && (unpacked || k === 'link') ? pathsUnder('public/tools/' + old.slug + '/') : Promise.resolve([]),
        opts.thumb ? readFile(opts.thumb) : null]).then(function (r) {
        var d = r[0], oldPaths = r[1], thumbBuf = r[2];
        var cur = old ? d.tools.filter(function (x) { return x.slug === old.slug; })[0] : null; if (old && !cur) throw fail('That tool no longer exists.');
        var slug = cur ? cur.slug : (function () { var b = slugify(name), s = b, i = 2; while (d.tools.some(function (x) { return x.slug === s; })) s = b + '-' + i++; return s; })();
        var entry = cur || { slug: slug, createdAt: Date.now() };
        var files = [], dels = [];
        entry.name = name; entry.description = $('#description').value.trim().slice(0, 400); entry.category = ($('#category').value.trim() || 'Tools').slice(0, 30);
        entry.tags = Array.from(new Set($('#tags').value.split(',').map(function (x) { return x.trim().slice(0, 24); }).filter(Boolean))).slice(0, 8);
        entry.published = $('#published').checked; entry.featured = $('#featured').checked; entry.updatedAt = Date.now();
        if (k === 'link') { entry.kind = 'link'; entry.url = pending.linkUrl; entry.embed = $('#embed').checked; entry.fileCount = 0; entry.size = 0; dels = dels.concat(oldPaths); }
        else if (unpacked) {
          var size = 0, prefix = 'public/tools/' + slug + '/', keep = {};
          unpacked.forEach(function (f) { size += f.bytes.length; var p = prefix + f.rel; keep[p] = 1; files.push(toFile(p, f.bytes)); });
          oldPaths.forEach(function (p) { if (!keep[p]) dels.push(p); });
          entry.kind = 'zip'; delete entry.url; delete entry.embed; entry.fileCount = unpacked.length; entry.size = size;
          entry.source = k === 'zipurl' ? $('#url').value.trim() : zipFile.name;
        }
        if ((opts.removeThumb || opts.thumb) && entry.thumb) { var op = entry.thumb.replace(/^\//, 'public/'); dels.push(op); entry.thumb = ''; }
        if (opts.thumb) { var ext = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' })[opts.thumb.type]; var tp = 'public/thumbs/' + slug + '-' + Date.now().toString(36) + '.' + ext; files.push({ path: tp, bytes: new Uint8Array(thumbBuf) }); entry.thumb = '/' + tp.replace(/^public\//, ''); }
        if (!cur) d.tools.push(entry);
        files.push({ path: TOOLS, text: JSON.stringify(d, null, 2) + '\n' });
        return commit((cur ? 'Update tool: ' : 'Add tool: ') + name, files, dels.filter(function (p, i, a) { return a.indexOf(p) === i; }), function (n, t) { progress(45 + Math.round(n / Math.max(t, 1) * 50), 'Saving to GitHub (' + n + ' of ' + t + ')…'); })
          .then(function () { tools = d.tools; });
      });
    }).then(function () { progress(100, 'Done'); savedMsg(); resetForm(); renderTools(); renderStats(); fillCategories(); tab('tools'); })
      .catch(function (e) { progress(null); toast(e.friendly ? e.message : 'Something went wrong: ' + e.message, true); })
      .then(function () { lock(false); });
  });

  /* ---------- skills ---------- */
  function renderSkills() {
    var host = $('#skillRows'); host.textContent = '';
    var dl = $('#grplist'); dl.textContent = ''; Array.from(new Set(site.skills.map(function (s) { return s.grp; }))).forEach(function (x) { dl.appendChild($h('option', { value: x })); });
    if (!site.skills.length) host.appendChild($h('p', { class: 'muted' }, 'No skills yet. Add one above, then press Save skills.'));
    site.skills.forEach(function (s, i) {
      function inp(key, lab, ex) { return $h('input', Object.assign({ value: s[key], 'aria-label': lab, oninput: function (e) { s[key] = key === 'pct' ? Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 0)) : e.target.value; dirty(); } }, ex || {})); }
      host.appendChild($h('div', { class: 'skill-row' }, inp('grp', 'Group', { maxlength: 30, list: 'grplist' }), inp('name', 'Skill name', { maxlength: 40 }), inp('level', 'Level label', { maxlength: 20 }),
        inp('pct', 'Percent', { type: 'number', min: 0, max: 100 }), $h('button', { class: 'mini danger', type: 'button', onclick: function () { site.skills.splice(i, 1); renderSkills(); dirty(); } }, 'Remove')));
    });
  }
  function dirty() { $('#skillNote').textContent = 'You have unsaved changes.'; }
  $('#skillForm').addEventListener('submit', function (ev) {
    ev.preventDefault(); var f = ev.target; if (!f.grp.value.trim() || !f.name.value.trim()) return;
    site.skills.push({ id: Math.random().toString(36).slice(2, 10), grp: f.grp.value.trim().slice(0, 30), name: f.name.value.trim().slice(0, 40), level: f.level.value.trim().slice(0, 20), pct: Math.max(0, Math.min(100, parseInt(f.pct.value, 10) || 0)) });
    f.name.value = ''; f.level.value = ''; renderSkills(); dirty(); f.name.focus();
  });
  function saveSite(message, apply) {
    if (busy) return Promise.resolve(); lock(true);
    return readJson(SITE, DEFAULT_SITE).then(function (cur) { cur.settings = cur.settings || {}; cur.skills = cur.skills || []; apply(cur); return commit(message, [{ path: SITE, text: JSON.stringify(cur, null, 2) + '\n' }], []).then(function () { site = cur; }); })
      .then(function () { savedMsg(); $('#skillNote').textContent = ''; }).catch(function (e) { toast(e.message, true); })
      .then(function () { lock(false); renderSkills(); fillSettings(); renderStats(); });
  }
  $('#saveSkills').addEventListener('click', function () { var mine = site.skills.filter(function (s) { return s.name && s.grp; }); saveSite('Update skills', function (cur) { cur.skills = mine; }); });

  /* ---------- settings ---------- */
  var KEYS = ['github', 'telegram', 'bio', 'contact_intro'];
  function fillSettings() { KEYS.forEach(function (k) { $('#s_' + k).value = site.settings[k] || ''; }); }
  $('#settingsForm').addEventListener('submit', function (ev) {
    ev.preventDefault(); var vals = {};
    for (var i = 0; i < KEYS.length; i++) {
      var k = KEYS[i], v = $('#s_' + k).value.trim();
      if ((k === 'github' || k === 'telegram') && v && !/^https?:\/\//i.test(v)) { toast(k + ' must be a full link starting with https://', true); return; }
      vals[k] = v;
    }
    saveSite('Update site settings', function (cur) { KEYS.forEach(function (k) { if (vals[k]) cur.settings[k] = vals[k]; }); });
  });

  resetForm(); boot();
})();
