// Token Launch Radar — the page. Renders window.RADAR (written by main.ts as ../data.js):
// the pre-token board with its model breakdown and farm plans, plus a Live Tokens view that
// keeps already-trading protocols apart, exactly as the model keeps them apart.
(function () {
  'use strict';
  var R = window.RADAR;
  if (!R) return;

  var params = new URLSearchParams(window.location.search);
  var state = {
    view: params.get('view') === 'live' ? 'live' : 'board',
    q: params.get('q') || '',
    cat: params.get('cat') || '',
    chain: params.get('chain') || '',
    watch: params.get('watch') === '1',
    sort: params.get('sort') || 'implied',
  };

  function money(n) {
    var abs = Math.abs(n);
    if (abs >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (abs >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (abs >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pct(v) {
    if (v === null || v === undefined) return '<span class="flat">—</span>';
    var cls = v > 0 ? 'up' : v < 0 ? 'down' : 'flat';
    return '<span class="' + cls + '">' + (v > 0 ? '+' : '') + v.toFixed(1) + '%</span>';
  }
  function ageText(days) {
    if (days === null || days === undefined) return '—';
    if (days < 365) return days + 'd';
    return (days / 365).toFixed(1) + 'y';
  }
  function chainText(chains) {
    if (chains.length <= 2) return esc(chains.join(', '));
    return esc(chains.slice(0, 2).join(', ')) + ' +' + (chains.length - 2);
  }

  // ---- header stats -------------------------------------------------------
  var stats = R.stats;
  document.getElementById('topstats').innerHTML = [
    ['Protocols scanned', stats.protocols],
    ['Pre-token ranked', stats.pre_token],
    ['Watchlist covered', stats.watchlist + ' / ' + stats.watchlist],
    ['Calibration set', stats.calibration + ' live'],
    ['Global median multiple', stats.global_median_multiple.toFixed(3) + 'x'],
  ]
    .map(function (kv) {
      return '<div class="stat"><span class="k">' + kv[0] + '</span><span class="v">' + kv[1] + '</span></div>';
    })
    .join('');
  document.getElementById('asof').textContent = R.as_of;

  // ---- controls -----------------------------------------------------------
  var qEl = document.getElementById('q');
  var catEl = document.getElementById('cat');
  var chainEl = document.getElementById('chain');
  var sortEl = document.getElementById('sort');
  var watchEl = document.getElementById('watch');
  var cats = [];
  var chains = [];
  R.rows.forEach(function (r) {
    if (r.category && cats.indexOf(r.category) === -1) cats.push(r.category);
    r.chains.forEach(function (c) {
      if (chains.indexOf(c) === -1) chains.push(c);
    });
  });
  cats.sort();
  chains.sort();
  catEl.innerHTML =
    '<option value="">All categories</option>' +
    cats.map(function (c) { return '<option' + (c === state.cat ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  chainEl.innerHTML =
    '<option value="">All chains</option>' +
    chains.map(function (c) { return '<option' + (c === state.chain ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  qEl.value = state.q;
  sortEl.value = state.sort;
  watchEl.checked = state.watch;

  qEl.addEventListener('input', function () { state.q = qEl.value; render(); });
  catEl.addEventListener('change', function () { state.cat = catEl.value; render(); });
  chainEl.addEventListener('change', function () { state.chain = chainEl.value; render(); });
  sortEl.addEventListener('change', function () { state.sort = sortEl.value; render(); });
  watchEl.addEventListener('change', function () { state.watch = watchEl.checked; render(); });
  document.getElementById('view-board').addEventListener('click', function () { setView('board'); });
  document.getElementById('view-live').addEventListener('click', function () { setView('live'); });

  function setView(v) {
    state.view = v;
    document.getElementById('view-board').classList.toggle('active', v === 'board');
    document.getElementById('view-live').classList.toggle('active', v === 'live');
    render();
  }

  // ---- the board ----------------------------------------------------------
  var headEl = document.getElementById('board-head');
  var bodyEl = document.getElementById('board-body');
  var stripEl = document.getElementById('strip');
  var emptyEl = document.getElementById('empty');
  var maxHigh = 0;
  var minLow = Infinity;
  R.rows.forEach(function (r) {
    if (r.implied_high_usd > maxHigh) maxHigh = r.implied_high_usd;
    if (r.implied_low_usd < minLow) minLow = r.implied_low_usd;
  });
  var logMin = Math.log10(Math.max(1, minLow));
  var logSpan = Math.log10(maxHigh) - logMin || 1;
  function bandPos(v) {
    return Math.max(0, Math.min(100, ((Math.log10(Math.max(1, v)) - logMin) / logSpan) * 100));
  }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var rows = R.rows.filter(function (r) {
      if (state.watch && !r.watchlist) return false;
      if (state.cat && r.category !== state.cat) return false;
      if (state.chain && r.chains.indexOf(state.chain) === -1) return false;
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      return true;
    });
    var by = {
      implied: function (a, b) { return a.rank - b.rank; },
      tvl: function (a, b) { return b.tvl_usd - a.tvl_usd; },
      growth: function (a, b) { return (b.change_7d || -1e9) - (a.change_7d || -1e9); },
      age: function (a, b) { return (b.age_days || -1) - (a.age_days || -1); },
      multiple: function (a, b) { return b.multiple - a.multiple || a.rank - b.rank; },
    };
    return rows.sort(by[state.sort] || by.implied);
  }

  function renderBoard() {
    headEl.innerHTML =
      '<tr><th>#</th><th>Protocol</th><th>Category</th><th>Chains</th><th class="num">TVL</th>' +
      '<th class="num">7d</th><th class="num">Age</th><th class="num">Multiple</th>' +
      '<th class="num">Implied value</th><th>Value interval (p25–p75)</th></tr>';
    var rows = filteredRows();
    bodyEl.innerHTML = rows
      .map(function (r) {
        var lo = bandPos(r.implied_low_usd);
        var hi = bandPos(r.implied_high_usd);
        var pt = bandPos(r.implied_value_usd);
        return (
          '<tr data-slug="' + esc(r.slug) + '">' +
          '<td class="rank">' + r.rank + '</td>' +
          '<td><span class="pname">' + esc(r.name) + '</span>' +
          (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') +
          '<br><span class="pslug">' + esc(r.slug) + '</span></td>' +
          '<td class="cat">' + esc(r.category || '—') + '</td>' +
          '<td class="chains">' + chainText(r.chains) + '</td>' +
          '<td class="num">' + money(r.tvl_usd) + '</td>' +
          '<td class="num">' + pct(r.change_7d) + '</td>' +
          '<td class="num">' + ageText(r.age_days) + '</td>' +
          '<td class="num">' + r.multiple.toFixed(3) + 'x</td>' +
          '<td class="num implied">' + money(r.implied_value_usd) + '</td>' +
          '<td><div class="band"><div class="range" style="left:' + lo.toFixed(1) + '%;width:' + Math.max(1.5, hi - lo).toFixed(1) + '%"></div>' +
          '<div class="point" style="left:' + pt.toFixed(1) + '%"></div></div>' +
          '<span class="band-label">' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + '</span></td></tr>'
        );
      })
      .join('');
    var tvl = rows.reduce(function (n, r) { return n + r.tvl_usd; }, 0);
    var imp = rows.reduce(function (n, r) { return n + r.implied_value_usd; }, 0);
    stripEl.innerHTML =
      'Showing <strong>' + rows.length + '</strong> of <strong>' + R.rows.length + '</strong> pre-token protocols · combined TVL <strong>' +
      money(tvl) + '</strong> · combined implied value <strong>' + money(imp) + '</strong> · click any row for its model breakdown and farm plan';
    emptyEl.hidden = rows.length > 0;
    bindRows();
  }

  function renderLive() {
    headEl.innerHTML =
      '<tr><th>Protocol</th><th>Symbol</th><th>Category</th><th>Chains</th><th class="num">TVL</th>' +
      '<th class="num">Market cap (real)</th><th class="num">7d</th><th class="num">mcap / TVL</th></tr>';
    bodyEl.innerHTML = R.live
      .map(function (r) {
        return (
          '<tr><td><span class="pname">' + esc(r.name) + '</span><br><span class="pslug">' + esc(r.slug) + '</span></td>' +
          '<td class="cat">' + esc(r.symbol || '—') + '</td>' +
          '<td class="cat">' + esc(r.category || '—') + '</td>' +
          '<td class="chains">' + chainText(r.chains) + '</td>' +
          '<td class="num">' + money(r.tvl_usd) + '</td>' +
          '<td class="num implied">' + money(r.mcap_usd) + '</td>' +
          '<td class="num">' + pct(r.change_7d) + '</td>' +
          '<td class="num">' + (r.tvl_usd > 0 ? (r.mcap_usd / r.tvl_usd).toFixed(3) + 'x' : '—') + '</td></tr>'
        );
      })
      .join('');
    stripEl.innerHTML =
      'The <strong>' + R.live.length + '</strong> largest live-token protocols by market cap — the calibration set\'s neighbourhood. ' +
      'These already trade, so they are never ranked on the board; their mcap/TVL ratios are what the board\'s multiples are calibrated from.';
    emptyEl.hidden = true;
  }

  function render() {
    if (state.view === 'live') renderLive();
    else renderBoard();
  }

  // ---- detail drawer ------------------------------------------------------
  var drawer = document.getElementById('drawer');
  var drawerBody = document.getElementById('drawer-body');
  document.getElementById('drawer-close').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeDrawer(); });
  function closeDrawer() { drawer.hidden = true; }

  function bindRows() {
    var trs = bodyEl.querySelectorAll('tr[data-slug]');
    for (var i = 0; i < trs.length; i++) {
      trs[i].addEventListener('click', function () { openDrawer(this.getAttribute('data-slug')); });
    }
  }

  function openDrawer(slug) {
    var r = null;
    for (var i = 0; i < R.rows.length; i++) if (R.rows[i].slug === slug) { r = R.rows[i]; break; }
    if (!r) return;
    var base = r.tvl_usd * r.multiple;
    drawerBody.innerHTML =
      '<h2>' + esc(r.name) + (r.watchlist ? '<span class="badge">WATCHLIST</span>' : '') + '</h2>' +
      '<div class="dslug">' + esc(r.slug) + ' · rank #' + r.rank + ' of ' + R.rows.length + ' pre-token protocols</div>' +
      '<div class="facts">' +
      '<div class="fact"><span class="k">Implied value</span><span class="v">' + money(r.implied_value_usd) + '</span></div>' +
      '<div class="fact"><span class="k">Value interval</span><span class="v">' + money(r.implied_low_usd) + ' – ' + money(r.implied_high_usd) + '</span></div>' +
      '<div class="fact"><span class="k">TVL</span><span class="v">' + money(r.tvl_usd) + '</span></div>' +
      '<div class="fact"><span class="k">7d TVL change</span><span class="v">' + (r.change_7d === null ? 'unreported' : (r.change_7d >= 0 ? '+' : '') + r.change_7d.toFixed(1) + '%') + '</span></div>' +
      '<div class="fact"><span class="k">Category</span><span class="v">' + esc(r.category || 'uncategorised') + '</span></div>' +
      '<div class="fact"><span class="k">Age with no token</span><span class="v">' + (r.age_days === null ? 'unrecorded' : ageText(r.age_days) + ' (' + r.age_days + ' days)') + '</span></div>' +
      '<div class="fact"><span class="k">Chains</span><span class="v">' + esc(r.chains.join(', ') || '—') + '</span></div>' +
      '<div class="fact"><span class="k">Watchlist floor</span><span class="v">' + (r.watchlist ? 'on the list' : 'below the ' + money(R.floor_usd) + ' floor — an early find') + '</span></div>' +
      '</div>' +
      '<h3>Model breakdown</h3>' +
      '<table class="calc">' +
      '<tr><td>TVL &times; category multiple ' + r.multiple.toFixed(3) + 'x</td><td>' + money(base) + '</td></tr>' +
      '<tr><td>&times; growth factor</td><td>' + r.growth_multiplier.toFixed(3) + 'x</td></tr>' +
      '<tr><td>&times; maturity factor</td><td>' + r.maturity_multiplier.toFixed(3) + 'x</td></tr>' +
      '<tr class="total"><td>Implied value</td><td>' + money(r.implied_value_usd) + '</td></tr>' +
      '</table>' +
      '<h3>Farm plan</h3>' +
      '<ol class="plan">' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    drawer.hidden = false;
  }

  setView(state.view);
  var open = params.get('open');
  if (open) openDrawer(open);
})();
