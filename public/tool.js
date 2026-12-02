/* Tool viewer: shows a hosted tool (or an embeddable external site) inside the page frame. */
(function () {
  var slug = new URLSearchParams(location.search).get('t');
  var title = document.getElementById('vt'), desc = document.getElementById('vd'), frame = document.getElementById('frame'), open = document.getElementById('vopen'), note = document.getElementById('vnote');
  function fail(msg) { title.textContent = 'Tool not found'; desc.textContent = msg; frame.hidden = true; open.hidden = true; }
  if (!slug) return fail('No tool was chosen.');
  $tools().then(function (list) {
    var t = list.filter(function (x) { return x.slug === slug; })[0];
    if (!t) return fail('This tool does not exist or is not published yet.');
    var href = t.kind === 'zip' ? '/tools/' + t.slug + '/' : t.url;
    document.title = t.name; title.textContent = t.name; desc.textContent = t.description || '';
    open.href = href; open.hidden = false;
    if (t.kind === 'link' && !t.embed) { location.replace(href); return; }
    frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals allow-pointer-lock allow-downloads');
    frame.src = href;
    if (t.kind === 'link') note.hidden = false;
  }).catch(function (e) { fail(e.message); });
})();
