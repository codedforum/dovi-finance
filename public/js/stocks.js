import { api } from './api.js?v=22c82d45fc';
import { esc, timeAgo, usd, fmtDateTime } from './format.js?v=22c82d45fc';
import { mountTokens, openStockBuy, openStockSell, openTokenSend } from './tokens.js?v=22c82d45fc';
import { openAddMoney } from './addmoney.js?v=22c82d45fc';
import { icon } from './icons.js?v=22c82d45fc';
import { toast, sheet, copy } from './ui.js?v=22c82d45fc';

/* Stocks as their own destination. They were buried inside the dollar balance card, which meant the
   only way to a share was to scroll past everything else, and an empty wallet saw no card at all.

   The list opens one stock, and that screen charts it. The line is drawn from the oracle's own
   published rounds, which is the same number the quote and the cost basis use, so the chart can
   never disagree with the trade beside it. The pool price is shown next to it and labelled, because
   the pool is what actually fills the order and the two are not always the same number. */

const LABEL = { open: 'Market open', pre: 'Pre-market', post: 'After hours', closed: 'Market closed' };
const RANGES = ['1H', '4H', '1D', '7D', '1M', 'ALL'];
const STK_TABS = [['market', 'Market'], ['holdings', 'Holdings'], ['trades', 'Trades']];
const FILTERS = [['all', 'All'], ['gainers', 'Gainers'], ['movers', 'Movers'], ['held', 'Held'], ['price', 'Price']];
const TRADE_FILTERS = [['all', 'All'], ['buy', 'Buys'], ['sell', 'Sells']];

let liveHandler = null;
let pollTimer = null;
let listCache = null;

function stopPoll() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}

function stopLive() {
  if (liveHandler) document.removeEventListener('dovi:notification', liveHandler);
  liveHandler = null;
  stopPoll();
}

const money = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const unitsText = (q, d) => (Number(q) / 10 ** Number(d || 8)).toLocaleString('en-US', { maximumFractionDigits: 8 });
const numOf = (v) => Number(String(v == null ? '' : v).replace(/,/g, ''));

function logoMark(logo, symbol, extraCls = '') {
  if (logo) {
    return '<span class="tk-mono tk-mono--img ' + extraCls + '"><img class="tk-logo" src="' + esc(logo) + '" alt="" width="20" height="20" loading="lazy" decoding="async"></span>';
  }
  return '<span class="tk-mono ' + extraCls + '" aria-hidden="true">' + esc(String(symbol || '').replace(/c$/, '').slice(0, 3)) + '</span>';
}

function marketChip(market) {
  if (!market) return { text: 'Base on-chain 24/7', state: 'ok' };
  if (market.tradable && market.marketStatus === 'closed') return { text: 'Trades 24h', state: 'ok' };
  return { text: LABEL[market.marketStatus] || 'Base on-chain 24/7', state: market.tradable === false ? 'closed' : 'ok' };
}

function pnlText(micro, costMicro = null) {
  if (micro == null || !Number.isFinite(Number(micro))) return '-';
  const n = Number(micro) / 1e6;
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  const base = sign + money(Math.abs(n));
  if (costMicro != null && Number(costMicro) > 0) {
    const pct = (Number(micro) / Number(costMicro)) * 100;
    if (Number.isFinite(pct)) {
      const psign = pct > 0 ? '+' : '';
      return base + ' (' + psign + pct.toFixed(2) + '%)';
    }
  }
  return base;
}

function openTradeModal(raw, go) {
  const sell = raw.direction === 'sell';
  const usdMicro = raw.usdMicro != null ? raw.usdMicro : raw.usd_micro;
  const priceUsd = raw.priceUsd != null ? raw.priceUsd : raw.price_usd;
  const createdAt = raw.createdAt != null ? raw.createdAt : raw.created_at;
  const amt = usdMicro == null ? '-' : (sell ? '+' : '-') + money(Number(usdMicro) / 1e6);
  const px = priceUsd != null && Number(priceUsd) > 0 ? money(priceUsd) : '-';
  const hash = String(raw.txHash || raw.buyTx || raw.buy_tx || '');
  const isHash = /^0x[0-9a-f]{64}$/i.test(hash);
  const row = (l, v) => '<div class="r"><span>' + esc(l) + '</span><b>' + v + '</b></div>';
  const s = sheet('<div class="rv">'
    + '<div class="dh"><h2>' + (sell ? 'Sold ' : 'Bought ') + esc(raw.symbol) + '</h2><span class="stk-ord-side ' + (sell ? 'is-sell' : 'is-buy') + '">' + (sell ? 'Sell' : 'Buy') + '</span></div>'
    + '<p class="act-amt' + (sell ? ' in' : '') + '">' + esc(amt) + '</p>'
    + '<div class="card rv-rows"><div class="rows">'
    + row('Quantity', esc(unitsText(raw.qty, raw.decimals) + ' ' + raw.symbol))
    + row('Execution price', esc(px))
    + row('When', esc(fmtDateTime(createdAt)) + ' <span class="muted">(' + esc(timeAgo(createdAt)) + ')</span>')
    + row('Network', 'Base')
    + (isHash ? row('Transaction', '<a href="https://basescan.org/tx/' + esc(hash) + '" target="_blank" rel="noopener">' + esc(hash.slice(0, 8) + '...' + hash.slice(-6)) + '</a>') : '')
    + '</div></div>'
    + '<button class="btn block mint" id="td-go" type="button" style="margin-top:12px">Open ' + esc(raw.symbol) + ' chart</button>'
    + (isHash ? '<a class="btn block ghost" href="https://basescan.org/tx/' + esc(hash) + '" target="_blank" rel="noopener" style="margin-top:8px">View on Basescan</a>' : '')
    + (isHash ? '<button class="btn block ghost" id="td-cp" type="button" style="margin-top:8px">Copy transaction hash</button>' : '')
    + '<button class="btn block ghost" id="td-cl" type="button" style="margin-top:8px">Close</button>'
    + '</div>', { label: 'Trade details', cls: 'rvback' });
  s.el.querySelector('#td-go').addEventListener('click', () => { s.close(); go('stocks/' + raw.symbol); });
  const cp = s.el.querySelector('#td-cp');
  if (cp) cp.addEventListener('click', async () => { if (await copy(hash)) toast({ title: 'Transaction hash copied', ms: 2000 }); });
  s.el.querySelector('#td-cl').addEventListener('click', s.close);
}

