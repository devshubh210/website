/* Projects page: lists the tools stored in the database, with search, category filter and sort. */
(function () {
  var grid = document.getElementById('plist'), cats = document.getElementById('cats'), search = document.getElementById('q'), sortSel = document.getElementById('sort'), count = document.getElementById('count');
  var tools = [], state = { q: '', cat: 'All' };
  var ICON = {
    zip: '<svg viewBox="0 0 24 24"><path d="m3.500 7.500 8.500-4.500 8.500 4.500v9L12 21l-8.500-4.500ZM3.500 7.500 12 12l8.500-4.500M12 12v9"/></svg>',
    link: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  };
  var ARROW = '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  var GRADS = ['#8a5cff,#5b8cff', '#5b8cff,#37c3f0', '#b05cff,#ff5fc8', '#6a5cff,#a78bff', '#4f8bff,#7c4dff', '#ff7ac8,#8a5cff', '#7c4dff,#37c3f0'];
  function grad(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return 'linear-gradient(135deg,' + GRADS[h % GRADS.length] + ')'; }

  function counted(slug) { // count one open per browser session
    try { if (sessionStorage.getItem('v:' + slug)) return; sessionStorage.setItem('v:' + slug, '1'); } catch (e) {}
    if (navigator.sendBeacon) navigator.sendBeacon('/api/tools/' + slug + '/view'); else fetch('/api/tools/' + slug + '/view', { method: 'POST', keepalive: true });
  }

  function card(t) {
    var viewer = '/tool?t=' + encodeURIComponent(t.slug);
    var external = t.kind === 'link' && !t.embed;
    var thumb = $h('div', { class: 'thumb', style: t.hasThumb ? '' : 'background:' + grad(t.name) });
    if (t.hasThumb) thumb.appendChild($h('img', { src: '/api/tools/' + t.slug + '/thumb', alt: '', loading: 'lazy' }));
    else thumb.insertAdjacentHTML('beforeend', ICON[t.kind]);
    thumb.appendChild($h('span', { class: 'badge' }, t.kind === 'zip' ? 'Runs here' : 'External site'));
    var tags = $h('div', { class: 'tags' }, $h('span', { class: 'tag' }, t.category));
    t.tags.forEach(function (x) { tags.appendChild($h('span', { class: 'tag alt' }, x)); });
    var main = $h('a', { class: 'btn primary sm', href: external ? t.href : viewer, target: external ? '_blank' : false, rel: external ? 'noopener' : false,
      onclick: function () { if (external) counted(t.slug); } }, 'Open tool ');
    main.insertAdjacentHTML('beforeend', ARROW);
    var acts = $h('div', { class: 'projactions' }, main);
    if (t.kind === 'zip') acts.appendChild($h('a', { class: 'link', href: t.href, target: '_blank', rel: 'noopener', onclick: function () { counted(t.slug); } }, 'Full screen'));
    thumb.appendChild($h('span', { class: 'badge r' }, t.views + (t.views === 1 ? ' open' : ' opens')));
    return $h('article', { class: 'panel proj' }, thumb,
      $h('div', { class: 'body' }, $h('h3', {}, t.name), $h('p', {}, t.description || 'No description yet.'), tags, acts));
  }

  function render() {
    var q = state.q.toLowerCase();
    var list = tools.filter(function (t) {
      return (state.cat === 'All' || t.category === state.cat) &&
        (!q || (t.name + ' ' + t.description + ' ' + t.category + ' ' + t.tags.join(' ')).toLowerCase().indexOf(q) > -1);
    });
    var s = sortSel.value;
    list.sort(function (a, b) {
      if (s === 'name') return a.name.localeCompare(b.name);
      if (s === 'popular') return b.views - a.views;
      return (b.featured - a.featured) || (b.createdAt - a.createdAt);
    });
    grid.textContent = '';
    list.forEach(function (t) { grid.appendChild(card(t)); });
    count.textContent = list.length + (list.length === 1 ? ' tool' : ' tools');
    if (!list.length) grid.appendChild($h('div', { class: 'empty panel' }, $h('h3', {}, tools.length ? 'Nothing matches that search' : 'No tools yet'),
      $h('p', {}, tools.length ? 'Try another word or pick a different category.' : 'Tools I add will show up here.')));
  }

  function chips() {
    var names = ['All'].concat(Array.from(new Set(tools.map(function (t) { return t.category; }))).sort());
    cats.textContent = '';
    if (names.length < 3) return;
    names.forEach(function (n) {
      cats.appendChild($h('button', { type: 'button', 'aria-pressed': String(n === state.cat), onclick: function () { state.cat = n; chips(); render(); } }, n));
    });
  }

  search.addEventListener('input', function () { state.q = search.value; render(); });
  sortSel.addEventListener('change', render);
  $api('/api/tools').then(function (d) { tools = d.tools; chips(); render(); })
    .catch(function (e) { grid.textContent = ''; grid.appendChild($h('div', { class: 'empty panel' }, $h('h3', {}, 'Could not load tools'), $h('p', {}, e.message))); });
})();
