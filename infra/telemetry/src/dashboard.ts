/**
 * Admin dashboard served at /admin.
 *
 * Plain HTML/JS, no build step and no external chart library: the install
 * chart is a hand-built SVG path. All client-supplied strings (username,
 * version, install id) are written with textContent, never innerHTML.
 */
export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Sinc · Admin</title>
<style nonce="__NONCE__">
  :root {
    color-scheme: dark;
    --bg: #050807;
    --panel: #0b1210;
    --panel-2: #0f1815;
    --line: #1b2a23;
    --text: #e8eee9;
    --muted: #7f9188;
    --accent: #1ed760;
    --accent-soft: rgba(30, 215, 96, 0.14);
    --bad: #fb7185;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 26px;
    background:
      radial-gradient(1100px 520px at 18% -10%, #0d2418 0%, transparent 60%),
      var(--bg);
    color: var(--text);
    font: 14px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  h1, h2 { margin: 0; }
  h1 { font-size: 26px; letter-spacing: -0.4px; }
  h2 { font-size: 13px; text-transform: uppercase; letter-spacing: 0.08em; color: var(--muted); }
  .eyebrow { font-size: 11px; letter-spacing: 0.18em; color: var(--accent); font-weight: 800; }
  .sub { margin: 4px 0 0; color: var(--muted); }
  .muted { color: var(--muted); }
  .top {
    display: flex; justify-content: space-between; align-items: flex-end;
    gap: 18px; flex-wrap: wrap; margin-bottom: 22px;
  }
  .tokenbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  input {
    padding: 9px 12px; border-radius: 10px; border: 1px solid var(--line);
    background: var(--panel-2); color: inherit; outline: none; min-width: 200px;
  }
  input:focus { border-color: #2c7a4b; }
  .btn {
    padding: 9px 14px; border-radius: 10px; border: 1px solid #2c7a4b;
    background: var(--accent-soft); color: var(--accent); font-weight: 700; cursor: pointer;
  }
  .btn:hover { background: rgba(30, 215, 96, 0.22); }
  .btn.danger { border-color: #7f2c3a; background: rgba(251, 113, 133, 0.12); color: var(--bad); }
  #status { color: var(--muted); font-size: 12px; }
  .cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-bottom: 14px; }
  .card {
    background: linear-gradient(180deg, var(--panel-2), var(--panel));
    border: 1px solid var(--line); border-radius: 14px; padding: 14px 16px;
  }
  .card span { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
  .card strong { display: block; font-size: 28px; letter-spacing: -0.5px; margin-top: 6px; }
  .card strong.bad { color: var(--bad); }
  .grid { display: grid; grid-template-columns: 2fr 1fr 1fr; gap: 12px; margin-bottom: 14px; }
  .panel {
    background: var(--panel); border: 1px solid var(--line);
    border-radius: 14px; padding: 14px 16px; min-width: 0;
  }
  .panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 10px; }
  .panel-foot { display: flex; justify-content: space-between; margin-top: 6px; font-size: 12px; }
  .chart { width: 100%; height: 160px; display: block; }
  .bars { display: flex; flex-direction: column; gap: 9px; }
  .bar-row { display: grid; grid-template-columns: 64px 1fr 34px; align-items: center; gap: 8px; font-size: 12px; }
  .bar-row .label { color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar-track { height: 8px; border-radius: 999px; background: var(--panel-2); overflow: hidden; }
  .bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #0f7a3f, var(--accent)); }
  .bar-value { text-align: right; color: var(--muted); }
  .table-wrap { overflow-x: auto; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--line); white-space: nowrap; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); }
  tr:last-child td { border-bottom: 0; }
  tbody tr:hover { background: rgba(255, 255, 255, 0.02); }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .good { color: var(--accent); }
  .bad { color: var(--bad); }
  .gap { margin-top: 14px; }
  td .btn + .btn { margin-left: 8px; }
  .foot { margin-top: 16px; font-size: 12px; }
  @media (max-width: 900px) {
    .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .grid { grid-template-columns: 1fr; }
    body { padding: 16px; }
  }
</style>
</head>
<body>
<header class="top">
  <div>
    <div class="eyebrow">SINC · ADMIN</div>
    <h1>Sinc dashboard</h1>
    <p class="sub">Installs, accounts, shared playlists and the blocklist.</p>
  </div>
  <div class="tokenbar">
    <input id="token" type="password" placeholder="Admin token" autocomplete="off"/>
    <button id="load" class="btn">Sign in</button>
    <button id="logout" class="btn" hidden>Sign out</button>
    <span id="status">Signed out</span>
  </div>
</header>

<section class="cards">
  <div class="card"><span>Installs</span><strong id="statInstalls">–</strong></div>
  <div class="card"><span>Active 7d</span><strong id="statActive">–</strong></div>
  <div class="card"><span>Blocked</span><strong id="statBlocked" class="bad">–</strong></div>
  <div class="card"><span>Events</span><strong id="statEvents">–</strong></div>
</section>

<section class="grid">
  <div class="panel">
    <div class="panel-head"><h2>New installs</h2><span id="chartRange" class="muted"></span></div>
    <svg id="installChart" viewBox="0 0 640 160" preserveAspectRatio="none" class="chart"></svg>
    <div class="panel-foot"><span id="chartMax" class="muted"></span><span class="muted">Last 30 days</span></div>
  </div>
  <div class="panel">
    <div class="panel-head"><h2>Events</h2></div>
    <div id="kindBars" class="bars"></div>
  </div>
  <div class="panel">
    <div class="panel-head"><h2>Versions</h2></div>
    <div id="versionBars" class="bars"></div>
  </div>
</section>

<section class="panel">
  <div class="panel-head">
    <h2>Installs</h2>
    <input id="filter" placeholder="Filter by name or install id"/>
  </div>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>User</th><th>Version</th><th>Last seen</th><th>Status</th><th>Install id</th><th>Events</th><th></th></tr>
      </thead>
      <tbody id="rows"></tbody>
    </table>
  </div>
</section>

<section id="online" class="panel gap" hidden>
  <div class="panel-head"><h2>Accounts</h2><span id="accountCount" class="muted"></span></div>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>User</th><th>Last seen</th><th>Created</th><th>Status</th><th>Email</th><th>Playlists</th><th>Saved</th><th></th></tr>
      </thead>
      <tbody id="accountRows"></tbody>
    </table>
  </div>
</section>

<section id="shared" class="panel gap" hidden>
  <div class="panel-head"><h2>Shared playlists</h2><span id="linkCount" class="muted"></span></div>
  <div class="table-wrap">
    <table>
      <thead>
        <tr><th>Name</th><th>Songs</th><th>Shared by</th><th>Updated</th><th>Link id</th><th></th></tr>
      </thead>
      <tbody id="linkRows"></tbody>
    </table>
  </div>
</section>

<footer class="muted foot">
  Blocking an account also blocks the phones signed in to it · install names are self-declared · install ids reset on reinstall · blocking is advisory for offline installs.
</footer>

<script nonce="__NONCE__">
(function () {
  var tokenInput = document.getElementById('token');
  var installsCache = [];
  var signedIn = false;
  // Earlier versions kept the token here, where any script could read it.
  localStorage.removeItem('sincAdminToken');

  function el(id) { return document.getElementById(id); }
  function setText(id, value) { el(id).textContent = String(value); }

  function api(path, options) {
    return fetch(path, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.ok) return data;
        var error = new Error(data.error || 'HTTP ' + response.status);
        error.status = response.status;
        throw error;
      });
    });
  }

  function post(path, body) {
    return api(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {})
    });
  }

  function setSignedIn(value) {
    signedIn = value;
    tokenInput.hidden = value;
    el('load').textContent = value ? 'Refresh' : 'Sign in';
    el('logout').hidden = !value;
  }

  function showError(error) {
    if (error.status === 401) setSignedIn(false);
    el('status').textContent = error.message;
  }

  function signIn() {
    if (!tokenInput.value) {
      el('status').textContent = 'Enter the admin token';
      return;
    }
    el('status').textContent = 'Signing in...';
    post('/admin/login', { token: tokenInput.value }).then(function () {
      tokenInput.value = '';
      load();
    }).catch(showError);
  }

  function last30Days() {
    var days = [];
    for (var i = 29; i >= 0; i--) {
      days.push(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10));
    }
    return days;
  }

  function renderInstallChart(rows) {
    var counts = {};
    rows.forEach(function (row) { counts[row.day] = row.count; });
    var days = last30Days();
    var values = days.map(function (day) { return counts[day] || 0; });
    var width = 640, height = 160;
    var max = Math.max.apply(null, values.concat([1]));
    var step = width / Math.max(1, values.length - 1);
    var points = values.map(function (value, index) {
      return [index * step, height - (value / max) * (height - 22) - 6];
    });
    var line = points.map(function (point, index) {
      return (index === 0 ? 'M' : 'L') + point[0].toFixed(1) + ' ' + point[1].toFixed(1);
    }).join(' ');
    var area = line + ' L' + width + ' ' + height + ' L0 ' + height + ' Z';
    var grid = '';
    for (var g = 1; g <= 3; g++) {
      var y = (height / 4) * g;
      grid += '<line x1="0" y1="' + y + '" x2="' + width + '" y2="' + y +
        '" stroke="#1b2a23" stroke-width="1"/>';
    }
    el('installChart').innerHTML =
      '<defs><linearGradient id="fill" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0%" stop-color="#1ed760" stop-opacity="0.45"/>' +
      '<stop offset="100%" stop-color="#1ed760" stop-opacity="0"/>' +
      '</linearGradient></defs>' +
      grid +
      '<path d="' + area + '" fill="url(#fill)"/>' +
      '<path d="' + line + '" fill="none" stroke="#1ed760" stroke-width="2"/>';
    setText('chartMax', max + ' max');
    setText('chartRange', days[0] + ' → ' + days[days.length - 1]);
  }

  function renderBars(hostId, entries) {
    var host = el(hostId);
    host.textContent = '';
    var max = Math.max.apply(null, entries.map(function (entry) { return entry.value; }).concat([1]));
    entries.forEach(function (entry) {
      var row = document.createElement('div');
      row.className = 'bar-row';
      var label = document.createElement('span');
      label.className = 'label';
      label.textContent = entry.label;
      label.title = entry.label;
      var track = document.createElement('div');
      track.className = 'bar-track';
      var fill = document.createElement('div');
      fill.className = 'bar-fill';
      fill.style.width = Math.round((entry.value / max) * 100) + '%';
      track.appendChild(fill);
      var value = document.createElement('span');
      value.className = 'bar-value';
      value.textContent = entry.value;
      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(value);
      host.appendChild(row);
    });
    if (entries.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'muted';
      empty.textContent = 'No data yet';
      host.appendChild(empty);
    }
  }

  function renderStats(stats) {
    setText('statInstalls', (stats.totals.installs || 0).toLocaleString());
    setText('statActive', (stats.totals.active || 0).toLocaleString());
    setText('statBlocked', (stats.totals.blocked || 0).toLocaleString());
    var kinds = {};
    (stats.kinds || []).forEach(function (row) { kinds[row.kind] = row.count; });
    var totalEvents = Object.keys(kinds).reduce(function (sum, key) { return sum + kinds[key]; }, 0);
    setText('statEvents', totalEvents.toLocaleString());
    renderInstallChart(stats.installsByDay || []);
    renderBars('kindBars', [
      { label: 'Installs', value: kinds.install || 0 },
      { label: 'Opens', value: kinds.open || 0 },
      { label: 'Updates', value: kinds.update || 0 }
    ]);
    renderBars('versionBars', (stats.versions || []).map(function (row) {
      return { label: row.version, value: row.count };
    }));
  }

  function cell(row, value, className) {
    var td = document.createElement('td');
    td.textContent = value;
    if (className) td.className = className;
    row.appendChild(td);
    return td;
  }

  function renderInstalls() {
    var query = (el('filter').value || '').toLowerCase();
    var tbody = el('rows');
    tbody.textContent = '';
    installsCache.filter(function (install) {
      if (!query) return true;
      var name = (install.username || '').toLowerCase();
      return name.indexOf(query) >= 0 || install.install_id.toLowerCase().indexOf(query) >= 0;
    }).forEach(function (install) {
      var tr = document.createElement('tr');
      cell(tr, install.username || '-');
      cell(tr, install.app_version || '-');
      cell(tr, new Date(install.last_seen).toLocaleString());
      var status = cell(tr, install.blocked ? 'blocked' : 'active', install.blocked ? 'bad' : 'good');
      if (install.block_reason) status.title = install.block_reason;
      var idCell = cell(tr, install.install_id.slice(0, 18) + '...', 'mono');
      idCell.title = install.install_id;
      cell(tr, install.event_count || 0);
      var action = document.createElement('td');
      var button = document.createElement('button');
      button.className = install.blocked ? 'btn danger' : 'btn';
      button.textContent = install.blocked ? 'Unblock' : 'Block';
      button.onclick = function () {
        var reason = install.blocked ? '' : (window.prompt('Reason (optional)') || '');
        post('/admin/block', {
          installId: install.install_id,
          blocked: !install.blocked,
          reason: reason
        }).then(load).catch(showError);
      };
      action.appendChild(button);
      tr.appendChild(action);
      tbody.appendChild(tr);
    });
    if (tbody.children.length === 0) {
      var tr = document.createElement('tr');
      var td = document.createElement('td');
      td.colSpan = 7;
      td.className = 'muted';
      td.textContent = query ? 'No matching installs' : 'No installs reported yet';
      tr.appendChild(td);
      tbody.appendChild(tr);
    }
  }

  function addButton(host, label, danger, onclick) {
    var button = document.createElement('button');
    button.className = danger ? 'btn danger' : 'btn';
    button.textContent = label;
    button.onclick = onclick;
    host.appendChild(button);
  }

  function emptyRow(tbody, columns, message) {
    if (tbody.children.length > 0) return;
    var tr = document.createElement('tr');
    cell(tr, message, 'muted').colSpan = columns;
    tbody.appendChild(tr);
  }

  function change(path, body) {
    post(path, body).then(load).catch(showError);
  }

  function renderAccounts(accounts) {
    var tbody = el('accountRows');
    tbody.textContent = '';
    setText('accountCount', accounts.length);
    accounts.forEach(function (account) {
      var tr = document.createElement('tr');
      cell(tr, '@' + account.username);
      cell(tr, new Date(account.last_seen).toLocaleString());
      cell(tr, new Date(account.created_at).toLocaleDateString());
      var status = cell(tr, account.blocked ? 'blocked' : 'active', account.blocked ? 'bad' : 'good');
      if (account.block_reason) status.title = account.block_reason;
      cell(tr, account.has_email ? 'yes' : '-');
      cell(tr, account.playlists);
      cell(tr, Math.ceil(account.bytes / 1024) + ' KB');
      var actions = cell(tr, '');
      addButton(actions, account.blocked ? 'Unblock' : 'Block', account.blocked, function () {
        var reason = '';
        if (!account.blocked) {
          reason = window.prompt('Reason shown to @' + account.username + ' (optional)');
          if (reason === null) return;
        }
        change('/admin/account/block', { id: account.id, blocked: !account.blocked, reason: reason });
      });
      addButton(actions, 'Delete', true, function () {
        if (window.confirm('Delete @' + account.username + ' and everything it saved? This cannot be undone.')) {
          change('/admin/account/delete', { id: account.id });
        }
      });
      tbody.appendChild(tr);
    });
    emptyRow(tbody, 8, 'No accounts yet');
  }

  function renderLinks(links) {
    var tbody = el('linkRows');
    tbody.textContent = '';
    setText('linkCount', links.length);
    links.forEach(function (link) {
      var tr = document.createElement('tr');
      cell(tr, link.name);
      cell(tr, link.track_count);
      var by = cell(tr, link.username ? '@' + link.username : 'no account');
      if (link.install_id) by.title = link.install_id;
      cell(tr, new Date(link.updated_at).toLocaleString());
      cell(tr, link.id, 'mono');
      addButton(cell(tr, ''), 'Remove', true, function () {
        if (window.confirm('Remove the link to "' + link.name + '"?')) {
          change('/admin/link/delete', { id: link.id });
        }
      });
      tbody.appendChild(tr);
    });
    emptyRow(tbody, 6, 'Nothing shared yet');
  }

  function load() {
    el('status').textContent = 'Loading...';
    Promise.all([
      api('/admin/stats'),
      api('/admin/installs'),
      api('/admin/online').catch(function (error) {
        if (error.status === 404) return null;
        throw error;
      })
    ]).then(function (results) {
      setSignedIn(true);
      renderStats(results[0]);
      installsCache = results[1].installs || [];
      renderInstalls();
      el('online').hidden = el('shared').hidden = !results[2];
      if (results[2]) {
        renderAccounts(results[2].accounts);
        renderLinks(results[2].links);
      }
      el('status').textContent = 'Updated ' + new Date().toLocaleTimeString();
    }).catch(showError);
  }

  el('load').onclick = function () { if (signedIn) load(); else signIn(); };
  el('logout').onclick = function () {
    // Reloading also clears the names from the page.
    post('/admin/logout').then(function () { location.reload(); }).catch(showError);
  };
  el('filter').addEventListener('input', renderInstalls);
  tokenInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter') signIn();
  });
  setInterval(function () {
    if (signedIn && document.visibilityState === 'visible') load();
  }, 60000);
  api('/admin/stats').then(load).catch(function (error) {
    if (error.status !== 401) showError(error);
  });
})();
</script>
</body>
</html>`;
