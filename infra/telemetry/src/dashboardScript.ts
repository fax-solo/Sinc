/**
 * The dashboard's own script, without libraries. Names come from phones and
 * accounts, so text only ever reaches the page through textContent.
 */
export const DASHBOARD_SCRIPT = String.raw`
(function () {
  'use strict';
  var DAY = 86400000;
  var PAGE = 60;
  var ICONS = {
    home: 'M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z',
    people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5zM16 4.4a3.4 3.4 0 0 1 0 6.3M17.5 15c2.200.8 3.5 2.600 3.500 5',
    phones: 'M8 3h8a1.500 1.500 0 0 1 1.500 1.500v15A1.500 1.500 0 0 1 16 21H8a1.500 1.500 0 0 1-1.500-1.500v-15A1.500 1.500 0 0 1 8 3zM11 18h2',
    shared: 'M4 6h11M4 11h11M4 16h6M18 17V8l3 1.500M18 17a2.200 2.200 0 1 1-4.400 0 2.200 2.200 0 0 1 4.400 0z',
    refresh: 'M20 12a8 8 0 1 1-2.400-5.700M20 3v4.500h-4.500',
    out: 'M14 4H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h8M10 12h10M16.500 8.500L20 12l-3.500 3.500',
    search: 'M10.500 17a6.500 6.500 0 1 0 0-13 6.500 6.500 0 0 0 0 13zM15.500 15.500L20 20',
    go: 'M9 5l7 7-7 7',
    close: 'M6 6l12 12M18 6L6 18',
    block: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM6.500 6.500l11 11',
    check: 'M5 12.500l4.500 4.500L19 7.500',
    star: 'M12 4l2.400 5 5.600.700-4.100 3.800 1.100 5.500-5-2.800L7 19l1.100-5.500L4 9.700 9.600 9z'
  };
  var KINDS = { install: 'Installed Sinc', open: 'Opened Sinc', update: 'Updated' };
  var REASONS = ['Spam', 'Abuse', 'Offensive name', 'Broke the rules'];
  var state = {
    view: 'home', metric: 'active', days: 30,
    stats: null, installs: [], online: null, updated: 0,
    query: { people: '', phones: '', shared: '' },
    filter: { people: 'all', phones: 'all' },
    shown: PAGE, sheet: null
  };

  // ---- helpers ----------------------------------------------------------
  function el(id) { return document.getElementById(id); }
  function add(node, children) {
    children.forEach(function (child) {
      if (Array.isArray(child)) add(node, child);
      else if (child !== null && child !== undefined && child !== false) {
        node.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
      }
    });
    return node;
  }
  function h(tag, props) {
    var node = document.createElement(tag);
    Object.keys(props || {}).forEach(function (key) {
      var value = props[key];
      if (value === undefined || value === null || value === false) return;
      if (key === 'class') node.className = value;
      else if (key === 'onclick') node.onclick = value;
      else node.setAttribute(key, value === true ? '' : value);
    });
    return add(node, Array.prototype.slice.call(arguments, 2));
  }
  function svg(tag, props, text) {
    var node = document.createElementNS('http://www.w3.org/2000/svg', tag);
    Object.keys(props || {}).forEach(function (key) { node.setAttribute(key, props[key]); });
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function icon(name) {
    var node = svg('svg', { 'class': 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
    node.appendChild(svg('path', { d: ICONS[name] }));
    return node;
  }
  function fill(node) {
    node.textContent = '';
    return add(node, Array.prototype.slice.call(arguments, 1));
  }
  function count(value) { return Number(value || 0).toLocaleString(); }
  function many(value, one, more) { return count(value) + ' ' + (Number(value) === 1 ? one : more || one + 's'); }
  function percent(part, whole) { return whole ? Math.round((part / whole) * 100) + '%' : '–'; }
  function size(bytes) {
    if (!bytes) return '0 KB';
    return bytes < 1048576 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
  }
  function ago(time) {
    var minutes = Math.floor((Date.now() - time) / 60000);
    if (minutes < 1) return 'just now';
    if (minutes < 60) return minutes + ' min ago';
    if (minutes < 1440) return Math.floor(minutes / 60) + ' hr ago';
    var days = Math.floor(minutes / 1440);
    if (days < 30) return days === 1 ? 'yesterday' : days + ' days ago';
    return dateOf(time);
  }
  function dateOf(time) {
    return new Date(time).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function full(time) {
    return new Date(time).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function dayKey(date) {
    return date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
  }
  function phoneModel(install) { return install.model || 'Unknown phone'; }

  var toastTimer = 0;
  function toast(message) {
    var node = el('toast');
    node.textContent = message;
    // The top layer, so it also shows over an open sheet.
    if (node.showPopover) { if (node.matches(':popover-open')) node.hidePopover(); node.showPopover(); }
    node.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { if (node.hidePopover) node.hidePopover(); node.hidden = true; }, 3200);
  }

  function api(path, options) {
    return fetch(path, options).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (response.ok) return data;
        var error = new Error(data.error || 'The server answered with an error (' + response.status + ').');
        error.status = response.status;
        throw error;
      });
    }, function () { throw new Error('No connection. Try again.'); });
  }
  function post(path, body) {
    return api(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) });
  }

  // ---- signing in -------------------------------------------------------
  function signedOut(message) {
    if (el('sheet').open) el('sheet').close();
    state.stats = null; state.installs = []; state.online = null;
    el('view').textContent = '';
    el('app').hidden = true;
    el('gate').hidden = false;
    el('gateStatus').textContent = message || '';
  }
  function failed(error) {
    if (error.status === 401) return signedOut(state.stats ? 'You were signed out. Sign in again.' : '');
    if (el('app').hidden) el('gateStatus').textContent = error.message;
    else toast(error.message);
  }

  // ---- charts -----------------------------------------------------------
  var METRICS = {
    active: { label: 'Active phones', unit: 'active phone', rows: function () { return state.stats.activeByDay; } },
    installs: { label: 'New installs', unit: 'new install', rows: function () { return state.stats.installsByDay; } },
    accounts: { label: 'New accounts', unit: 'new account', rows: function () { return state.online ? state.online.accountsByDay : []; } }
  };
  function series() {
    var counts = {};
    METRICS[state.metric].rows().forEach(function (row) { counts[row.day] = row.count; });
    var today = new Date();
    var points = [];
    for (var i = state.days - 1; i >= 0; i--) {
      var date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
      points.push({ date: date, value: counts[dayKey(date)] || 0 });
    }
    return points;
  }
  function shortDate(date) { return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }); }
  function ceiling(max) {
    if (max <= 4) return 4;
    var step = Math.pow(10, Math.floor(Math.log10(max)));
    var nice = [1, 2, 4, 6, 8, 10].filter(function (n) { return n * step >= max; })[0] * step;
    return nice;
  }
  function drawPlot(plot, points) {
    plot.textContent = '';
    var metric = METRICS[state.metric];
    var width = plot.clientWidth, height = plot.clientHeight;
    if (!width) return;
    var top = 14, bottom = height - 26, left = 0, right = width - 34;
    var max = ceiling(Math.max.apply(null, points.map(function (p) { return p.value; })));
    var bars = state.metric !== 'active';
    var slot = (right - left) / points.length;
    function x(i) { return bars ? left + slot * (i + 0.5) : left + 4 + ((right - left - 8) * i) / Math.max(1, points.length - 1); }
    function y(v) { return bottom - (v / max) * (bottom - top); }
    var total = points.reduce(function (sum, p) { return sum + p.value; }, 0);
    var chart = svg('svg', { role: 'img', 'aria-label': metric.label + ' per day, last ' + state.days + ' days. Highest ' + Math.max.apply(null, points.map(function (p) { return p.value; })) + ', total ' + total + '.' });
    [0, max / 2, max].forEach(function (tick) {
      chart.appendChild(svg('line', { x1: left, x2: right, y1: y(tick), y2: y(tick), stroke: 'rgba(255,255,255,0.09)' }));
      chart.appendChild(svg('text', { x: width, y: y(tick) + 4, 'text-anchor': 'end' }, count(tick)));
    });
    var labels = width < 520 ? 3 : 6;
    for (var n = 0; n < labels; n++) {
      var at = Math.round((points.length - 1) * n / (labels - 1));
      chart.appendChild(svg('text', { x: x(at), y: height - 5, 'text-anchor': n === 0 ? 'start' : n === labels - 1 ? 'end' : 'middle' }, shortDate(points[at].date)));
    }
    var marks = [];
    if (bars) {
      var thick = Math.max(1.5, Math.min(24, slot - 2));
      points.forEach(function (p, i) {
        var h0 = bottom - y(p.value), r = Math.min(4, thick / 2, h0);
        var x0 = x(i) - thick / 2, y0 = y(p.value);
        var bar = svg('path', { fill: '#1ed760', d: p.value ? 'M' + x0 + ' ' + bottom + 'V' + (y0 + r) + 'Q' + x0 + ' ' + y0 + ' ' + (x0 + r) + ' ' + y0 + 'H' + (x0 + thick - r) + 'Q' + (x0 + thick) + ' ' + y0 + ' ' + (x0 + thick) + ' ' + (y0 + r) + 'V' + bottom + 'Z' : '' });
        marks.push(bar);
        chart.appendChild(bar);
      });
    } else {
      var line = points.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.value).toFixed(1); }).join('');
      chart.appendChild(svg('path', { d: line + 'L' + x(points.length - 1) + ' ' + bottom + 'L' + x(0) + ' ' + bottom + 'Z', fill: '#1ed760', 'fill-opacity': '0.12' }));
      chart.appendChild(svg('path', { d: line, fill: 'none', stroke: '#1ed760', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      var last = points.length - 1;
      chart.appendChild(svg('circle', { cx: x(last), cy: y(points[last].value), r: 4.5, fill: '#1ed760', stroke: '#1b201f', 'stroke-width': 2 }));
    }
    var hair = svg('line', { y1: top, y2: bottom, stroke: 'rgba(255,255,255,0.4)', visibility: 'hidden' });
    var dot = svg('circle', { r: 5, fill: '#43e58b', stroke: '#1b201f', 'stroke-width': 2, visibility: 'hidden' });
    chart.appendChild(hair); chart.appendChild(dot);
    var tip = h('div', { 'class': 'tip', hidden: true });
    plot.appendChild(chart); plot.appendChild(tip);
    var current = -1;
    function point(i) {
      current = i;
      var p = points[i];
      fill(tip, h('b', {}, count(p.value)), p.date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }));
      tip.hidden = false;
      tip.style.left = Math.max(0, Math.min(width - tip.offsetWidth, x(i) - tip.offsetWidth / 2)) + 'px';
      if (bars) marks.forEach(function (mark, k) { mark.setAttribute('fill', k === i ? '#a5f5c8' : '#1ed760'); });
      else {
        hair.setAttribute('x1', x(i)); hair.setAttribute('x2', x(i)); hair.setAttribute('visibility', 'visible');
        dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(p.value)); dot.setAttribute('visibility', 'visible');
      }
    }
    function leave() {
      current = -1; tip.hidden = true;
      hair.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden');
      marks.forEach(function (mark) { mark.setAttribute('fill', '#1ed760'); });
    }
    plot.onpointermove = plot.onpointerdown = function (event) {
      var px = event.clientX - plot.getBoundingClientRect().left;
      var i = bars ? Math.floor((px - left) / slot) : Math.round((px - left - 4) / ((right - left - 8) / Math.max(1, points.length - 1)));
      point(Math.max(0, Math.min(points.length - 1, i)));
    };
    plot.onpointerleave = plot.onblur = leave;
    plot.onkeydown = function (event) {
      var move = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
      if (!move) return;
      event.preventDefault();
      point(current < 0 ? points.length - 1 : Math.max(0, Math.min(points.length - 1, current + move)));
    };
  }
  function chips(options, active, pick, label) {
    return h('div', { 'class': 'chips', role: 'group', 'aria-label': label }, options.map(function (option) {
      return h('button', { 'class': 'chip', type: 'button', 'aria-pressed': String(option[0] === active), onclick: function () { pick(option[0]); } }, option[1]);
    }));
  }
  function chartPane() {
    var points = series();
    var metric = METRICS[state.metric];
    var total = points.reduce(function (sum, p) { return sum + p.value; }, 0);
    var plot = h('div', { 'class': 'plot', tabindex: '0', id: 'plot', 'aria-label': 'Chart. Use the arrow keys to read each day.' });
    var options = [['active', 'Active phones'], ['installs', 'New installs']];
    if (state.online) options.push(['accounts', 'New accounts']);
    var headline = state.metric === 'active'
      ? [h('b', { 'class': 'num' }, (total / points.length).toFixed(1).replace(/\.0$/, '')), 'phones on an average day']
      : [h('b', { 'class': 'num' }, count(total)), (total === 1 ? metric.unit : metric.unit + 's') + ' in ' + state.days + ' days'];
    var pane = h('section', { id: 'activity' },
      h('div', { 'class': 'bar-head' }, h('h2', {}, 'Activity'),
        chips([[7, '7 days'], [30, '30 days'], [90, '90 days']], state.days, function (value) { state.days = value; redrawChart(); }, 'Range')),
      h('div', { 'class': 'pane' },
        chips(options, state.metric, function (value) { state.metric = value; redrawChart(); }, 'What to show'),
        h('p', { 'class': 'chart-total second' }, headline),
        plot,
        h('details', {}, h('summary', {}, 'Show the numbers'),
          h('div', { 'class': 'numbers' }, h('table', {},
            h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Day'), h('th', { scope: 'col' }, metric.label))),
            h('tbody', {}, points.slice().reverse().map(function (p) { return h('tr', {}, h('td', {}, dateOf(p.date)), h('td', { 'class': 'num' }, count(p.value))); })))))));
    return { pane: pane, draw: function () { drawPlot(plot, series()); } };
  }
  var drawChart = null;
  function redrawChart() {
    var old = el('activity');
    if (!old) return;
    var open = old.querySelector('details').open;
    var next = chartPane();
    next.pane.querySelector('details').open = open;
    old.replaceWith(next.pane);
    drawChart = next.draw;
    drawChart();
  }

  // ---- overview ---------------------------------------------------------
  function record(share, big, label) {
    var node = svg('svg', { 'class': 'record', viewBox: '0 0 240 240', role: 'img', 'aria-label': big + ' ' + label });
    var defs = svg('defs');
    var shine = svg('linearGradient', { id: 'shine', x1: 0, y1: 0, x2: 1, y2: 1 });
    [['0', '0.16'], ['0.42', '0'], ['0.58', '0'], ['1', '0.13']].forEach(function (stop) { shine.appendChild(svg('stop', { offset: stop[0], 'stop-color': '#fff', 'stop-opacity': stop[1] })); });
    defs.appendChild(shine); node.appendChild(defs);
    node.appendChild(svg('circle', { cx: 120, cy: 120, r: 108, fill: '#070a09' }));
    [100, 93, 86, 79, 72].forEach(function (r) { node.appendChild(svg('circle', { cx: 120, cy: 120, r: r, fill: 'none', stroke: 'rgba(255,255,255,0.075)' })); });
    var spin = svg('g', { 'class': 'shine' });
    spin.appendChild(svg('path', { d: 'M120 120L68 25A108 108 0 0 1 172 25ZM120 120L172 215A108 108 0 0 1 68 215Z', fill: 'url(#shine)' }));
    node.appendChild(spin);
    node.appendChild(svg('circle', { cx: 120, cy: 120, r: 64, fill: '#1ed760' }));
    var length = 2 * Math.PI * 114;
    node.appendChild(svg('circle', { cx: 120, cy: 120, r: 114, fill: 'none', stroke: 'rgba(255,255,255,0.1)', 'stroke-width': 5 }));
    var part = Math.max(0, Math.min(1, share));
    if (part > 0) node.appendChild(svg('circle', { 'class': 'arc', cx: 120, cy: 120, r: 114, fill: 'none', stroke: '#1ed760', 'stroke-width': 5, 'stroke-linecap': 'round', 'stroke-dasharray': length, 'stroke-dashoffset': length * (1 - part), transform: 'rotate(-90 120 120)' }));
    node.appendChild(svg('text', { x: 120, y: 126, 'text-anchor': 'middle', fill: '#04140a', 'font-size': big.length > 4 ? 30 : 42, 'font-weight': 900, 'letter-spacing': -1.5 }, big));
    node.appendChild(svg('text', { x: 120, y: 147, 'text-anchor': 'middle', fill: '#04140a', 'font-size': 14, 'font-weight': 700 }, label));
    return node;
  }
  function tile(value, label, detail, good) {
    return h('div', { 'class': 'tile' }, h('b', { 'class': 'num' }, value), h('span', { 'class': 'second' }, label),
      detail && h('span', { 'class': 'small ' + (good ? 'up' : 'second') }, detail));
  }
  function newer(a, b) {
    var x = String(a).split('.'), y = String(b).split('.');
    for (var i = 0; i < 3; i++) { var d = (Number(x[i]) || 0) - (Number(y[i]) || 0); if (d) return d; }
    return 0;
  }
  function meters(title, rows, none, query) {
    var max = Math.max.apply(null, rows.map(function (row) { return row.count; }).concat(1));
    return h('section', {}, h('h2', {}, title), h('div', { 'class': 'pane' }, rows.length === 0 ? h('p', { 'class': 'empty small' }, none) : rows.map(function (row) {
      var bar = h('span', { 'class': 'fill' });
      bar.style.width = (row.count / max) * 100 + '%';
      return h('button', { 'class': 'meter', type: 'button', title: 'Show these phones', onclick: function () {
        state.query.phones = query(row.label); state.filter.phones = 'all'; go('phones');
      } }, h('span', { 'class': 'name' }, row.name || row.label), h('span', { 'class': 'num second' }, count(row.count)), h('span', { 'class': 'track' }, bar));
    })));
  }
  function change(now, before) {
    if (now === before) return 'Same as the week before';
    return many(Math.abs(now - before), 'install') + (now > before ? ' more' : ' fewer') + ' than the week before';
  }
  function overview() {
    var s = state.stats, t = s.totals, online = state.online && state.online.totals;
    var hour = new Date().getHours();
    var hello = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
    var known = state.installs.map(function (i) { return i.app_version || ''; }).filter(Boolean).sort(newer);
    var latest = known[known.length - 1];
    var onLatest = s.versions.filter(function (v) { return v.label === latest; }).map(function (v) { return v.count; })[0] || 0;
    var updates = s.kinds.filter(function (k) { return k.label === 'update'; }).map(function (k) { return k.count; })[0] || 0;
    var chart = chartPane();
    drawChart = chart.draw;
    return [
      h('div', { 'class': 'hero' }, record(t.installs ? t.active / t.installs : 0, count(t.active), 'this week'),
        h('div', {}, h('p', { 'class': 'hello' }, hello),
          h('h2', {}, t.installs === 0 ? 'Waiting for the first phone' : t.active === 1 ? '1 phone used Sinc this week' : count(t.active) + ' phones used Sinc this week'),
          h('p', { 'class': 'second' }, t.installs === 0 ? 'Numbers appear here when somebody opens the app online.'
            : percent(t.active, t.installs) + ' of ' + many(t.installs, 'install') + '. ' + (updates ? many(updates, 'update') + ' to a newer version in the last 7 days.' : 'Nobody updated in the last 7 days.')))),
      h('div', { 'class': 'tiles' },
        tile(count(t.activeDay), 'Active today', 'In the last 24 hours'),
        tile(count(t.newWeek), 'New this week', change(t.newWeek, t.newWeekBefore), t.newWeek > t.newWeekBefore),
        online && tile(count(online.accounts), 'Accounts', online.newWeek ? '+' + count(online.newWeek) + ' this week' : 'None new this week', online.newWeek > 0),
        tile(percent(t.returned, t.older), 'Came back', 'Of phones older than a week'),
        tile(percent(onLatest, t.installs), 'Up to date', latest ? 'On version ' + latest : 'No version yet'),
        online && tile(count(online.links), 'Shared playlists', 'Links that work now'),
        online && tile(size(online.bytes), 'Saved online', 'By ' + many(online.accounts, 'account')),
        tile(count(t.blocked), 'Blocked', t.blocked ? 'Phones that cannot use Sinc' : 'Nobody is blocked')),
      chart.pane,
      h('div', { 'class': 'trio' },
        meters('Versions', s.versions, 'No phones yet', function (v) { return v; }),
        meters('Phones', s.models, 'Phones on 0.5.8 or newer show their model here', function (v) { return v; }),
        meters('Android', s.systems.map(function (v) { return { label: v.label, name: 'Android ' + v.label, count: v.count }; }), 'Phones on 0.5.8 or newer show their Android version here', function (v) { return 'android ' + v; })),
      h('section', {}, h('h2', {}, 'Latest'), h('div', { 'class': 'list' }, s.recent.length === 0 ? h('p', { 'class': 'empty' }, 'Nothing has happened yet') : s.recent.map(function (event) {
        return h('button', { 'class': 'row', type: 'button', onclick: function () { openPhone(event.install_id); } }, face(event.username, event.kind !== 'open'),
          h('span', { 'class': 'who' }, h('b', {}, event.username || 'No name'), h('span', { 'class': 'second small' }, (KINDS[event.kind] || event.kind) + (event.kind === 'update' && event.app_version ? ' to ' + event.app_version : ''))),
          h('span', { 'class': 'second small' }, ago(event.at)));
      })))
    ];
  }

  // ---- lists ------------------------------------------------------------
  function face(name, on) { return h('span', { 'class': 'face' + (on ? ' on' : ''), 'aria-hidden': 'true' }, (name || '?').trim().charAt(0).toUpperCase()); }
  function pill(item) {
    if (item.blocked) return h('span', { 'class': 'pill bad' }, icon('block'), 'Blocked');
    if (item.admin) return h('span', { 'class': 'pill good' }, icon('star'), 'Admin');
    return null;
  }
  var LISTS = {
    people: {
      hint: 'Search accounts', none: 'No accounts yet',
      filters: [['all', 'All'], ['week', 'Active this week'], ['blocked', 'Blocked'], ['admin', 'Admins']],
      items: function () { return state.online ? state.online.accounts : []; },
      text: function (a) { return '@' + a.username; },
      row: function (a) {
        return h('button', { 'class': 'row', type: 'button', onclick: function () { openAccount(a.id); } }, face(a.username),
          h('span', { 'class': 'who' }, h('b', {}, '@' + a.username), h('span', { 'class': 'second small' }, 'Seen ' + ago(a.last_seen))),
          h('span', { 'class': 'fact' }, many(a.playlists, 'playlist')), h('span', { 'class': 'fact' }, many(a.phones, 'phone')), h('span', { 'class': 'fact wide' }, 'Joined ' + dateOf(a.created_at)),
          h('span', { 'class': 'state' }, pill(a)), icon('go'));
      }
    },
    phones: {
      hint: 'Search name, version, phone or id', none: 'No phones yet',
      filters: [['all', 'All'], ['week', 'Active this week'], ['fresh', 'New'], ['blocked', 'Blocked']],
      items: function () { return state.installs; },
      text: function (i) { return [i.username, i.app_version, i.model, i.os_version && 'android ' + i.os_version, i.install_id].join(' '); },
      row: function (i) {
        return h('button', { 'class': 'row', type: 'button', onclick: function () { openPhone(i.install_id); } }, face(i.username),
          h('span', { 'class': 'who' }, h('b', {}, i.username || 'No name'), h('span', { 'class': 'second small' }, 'Seen ' + ago(i.last_seen) + ' · ' + (i.app_version || 'unknown version'))),
          h('span', { 'class': 'fact wide' }, phoneModel(i)), h('span', { 'class': 'fact' }, i.os_version ? 'Android ' + i.os_version : '–'),
          h('span', { 'class': 'state' }, pill(i)), icon('go'));
      }
    },
    shared: {
      hint: 'Search shared playlists', none: 'Nothing shared yet',
      items: function () { return state.online ? state.online.links : []; },
      text: function (l) { return l.name + ' @' + (l.username || '') + ' ' + l.id; },
      row: function (l) {
        var mark = h('span', { 'class': 'face square', 'aria-hidden': 'true' }, icon('shared'));
        return h('button', { 'class': 'row', type: 'button', onclick: function () { openLink(l.id); } }, mark,
          h('span', { 'class': 'who' }, h('b', {}, l.name), h('span', { 'class': 'second small' }, many(l.track_count, 'song') + ' · ' + (l.username ? '@' + l.username : 'no account'))),
          h('span', { 'class': 'fact wide' }, 'Changed ' + ago(l.updated_at)), icon('go'));
      }
    }
  };
  function passes(item, filter) {
    if (filter === 'week') return item.last_seen >= Date.now() - 7 * DAY;
    if (filter === 'fresh') return item.first_seen >= Date.now() - 7 * DAY;
    if (filter === 'blocked') return Boolean(item.blocked);
    if (filter === 'admin') return Boolean(item.admin);
    return true;
  }
  function renderList() {
    var view = state.view, list = LISTS[view];
    var phrase = state.query[view].trim().toLowerCase();
    // "android 13" must not find every phone with a 13 in its id.
    var whole = list.items().some(function (item) { return list.text(item).toLowerCase().indexOf(phrase) >= 0; });
    var words = whole ? [phrase] : phrase.split(/\s+/);
    var items = list.items().filter(function (item) {
      var text = list.text(item).toLowerCase();
      return passes(item, state.filter[view]) && words.every(function (word) { return text.indexOf(word) >= 0; });
    });
    el('found').textContent = many(items.length, { people: 'account', phones: 'phone', shared: 'playlist' }[view]);
    var narrowed = phrase !== '' || (state.filter[view] || 'all') !== 'all';
    fill(el('items'),
      h('div', { 'class': 'list' }, items.length ? items.slice(0, state.shown).map(list.row) : h('p', { 'class': 'empty' }, narrowed ? 'Nothing matches' : list.none)),
      items.length > state.shown && h('button', { 'class': 'button quiet more', type: 'button', onclick: function () { state.shown += PAGE; renderList(); } }, 'Show more'));
  }
  function listView(view) {
    var list = LISTS[view];
    var search = h('input', { 'class': 'field', id: 'search', type: 'search', placeholder: list.hint, 'aria-label': list.hint, autocomplete: 'off', enterkeyhint: 'search' });
    search.value = state.query[view];
    search.oninput = function () { state.query[view] = search.value; state.shown = PAGE; renderList(); };
    var bar = h('div', { id: 'filters' });
    function drawFilters() {
      if (list.filters) fill(bar, chips(list.filters, state.filter[view], function (value) { state.filter[view] = value; state.shown = PAGE; drawFilters(); renderList(); }, 'Filter'));
    }
    drawFilters();
    return [h('div', { 'class': 'tools' }, h('div', { 'class': 'search' }, icon('search'), search), bar),
      h('p', { 'class': 'second small', id: 'found', role: 'status' }), h('div', { id: 'items' }),
      h('p', { 'class': 'foot' }, h('br'), {
        people: 'Blocking an account also blocks the phones signed in to it. What an account saved is never shown here.',
        phones: 'Names are typed by people and can be anything. A phone gets a new id when Sinc is installed again, and one that stays offline cannot be blocked.',
        shared: 'Anyone with a link can open these. Removing one stops the link, and leaves the playlist on its owner’s phone.'
      }[view])];
  }

  // ---- the sheet --------------------------------------------------------
  function facts(rows) {
    return h('dl', { 'class': 'facts' }, rows.filter(Boolean).map(function (row) { return h('div', {}, h('dt', {}, row[0]), h('dd', {}, row[1])); }));
  }
  function sheetHead(mark, title, detail, item) {
    return h('header', {}, mark, h('div', {}, h('h2', { id: 'sheetTitle' }, title), h('p', { 'class': 'second' }, detail), pill(item)),
      h('button', { 'class': 'round', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, icon('close')));
  }
  function showSheet() {
    fill(el('sheetBody'), Array.prototype.slice.call(arguments));
    el('sheet').scrollTop = 0;
    if (el('sheet').open) return;
    history.pushState({ view: state.view, sheet: true }, '');
    el('sheet').showModal();
  }
  // Through the history, so the phone's back button closes it too.
  function closeSheet() { if (el('sheet').open) history.back(); }
  function run(button, work, done) {
    button.disabled = true;
    work().then(load).then(function () { closeSheet(); toast(done); }).catch(function (error) { button.disabled = false; failed(error); });
  }
  function askReason(who, path, body, again) {
    var input = h('input', { 'class': 'field', id: 'reason', maxlength: 200, placeholder: 'Reason (they will see it)', 'aria-label': 'Reason' });
    var confirm = h('button', { 'class': 'button danger', type: 'button', onclick: function () {
      body.blocked = true; body.reason = input.value;
      run(confirm, function () { return post(path, body); }, who + ' is blocked');
    } }, 'Block');
    showSheet(h('div', { 'class': 'ask' }, h('h2', { id: 'sheetTitle' }, 'Block ' + who + '?'),
      h('p', { 'class': 'second' }, 'Sinc stops working for them the next time it is online. You can undo this at any time.'),
      h('div', { 'class': 'chips' }, REASONS.map(function (reason) { return h('button', { 'class': 'chip', type: 'button', onclick: function () { input.value = reason; } }, reason); })),
      input, h('div', { 'class': 'actions' }, h('button', { 'class': 'button quiet', type: 'button', onclick: again }, 'Cancel'), confirm)));
  }
  function askDelete(title, text, action, path, id, done, again) {
    var confirm = h('button', { 'class': 'button danger', type: 'button', onclick: function () { run(confirm, function () { return post(path, { id: id }); }, done); } }, action);
    showSheet(h('div', { 'class': 'ask' }, h('h2', { id: 'sheetTitle' }, title), h('p', { 'class': 'second' }, text),
      h('div', { 'class': 'actions' }, h('button', { 'class': 'button quiet', type: 'button', onclick: again }, 'Cancel'), confirm)));
  }
  function blockButton(item, who, path, body, again) {
    if (!item.blocked) return h('button', { 'class': 'button danger', type: 'button', onclick: function () { askReason(who, path, body, again); } }, 'Block');
    var button = h('button', { 'class': 'button', type: 'button', onclick: function () { body.blocked = false; run(button, function () { return post(path, body); }, who + ' can use Sinc again'); } }, 'Unblock');
    return button;
  }
  function openAccount(id) {
    var a = LISTS.people.items().filter(function (item) { return item.id === id; })[0];
    if (!a) return;
    var again = function () { openAccount(id); };
    showSheet(sheetHead(face(a.username), '@' + a.username, 'Seen ' + ago(a.last_seen), a),
      facts([a.blocked && a.block_reason ? ['Blocked for', a.block_reason] : null, ['Joined', dateOf(a.created_at)], ['Last seen', full(a.last_seen)], ['Playlists saved', count(a.playlists)], ['Playlists shared', count(a.links)], ['Signed in on', many(a.phones, 'phone')], ['Saved online', size(a.bytes)], ['Recovery email', a.has_email ? 'Added' : 'None']]),
      a.admin ? h('p', { 'class': 'second small' }, 'An admin account cannot be blocked or deleted here.')
        : h('div', { 'class': 'actions' }, blockButton(a, '@' + a.username, '/admin/account/block', { id: id }, again),
          h('button', { 'class': 'button quiet', type: 'button', onclick: function () { askDelete('Delete @' + a.username + '?', 'This removes the account and everything it saved online. It cannot be undone.', 'Delete forever', '/admin/account/delete', id, '@' + a.username + ' was deleted', again); } }, 'Delete')));
  }
  function openPhone(id) {
    var i = state.installs.filter(function (item) { return item.install_id === id; })[0];
    if (!i) return toast('This phone is not among the last 500');
    var who = i.username || 'this phone';
    var more = h('div', {}, h('p', { 'class': 'second small' }, 'Loading history…'));
    var slot = h('dd', {}, '…'), days = h('dd', {}, '…');
    var list = facts([i.blocked && i.block_reason ? ['Blocked for', i.block_reason] : null, ['Phone', phoneModel(i)], ['Android', i.os_version || 'Unknown'], ['Sinc version', i.app_version || 'Unknown'], ['First seen', dateOf(i.first_seen)], ['Last seen', full(i.last_seen)]]);
    add(list, [h('div', {}, h('dt', {}, 'Days opened'), days), h('div', {}, h('dt', {}, 'Accounts'), slot),
      h('div', {}, h('dt', {}, 'Install id'), h('dd', {}, h('button', { type: 'button', title: id, onclick: function () {
        navigator.clipboard.writeText(id).then(function () { toast('Install id copied'); }, function () { toast(id); });
      } }, 'Copy')))]);
    state.sheet = id;
    showSheet(sheetHead(face(i.username), i.username || 'No name', 'Seen ' + ago(i.last_seen), i), list,
      h('div', { 'class': 'actions' }, blockButton(i, who, '/admin/block', { installId: id }, function () { openPhone(id); })), more);
    api('/admin/install?id=' + encodeURIComponent(id)).then(function (data) {
      if (state.sheet !== id) return;
      days.textContent = count(data.opens);
      slot.textContent = data.accounts.length ? data.accounts.map(function (name) { return '@' + name; }).join(', ') : 'None';
      fill(more, h('h3', {}, 'History'), data.events.length ? h('ol', { 'class': 'events' }, data.events.map(function (event) {
        return h('li', {}, (KINDS[event.kind] || event.kind) + (event.app_version ? ' (' + event.app_version + ')' : ''), h('time', {}, full(event.at)));
      })) : h('p', { 'class': 'second' }, 'Nothing reported yet'));
    }).catch(function (error) { if (error.status === 401) failed(error); else more.textContent = error.message; });
  }
  function openLink(id) {
    var l = LISTS.shared.items().filter(function (item) { return item.id === id; })[0];
    if (!l) return;
    var songs = h('div', {}, h('p', { 'class': 'second small' }, 'Loading songs…'));
    state.sheet = id;
    showSheet(sheetHead(h('span', { 'class': 'face square' }, icon('shared')), l.name, many(l.track_count, 'song'), {}),
      facts([['Shared by', l.username ? '@' + l.username : 'No account'], ['Changed', full(l.updated_at)], ['Link id', l.id]]),
      h('div', { 'class': 'actions' }, h('button', { 'class': 'button danger', type: 'button', onclick: function () {
        askDelete('Remove this link?', '“' + l.name + '” can no longer be opened by anyone who has the link.', 'Remove link', '/admin/link/delete', id, 'The link was removed', function () { openLink(id); });
      } }, 'Remove link')), songs);
    api('/admin/link?id=' + encodeURIComponent(id)).then(function (data) {
      if (state.sheet !== id) return;
      fill(songs, h('h3', {}, 'Songs'), data.description && h('p', { 'class': 'second' }, data.description), h('ol', { 'class': 'events' }, data.songs.map(function (song) {
        return h('li', {}, h('span', {}, song.title, h('span', { 'class': 'second' }, ' · ' + song.artist)));
      })));
    }).catch(function (error) { if (error.status === 401) failed(error); else songs.textContent = error.message; });
  }

  // ---- frame ------------------------------------------------------------
  var TITLES = { home: 'Overview', people: 'Accounts', phones: 'Phones', shared: 'Shared' };
  var TAB_ICONS = { home: 'home', people: 'people', phones: 'phones', shared: 'shared' };
  function tabs() {
    return Object.keys(TITLES).filter(function (view) { return state.online || view === 'home' || view === 'phones'; }).map(function (view) {
      return h('button', { 'class': 'tab', type: 'button', 'aria-current': view === state.view ? 'page' : null, onclick: function () { go(view); } }, icon(TAB_ICONS[view]), TITLES[view]);
    });
  }
  function draw(animate) {
    fill(el('dock'), tabs());
    fill(el('railTabs'), tabs());
    el('title').textContent = TITLES[state.view];
    var host = el('view');
    drawChart = null;
    fill(host, state.view === 'home' ? overview() : listView(state.view));
    if (state.view === 'home') drawChart();
    else renderList();
    if (animate) { host.classList.remove('view'); void host.offsetWidth; host.classList.add('view'); }
  }
  function go(view) {
    if (view !== state.view) history.pushState({ view: view }, '');
    state.view = view; state.shown = PAGE;
    draw(true);
    scrollTo(0, 0);
  }
  window.addEventListener('popstate', function (event) {
    var to = event.state || { view: 'home' };
    if (!to.sheet && el('sheet').open) { state.sheet = null; el('sheet').close(); }
    if (TITLES[to.view] && to.view !== state.view && state.stats) { state.view = to.view; state.shown = PAGE; draw(true); scrollTo(0, 0); }
  });
  el('sheet').addEventListener('cancel', function (event) { event.preventDefault(); closeSheet(); });
  el('sheet').addEventListener('click', function (event) { if (event.target === el('sheet')) closeSheet(); });

  function load() {
    var zone = '?tz=' + -new Date().getTimezoneOffset();
    document.querySelectorAll('.refresh').forEach(function (node) { node.classList.add('busy'); });
    return Promise.all([
      api('/admin/stats' + zone), api('/admin/installs'),
      api('/admin/online' + zone).catch(function (error) { if (error.status === 404) return null; throw error; })
    ]).then(function (results) {
      var first = !state.stats;
      state.stats = results[0]; state.installs = results[1].installs || []; state.online = results[2]; state.updated = Date.now();
      el('gate').hidden = true; el('app').hidden = false;
      if (first || state.view === 'home') draw(first);
      else renderList();
      stamp();
    }).finally(function () {
      document.querySelectorAll('.refresh').forEach(function (node) { node.classList.remove('busy'); });
    });
  }
  function stamp() { if (state.updated) el('updated').textContent = 'Updated ' + ago(state.updated); }
  setInterval(stamp, 30000);
  // Every two minutes while somebody looks, but not under an open finger or chart.
  setInterval(function () {
    if (state.stats && document.visibilityState === 'visible' && !el('sheet').open && !document.querySelector('.tip:not([hidden]), details[open]')) load().catch(failed);
  }, 120000);
  var resizeTimer = 0;
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(function () { if (drawChart) drawChart(); }, 120); });

  document.querySelectorAll('.refresh').forEach(function (node) {
    node.onclick = function () { load().then(function () { toast('Up to date'); }).catch(failed); };
  });
  document.querySelectorAll('.leave').forEach(function (node) {
    // Reloading also clears the names from the page.
    node.onclick = function () { post('/admin/logout').then(function () { location.reload(); }).catch(failed); };
  });
  el('signIn').onsubmit = function (event) {
    event.preventDefault();
    var token = el('token');
    if (!token.value) { el('gateStatus').textContent = 'Enter the admin token.'; return; }
    el('load').disabled = true; el('gateStatus').textContent = '';
    post('/admin/login', { token: token.value }).then(function () { token.value = ''; return load(); }).catch(failed).finally(function () { el('load').disabled = false; });
  };

  // An admin's app opens this page with a one-time ticket after the #.
  function enter() {
    var ticket = location.hash.slice(1);
    history.replaceState({ view: state.view }, '', location.pathname);
    return ticket ? post('/admin/ticket', { ticket: ticket }) : Promise.resolve();
  }
  function start() {
    var problem = null;
    // An old link must not lock out somebody who is still signed in.
    enter().catch(function (error) { problem = error; }).then(load).catch(function (error) {
      signedOut(problem ? problem.message : error.status === 401 ? '' : error.message);
    });
  }
  window.addEventListener('hashchange', function () { if (location.hash) start(); });
  // Earlier versions kept the token here, where any script could read it.
  localStorage.removeItem('sincAdminToken');
  el('gateRecord').replaceWith(record(0, 'Sinc', 'admin'));
  start();
})();
`;