/* The on-chain card, drawn from one place so a refresh can redraw it without touching the rest. */
function onchainHtml(d) {
  return '<div class="stk-oc-h"><span>On-chain price</span><span class="stk-oc-v">' + (d.onchain ? money(d.onchain.priceUsd) : 'no route') + '</span></div>'
    + (d.onchain ? '<dl class="rows"><div class="r"><dt>Difference to the oracle</dt><dd><b>' + (d.deltaBps == null ? '-' : (d.deltaBps > 0 ? '+' : '') + d.deltaBps + ' bps') + '</b></dd></div><div class="r"><dt>Quoted on</dt><dd><b>' + esc(d.onchain.venue === 'uniswap' ? 'Uniswap v3' : 'Aerodrome') + (d.onchain.hopsCount > 1 ? ', ' + d.onchain.hopsCount + ' pools' : '') + '</b></dd></div><div class="r"><dt>Size quoted</dt><dd><b>' + esc(money(d.onchain.probeUsd)) + '</b></dd></div><div class="r"><dt>Price impact</dt><dd><b>' + (d.onchain.impactPct == null ? '-' : esc(d.onchain.impactPct) + '%') + '</b></dd></div></dl>' : '<p class="note" style="margin:8px 2px 0">The pool is not answering for this size right now.</p>')
    + '<p class="note" style="margin:8px 2px 0">The oracle is what the chart and your cost basis use. The pool is what fills the trade, so the two differ a little.</p>';
}

/* A close line and its fill plus optional hover/touch crosshair overlay. */
function chartSvg(points, up) {
  if (!points || points.length < 2) return '';
  const w = 100; const h = 46; const pad = 2;
  const ps = points.map((p) => Number(p.p)).filter((n) => Number.isFinite(n));
  let lo = Math.min(...ps); let hi = Math.max(...ps);
  if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
  const span = hi - lo;
  const x = (i) => pad + (i / (points.length - 1)) * (w - pad * 2);
  const y = (v) => pad + (1 - (v - lo) / span) * (h - pad * 2);
  const line = points.map((p, i) => (i ? 'L' : 'M') + x(i).toFixed(2) + ' ' + y(Number(p.p)).toFixed(2)).join(' ');
  const area = line + ' L' + (w - pad) + ' ' + h + ' L' + pad + ' ' + h + ' Z';
  const last = points[points.length - 1];
  const lx = x(points.length - 1).toFixed(2);
  const ly = y(Number(last.p)).toFixed(2);
  return '<svg class="stkc-svg' + (up ? ' up' : ' down') + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true" focusable="false">'
    + '<defs><linearGradient id="stkg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>'
    + '<path class="stkc-area" d="' + area + '" fill="url(#stkg)"/>'
    + '<path class="stkc-line" d="' + line + '" vector-effect="non-scaling-stroke"/>'
    + '<circle class="stkc-pulse" cx="' + lx + '" cy="' + ly + '" r="3.4" vector-effect="non-scaling-stroke"/>'
    + '<circle class="stkc-dot" cx="' + lx + '" cy="' + ly + '" r="1.7" vector-effect="non-scaling-stroke"/>'
    + '<line class="stkc-cross" id="scross" x1="0" x2="0" y1="0" y2="' + h + '" vector-effect="non-scaling-stroke" hidden/>'
    + '<circle class="stkc-sdot" id="ssdot" cx="0" cy="0" r="2.2" vector-effect="non-scaling-stroke" hidden/>'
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
  const arrow = n > 0 ? '+ ' : n < 0 ? '' : '';
  return '<span class="stk-chg ' + (n > 0 ? 'up' : n < 0 ? 'down' : 'flat') + '">' + (n > 0 ? '+' : '') + n.toFixed(2) + '%</span>';
}

export async function renderStocks(root, session, { go, arg } = {}) {
  const symbol = String(arg || '').trim();
  if (symbol && !STK_TABS.some((t) => t[0] === symbol)) return renderOne(root, session, { go, symbol });
  return renderList(root, session, { go, tab: symbol || null });
}

