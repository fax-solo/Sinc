/**
 * Admin dashboard served at /admin.
 *
 * Plain HTML/JS, no build step. The admin token is kept in localStorage and
 * sent as a Bearer header; install data is rendered with textContent so a
 * self-declared username can never inject markup.
 */
export const DASHBOARD_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Sinc installs</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; padding: 24px; background: #050807; color: #e8eee9;
         font: 14px/1.5 system-ui, -apple-system, Segoe UI, sans-serif; }
  h1 { font-size: 20px; margin: 0 0 16px; }
  .bar { display: flex; gap: 8px; align-items: center; margin-bottom: 16px; flex-wrap: wrap; }
  input { flex: 1; min-width: 220px; padding: 9px 12px; border-radius: 10px;
          border: 1px solid #24312b; background: #0d1411; color: inherit; }
  button { padding: 9px 14px; border-radius: 10px; border: 1px solid #2c7a4b;
           background: #123524; color: #8ff0b6; font-weight: 700; cursor: pointer; }
  button:hover { background: #174830; }
  table { width: 100%; border-collapse: collapse; background: #0d1411;
          border-radius: 12px; overflow: hidden; }
  th, td { padding: 10px 12px; text-align: left; border-bottom: 1px solid #1b2621; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #7f9188; }
  tr:last-child td { border-bottom: 0; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
  .good { color: #4ade80; } .bad { color: #fb7185; }
  #status { color: #7f9188; }
</style>
</head>
<body>
<h1>Sinc installs</h1>
<div class="bar">
  <input id="token" type="password" placeholder="Admin token" autocomplete="off"/>
  <button id="load">Load</button>
  <span id="status"></span>
</div>
<table>
  <thead>
    <tr><th>User</th><th>Version</th><th>Last seen</th><th>Status</th><th>Install id</th><th></th></tr>
  </thead>
  <tbody id="rows"></tbody>
</table>
<script>
(function () {
  var tokenInput = document.getElementById('token');
  tokenInput.value = localStorage.getItem('sincAdminToken') || '';

  function api(path, options) {
    options = options || {};
    options.headers = Object.assign({}, options.headers, {
      authorization: 'Bearer ' + tokenInput.value
    });
    return fetch(path, options).then(function (response) {
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return response.json();
    });
  }

  function cell(row, value, className) {
    var td = document.createElement('td');
    td.textContent = value;
    if (className) td.className = className;
    row.appendChild(td);
    return td;
  }

  function load() {
    localStorage.setItem('sincAdminToken', tokenInput.value);
    document.getElementById('status').textContent = 'Loading...';
    api('/admin/installs').then(function (data) {
      var tbody = document.getElementById('rows');
      tbody.textContent = '';
      data.installs.forEach(function (install) {
        var tr = document.createElement('tr');
        cell(tr, install.username || '-');
        cell(tr, install.app_version || '-');
        cell(tr, new Date(install.last_seen).toLocaleString());
        cell(tr, install.blocked ? 'blocked' : 'active', install.blocked ? 'bad' : 'good');
        var idCell = cell(tr, install.install_id.slice(0, 18) + '...', 'mono');
        idCell.title = install.install_id;
        var actionCell = document.createElement('td');
        var button = document.createElement('button');
        button.textContent = install.blocked ? 'Unblock' : 'Block';
        button.onclick = function () {
          var reason = install.blocked ? '' : (window.prompt('Reason (optional)') || '');
          api('/admin/block', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              installId: install.install_id,
              blocked: !install.blocked,
              reason: reason
            })
          }).then(load);
        };
        actionCell.appendChild(button);
        tr.appendChild(actionCell);
        tbody.appendChild(tr);
      });
      document.getElementById('status').textContent = data.installs.length + ' installs';
    }).catch(function (error) {
      document.getElementById('status').textContent = error.message;
    });
  }

  document.getElementById('load').onclick = load;
  if (tokenInput.value) load();
})();
</script>
</body>
</html>`;
