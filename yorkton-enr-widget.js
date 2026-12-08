(function () {
  // ---- Config -----------------------------------------------------------
  // Cloudflare Worker proxy URL (see cloudflare-worker-enr-proxy.js for the
  // deployable source). Elections Canada's feed has no CORS headers, so this
  // widget can't fetch it directly from the browser.
  var PROXY_URL = 'https://enr-yorkton-proxy.nmorrison.workers.dev/';

  // How often to re-poll the proxy. Keep this >= the worker's own cache
  // window (60s) so you're not making requests that just return a cached hit.
  var POLL_MS = 60000;

  // Where the widget mounts:
  //   1. Any site, any page with <div id="election-results"></div> (the
  //      widget replaces that div's contents in place). This is how other
  //      sites (e.g. SoCast) use it.
  //   2. sasktoday.ca only: the pages listed in SASKTODAY_PLACEMENTS, where
  //      it inserts itself without needing the div.
  // Everywhere else, the script does nothing.
  var MOUNT_SELECTOR = '#election-results';

  // Auto-placement only runs on these hostnames.
  var SASKTODAY_HOST = /(^|\.)sasktoday\.ca$/;

  // sasktoday.ca pathname -> where to insert the widget.
  //   prepend: first item inside `selector`
  //   before:  directly above `selector`
  // Community landing page (e.g. /yorkton-today): top of the left widget column.
  var COMMUNITY_LANDING = { selector: '#body .widget-area-row > .widget-area-col.col-md-8', position: 'prepend' };
  // Community news section page (e.g. /yorkton-today/yorkton-news): above the page title.
  var COMMUNITY_NEWS = { selector: '#body > .row > section.col-md-8 > h1.body-title', position: 'before' };

  var SASKTODAY_PLACEMENTS = {
    // Homepage: top of the left column.
    '/': { selector: '.row.landing-two-col > section.col-md-8', position: 'prepend' },
    '/yorkton-today': COMMUNITY_LANDING,
    '/yorkton-today/yorkton-news': COMMUNITY_NEWS,
    '/canora-today': COMMUNITY_LANDING,
    '/canora-today/canora-news': COMMUNITY_NEWS,
    '/preeceville-today': COMMUNITY_LANDING,
    '/preeceville-today/preeceville-news': COMMUNITY_NEWS,
    '/kamsack-today': COMMUNITY_LANDING,
    '/kamsack-today/kamsack-news': COMMUNITY_NEWS
  };

  var WIDGET_ID = 'sc-enr-yorkton';

  var PARTY_COLORS = {
    'Conservative': '#1a4782',
    'Liberal': '#d71920',
    'NDP-New Democratic Party': '#f37021',
    'Bloc Québécois': '#33b2cc',
    'Green Party': '#3d9b35',
    "People's Party - PPC": '#742c91'
  };

  // ---- Styles ---------------------------------------------------------
  function injectStyles() {
    if (document.getElementById(WIDGET_ID + '-style')) return;

    var style = document.createElement('style');
    style.id = WIDGET_ID + '-style';
    style.type = 'text/css';
    style.textContent = [
      '.' + WIDGET_ID + ' {',
      '  max-width: 640px;',
      '  margin: 1.5em auto;',
      '  border: 1px solid #d8d8d8;',
      '  border-radius: 6px;',
      '  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;',
      '  overflow: hidden;',
      '}',
      '.' + WIDGET_ID + '__header {',
      '  background: #1a2d4d;',
      '  color: #fff;',
      '  padding: 10px 14px;',
      '  display: flex;',
      '  justify-content: space-between;',
      '  align-items: center;',
      '  flex-wrap: wrap;',
      '  gap: 6px;',
      '}',
      '.' + WIDGET_ID + '__title { font-weight: 700; font-size: 15px; }',
      '.' + WIDGET_ID + '__status { font-size: 12px; opacity: 0.85; }',
      '.' + WIDGET_ID + '__status.is-live::before {',
      '  content: "\\25CF";',
      '  color: #ff4d4d;',
      '  margin-right: 5px;',
      '  animation: ' + WIDGET_ID + '-pulse 1.4s infinite;',
      '}',
      '@keyframes ' + WIDGET_ID + '-pulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.25; } }',
      '.' + WIDGET_ID + '__table { width: 100%; border-collapse: collapse; font-size: 14px; }',
      '.' + WIDGET_ID + '__table th, .' + WIDGET_ID + '__table td {',
      '  padding: 8px 14px; text-align: left; border-bottom: 1px solid #eee;',
      '}',
      '.' + WIDGET_ID + '__table th {',
      '  background: #f4f5f7; font-size: 12px; text-transform: uppercase;',
      '  letter-spacing: 0.03em; color: #555;',
      '}',
      '.' + WIDGET_ID + '__table td.enr-votes, .' + WIDGET_ID + '__table th:nth-child(3) { text-align: right; }',
      '.' + WIDGET_ID + '__table td.enr-pct, .' + WIDGET_ID + '__table th:nth-child(4) { text-align: right; }',
      '.' + WIDGET_ID + '__row--leader { font-weight: 700; background: #fff9e6; }',
      '.' + WIDGET_ID + '__bar { display: inline-block; height: 6px; min-width: 3px; border-radius: 3px; margin-top: 4px; }',
      '.' + WIDGET_ID + '__empty { text-align: center; color: #888; padding: 16px; }',
      '.' + WIDGET_ID + '__footer {',
      '  padding: 8px 14px; font-size: 11px; color: #888; background: #fafafa;',
      '  border-top: 1px solid #eee;',
      '}'
    ].join('\n');

    document.head.appendChild(style);
  }

  // ---- DOM ------------------------------------------------------------
  function buildWidget() {
    var wrap = document.createElement('div');
    wrap.id = WIDGET_ID;
    wrap.className = WIDGET_ID;
    wrap.style.display = 'none'; // stays hidden until the first poll finds real candidates
    wrap.innerHTML = [
      '<div class="' + WIDGET_ID + '__header">',
      '  <span class="' + WIDGET_ID + '__title">Yorkton&ndash;Melville By-Election Results</span>',
      '  <span class="' + WIDGET_ID + '__status" id="' + WIDGET_ID + '-status">Loading&hellip;</span>',
      '</div>',
      '<table class="' + WIDGET_ID + '__table">',
      '  <thead><tr><th>Candidate</th><th>Party</th><th>Votes</th><th>%</th></tr></thead>',
      '  <tbody id="' + WIDGET_ID + '-tbody">',
      '    <tr><td colspan="4" class="' + WIDGET_ID + '__empty">Waiting for results&hellip;</td></tr>',
      '  </tbody>',
      '</table>',
      '<div class="' + WIDGET_ID + '__footer" id="' + WIDGET_ID + '-footer"></div>'
    ].join('');
    return wrap;
  }

  // Placement for this page on sasktoday.ca, or null.
  function sasktodayPlacement() {
    if (!SASKTODAY_HOST.test(window.location.hostname)) return null;
    var path = window.location.pathname.replace(/\/+$/, '') || '/';
    return SASKTODAY_PLACEMENTS[path] || null;
  }

  function mountInto(wrap, target) {
    target.innerHTML = '';
    target.appendChild(wrap);
  }

  function mountAt(wrap, placement) {
    var el = document.querySelector(placement.selector);
    if (!el) return false;
    if (placement.position === 'before') {
      el.parentNode.insertBefore(wrap, el);
    } else {
      el.insertBefore(wrap, el.firstChild);
    }
    return true;
  }

  // ---- Render -----------------------------------------------------------
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function render(data) {
    var wrap = document.getElementById(WIDGET_ID);
    var statusEl = document.getElementById(WIDGET_ID + '-status');
    var tbody = document.getElementById(WIDGET_ID + '-tbody');
    var footer = document.getElementById(WIDGET_ID + '-footer');
    if (!wrap || !statusEl || !tbody || !footer) return;

    if (!data || !data.candidates || data.candidates.length === 0) {
      wrap.style.display = 'none'; // no results yet, stay invisible rather than show an empty box
      return;
    }

    wrap.style.display = '';

    var allValidated = data.candidates.every(function (c) {
      return c.resultType === 'validated' || c.resultType === 'judicially certified';
    });
    statusEl.textContent = allValidated ? 'Validated' : 'Preliminary — live';
    statusEl.classList.add('is-live');

    var maxVotes = data.candidates[0].votes || 1;
    var rows = data.candidates.map(function (c, i) {
      var color = PARTY_COLORS[c.party] || '#555';
      var barWidth = Math.round((c.votes / maxVotes) * 100);
      return (
        '<tr class="' + (i === 0 ? WIDGET_ID + '__row--leader' : '') + '">' +
          '<td>' + escapeHtml(c.name) + '</td>' +
          '<td style="color:' + color + '">' + escapeHtml(c.party) + '</td>' +
          '<td class="enr-votes">' + c.votes.toLocaleString() +
            '<div class="' + WIDGET_ID + '__bar" style="width:' + barWidth + '%;background:' + color + '"></div>' +
          '</td>' +
          '<td class="enr-pct">' + c.pct.toFixed(1) + '%</td>' +
        '</tr>'
      );
    });
    tbody.innerHTML = rows.join('');
    footer.textContent = (data.edName || 'Yorkton--Melville') + ' · Updated ' + (data.updated || 'just now') + ' · Source: Elections Canada';
  }

  function poll() {
    fetch(PROXY_URL, { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(render)
      .catch(function (err) {
        var statusEl = document.getElementById(WIDGET_ID + '-status');
        if (statusEl) statusEl.textContent = 'Update failed, retrying…';
        console.error('ENR widget fetch failed:', err);
      });
  }

  // ---- Init -----------------------------------------------------------
  function init() {
    if (document.getElementById(WIDGET_ID)) return; // already mounted

    var target = document.querySelector(MOUNT_SELECTOR);
    var placement = sasktodayPlacement();
    if (target) {
      mountInto(buildWidget(), target);
    } else if (placement) {
      if (!mountAt(buildWidget(), placement)) return; // layout element not found, do nothing
    } else {
      return; // no mount point and not a sasktoday.ca placement page, do nothing
    }

    injectStyles();
    poll();
    setInterval(poll, POLL_MS);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
