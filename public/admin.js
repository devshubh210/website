/* Admin panel: login, tool manager (ZIP upload, ZIP link / GitHub import, external link), skills, settings, backup. */
(function () {
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var state = { tools: [], editing: null, kind: 'zip', zipFile: null, thumbFile: null };

  function toast(msg, bad) {
    var host = $('#toasts'); if (!host) { host = $h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.appendChild(host); }
    var t = $h('div', { class: 'toast' + (bad ? ' bad' : ''), role: 'status' }, msg); host.appendChild(t);
    setTimeout(function () { t.classList.add('out'); setTimeout(function () { t.remove(); }, 300); }, bad ? 5000 : 2600);
  }
  function show(id, on) { $(id).hidden = !on; }

  /* ---------- start: who am I? ---------- */
  function boot() {
    $api('/api/me').then(function (m) {
      show('#notset', !m.configured); show('#login', m.configured && !m.admin); show('#app', m.admin); show('#logout', m.admin);
      if (m.admin) { loadAll(); }
    }).catch(function (e) { show('#notset', false); show('#login', true); $('#loginMsg').textContent = e.message; });
  }
  $('#loginForm').addEventListener('submit', function (ev) {
    ev.preventDefault(); var msg = $('#loginMsg'), btn = ev.target.querySelector('button'); msg.textContent = ''; btn.disabled = true;
    $api('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: $('#pw').value }) })
      .then(function () { $('#pw').value = ''; boot(); })
      .catch(function (e) { msg.textContent = e.message; })
      .then(function () { btn.disabled = false; });
  });
  $('#logout').addEventListener('click', function () { $api('/api/logout', { method: 'POST' }).then(function () { location.reload(); }); });

  /* ---------- tabs ---------- */
  function tab(name) {
    document.querySelectorAll('.tabs button').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === name)); });
    document.querySelectorAll('.tabpane').forEach(function (p) { p.hidden = p.id !== 'tab-' + name; });
    try { history.replaceState(null, '', '#' + name); } catch (e) {}
  }
  document.querySelectorAll('.tabs button').forEach(function (b) { b.addEventListener('click', function () { if (b.dataset.tab === 'add' && !state.editing) resetForm(); tab(b.dataset.tab); }); });

  function loadAll() { loadStats(); loadTools(); loadSkills(); loadSettings(); var h = location.hash.slice(1); tab(['tools', 'add', 'skills', 'settings', 'backup'].indexOf(h) > -1 ? h : 'tools'); }
  function loadStats() {
    $api('/api/stats').then(function (s) {
      var host = $('#stats'); host.textContent = '';
      [['Tools', s.tools], ['Published', s.published], ['Total opens', s.views], ['Storage used', $bytes(s.storage)], ['Skills', s.skills]].forEach(function (x) {
        host.appendChild($h('div', { class: 'stat-card' }, $h('b', {}, String(x[1])), $h('span', {}, x[0])));
      });
    }).catch(function () {});
  }

  /* ---------- tools list ---------- */
  function loadTools() {
    return $api('/api/tools?admin=1').then(function (d) { state.tools = d.tools; renderTools(); fillCategories(); }).catch(function (e) { toast(e.message, true); });
  }
  function renderTools() {
    var host = $('#toolRows'); host.textContent = '';
    if (!state.tools.length) { host.appendChild($h('div', { class: 'empty' }, $h('h3', {}, 'No tools yet'), $h('p', {}, 'Use the Add tool tab to upload a ZIP or link to a tool.'),
      $h('button', { class: 'btn primary sm', type: 'button', onclick: function () { resetForm(); tab('add'); } }, 'Add your first tool'))); return; }
    state.tools.forEach(function (t) {
      var meta = [t.kind === 'zip' ? 'Hosted · ' + t.fileCount + ' files · ' + $bytes(t.size) : 'External link', t.category, t.views + ' opens'].join(' · ');
      var sw = $h('label', { class: 'switch', title: t.published ? 'Published. Click to hide.' : 'Hidden. Click to publish.' },
        $h('input', { type: 'checkbox', checked: t.published, onchange: function (e) { patch(t, { published: e.target.checked }); } }), $h('i'), $h('span', {}, t.published ? 'Live' : 'Draft'));
      host.appendChild($h('div', { class: 'row-item' },
        t.hasThumb ? $h('img', { class: 'rthumb', src: '/api/tools/' + t.slug + '/thumb?' + t.updatedAt, alt: '' }) : $h('div', { class: 'rthumb ph' }, t.name.slice(0, 1).toUpperCase()),
        $h('div', { class: 'rmain' }, $h('b', {}, t.name, t.featured ? $h('em', {}, 'Featured') : null), $h('small', {}, meta)),
        sw,
        $h('div', { class: 'ract' },
          $h('a', { class: 'mini', href: t.kind === 'zip' ? '/tool?t=' + t.slug : t.href, target: '_blank', rel: 'noopener' }, 'Open'),
          $h('button', { class: 'mini', type: 'button', onclick: function () { edit(t); } }, 'Edit'),
          $h('button', { class: 'mini danger', type: 'button', onclick: function () { remove(t); } }, 'Delete'))));
    });
  }
  function patch(t, body) {
    $api('/api/tools/' + t.slug, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function () { toast('Saved'); loadTools(); loadStats(); }).catch(function (e) { toast(e.message, true); loadTools(); });
  }
  function remove(t) {
    if (!confirm('Delete "' + t.name + '"? This also removes its uploaded files and cannot be undone.')) return;
    $api('/api/tools/' + t.slug, { method: 'DELETE' }).then(function () { toast('Deleted'); loadTools(); loadStats(); }).catch(function (e) { toast(e.message, true); });
  }
  function fillCategories() {
    var dl = $('#catlist'); dl.textContent = '';
    Array.from(new Set(state.tools.map(function (t) { return t.category; }))).forEach(function (c) { dl.appendChild($h('option', { value: c })); });
  }

  /* ---------- add / edit form ---------- */
  var form = $('#toolForm');
  function setKind(k) {
    state.kind = k;
    document.querySelectorAll('.kinds button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.kind === k)); });
    $('#fZip').hidden = k !== 'zip'; $('#fUrl').hidden = k === 'zip' || k === 'keep';
    $('#fEmbed').hidden = k !== 'link'; $('#fTrusted').hidden = !(k === 'zip' || k === 'zipurl' || k === 'keep');
    $('#urlLabel').textContent = k === 'zipurl' ? 'Link to a ZIP file or a GitHub repository' : 'Link to the tool';
    $('#url').placeholder = k === 'zipurl' ? 'https://github.com/you/your-tool' : 'https://example.com/my-tool';
    $('#urlHelp').textContent = k === 'zipurl' ? 'Paste a GitHub repo link (public) or any direct .zip link. It is downloaded once and hosted on your site.' : 'The tool stays on its own website. Visitors open it from your Projects page.';
  }
  document.querySelectorAll('.kinds button').forEach(function (b) { b.addEventListener('click', function () { setKind(b.dataset.kind); }); });

  var drop = $('#drop'), fileIn = $('#zipFile');
  function pickZip(f) {
    if (!f) return; if (!/\.zip$/i.test(f.name)) { toast('Please choose a .zip file', true); return; }
    if (f.size > 25 * 1024 * 1024) { toast('That ZIP is larger than 25 MB', true); return; }
    state.zipFile = f; $('#dropName').textContent = f.name + ' · ' + $bytes(f.size); drop.classList.add('has');
  }
  fileIn.addEventListener('change', function () { pickZip(fileIn.files[0]); });
  ['dragenter', 'dragover'].forEach(function (e) { drop.addEventListener(e, function (ev) { ev.preventDefault(); drop.classList.add('over'); }); });
  ['dragleave', 'drop'].forEach(function (e) { drop.addEventListener(e, function (ev) { ev.preventDefault(); drop.classList.remove('over'); }); });
  drop.addEventListener('drop', function (ev) { pickZip(ev.dataTransfer.files[0]); });
  $('#thumbFile').addEventListener('change', function (ev) {
    var f = ev.target.files[0]; state.thumbFile = f || null;
  });

  function resetForm() {
    state.editing = null; state.zipFile = null; state.thumbFile = null; form.reset();
    $('#published').checked = true; $('#dropName').textContent = 'Drop a .zip here or click to choose'; drop.classList.remove('has');
    $('#formTitle').textContent = 'Add a tool'; $('#submitBtn').textContent = 'Add tool'; $('#cancelEdit').hidden = true; $('#keepKind').hidden = true; $('#fRemoveThumb').hidden = true;
    setKind('zip'); progress(null);
  }
  function edit(t) {
    resetForm(); state.editing = t;
    $('#formTitle').textContent = 'Edit "' + t.name + '"'; $('#submitBtn').textContent = 'Save changes'; $('#cancelEdit').hidden = false;
    $('#name').value = t.name; $('#description').value = t.description; $('#category').value = t.category; $('#tags').value = t.tags.join(', ');
    $('#published').checked = t.published; $('#featured').checked = t.featured; $('#embed').checked = t.embed; $('#trusted').checked = t.trusted;
    $('#fRemoveThumb').hidden = !t.hasThumb;
    if (t.kind === 'link') { setKind('link'); $('#url').value = t.url; }
    else { $('#keepKind').hidden = false; setKind('keep'); $('#dropName').textContent = 'Drop a .zip here to replace the files'; }
    tab('add'); window.scrollTo({ top: 0, behavior: 'smooth' });
  }
  $('#cancelEdit').addEventListener('click', function () { resetForm(); tab('tools'); });

  function progress(p, label) {
    var bar = $('#prog'); bar.hidden = p === null; if (p === null) return;
    bar.firstElementChild.style.width = p + '%'; $('#progLabel').textContent = label || '';
  }
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = $('#name').value.trim(); if (!name) { toast('Give the tool a name', true); $('#name').focus(); return; }
    var k = state.kind;
    if (k === 'zip' && !state.zipFile) { toast('Choose a ZIP file first', true); return; }
    if ((k === 'zipurl' || k === 'link') && !$('#url').value.trim()) { toast('Paste the link first', true); $('#url').focus(); return; }
    var fd = new FormData();
    fd.append('name', name); fd.append('description', $('#description').value.trim()); fd.append('category', $('#category').value.trim() || 'Tools'); fd.append('tags', $('#tags').value);
    fd.append('kind', k === 'keep' ? 'keep' : k);
    if (k === 'zip') fd.append('file', state.zipFile);
    if (k === 'zipurl' || k === 'link') fd.append('url', $('#url').value.trim());
    ['published', 'featured', 'embed', 'trusted'].forEach(function (id) { fd.append(id, $('#' + id).checked ? '1' : '0'); });
    if (state.thumbFile) fd.append('thumb', state.thumbFile);
    if ($('#removeThumb').checked) fd.append('remove_thumb', '1');

    var edit_ = state.editing, btn = $('#submitBtn'); btn.disabled = true;
    var xhr = new XMLHttpRequest();
    xhr.open(edit_ ? 'PUT' : 'POST', edit_ ? '/api/tools/' + edit_.slug : '/api/tools');
    xhr.upload.onprogress = function (e) { if (e.lengthComputable) progress(Math.round(e.loaded / e.total * 100), e.loaded < e.total ? 'Uploading…' : 'Unpacking and saving…'); };
    xhr.onloadstart = function () { progress(3, k === 'link' ? 'Saving…' : 'Uploading…'); };
    xhr.onload = function () {
      btn.disabled = false; var d = {}; try { d = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300) { progress(100, 'Done'); toast(edit_ ? 'Changes saved' : 'Tool added'); resetForm(); loadTools(); loadStats(); tab('tools'); }
      else { progress(null); toast(d.error || 'Upload failed (' + xhr.status + ')', true); }
    };
    xhr.onerror = function () { btn.disabled = false; progress(null); toast('Network error. Check your connection and try again.', true); };
    xhr.send(fd);
  });

  /* ---------- skills ---------- */
  function loadSkills() { $api('/api/skills').then(function (d) { renderSkills(d.skills); }).catch(function (e) { toast(e.message, true); }); }
  function skillRow(s) {
    var g = $h('input', { value: s.grp, 'aria-label': 'Group', maxlength: 30, list: 'grplist' }), n = $h('input', { value: s.name, 'aria-label': 'Skill name', maxlength: 40 });
    var l = $h('input', { value: s.level, 'aria-label': 'Level label', maxlength: 20, placeholder: 'e.g. Advanced' });
    var p = $h('input', { type: 'number', min: 0, max: 100, value: s.pct, 'aria-label': 'Percent' });
    var save = $h('button', { class: 'mini', type: 'button', onclick: function () {
      $api('/api/skills/' + s.id, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grp: g.value, name: n.value, level: l.value, pct: p.value }) })
        .then(function () { toast('Saved'); loadSkills(); loadStats(); }).catch(function (e) { toast(e.message, true); });
    } }, 'Save');
    var del = $h('button', { class: 'mini danger', type: 'button', onclick: function () {
      if (!confirm('Delete skill "' + s.name + '"?')) return;
      $api('/api/skills/' + s.id, { method: 'DELETE' }).then(function () { loadSkills(); loadStats(); }).catch(function (e) { toast(e.message, true); });
    } }, 'Delete');
    return $h('div', { class: 'skill-row' }, g, n, l, p, save, del);
  }
  function renderSkills(list) {
    var host = $('#skillRows'); host.textContent = '';
    var dl = $('#grplist'); dl.textContent = '';
    Array.from(new Set(list.map(function (s) { return s.grp; }))).forEach(function (x) { dl.appendChild($h('option', { value: x })); });
    if (!list.length) host.appendChild($h('p', { class: 'muted' }, 'No skills yet. Add one above.'));
    list.forEach(function (s) { host.appendChild(skillRow(s)); });
  }
  $('#skillForm').addEventListener('submit', function (ev) {
    ev.preventDefault(); var f = ev.target;
    $api('/api/skills', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grp: f.grp.value, name: f.name.value, level: f.level.value, pct: f.pct.value }) })
      .then(function () { f.name.value = ''; f.level.value = ''; toast('Skill added'); loadSkills(); loadStats(); f.name.focus(); }).catch(function (e) { toast(e.message, true); });
  });

  /* ---------- settings ---------- */
  function loadSettings() { $api('/api/settings').then(function (s) { ['github', 'telegram', 'bio', 'contact_intro'].forEach(function (k) { $('#s_' + k).value = s[k]; }); }); }
  $('#settingsForm').addEventListener('submit', function (ev) {
    ev.preventDefault(); var b = {};
    ['github', 'telegram', 'bio', 'contact_intro'].forEach(function (k) { b[k] = $('#s_' + k).value; });
    $api('/api/settings', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(function () { toast('Settings saved'); }).catch(function (e) { toast(e.message, true); });
  });

  /* ---------- backup ---------- */
  $('#exportBtn').addEventListener('click', function () {
    $api('/api/export').then(function (d) {
      var a = $h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: 'application/json' })), download: 'portfolio-backup-' + new Date().toISOString().slice(0, 10) + '.json' });
      document.body.appendChild(a); a.click(); a.remove();
    }).catch(function (e) { toast(e.message, true); });
  });

  resetForm(); boot();
})();
