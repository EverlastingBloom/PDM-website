// Progressive enhancement only: every page works without this file.
(function () {
  'use strict';

  // ---- Confirm before destructive submits (pseudocode "Confirm cancellation? Y/N") ----
  var dialog = null;
  function confirmDialog(message, onYes) {
    if (typeof HTMLDialogElement !== 'function') { if (window.confirm(message)) onYes(); return; }
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'confirm';
      dialog.innerHTML = '<p></p><div class="row"><button type="button" class="btn btn-quiet" value="no">No, go back</button>' +
        '<button type="button" class="btn btn-danger" value="yes">Yes, continue</button></div>';
      document.body.appendChild(dialog);
    }
    dialog.querySelector('p').textContent = message;
    var buttons = dialog.querySelectorAll('button');
    buttons[0].onclick = function () { dialog.close(); };
    buttons[1].onclick = function () { dialog.close(); onYes(); };
    dialog.showModal();
    buttons[0].focus();
  }

  document.addEventListener('submit', function (e) {
    var form = e.target;
    var msg = form.getAttribute('data-confirm');
    if (!msg || form.dataset.confirmed) return;
    e.preventDefault();
    confirmDialog(msg, function () { form.dataset.confirmed = '1'; form.submit(); });
  });

  // ---- Print button on reports ----
  document.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('[data-print]')) window.print();
  });

  var grid = document.querySelector('table.grid[data-refresh]');
  if (!grid) return;

  // ---- Mobile facility tabs: switch column without reloading ----
  var tabs = document.querySelectorAll('[data-fac-tab]');
  Array.prototype.forEach.call(tabs, function (tab) {
    tab.addEventListener('click', function (e) {
      e.preventDefault();
      var fac = tab.getAttribute('data-fac-tab');
      Array.prototype.forEach.call(tabs, function (t) { t.removeAttribute('aria-current'); });
      tab.setAttribute('aria-current', 'true');
      Array.prototype.forEach.call(grid.querySelectorAll('[data-fac]'), function (c) {
        c.classList.toggle('m-hide', c.getAttribute('data-fac') !== fac);
      });
      Array.prototype.forEach.call(document.querySelectorAll('input[name="fac"]'), function (i) { i.value = fac; });
      if (history.replaceState) history.replaceState(null, '', tab.href);
    });
  });

  // ---- Auto-refresh availability every 30 s while the tab is visible (NFR-08) ----
  var stamp = document.querySelector('[data-refreshed]');
  function render(data) {
    data.rows.forEach(function (row) {
      row.cells.forEach(function (c) {
        var td = grid.querySelector('td[data-fac="' + c.facilityId + '"][data-hour="' + c.hour + '"]');
        if (!td) return;
        var hidden = td.classList.contains('m-hide');
        td.className = 'cell ' + c.cls + (hidden ? ' m-hide' : '');
        td.title = c.title || '';
        var el = document.createElement(c.href ? 'a' : 'span');
        if (c.href) el.href = c.href;
        el.textContent = c.text;
        td.replaceChildren ? td.replaceChildren(el) : (td.innerHTML = '', td.appendChild(el));
      });
    });
    if (stamp) {
      var d = new Date();
      stamp.textContent = 'Updated ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') +
        ':' + String(d.getSeconds()).padStart(2, '0') + '.';
    }
  }
  function refresh() {
    if (document.hidden) return;
    fetch(grid.getAttribute('data-refresh'), { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { if (r.status === 401) { location.href = '/login'; } return r.ok ? r.json() : null; })
      .then(function (data) { if (data && data.date === grid.getAttribute('data-date')) render(data); })
      .catch(function () { /* offline: keep current view */ });
  }
  setInterval(refresh, 30000);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) refresh(); });
})();
