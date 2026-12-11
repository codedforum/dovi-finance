import { api } from './api.js?v=22c82d45fc';
import { esc, timeAgo, usd, fmtDateTime } from './format.js?v=22c82d45fc';
import { mountTokens, openStockBuy, openStockSell } from './tokens.js?v=22c82d45fc';
import { icon } from './icons.js?v=22c82d45fc';
import { toast, errorText, sheet, copy } from './ui.js?v=22c82d45fc';

/* Stocks as their own destination. They were buried inside the dollar balance card, which meant the
   only way to a share was to scroll past everything else, and an empty wallet saw no card at all.

   The list opens one stock, and that screen charts it. The line is drawn from the oracle's own
   published rounds, which is the same number the quote and the cost basis use, so the chart can
   never disagree with the trade beside it. The pool price is shown next to it and labelled, because
   the pool is what actually fills the order and the two are not always the same number. */

const LABEL = { open: 'Market open', pre: 'Pre-market', post: 'After hours', closed: 'Market closed' };
const RANGES = ['1H', '4H', '1D', '7D', '1M', 'ALL'];
// One screen listens at a time. The detail page redraws what it is showing from the chain, the list
// reloads its holdings, so a fill lands on the screen that is actually open.
let liveHandler = null;
function stopLive() { if (liveHandler) document.removeEventListener('dovi:notification', liveHandler); liveHandler = null; }
const money = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitsText = (q, d) => (Number(q) / 10 ** Number(d)).toLocaleString('en-US', { maximumFractionDigits: 8 });

/* The on-chain card, drawn from one place so a refresh can redraw it without touching the rest. */
function onchainHtml(d) {
  return '<div class="stk-oc-h"><span>On-chain price</span><span class="stk-oc-v">' + (d.onchain ? money(d.onchain.priceUsd) : 'no route') + '</span></div>'
    + (d.onchain ? '<dl class="rows"><div class="r"><dt>Difference to the oracle</dt><dd><b>' + (d.deltaBps == null ? '-' : (d.deltaBps > 0 ? '+' : '') + d.deltaBps + ' bps') + '</b></dd></div><div class="r"><dt>Quoted on</dt><dd><b>' + esc(d.onchain.venue === 'uniswap' ? 'Uniswap v3' : 'Aerodrome') + (d.onchain.hopsCount > 1 ? ', ' + d.onchain.hopsCount + ' pools' : '') + '</b></dd></div><div class="r"><dt>Size quoted</dt><dd><b>' + esc(money(d.onchain.probeUsd)) + '</b></dd></div><div class="r"><dt>Price impact</dt><dd><b>' + (d.onchain.impactPct == null ? '-' : esc(d.onchain.impactPct) + '%') + '</b></dd></div></dl>' : '<p class="note" style="margin:8px 2px 0">The pool is not answering for this size right now.</p>')
    + '<p class="note" style="margin:8px 2px 0">The oracle is what the chart and your cost basis use. The pool is what fills the trade, so the two differ a little.</p>';
}

function marketChip(market) {
  if (!market) return { text: 'Base on-chain 24/7', state: 'ok' };
  if (market.tradable && market.marketStatus === 'closed') return { text: 'Trades 24h', state: 'ok' };
  return { text: LABEL[market.marketStatus] || 'Base on-chain 24/7', state: market.tradable === false ? 'closed' : 'ok' };
}

/* A close line and its fill. No library: two paths over a fixed viewBox, scaled by the browser, so
   it stays sharp at every width and costs nothing to draw. */
