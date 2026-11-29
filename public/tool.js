/* Tool viewer: shows a hosted tool (or an embeddable external site) inside the page frame. */
(function () {
  var slug = new URLSearchParams(location.search).get('t');
  var title = document.getElementById('vt'), desc = document.getElementById('vd'), frame = document.getElementById('frame'), open = document.getElementById('vopen'), note = document.getElementById('vnote');
  function fail(msg) { title.textContent = 'Tool not found'; desc.textContent = msg; frame.hidden = true; open.hidden = true; }
  if (!slug) return fail('No tool was chosen.');
  $api('/api/tools/' + encodeURIComponent(slug)).then(function (d) {
    var t = d.tool; document.title = t.name; title.textContent = t.name; desc.textContent = t.description || '';
    open.href = t.href; open.hidden = false;
    if (t.kind === 'link' && !t.embed) { location.replace(t.href); return; }
    // untrusted code runs without access to this site (no same-origin), unless you marked the tool as trusted
    if (!(t.kind === 'zip' && t.trusted)) frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-popups allow-modals allow-pointer-lock allow-downloads');
    frame.src = t.href;
    if (t.kind === 'link') note.hidden = false;
    try { if (!sessionStorage.getItem('v:' + t.slug)) { sessionStorage.setItem('v:' + t.slug, '1'); navigator.sendBeacon('/api/tools/' + t.slug + '/view'); } } catch (e) {}
  }).catch(function (e) { fail(e.message); });
})();