async function renderList(root, session, { go, tab = null }) {
  let open = STK_TABS.some((t) => t[0] === tab) ? tab : 'market';
  let searchQ = '';
  let marketFilter = 'all';
  let tradeFilter = 'all';
  let prevPrices = new Map();

  const state = {
    rows: [],
    bySymbol: {},
    sendable: [],
    heldUnits: [],
    heldMap: {},
    positions: {},
    orders: [],
    ordersHasMore: false,
    balMicro: null,
    fetchedAt: 0,
    loading: false,
  };

  root.innerHTML = [
    '<div class="page stk">',
    '<section class="hero-card hero-card--pro stk-hero" aria-label="Stocks portfolio">',
    '<div class="hc-aurora" aria-hidden="true"></div>',
    '<div class="lbl"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Stocks portfolio</span><div class="stk-hero-r"><button class="stk-refbtn" id="stk-ref" type="button" aria-label="Refresh live prices" title="Refresh prices">&#8635;</button><span class="chip stk-mkt" id="mkt" role="status">Live 24/7</span></div></div>',
    '<div class="stk-bal-row"><div class="bal" id="stk-total"><span class="bal-cur">$</span><span class="bal-w">0</span><span class="bal-f">.00</span></div><span class="stk-pnl" id="stk-pnl" hidden></span></div>',
    '<div class="sub" id="stk-sub">Fractions of real companies on Base. Priced on chain.</div>',
    '<div class="hc-split">',
    '<button class="hc-pill" id="stk-bp" type="button"><span class="hc-pk">Buying power</span><span class="hc-pv" id="stk-bp-v">Checking USDC</span></button>',
    '<div class="hc-pill hc-pill--stk" id="stk-feed"><span class="hc-pk">Live market</span><span class="hc-pv" id="stk-feed-v">Base Mainnet</span></div>',
    '</div>',
    '<div class="stk-hero-acts stk-hero-acts--3">',
    '<button class="btn mint" id="stk-hbuy" type="button">Buy stock</button>',
    '<button class="btn ghost stk-hsell" id="stk-hsell" type="button" disabled>Sell</button>',
    '<button class="btn ghost stk-hsell" id="stk-hsend" type="button" disabled>Send stock</button>',
    '</div>',
    '</section>',
    '<div class="stk-tabs" role="tablist" aria-label="Stocks">' + STK_TABS.map((t) => '<button class="stk-tab" type="button" role="tab" data-st="' + t[0] + '" aria-selected="' + (t[0] === open) + '" id="stk-t-' + t[0] + '" aria-controls="stk-p-' + t[0] + '">' + t[1] + '<span class="stk-tcnt" id="cnt-' + t[0] + '" hidden></span></button>').join('') + '</div>',
    '<section role="tabpanel" id="stk-p-holdings" aria-labelledby="stk-t-holdings"' + (open === 'holdings' ? '' : ' hidden') + '><div id="tok"></div></section>',
    '<section role="tabpanel" id="stk-p-trades" aria-labelledby="stk-t-trades"' + (open === 'trades' ? '' : ' hidden') + '>',
    '<div class="stk-tr-kpis" id="stk-tr-kpis" hidden></div>',
    '<div class="stk-fchips" id="stk-tf" role="group" aria-label="Filter trades">' + TRADE_FILTERS.map(([k, l]) => '<button type="button" class="stk-fchip" data-tf="' + k + '" aria-pressed="' + (k === tradeFilter) + '">' + l + '</button>').join('') + '</div>',
    '<h2 class="sec" style="display:flex;justify-content:space-between;align-items:baseline"><span>Every trade</span><span class="stk-hint" id="ordn"></span></h2>',
    '<div class="card stk-orders" id="ord"><p class="note" style="margin:8px 2px">Loading your trades...</p></div>',
    '</section>',
    '<section role="tabpanel" id="stk-p-market" aria-labelledby="stk-t-market"' + (open === 'market' ? '' : ' hidden') + '>',
    '<div id="stk-movers-wrap" hidden><h2 class="sec" style="display:flex;justify-content:space-between;align-items:baseline"><span>Top movers</span><span class="stk-hint">24h change</span></h2><div class="stk-movers" id="stk-movers"></div></div>',
    '<div class="stk-toolbar">',
    '<div class="stk-search"><svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16.5 16.5L21 21" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg><input id="stk-q" type="search" placeholder="Search ticker or company..." autocomplete="off" aria-label="Search stocks"><button type="button" class="stk-qclr" id="stk-qclr" aria-label="Clear search" hidden>&times;</button></div>',
    '<div class="stk-fchips" id="stk-fc" role="group" aria-label="Filter market">' + FILTERS.map(([k, l]) => '<button type="button" class="stk-fchip" data-f="' + k + '" aria-pressed="' + (k === marketFilter) + '">' + l + '</button>').join('') + '</div>',
    '</div>',
    '<h2 class="sec" style="display:flex;justify-content:space-between;align-items:baseline"><span id="stk-mk-h">Market</span><span class="stk-hint" id="stk-mk-c">Last 24 hours</span></h2>',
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

  const showTab = (name, push = true) => {
    open = name;
    root.querySelectorAll('.stk-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.st === name)));
    for (const [k] of STK_TABS) {
      const pane = root.querySelector('#stk-p-' + k);
      if (pane) pane.hidden = k !== name;
    }
    if (push && location.hash !== '#stocks/' + name) history.replaceState(null, '', '#stocks/' + name);
  };
  root.querySelectorAll('.stk-tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.st)));

  const setCount = (id, val) => {
    const el = root.querySelector('#cnt-' + id);
    if (!el) return;
    if (val > 0) { el.textContent = String(val); el.hidden = false; }
    else { el.textContent = ''; el.hidden = true; }
  };

  const paintHero = ({ totalUsd, heldCount, totalCostMicro, totalPnlMicro }) => {
    const tEl = root.querySelector('#stk-total');
    const pEl = root.querySelector('#stk-pnl');
    const sEl = root.querySelector('#stk-sub');
    const sellBtn = root.querySelector('#stk-hsell');
    const sendBtn = root.querySelector('#stk-hsend');
    if (tEl) {
      const s = (Number(totalUsd) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
      const [w, f = '00'] = s.split('.');
      tEl.innerHTML = '<span class="bal-cur">$</span><span class="bal-w">' + w + '</span><span class="bal-f">.' + f + '</span>';
    }
    if (pEl) {
      if (totalPnlMicro != null && totalCostMicro != null && Number(totalCostMicro) > 0 && heldCount > 0) {
        const up = Number(totalPnlMicro) > 0;
        const dn = Number(totalPnlMicro) < 0;
        pEl.className = 'stk-pnl ' + (up ? 'up' : dn ? 'down' : 'flat');
        pEl.textContent = pnlText(totalPnlMicro, totalCostMicro);
        pEl.hidden = false;
      } else {
        pEl.hidden = true;
      }
    }
    if (sEl) {
      const upd = state.fetchedAt ? ' | Updated ' + timeAgo(Math.floor(state.fetchedAt / 1000)) : '';
      sEl.textContent = (heldCount > 0 ? heldCount + (heldCount === 1 ? ' stock held' : ' stocks held') + ' on Base' : 'Fractions of real companies on Base') + upd;
    }
    if (sellBtn) sellBtn.disabled = !(heldCount > 0);
    if (sendBtn) sendBtn.disabled = !(heldCount > 0);
    setCount('holdings', heldCount);
  };

  const paintMovers = () => {
    const wrap = root.querySelector('#stk-movers-wrap');
    const box = root.querySelector('#stk-movers');
    if (!wrap || !box) return;
    const ranked = state.rows
      .filter((t) => Number(t.priceUsd) > 0 && t.changePct != null && Number.isFinite(Number(t.changePct)))
      .slice()
      .sort((a, b) => Math.abs(Number(b.changePct)) - Math.abs(Number(a.changePct)))
      .slice(0, 3);
    if (!ranked.length) { wrap.hidden = true; return; }
    wrap.hidden = false;
    box.innerHTML = ranked.map((t) => {
      const up = Number(t.changePct) >= 0;
      return '<button class="stk-mcard" type="button" data-sym="' + esc(t.symbol) + '">'
        + '<div class="stk-mcard-top">' + logoMark(t.logo, t.symbol) + '<div class="stk-mcard-id"><b>' + esc(t.symbol) + '</b><small>' + esc(t.name) + '</small></div></div>'
        + '<div class="stk-mcard-mid">' + sparkSvg(t.points, up) + changePill(t.changePct) + '</div>'
        + '<div class="stk-mcard-px">' + esc(money(t.priceUsd)) + '</div>'
        + '</button>';
    }).join('');
  };

  const paintMarket = (animateTicks = false) => {
    const box = root.querySelector('#mk');
    const cnt = root.querySelector('#stk-mk-c');
    const hd = root.querySelector('#stk-mk-h');
    if (!box) return;
    const q = searchQ.trim().toLowerCase();
    let rows = state.rows.slice();
    if (q) rows = rows.filter((t) => String(t.symbol).toLowerCase().includes(q) || String(t.name || '').toLowerCase().includes(q));
    if (marketFilter === 'gainers') rows = rows.filter((t) => Number(t.changePct) > 0).sort((a, b) => Number(b.changePct) - Number(a.changePct));
    else if (marketFilter === 'movers') rows = rows.sort((a, b) => Math.abs(Number(b.changePct) || 0) - Math.abs(Number(a.changePct) || 0));
    else if (marketFilter === 'held') rows = rows.filter((t) => !!state.heldMap[t.symbol]);
    else if (marketFilter === 'price') rows = rows.sort((a, b) => (Number(b.priceUsd) || 0) - (Number(a.priceUsd) || 0));
    else rows = rows.sort((a, b) => String(a.symbol).localeCompare(String(b.symbol)));

    if (hd) hd.textContent = marketFilter === 'all' ? 'Market' : FILTERS.find((x) => x[0] === marketFilter)[1];
    if (cnt) cnt.textContent = rows.length + ' of ' + state.rows.length + ' | 24h';

    if (!rows.length) {
      box.innerHTML = state.rows.length
        ? '<div class="stk-empty-f"><p class="note">No stocks match' + (q ? ' "' + esc(searchQ.trim()) + '"' : ' this filter') + '.</p><button class="btn sm ghost" id="stk-freset" type="button">Reset filter</button></div>'
        : '<p class="note" style="margin:6px 2px">Live prices are not available right now.</p>';
      const rst = box.querySelector('#stk-freset');
      if (rst) rst.addEventListener('click', () => {
        searchQ = ''; marketFilter = 'all';
        const qi = root.querySelector('#stk-q'); if (qi) qi.value = '';
        const qc = root.querySelector('#stk-qclr'); if (qc) qc.hidden = true;
        root.querySelectorAll('#stk-fc [data-f]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.f === 'all')));
        paintMarket();
      });
      return;
    }

    box.innerHTML = rows.map((t) => {
      const up = Number(t.changePct) >= 0;
      const isHeld = !!state.heldMap[t.symbol];
      const prev = prevPrices.get(t.symbol);
      const cur = Number(t.priceUsd);
      let flashCls = '';
      if (animateTicks && prev != null && cur > 0 && prev > 0 && Math.abs(cur - prev) > 1e-6) {
        flashCls = cur > prev ? ' stk-flash-up' : ' stk-flash-down';
      }
      return '<div class="stk-row-wrap">'
        + '<button class="stk-row" type="button" data-sym="' + esc(t.symbol) + '">'
        + logoMark(t.logo, t.symbol)
        + '<span class="stk-id"><b>' + esc(t.symbol) + (isHeld ? ' <span class="stk-held-tag">Held</span>' : '') + '</b><small>' + esc(t.name) + '</small></span>'
        + sparkSvg(t.points, up)
        + '<span class="stk-px' + flashCls + '"><b>' + esc(cur > 0 ? money(cur) : '-') + '</b>' + changePill(t.changePct) + '</span>'
        + '</button>'
        + '<button class="stk-qbuy" type="button" data-qbuy="' + esc(t.symbol) + '" aria-label="Buy ' + esc(t.symbol) + '">Buy</button>'
        + '</div>';
    }).join('');
  };

  const paintTrades = () => {
    const kpis = root.querySelector('#stk-tr-kpis');
    const ord = root.querySelector('#ord');
    const ordn = root.querySelector('#ordn');
    if (!ord) return;
    setCount('trades', state.orders.length);

    if (kpis) {
      if (state.orders.length) {
        let buyMicro = 0; let sellMicro = 0;
        for (const x of state.orders) {
          const m = Number(x.usdMicro || 0);
          if (x.direction === 'sell') sellMicro += m;
          else buyMicro += m;
        }
        kpis.innerHTML = '<div class="stk-kpi"><small>Trades</small><b>' + state.orders.length + (state.ordersHasMore ? '+' : '') + '</b></div>'
          + '<div class="stk-kpi"><small>Bought</small><b>' + esc(money(buyMicro / 1e6)) + '</b></div>'
          + '<div class="stk-kpi"><small>Sold</small><b>' + esc(money(sellMicro / 1e6)) + '</b></div>';
        kpis.hidden = false;
      } else {
        kpis.hidden = true;
      }
    }

    const filtered = tradeFilter === 'all' ? state.orders : state.orders.filter((x) => x.direction === tradeFilter);
    if (ordn) ordn.textContent = filtered.length ? filtered.length + (tradeFilter === 'all' && state.ordersHasMore ? '+' : '') + ' trade' + (filtered.length === 1 && !state.ordersHasMore ? '' : 's') : '';
    ord.innerHTML = filtered.length ? filtered.map((t) => {
      const idx = state.orders.indexOf(t);
      const sell = t.direction === 'sell';
      const tok = state.bySymbol[t.symbol] || {};
      return '<button class="stk-ord" type="button" data-oidx="' + idx + '">'
        + logoMark(tok.logo, t.symbol, 'stk-ord-logo')
        + '<span class="stk-ord-side ' + (sell ? 'is-sell' : 'is-buy') + '">' + (sell ? 'Sold' : 'Bought') + '</span>'
        + '<span class="stk-id"><b>' + esc(unitsText(t.qty, t.decimals)) + ' ' + esc(t.symbol) + '</b><small>' + esc(timeAgo(t.createdAt)) + '</small></span>'
        + '<span class="stk-px"><b>' + (t.usdMicro == null ? '-' : (sell ? '+' : '-') + esc(money(Number(t.usdMicro) / 1e6))) + '</b></span>'
        + '</button>';
    }).join('') : '<p class="note" style="margin:8px 2px">' + (state.orders.length ? 'No ' + (tradeFilter === 'buy' ? 'buys' : 'sells') + ' yet.' : 'No trades yet. A buy or a sale shows here, whichever stock it was in.') + '</p>';
  };

  const applyData = (payload, animateTicks = false) => {
    if (!root.isConnected || !payload) return;
    const { info, sparks, posData, ordersData, balData, fetchedAt } = payload;
    state.fetchedAt = fetchedAt || Date.now();

    const chip = root.querySelector('#mkt');
    const market = (posData && posData.market) || (info && info.market) || null;
    if (chip) { const c = marketChip(market); chip.textContent = c.text; chip.dataset.s = c.state; }

    if (balData && balData.micro != null) {
      state.balMicro = balData.micro;
      const bp = root.querySelector('#stk-bp-v');
      if (bp) bp.textContent = money(Number(balData.micro) / 1e6) + ' USDC';
    }

    const posMap = {};
    if (posData && Array.isArray(posData.positions)) {
      for (const p of posData.positions) posMap[String(p.symbol || '').toUpperCase()] = p;
    }
    state.positions = posMap;

    if (info && info.enabled && Array.isArray(info.tokens)) {
      const sp = (sparks && sparks.sparks) || {};
      const liveTokens = info.tokens.filter((t) => !t.test);
      state.rows = liveTokens.map((t) => Object.assign({}, t, sp[t.symbol] || {}));
      state.bySymbol = Object.fromEntries(state.rows.map((t) => [t.symbol, t]));
      state.sendable = info.tokens.map((x) => Object.assign({}, x, {
        balanceText: (info.balances && info.balances[x.symbol] && info.balances[x.symbol].text) || '0',
      }));
      const heldMap = {};
      const heldUnits = [];
      for (const x of liveTokens) {
        const b = info.balances && info.balances[x.symbol];
        const u = b && b.units ? String(b.units) : '0';
        if (Number(u) > 0 || numOf(b && b.text) > 0) {
          heldMap[x.symbol] = true;
          heldUnits.push(Object.assign({}, x, { units: u }));
        }
      }
      state.heldMap = heldMap;
      state.heldUnits = heldUnits;

      setCount('market', state.rows.length);
      const fv = root.querySelector('#stk-feed-v');
      if (fv) fv.textContent = state.rows.length + ' stocks | Base';

      paintMovers();
      paintMarket(animateTicks);

      // Update price baseline after painting tick direction
      const nextPrev = new Map();
      for (const t of state.rows) {
        if (Number(t.priceUsd) > 0) nextPrev.set(t.symbol, Number(t.priceUsd));
      }
      prevPrices = nextPrev;

      mountTokens(root, session, {
        headline: 'Holdings',
        positions: posMap,
        preloadedInfo: info,
        onRowClick: (sym) => go('stocks/' + sym),
        onSummary: paintHero,
        onRefresh: () => refreshAll(true),
      });
    }

    if (ordersData) {
      state.orders = ordersData.orders || [];
      state.ordersHasMore = !!ordersData.next;
      paintTrades();
    }
  };

  async function refreshAll(silent = false) {
    if (!root.isConnected || state.loading) return;
    state.loading = true;
    const refBtn = root.querySelector('#stk-ref');
    if (refBtn) refBtn.classList.add('spinning');
    try {
      const addr = session && (session.address || (session.user && session.user.address));
      const [info, sparks, posData, ordersData, balData] = await Promise.all([
        api('/api/tokens').catch(() => null),
        api('/api/stocks/sparks').catch(() => null),
        api('/api/stocks/positions').catch(() => null),
        api('/api/stocks/orders?limit=30').catch(() => null),
        addr ? api('/api/wallet/balance?address=' + encodeURIComponent(addr)).catch(() => null) : Promise.resolve(null),
      ]);
      if (!root.isConnected) return;
      const next = { info, sparks, posData, ordersData, balData, fetchedAt: Date.now() };
      if (info || posData || ordersData) {
        const hadPrev = prevPrices.size > 0;
        listCache = next;
        applyData(next, hadPrev && silent);
      } else if (!state.rows.length) {
        const box = root.querySelector('#mk');
        if (box) box.innerHTML = '<p class="note" style="margin:6px 2px">Live prices are not available right now. Tap refresh to try again.</p>';
      }
    } finally {
      state.loading = false;
      if (refBtn && refBtn.isConnected) refBtn.classList.remove('spinning');
    }
  }

  // Paint instant cached data if returning from a stock detail screen, then refresh live.
  if (listCache) applyData(listCache, false);
  refreshAll(false);

  const onTradeDone = () => refreshAll(true);

  const refBtn = root.querySelector('#stk-ref');
  if (refBtn) refBtn.addEventListener('click', () => refreshAll(true));

  const bpBtn = root.querySelector('#stk-bp');
  if (bpBtn) bpBtn.addEventListener('click', () => openAddMoney(session, { onDone: onTradeDone }));

  const hBuy = root.querySelector('#stk-hbuy');
  const hSell = root.querySelector('#stk-hsell');
  const hSend = root.querySelector('#stk-hsend');
  if (hBuy) hBuy.addEventListener('click', () => {
    if (!state.sendable.length) return toast({ title: 'Loading market', body: 'One second while prices load.', ms: 1800 });
    openStockBuy(session, state.sendable, onTradeDone);
  });
  if (hSell) hSell.addEventListener('click', () => {
    if (state.heldUnits.length) openStockSell(session, state.heldUnits, onTradeDone);
  });
  if (hSend) hSend.addEventListener('click', () => {
    if (state.heldUnits.length) openTokenSend(session, state.sendable, state.heldUnits[0].symbol, onTradeDone);
  });

  const qInput = root.querySelector('#stk-q');
  const qClr = root.querySelector('#stk-qclr');
  if (qInput) {
    qInput.addEventListener('input', () => {
      searchQ = qInput.value;
      if (qClr) qClr.hidden = !searchQ;
      paintMarket();
    });
  }
  if (qClr) {
    qClr.addEventListener('click', () => {
      searchQ = '';
      if (qInput) { qInput.value = ''; qInput.focus(); }
      qClr.hidden = true;
      paintMarket();
    });
  }

  root.querySelectorAll('#stk-fc [data-f]').forEach((b) => b.addEventListener('click', () => {
    marketFilter = b.dataset.f;
    root.querySelectorAll('#stk-fc [data-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    paintMarket();
  }));

  root.querySelectorAll('#stk-tf [data-tf]').forEach((b) => b.addEventListener('click', () => {
    tradeFilter = b.dataset.tf;
    root.querySelectorAll('#stk-tf [data-tf]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    paintTrades();
  }));

  const moversEl = root.querySelector('#stk-movers');
  if (moversEl) moversEl.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-sym]');
    if (b) go('stocks/' + b.dataset.sym);
  });

  const box = root.querySelector('#mk');
  if (box) box.addEventListener('click', (ev) => {
    const qb = ev.target.closest('[data-qbuy]');
    if (qb) {
      const sym = qb.dataset.qbuy;
      const picked = state.sendable.find((x) => x.symbol === sym);
      if (picked) openStockBuy(session, [picked, ...state.sendable.filter((x) => x.symbol !== sym)], onTradeDone);
      return;
    }
    const b = ev.target.closest('[data-sym]');
    if (b) go('stocks/' + b.dataset.sym);
  });

  const ord = root.querySelector('#ord');
  if (ord) ord.addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-oidx]');
    if (b && state.orders[Number(b.dataset.oidx)]) openTradeModal(state.orders[Number(b.dataset.oidx)], go);
  });

  stopLive();
  let again = null;
  liveHandler = (ev) => {
    const t = ev.detail && ev.detail.type;
    if (t !== 'stock_bought' && t !== 'stock_sold') return;
    clearTimeout(again);
    again = setTimeout(() => {
      if (!root.isConnected || !root.querySelector('#mk')) return;
      refreshAll(true);
    }, 400);
  };
  document.addEventListener('dovi:notification', liveHandler);
  pollTimer = setInterval(() => {
    if (document.hidden || !root.isConnected || !root.querySelector('#mk')) return;
    refreshAll(true);
  }, 30000);
}

async function renderOne(root, session, { go, symbol }) {
  root.innerHTML = '<div class="page stkd"><div class="stk-back"><button class="btn sm ghost" id="sback" type="button">' + icon('back', 15) + ' Stocks</button></div><div class="skeleton" style="height:120px"></div></div>';
  const back = root.querySelector('#sback');
  if (back) back.addEventListener('click', () => go('stocks'));

  let range = '1D';
  let d = null;
  try { d = await api('/api/stocks/' + encodeURIComponent(symbol) + '?range=' + range); } catch { d = null; }
  if (!root.isConnected) return;
  if (!d || !d.ok) {
    root.innerHTML = '<div class="page stkd"><div class="stk-back"><button class="btn sm ghost" id="sback" type="button">' + icon('back', 15) + ' Stocks</button></div><div class="empty"><h3>That stock could not be loaded</h3><p>' + esc(d && d.error === 'unknown_token' ? 'It is not one of the tickers here.' : 'Try again in a moment.') + '</p></div></div>';
    const b = root.querySelector('#sback'); if (b) b.addEventListener('click', () => go('stocks'));
    return;
  }

  const up = Number(d.series && d.series.changePct) >= 0;
  const c = marketChip(d.market);

  const rangeStatsHtml = () => {
    const pts = (d.series && d.series.points) || [];
    const ps = pts.map((p) => Number(p.p)).filter((n) => Number.isFinite(n) && n > 0);
    const lo = ps.length ? money(Math.min(...ps)) : '-';
    const hi = ps.length ? money(Math.max(...ps)) : '-';
    const sp = d.deltaBps == null ? '-' : (d.deltaBps > 0 ? '+' : '') + d.deltaBps + ' bps';
    return '<div class="stkc-stat"><small>' + esc(range) + ' Low</small><b>' + esc(lo) + '</b></div>'
      + '<div class="stkc-stat"><small>' + esc(range) + ' High</small><b>' + esc(hi) + '</b></div>'
      + '<div class="stkc-stat"><small>Pool spread</small><b>' + esc(sp) + '</b></div>';
  };

  root.innerHTML = '<div class="page stkd">'
    + '<div class="stk-back"><button class="btn sm ghost" id="sback" type="button">' + icon('back', 15) + ' Stocks</button><div class="stk-hero-r"><button class="stk-refbtn stk-refbtn--light" id="sref" type="button" aria-label="Refresh quote">&#8635;</button><span class="chip stk-mkt" data-s="' + esc(c.state) + '">' + esc(c.text) + '</span></div></div>'
    + '<div class="stk-top">'
    + logoMark(d.logo, d.symbol, 'stk-logo')
    + '<div class="stk-name"><h1>' + esc(d.symbol) + '</h1><p>' + esc(d.name) + '</p></div>'
    + '<div class="stk-quote"><b id="spx">' + (d.priceUsd == null ? '-' : money(d.priceUsd)) + '</b><div id="schg">' + changePill(d.series && d.series.changePct) + '</div></div>'
    + '</div>'
    + '<section class="card stkc" aria-label="' + esc(d.symbol) + ' price chart">'
    + '<div class="stkc-h"><span id="sscrub">Definitive price, oracle</span>' + (d.priceStale ? '<span class="chip stk-stale">Feed quiet</span>' : '<span class="stkc-live-tag"><span class="pulse-dot" aria-hidden="true"></span>Live</span>') + '</div>'
    + '<div class="stkc-body" id="sbody">' + chartSvg(d.series && d.series.points, up) + '</div>'
    + '<div class="stkc-axis" id="saxis"></div>'
    + '<div class="stkc-stats" id="sstats">' + rangeStatsHtml() + '</div>'
    + '<div class="stkc-ranges" role="group" aria-label="Range">' + RANGES.map((r) => '<button type="button" class="stk-r' + (r === range ? ' on' : '') + '" data-r="' + r + '" aria-pressed="' + (r === range) + '">' + r + '</button>').join('') + '</div>'
    + '<p class="sr-only" id="sdesc"></p>'
    + '</section>'
    + '<div class="stk-acts stk-acts--3"><button class="btn mint" id="sbuys" type="button">Buy</button><button class="btn ghost" id="ssells" type="button"' + (d.position ? '' : ' disabled') + '>Sell</button><button class="btn ghost" id="ssends" type="button"' + (d.position ? '' : ' disabled') + '>Send</button></div>'
    + '<p class="stk-why" id="swhy"' + (d.position ? ' hidden' : '') + '>Sell and Send turn on once you hold ' + esc(d.symbol) + '.</p>'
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
    const wide = d.series && d.series.covered === false;
    const name = wide ? 'last ' + pts.length + ' updates, not just ' + (d.series.range || range) : (d.series.range || range);
    el.innerHTML = pts.length ? '<span>' + esc(timeAgo(pts[0].t)) + '</span><span>' + esc(money(pts[pts.length - 1].p)) + '</span><span>' + esc(timeAgo(pts[pts.length - 1].t)) + '</span>' + (wide ? '<span class="stk-wide">' + esc(name) + '</span>' : '') : '<span>No history for this range yet</span>';
    if (desc) desc.textContent = pts.length ? 'Price from ' + money(pts[0].p) + ' to ' + money(pts[pts.length - 1].p) + ' over the ' + name + '.' : 'No history for this range yet.';
  };
  axis();

  const wireScrub = () => {
    const body = root.querySelector('#sbody');
    const pts = (d.series && d.series.points) || [];
    if (!body || pts.length < 2) return;
    const w = 100; const h = 46; const pad = 2;
    const ps = pts.map((p) => Number(p.p)).filter((n) => Number.isFinite(n));
    let lo = Math.min(...ps); let hi = Math.max(...ps);
    if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
    const span = hi - lo;
    const pxEl = root.querySelector('#spx');
    const chgEl = root.querySelector('#schg');
    const lblEl = root.querySelector('#sscrub');
    const cross = body.querySelector('#scross');
    const sdot = body.querySelector('#ssdot');
    const livePxText = d.priceUsd == null ? '-' : money(d.priceUsd);
    const liveChgHtml = changePill(d.series && d.series.changePct);
    const baseP = Number(pts[0].p);

    const paintAt = (clientX) => {
      const rect = body.getBoundingClientRect();
      if (!rect.width) return;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const idx = Math.round(ratio * (pts.length - 1));
      const pt = pts[idx];
      if (!pt) return;
      const cx = (pad + (idx / (pts.length - 1)) * (w - pad * 2)).toFixed(2);
      const cy = (pad + (1 - (Number(pt.p) - lo) / span) * (h - pad * 2)).toFixed(2);
      if (cross) { cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.hidden = false; }
      if (sdot) { sdot.setAttribute('cx', cx); sdot.setAttribute('cy', cy); sdot.hidden = false; }
      if (pxEl) pxEl.textContent = money(pt.p);
      if (chgEl && baseP > 0) {
        const dp = ((Number(pt.p) - baseP) / baseP) * 100;
        chgEl.innerHTML = changePill(dp);
      }
      if (lblEl) lblEl.textContent = fmtDateTime(pt.t);
    };

    const reset = () => {
      if (cross) cross.hidden = true;
      if (sdot) sdot.hidden = true;
      if (pxEl) pxEl.textContent = livePxText;
      if (chgEl) chgEl.innerHTML = liveChgHtml;
      if (lblEl) lblEl.textContent = 'Definitive price, oracle';
    };

    let active = false;
    body.onpointerdown = (e) => { active = true; paintAt(e.clientX); };
    body.onpointermove = (e) => { if (active || e.pointerType === 'mouse') paintAt(e.clientX); };
    body.onpointerup = () => { active = false; reset(); };
    body.onpointerleave = () => { active = false; reset(); };
    body.onpointercancel = () => { active = false; reset(); };
  };

  const redraw = () => {
    const body = root.querySelector('#sbody'); if (!body) return;
    const pct = d.series && d.series.changePct;
    body.innerHTML = chartSvg(d.series && d.series.points, Number(pct) >= 0);
    const chg = root.querySelector('#schg'); if (chg) chg.innerHTML = changePill(pct);
    const st = root.querySelector('#sstats'); if (st) st.innerHTML = rangeStatsHtml();
    axis();
    wireScrub();
  };
  wireScrub();

  root.querySelectorAll('.stk-r').forEach((b) => b.addEventListener('click', async () => {
    if (b.dataset.r === range) return;
    range = b.dataset.r;
    root.querySelectorAll('.stk-r').forEach((x) => { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); });
    const body = root.querySelector('#sbody'); if (body) body.classList.add('busy');
    try {
      const r = await api('/api/stocks/' + encodeURIComponent(d.symbol) + '?range=' + range);
      if (r && r.ok && root.isConnected) { d.series = r.series; redraw(); }
    } catch {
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
      let avgPx = '-';
      if (p && p.costMicro != null && Number(p.costMicro) > 0 && p.qty && Number(p.qty) > 0) {
        const shares = Number(p.qty) / (10 ** Number(d.decimals || 8));
        if (shares > 0) avgPx = money((Number(p.costMicro) / 1e6) / shares);
      }
      const unPnlClass = p && p.pnlMicro != null ? (Number(p.pnlMicro) > 0 ? 'up' : Number(p.pnlMicro) < 0 ? 'down' : 'flat') : '';
      panel.innerHTML = p
        ? '<div class="card"><div class="rows">'
          + '<div class="r"><span>You hold</span><b>' + esc(unitsText(p.qty, d.decimals)) + ' ' + esc(d.symbol) + '</b></div>'
          + '<div class="r"><span>Worth now</span><b>' + (p.valueMicro == null ? '-' : esc(money(Number(p.valueMicro) / 1e6))) + '</b></div>'
          + '<div class="r"><span>Avg buy price</span><b>' + esc(avgPx) + '</b></div>'
          + '<div class="r"><span>Cost basis</span><b>' + (p.costMicro == null ? '-' : esc(money(Number(p.costMicro) / 1e6))) + '</b></div>'
          + '<div class="r"><span>Unrealised</span><b class="stk-un ' + unPnlClass + '">' + esc(pnlText(p.pnlMicro, p.costMicro)) + '</b></div>'
          + '<div class="r"><span>Realised so far</span><b>' + (p.realizedMicro == null ? '-' : (Number(p.realizedMicro) > 0 ? '+' : Number(p.realizedMicro) < 0 ? '-' : '') + esc(money(Math.abs(Number(p.realizedMicro)) / 1e6))) + '</b></div>'
          + '</div><p class="note" style="margin:8px 2px 0">Cost is what the units still held actually cost. A sale takes its share of it, so an exit realises a result and does not reprice what is left.</p></div>'
        : '<div class="empty"><h3>You do not hold ' + esc(d.symbol) + '</h3><p>Buy a fraction and this fills in.</p><button class="btn mint" id="pempty" type="button">Buy ' + esc(d.symbol) + '</button></div>';
      const pe = panel.querySelector('#pempty'); if (pe) pe.addEventListener('click', buy);
      return;
    }
    if (which === 'act') {
      const rows = d.activity || [];
      panel.innerHTML = rows.length ? '<div class="card stk-orders">' + rows.map((a, i) => {
        const sell = a.direction === 'sell';
        return '<button class="stk-ord" type="button" data-aidx="' + i + '">'
          + '<span class="stk-ord-side ' + (sell ? 'is-sell' : 'is-buy') + '">' + (sell ? 'Sold' : 'Bought') + '</span>'
          + '<span class="stk-id"><b>' + esc(unitsText(a.qty, a.decimals)) + ' ' + esc(d.symbol) + '</b><small>' + esc(timeAgo(a.created_at)) + '</small></span>'
          + '<span class="stk-px"><b>' + (a.usd_micro == null ? '-' : (sell ? '+' : '-') + esc(money(Number(a.usd_micro) / 1e6))) + '</b></span>'
          + '</button>';
      }).join('') + '</div>'
        : '<div class="empty"><h3>No trades in ' + esc(d.symbol) + ' yet</h3><p>Every buy and sell you make lands here, newest first.</p></div>';
      panel.onclick = (ev) => {
        const b = ev.target.closest('[data-aidx]');
        if (!b) return;
        const row = rows[Number(b.dataset.aidx)];
        if (row) openTradeModal(Object.assign({}, row, { symbol: d.symbol, logo: d.logo }), go);
      };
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
    const sref = root.querySelector('#sref');
    if (sref) sref.classList.add('spinning');
    let r = null;
    try { r = await api('/api/stocks/' + encodeURIComponent(symbol) + '?range=' + encodeURIComponent(range)); } catch { r = null; }
    finally { if (sref && sref.isConnected) sref.classList.remove('spinning'); }
    if (!r || !r.ok || !root.isConnected || !root.querySelector('#spx')) return;
    d = r;
    const px = root.querySelector('#spx'); if (px) px.textContent = d.priceUsd == null ? '-' : money(d.priceUsd);
    redraw();
    const oc = root.querySelector('#ocon'); if (oc) oc.innerHTML = onchainHtml(d);
    const sb = root.querySelector('#ssells');
    if (sb) {
      sb.disabled = !d.position;
      if (d.position) sb.onclick = sell; else sb.onclick = null;
    }
    const snd = root.querySelector('#ssends');
    if (snd) {
      snd.disabled = !d.position;
      if (d.position) snd.onclick = sendStock; else snd.onclick = null;
    }
    const why = root.querySelector('#swhy'); if (why) why.hidden = !!d.position;
    tab(current);
  };
  const scheduled = () => { clearTimeout(again); again = setTimeout(live, 250); };

  const list = [{ symbol: d.symbol, name: d.name, priceUsd: d.priceUsd, decimals: d.decimals }];
  function buy() {
    openStockBuy(session, list, () => { toast({ title: 'Bought', body: 'Refreshing your position.', ms: 1800 }); live(); });
  }
  function sell() {
    if (!d.position) return;
    openStockSell(session, [{ symbol: d.symbol, name: d.name, decimals: d.decimals, units: d.position.qty }], () => { toast({ title: 'Sold', body: 'Refreshing your position.', ms: 1800 }); live(); });
  }
  function sendStock() {
    if (!d.position) return;
    const cachedTok = listCache && listCache.info && Array.isArray(listCache.info.tokens)
      ? listCache.info.tokens.find((x) => x.symbol === d.symbol)
      : null;
    openTokenSend(session, [{
      symbol: d.symbol, name: d.name, priceUsd: d.priceUsd, decimals: d.decimals,
      min: (cachedTok && cachedTok.min) || '0.0001',
      max: (cachedTok && cachedTok.max) || '100',
      balanceText: unitsText(d.position.qty, d.decimals),
    }], d.symbol, () => { toast({ title: 'Sent', body: 'Refreshing your position.', ms: 1800 }); live(); });
  }

  root.querySelector('#sbuys').addEventListener('click', buy);
  const sellB = root.querySelector('#ssells'); if (sellB && d.position) sellB.addEventListener('click', sell);
  const sendB = root.querySelector('#ssends'); if (sendB && d.position) sendB.addEventListener('click', sendStock);
  const sref = root.querySelector('#sref'); if (sref) sref.addEventListener('click', live);

  stopLive();
  liveHandler = (ev) => {
    const t = ev.detail && ev.detail.type;
    if (t === 'stock_bought' || t === 'stock_sold') scheduled();
  };
  document.addEventListener('dovi:notification', liveHandler);
  pollTimer = setInterval(() => {
    if (document.hidden || !root.isConnected || !root.querySelector('#spx')) return;
    live();
  }, 30000);
}