function chartSvg(points, up) {
  if (!points || points.length < 2) return '';
  const w = 100; const h = 46; const pad = 2;
  const ps = points.map((p) => Number(p.p)).filter((n) => Number.isFinite(n));
  let lo = Math.min(...ps); let hi = Math.max(...ps);
  if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
  const span = hi - lo;
  // Inset on both axes by the pad so the live dot at the right edge is a full circle, not a
  // half one cropped by the viewBox.
  const x = (i) => pad + (i / (points.length - 1)) * (w - pad * 2);
  const y = (v) => pad + (1 - (v - lo) / span) * (h - pad * 2);
  const line = points.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(Number(p.p)).toFixed(2)).join(' ');
  const area = line + ' L' + (w - pad) + ' ' + h + ' L' + pad + ' ' + h + ' Z';
  const last = points[points.length - 1];
  return '<svg class="stkc-svg' + (up ? ' up' : ' down') + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true" focusable="false">'
    + '<defs><linearGradient id="stkg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'
    + '<path class="stkc-area" d="' + area + '" fill="url(#stkg)"/>'
    + '<path class="stkc-line" d="' + line + '" vector-effect="non-scaling-stroke"/>'
    + '<circle class="stkc-dot" cx="' + x(points.length - 1).toFixed(2) + '" cy="' + y(Number(last.p)).toFixed(2) + '" r="1.6" vector-effect="non-scaling-stroke"/>'
    + '</svg>';
}

function sparkSvg(points, up) {
  if (!points || points.length < 2) return '<span class="stk-spk"></span>';
  const w = 54; const h = 22;
  const ps = points.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (ps.length < 2) return '<span class="stk-spk"></span>';
  const lo = Math.min(...ps); const hi = Math.max(...ps); const span = hi - lo || 1;
  const d = ps.map((v, i) => (i ? 'L' : 'M') + ((i / (ps.length - 1)) * w).toFixed(1) + ' ' + ((1 - (v - lo) / span) * (h - 3) + 1.5).toFixed(1)).join(' ');
  return '<svg class="stk-spk ' + (up ? 'up' : 'down') + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true" focusable="false"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.6" vector-effect="non-scaling-stroke"/></svg>';
}

function changePill(pct) {
  if (pct == null || !Number.isFinite(Number(pct))) return '<span class="stk-chg flat">-</span>';
  const n = Number(pct);
  return '<span class="stk-chg ' + (n > 0 ? 'up' : n < 0 ? 'down' : 'flat') + '">' + (n > 0 ? '▲ +' : n < 0 ? '▼ ' : '') + n.toFixed(2) + '%</span>';
}

export async function renderStocks(root, session, { go, arg } = {}) {
  const symbol = String(arg || '').trim();
  if (symbol && !STK_TABS.some((t) => t[0] === symbol)) return renderOne(root, session, { go, symbol });
  return renderList(root, session, { go, tab: symbol || null });
}

const STK_TABS = [['market', 'Market'], ['holdings', 'Holdings'], ['trades', 'Trades']];

