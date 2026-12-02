/* Skills page: reads skills from the database and groups them. */
(function () {
  var host = document.getElementById('skills');
  $site().then(function (d) {
    d = { skills: (d && d.skills) || [] };
    host.textContent = '';
    if (!d.skills.length) { host.appendChild($h('div', { class: 'empty panel' }, $h('h3', {}, 'No skills added yet'), $h('p', {}, 'Skills I add will show up here.'))); return; }
    var groups = {}; d.skills.forEach(function (s) { (groups[s.grp] = groups[s.grp] || []).push(s); });
    Object.keys(groups).forEach(function (g) {
      var panel = $h('article', { class: 'panel' }, $h('h3', { style: 'margin-top:0' }, g));
      groups[g].forEach(function (s) {
        var bar = $h('div', { class: 'bar' }, $h('i', { style: '--w:' + s.pct + '%' }));
        panel.appendChild($h('div', { class: 'skill' }, $h('div', { class: 'row' }, $h('span', {}, s.name), $h('span', {}, s.level || s.pct + '%')), bar));
      });
      host.appendChild(panel);
    });
  }).catch(function (e) { host.textContent = ''; host.appendChild($h('div', { class: 'empty panel' }, $h('h3', {}, 'Could not load skills'), $h('p', {}, e.message))); });
})();