async function renderList(root, session, { go, tab = null }) {
  // Market is always the default landing tab on #stocks; #stocks/holdings still opens Holdings directly.
  let open = STK_TABS.some((t) => t[0] === tab) ? tab : 'market';
  const fmt2 = (micro) => {
    const n = Number(micro) / 1e6;
    if (!Number.isFinite(n)) return '-';
    const sign = n < 0 ? '-' : '';
    return sign + '$' + Math.abs(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  root.innerHTML = [
    '<div class="page stk">',
    '<section class="hero-card hero-card--pro stk-hero" aria-label="Stocks portfolio">',
    '<div class="hc-aurora" aria-hidden="true"></div>',
    '<div class="lbl"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Stocks portfolio</span><span class="chip stk-mkt" id="mkt" role="status">Checking</span></div>',
    '<div class="bal" id="stk-total"><span class="bal-cur">$</span><span class="bal-w">0</span><span class="bal-f">.00</span></div>',
    '<div class="sub" id="stk-sub">Fractions of real companies on Base. Priced on chain.</div>',
    '<div class="stk-hero-acts"><button class="btn mint" id="stk-hbuy" type="button">Buy stock</button><button class="btn ghost stk-hsell" id="stk-hsell" type="button" disabled>Sell</button></div>',
    '</section>',
    // Three areas on one screen, so the page is not a single long column and every part is one tap.
    '<div class="stk-tabs" role="tablist" aria-label="Stocks">' + STK_TABS.map((t) => '<button class="stk-tab" type="button" role="tab" data-st="' + t[0] + '" aria-selected="' + (t[0] === open) + '" id="stk-t-' + t[0] + '" aria-controls="stk-p-' + t[0] + '">' + t[1] + '</button>').join('') + '</div>',
    '<section role="tabpanel" id="stk-p-holdings" aria-labelledby="stk-t-holdings"' + (open === 'holdings' ? '' : ' hidden') + '><div id="tok"></div></section>',
    '<section role="tabpanel" id="stk-p-trades" aria-labelledby="stk-t-trades"' + (open === 'trades' ? '' : ' hidden') + '>',
    // One place for every trade, so history does not mean opening each stock in turn.
    '<h2 class="sec" style="display:flex;justify-content:space-between;align-items:baseline"><span>Every trade</span><span class="stk-hint" id="ordn"></span></h2>',
    '<div class="card stk-orders" id="ord"><p class="note" style="margin:8px 2px">Loading your trades…</p></div>',
    '</section>',
    '<section role="tabpanel" id="stk-p-market" aria-labelledby="stk-t-market"' + (open === 'market' ? '' : ' hidden') + '>',
    '<h2 class="sec" style="display:flex;justify-content:space-between;align-items:baseline"><span>Market</span><span class="stk-hint">Last 24 hours</span></h2>',
    '<div class="card stk-list" id="mk"><div class="skeleton" style="height:52px"></div><div class="skeleton" style="height:52px"></div><div class="skeleton" style="height:52px"></div></div>',
    '<section class="card stk-how" aria-label="How it works">',
    '<h2 class="sec">How a stock gets here</h2>',
    '<ol class="stk-steps">',
    '<li><span class="stk-n">1</span><div><b>Pick a ticker and pay USDC</b><p>The route and the price are read from the pool on chain, and you sign the swap yourself.</p></div></li>',
    '<li><span class="stk-n">2</span><div><b>It lands in your wallet</b><p>Holdings are read back off the chain, so a closed tab never loses a buy.</p></div></li>',
    '<li><span class="stk-n">3</span><div><b>Send it or sell it</b><p>A share can go to an X handle or an email as a claim, or straight back to USDC.</p></div></li>',
    '</ol></section>',
    '<p class="stk-fine">Prices come from a live oracle and the on-chain pool. Tokenized stocks track the price of the share, they are not shares, and they carry no voting rights.</p>',
    '</section>',
    '</div>',
  ].join('');

  // A tab is a place, so it is in the hash: #stocks/trades can be linked and the back button works.
  const showTab = (name, push = true) => {
    open = name;
    root.querySelectorAll('.stk-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.st === name)));
    for (const [k] of STK_TABS) { const pane = root.querySelector('#stk-p-' + k); if (pane) pane.hidden = k !== name; }
    if (push && location.hash !== '#stocks/' + name) history.replaceState(null, '', '#stocks/' + name);
  };
  root.querySelectorAll('.stk-tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.st)));

  const chip = root.querySelector('#mkt');
  const paintHero = ({ totalUsd, heldCount }) => {
    const tEl = root.querySelector('#stk-total');
    const sEl = root.querySelector('#stk-sub');
    const sellBtn = root.querySelector('#stk-hsell');
    if (tEl) {
      const s = (Number(totalUsd) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const [w, f = '00'] = s.split('.');
      tEl.innerHTML = '<span class="bal-cur">$</span><span class="bal-w">' + w + '</span><span class="bal-f">.' + f + '</span>';
    }
    if (sEl) sEl.textContent = heldCount > 0 ? heldCount + (heldCount === 1 ? ' stock held' : ' stocks held') + ' on Base. Live on-chain balance.' : 'Fractions of real companies on Base. Priced on chain.';
    if (sellBtn) sellBtn.disabled = !(heldCount > 0);
  };
  const hBuy = root.querySelector('#stk-hbuy');
  const hSell = root.querySelector('#stk-hsell');
  if (hBuy) hBuy.addEventListener('click', () => { const b = root.querySelector('#tok #tkbuy'); if (b) b.click(); else showTab('market'); });
  if (hSell) hSell.addEventListener('click', () => { const b = root.querySelector('#tok #tksell'); if (b) b.click(); });
  void fmt2;

  // Fire Market, Holdings, Positions, and Trades in parallel so #stocks and Back never block or lag.
  api('/api/stocks/positions').then((posData) => {
    if (!root.isConnected) return;
    const market = posData && posData.market ? posData.market : null;
    if (chip) { const c = marketChip(market); chip.textContent = c.text; chip.dataset.s = c.state; }
    const positionsMap = {};
    if (posData && Array.isArray(posData.positions)) {
      for (const p of posData.positions) positionsMap[String(p.symbol || '').toUpperCase()] = p;
    }
    mountTokens(root, session, { headline: 'Holdings', positions: positionsMap, onRowClick: (sym) => go('stocks/' + sym), onSummary: paintHero });
  }).catch(() => {
    if (root.isConnected) mountTokens(root, session, { headline: 'Holdings', onRowClick: (sym) => go('stocks/' + sym), onSummary: paintHero });
  });

  const box = root.querySelector('#mk');
  const paint = (rows) => {
    box.innerHTML = rows.length ? rows.map((t) => {
      const up = Number(t.changePct) > 0;
      return '<button class="stk-row" type="button" data-sym="' + esc(t.symbol) + '">'
        + (t.logo ? '<span class="tk-mono tk-mono--img"><img class="tk-logo" src="' + esc(t.logo) + '" alt="" width="20" height="20" loading="lazy" decoding="async"></span>' : '<span class="tk-mono" aria-hidden="true">' + esc(String(t.symbol).replace(/c$/, '').slice(0, 3)) + '</span>')
        + '<span class="stk-id"><b>' + esc(t.symbol) + '</b><small>' + esc(t.name) + '</small></span>'
        + sparkSvg(t.points, up)
        + '<span class="stk-px"><b>' + esc(Number(t.priceUsd) > 0 ? money(t.priceUsd) : '-') + '</b>' + changePill(t.changePct) + '</span>'
        + '</button>';
    }).join('') : '<p class="note" style="margin:6px 2px">Live prices are not available right now.</p>';
  };
  const load = async () => {
    try {
      const [o, s] = await Promise.all([api('/api/tokens'), api('/api/stocks/sparks')]);
      if (!root.isConnected || !o || !o.enabled) return;
      const sp = (s && s.sparks) || {};
      paint((o.tokens || []).filter((t) => !t.test).map((t) => Object.assign({}, t, sp[t.symbol] || {})).sort((a, b) => String(a.symbol).localeCompare(String(b.symbol))));
    } catch (e) { if (box.isConnected) box.innerHTML = '<p class="err" style="margin:6px 2px">' + esc(errorText(e)) + '</p>'; }
  };
  const ord = root.querySelector('#ord');
  const ordn = root.querySelector('#ordn');
  let orderRows = [];
  const openTradeModal = (t) => {
    const sell = t.direction === 'sell';
    const amt = t.usdMicro == null ? '-' : (sell ? '+' : '-') + money(Number(t.usdMicro) / 1e6);
    const px = t.priceUsd != null && Number(t.priceUsd) > 0 ? money(t.priceUsd) : '-';
    const hash = String(t.txHash || t.buyTx || t.buy_tx || '');
    const isHash = /^0x[0-9a-f]{64}$/i.test(hash);
    const row = (l, v) => '<div class="r"><span>' + esc(l) + '</span><b>' + v + '</b></div>';
    const s = sheet('<div class="rv">'
      + '<div class="dh"><h2>' + (sell ? 'Sold ' : 'Bought ') + esc(t.symbol) + '</h2><span class="stk-ord-side ' + (sell ? 'is-sell' : 'is-buy') + '">' + (sell ? 'Sell' : 'Buy') + '</span></div>'
      + '<p class="act-amt' + (sell ? ' in' : '') + '">' + esc(amt) + '</p>'
      + '<div class="card rv-rows"><div class="rows">'
      + row('Quantity', esc(unitsText(t.qty, t.decimals) + ' ' + t.symbol))
      + row('Execution price', esc(px))
      + row('When', esc(fmtDateTime(t.createdAt)) + ' <span class="muted">(' + esc(timeAgo(t.createdAt)) + ')</span>')
      + row('Network', 'Base')
      + (isHash ? row('Transaction', '<a href="https://basescan.org/tx/' + esc(hash) + '" target="_blank" rel="noopener">' + esc(hash.slice(0, 8) + '…' + hash.slice(-6)) + '</a>') : '')
      + '</div></div>'
      + '<button class="btn block mint" id="td-go" type="button" style="margin-top:12px">Open ' + esc(t.symbol) + ' chart</button>'
      + (isHash ? '<a class="btn block ghost" href="https://basescan.org/tx/' + esc(hash) + '" target="_blank" rel="noopener" style="margin-top:8px">View on Basescan</a>' : '')
      + (isHash ? '<button class="btn block ghost" id="td-cp" type="button" style="margin-top:8px">Copy transaction hash</button>' : '')
      + '<button class="btn block ghost" id="td-cl" type="button" style="margin-top:8px">Close</button>'
      + '</div>', { label: 'Trade details', cls: 'rvback' });
    s.el.querySelector('#td-go').addEventListener('click', () => { s.close(); go('stocks/' + t.symbol); });
    const cp = s.el.querySelector('#td-cp');
    if (cp) cp.addEventListener('click', async () => { if (await copy(hash)) toast({ title: 'Transaction hash copied', ms: 2000 }); });
    s.el.querySelector('#td-cl').addEventListener('click', s.close);
  };
  const loadOrders = async () => {
    let o = null;
    try { o = await api('/api/stocks/orders?limit=30'); } catch (e) { if (ord.isConnected) ord.innerHTML = '<p class="err" style="margin:8px 2px">' + esc(errorText(e)) + '</p>'; return; }
    if (!ord.isConnected) return;
    orderRows = (o && o.orders) || [];
    if (ordn) ordn.textContent = orderRows.length ? orderRows.length + (o.next ? '+' : '') + ' trade' + (orderRows.length === 1 && !o.next ? '' : 's') : '';
    ord.innerHTML = orderRows.length ? orderRows.map((t, i) => {
      const sell = t.direction === 'sell';
      return '<button class="stk-ord" type="button" data-oidx="' + i + '">'
        + '<span class="stk-ord-side ' + (sell ? 'is-sell' : 'is-buy') + '">' + (sell ? 'Sold' : 'Bought') + '</span>'
        + '<span class="stk-id"><b>' + esc(unitsText(t.qty, t.decimals)) + ' ' + esc(t.symbol) + '</b><small>' + esc(timeAgo(t.createdAt)) + '</small></span>'
        + '<span class="stk-px"><b>' + (t.usdMicro == null ? '-' : (sell ? '+' : '-') + esc(money(Number(t.usdMicro) / 1e6))) + '</b></span>'
        + '</button>';
    }).join('') : '<p class="note" style="margin:8px 2px">No trades yet. A buy or a sale shows here, whichever stock it was in.</p>';
  };
  loadOrders();
  ord.addEventListener('click', (ev) => { const b = ev.target.closest('[data-oidx]'); if (b && orderRows[Number(b.dataset.oidx)]) openTradeModal(orderRows[Number(b.dataset.oidx)]); });

  load();
  box.addEventListener('click', (ev) => { const b = ev.target.closest('[data-sym]'); if (b) go('stocks/' + b.dataset.sym); });

  // A trade made on the detail page shows in the holdings behind it, so the list keeps up too.
  stopLive();
  let again = null;
  liveHandler = (ev) => {
    const t = ev.detail && ev.detail.type;
    if (t !== 'stock_bought' && t !== 'stock_sold') return;
    clearTimeout(again);
    again = setTimeout(() => {
      if (!root.isConnected || !root.querySelector('#mk')) return;
      if (session) mountTokens(root, session, { headline: 'Holdings', onSummary: paintHero });
      load();
      loadOrders();
    }, 400);
  };
  document.addEventListener('dovi:notification', liveHandler);
}

async function renderOne(root, session, { go, symbol }) {
  root.innerHTML = '<div class="page stkd"><div class="stk-back"><button class="btn sm ghost" id="sback" type="button">' + icon('back', 15) + ' Stocks</button></div><div class="skeleton" style="height:120px"></div></div>';
  const back = root.querySelector('#sback');
  if (back) back.addEventListener('click', () => go('stocks'));

  let range = '1D';
  let d = null;
  try { d = await api('/api/stocks/' + encodeURIComponent(symbol) + '?range=' + range); } catch (e) { d = null; }
  if (!root.isConnected) return;
  if (!d || !d.ok) {
    root.innerHTML = '<div class="page stkd"><div class="stk-back"><button class="btn sm ghost" id="sback" type="button">' + icon('back', 15) + ' Stocks</button></div><div class="empty"><h3>That stock could not be loaded</h3><p>' + esc(d && d.error === 'unknown_token' ? 'It is not one of the tickers here.' : 'Try again in a moment.') + '</p></div></div>';
    const b = root.querySelector('#sback'); if (b) b.addEventListener('click', () => go('stocks'));
    return;
  }

  const up = Number(d.series && d.series.changePct) >= 0;
  const c = marketChip(d.market);

  root.innerHTML = '<div class="page stkd">'
    + '<div class="stk-back"><button class="btn sm ghost" id="sback" type="button">' + icon('back', 15) + ' Stocks</button><span class="chip stk-mkt" data-s="' + esc(c.state) + '">' + esc(c.text) + '</span></div>'
    + '<div class="stk-top">'
    + (d.logo ? '<span class="tk-mono tk-mono--img stk-logo"><img class="tk-logo" src="' + esc(d.logo) + '" alt="" width="26" height="26"></span>' : '<span class="tk-mono stk-logo" aria-hidden="true">' + esc(String(d.symbol).replace(/c$/, '').slice(0, 3)) + '</span>')
    + '<div class="stk-name"><h1>' + esc(d.symbol) + '</h1><p>' + esc(d.name) + '</p></div>'
    + '<div class="stk-quote"><b id="spx">' + (d.priceUsd == null ? '-' : money(d.priceUsd)) + '</b><div id="schg">' + changePill(d.series && d.series.changePct) + '</div></div>'
    + '</div>'
    + '<section class="card stkc" aria-label="' + esc(d.symbol) + ' price chart">'
    + '<div class="stkc-h"><span>Definitive price, oracle</span>' + (d.priceStale ? '<span class="chip stk-stale">Feed quiet</span>' : '') + '</div>'
    + '<div class="stkc-body" id="sbody">' + chartSvg(d.series && d.series.points, up) + '</div>'
    + '<div class="stkc-axis" id="saxis"></div>'
    + '<div class="stkc-ranges" role="group" aria-label="Range">' + RANGES.map((r) => '<button type="button" class="stk-r' + (r === range ? ' on' : '') + '" data-r="' + r + '" aria-pressed="' + (r === range) + '">' + r + '</button>').join('') + '</div>'
    + '<p class="sr-only" id="sdesc"></p>'
    + '</section>'
    + '<div class="stk-acts"><button class="btn mint" id="sbuys" type="button">Buy</button><button class="btn ghost" id="ssells" type="button"' + (d.position ? '' : ' disabled') + '>Sell</button></div>'
    + '<p class="stk-why" id="swhy"' + (d.position ? ' hidden' : '') + '>Sell turns on once you hold ' + esc(d.symbol) + '.</p>'
    + '<section class="card stk-onchain" aria-label="On-chain price" id="ocon">'
    + onchainHtml(d)
    + '</section>'
    + '<div class="stkc-tabs" role="tablist" aria-label="Stock detail">' + [['perf', 'Performance'], ['act', 'Activity'], ['mk', 'Market']].map(([k, l], i) => '<button type="button" role="tab" class="stk-tab" data-t="' + k + '" aria-selected="' + (i === 0) + '">' + l + '</button>').join('') + '</div>'
    + '<div id="spanel" class="stk-panel"></div>'
    + '<p class="stk-fine">' + esc(d.symbol) + ' is a tokenized stock on Base. It tracks the share price, is not a share, and carries no voting rights.</p>'
    + '</div>';

  const backB = root.querySelector('#sback'); if (backB) backB.addEventListener('click', () => go('stocks'));

  const axis = () => {
    const pts = (d.series && d.series.points) || [];
    const el = root.querySelector('#saxis'); const desc = root.querySelector('#sdesc');
    if (!el) return;
    // When the feed had no rounds inside the window the line had to reach further back, so the
    // span is stated rather than passed off as the pill that was pressed.
    const wide = d.series && d.series.covered === false;
    const name = wide ? 'last ' + pts.length + ' updates, not just ' + (d.series.range || range) : (d.series.range || range);
    el.innerHTML = pts.length ? '<span>' + esc(timeAgo(pts[0].t)) + '</span><span>' + esc(money(pts[pts.length - 1].p)) + '</span><span>' + esc(timeAgo(pts[pts.length - 1].t)) + '</span>' + (wide ? '<span class="stk-wide">' + esc(name) + '</span>' : '') : '<span>No history for this range yet</span>';
    if (desc) desc.textContent = pts.length ? 'Price from ' + money(pts[0].p) + ' to ' + money(pts[pts.length - 1].p) + ' over the ' + name + '.' : 'No history for this range yet.';
  };
  axis();

  const redraw = () => {
    const body = root.querySelector('#sbody'); if (!body) return;
    const pct = d.series && d.series.changePct;
    body.innerHTML = chartSvg(d.series && d.series.points, Number(pct) >= 0);
    const chg = root.querySelector('#schg'); if (chg) chg.innerHTML = changePill(pct);
    axis();
  };

  root.querySelectorAll('.stk-r').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.r === range) return;
    range = b.dataset.r;
    root.querySelectorAll('.stk-r').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    const body = root.querySelector('#sbody'); if (body) body.classList.add('busy');
    try {
      const r = await api('/api/stocks/' + encodeURIComponent(d.symbol) + '?range=' + range);
      if (r && r.ok && root.isConnected) { d.series = r.series; redraw(); }
    } catch {
      // The old line stays, so the pressed pill goes back to what is actually drawn rather than
      // claiming a range the chart beside it is not showing.
      if (d.series && d.series.range) {
        range = d.series.range;
        root.querySelectorAll('.stk-r').forEach((x) => { x.classList.toggle('on', x.dataset.r === range); x.setAttribute('aria-pressed', String(x.dataset.r === range)); });
      }
    }
    finally { if (body) body.classList.remove('busy'); }
  }));

  // Performance / Activity / Market
  const panel = root.querySelector('#spanel');
  let current = 'perf';
  const tab = (which) => {
    current = which;
    root.querySelectorAll('.stk-tab').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.t === which)));
    if (which === 'perf') {
      const p = d.position;
      panel.innerHTML = p
        ? '<div class="card"><div class="rows">'
          + '<div class="r"><span>You hold</span><b>' + esc(unitsText(p.qty, d.decimals)) + ' ' + esc(d.symbol) + '</b></div>'
          + '<div class="r"><span>Worth now</span><b>' + (p.valueMicro == null ? '-' : esc(money(Number(p.valueMicro) / 1e6))) + '</b></div>'
          + '<div class="r"><span>Cost basis</span><b>' + (p.costMicro == null ? '-' : esc(money(Number(p.costMicro) / 1e6))) + '</b></div>'
          + '<div class="r"><span>Unrealised</span><b>' + (p.pnlMicro == null ? '-' : (Number(p.pnlMicro) > 0 ? '+' : Number(p.pnlMicro) < 0 ? '-' : '') + esc(money(Math.abs(Number(p.pnlMicro)) / 1e6))) + '</b></div>'
          + '<div class="r"><span>Realised so far</span><b>' + (p.realizedMicro == null ? '-' : (Number(p.realizedMicro) > 0 ? '+' : Number(p.realizedMicro) < 0 ? '-' : '') + esc(money(Math.abs(Number(p.realizedMicro)) / 1e6))) + '</b></div>'
          + '</div><p class="note" style="margin:8px 2px 0">Cost is what the units still held actually cost. A sale takes its share of it, so an exit realises a result and does not reprice what is left.</p></div>'
        : '<div class="empty"><h3>You do not hold ' + esc(d.symbol) + '</h3><p>Buy a fraction and this fills in.</p><button class="btn mint" id="pempty" type="button">Buy ' + esc(d.symbol) + '</button></div>';
      const pe = panel.querySelector('#pempty'); if (pe) pe.addEventListener('click', buy);
      return;
    }
    if (which === 'act') {
      const rows = d.activity || [];
      panel.innerHTML = rows.length ? '<div class="card"><div class="rows">' + rows.map((a) => '<div class="r"><span>' + (a.direction === 'sell' ? 'Sold' : 'Bought') + ' ' + esc(unitsText(a.qty, a.decimals)) + ' ' + esc(d.symbol) + '</span><b>' + (a.usd_micro == null ? '-' : (a.direction === 'sell' ? '+' : '') + esc(usd(a.usd_micro))) + '</b><small class="stk-when">' + esc(timeAgo(a.created_at)) + '</small></div>').join('') + '</div></div>'
        : '<div class="empty"><h3>No trades in ' + esc(d.symbol) + ' yet</h3><p>Every buy and sell you make lands here, newest first.</p></div>';
      return;
    }
    panel.innerHTML = '<div class="card"><div class="rows">'
      + '<div class="r"><span>Session</span><b>' + esc(c.text) + '</b></div>'
      + '<div class="r"><span>Definitive price</span><b>' + (d.priceUsd == null ? '-' : esc(money(d.priceUsd))) + '</b></div>'
      + '<div class="r"><span>On-chain price</span><b>' + (d.onchain ? esc(money(d.onchain.priceUsd)) : 'no route') + '</b></div>'
      + '<div class="r"><span>Oracle updated</span><b>' + esc(timeAgo(d.priceAt)) + '</b></div>'
      + '<div class="r"><span>Network</span><b>Base</b></div>'
      + '</div><p class="note" style="margin:8px 2px 0">The oracle is the reference price. The pool moves on its own, which is why the quote on the trade screen is the one that decides your fill.</p></div>';
  };
  root.querySelectorAll('.stk-tab').forEach((b) => b.addEventListener('click', () => tab(b.dataset.t)));
  tab('perf');

  /* The screen redraws itself from the chain. A fill is booked server side and announced, and the
     page is the thing being looked at, so it is the thing that has to catch up: the quote, the
     chart, the position, the trade rows and the sell button, still on the tab that is open. */
  let again = null;
  const live = async () => {
    if (!root.isConnected || !root.querySelector('#spx')) return;
    let r = null;
    try { r = await api('/api/stocks/' + encodeURIComponent(symbol) + '?range=' + encodeURIComponent(range)); } catch { return; }
    if (!r || !r.ok || !root.isConnected || !root.querySelector('#spx')) return;
    d = r;
    const px = root.querySelector('#spx'); if (px) px.textContent = d.priceUsd == null ? '-' : money(d.priceUsd);
    const chg = root.querySelector('#schg'); if (chg) chg.innerHTML = changePill(d.series && d.series.changePct);
    const body = root.querySelector('#sbody'); if (body) body.innerHTML = chartSvg(d.series && d.series.points, Number(d.series && d.series.changePct) >= 0);
    axis();
    const oc = root.querySelector('#ocon'); if (oc) oc.innerHTML = onchainHtml(d);
    const sb = root.querySelector('#ssells');
    if (sb) {
      sb.disabled = !d.position;
      if (d.position) sb.onclick = sell; else sb.onclick = null;
    }
    const why = root.querySelector('#swhy'); if (why) why.hidden = !!d.position;
    tab(current);
  };
  // A burst of notices (a buy and its confirmation) collapses into one redraw.
  const scheduled = () => { clearTimeout(again); again = setTimeout(live, 250); };

  const list = [{ symbol: d.symbol, name: d.name, priceUsd: d.priceUsd, decimals: d.decimals }];
  function buy() {
    openStockBuy(session, list, () => { toast({ title: 'Bought', body: 'Refreshing your position.', ms: 1800 }); live(); });
  }
  function sell() {
    if (!d.position) return;
    openStockSell(session, [{ symbol: d.symbol, name: d.name, decimals: d.decimals, units: d.position.qty }], () => { toast({ title: 'Sold', body: 'Refreshing your position.', ms: 1800 }); live(); });
  }
  root.querySelector('#sbuys').addEventListener('click', buy);
  const sellB = root.querySelector('#ssells'); if (sellB && d.position) sellB.addEventListener('click', sell);

  stopLive();
  liveHandler = (ev) => {
    const t = ev.detail && ev.detail.type;
    if (t === 'stock_bought' || t === 'stock_sold') scheduled();
  };
  document.addEventListener('dovi:notification', liveHandler);
}
