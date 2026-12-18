// Borrow: supply stocks as collateral, borrow USDC against them, repay and withdraw.
// Every call is prepared by the server from a fresh on chain read and signed only by the
// person's own wallet, through the same PIN gate as a send.
import { api } from './api.js?v=dbf246e27a';
import { esc } from './format.js?v=dbf246e27a';
import { backBar, linesHtml } from './flow.js?v=dbf246e27a';
import { confetti } from './fx.js?v=dbf246e27a';
import { busy, errorText, sheet, toast } from './ui.js?v=dbf246e27a';
import * as wallet from './wallet.js?v=dbf246e27a';
import { icon } from './icons.js?v=dbf246e27a';

const COIN = '<svg viewBox="0 0 120 120" fill="none" aria-hidden="true" class="lk-art">'
  + '<circle cx="60" cy="60" r="46" stroke="rgba(36,228,125,.24)" stroke-width="1.5" stroke-dasharray="4 6" class="lk-orbit"/>'
  + '<circle cx="60" cy="60" r="30" fill="rgba(36,228,125,.14)" stroke="rgba(36,228,125,.5)" stroke-width="1.8"/>'
  + '<path d="M60 44v32M51 55c0-6 4-9 9-9s9 3 9 9-4 9-9 9-9 3-9 9 4 9 9 9 9-3 9-9" stroke="#5cf0a0" stroke-width="2.4" stroke-linecap="round"/>'
  + '<circle cx="94" cy="30" r="4" fill="#ffe59b" class="lk-dot"/>'
  + '</svg>';

/* Shares are whole base units, so 150000000 at 8 decimals reads as 1.5. Truncated, never
   rounded up: a balance shown must not be bigger than the balance held. */
function units(raw, decimals) {
  const v = BigInt(raw || 0);
  const d = Math.max(0, Number(decimals) || 0);
  const base = 10n ** BigInt(d);
  const whole = (v / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const frac = d ? String(v % base).padStart(d, '0').replace(/0+$/, '').slice(0, 4) : '';
  return whole + (frac ? '.' + frac : '');
}

function unitsText(raw, decimals) {
  const v = BigInt(raw || 0);
  const d = Math.max(0, Number(decimals) || 0);
  const base = 10n ** BigInt(d);
  const frac = d ? String(v % base).padStart(d, '0').replace(/0+$/, '') : '';
  return (v / base).toString() + (frac ? '.' + frac : '');
}

function toMicro(text) {
  const s = String(text || '').trim().replace(/^\$/, '');
  if (!/^\d{1,9}(\.\d{1,6})?$/.test(s)) return null;
  const [w, f = ''] = s.split('.');
  return BigInt(w) * 1000000n + BigInt((f + '000000').slice(0, 6));
}

function toUnits(text, decimals) {
  const s = String(text || '').trim().replace(/,/g, '');
  if (!/^\d{1,15}(\.\d{1,18})?$/.test(s)) return null;
  const d = Math.max(0, Number(decimals) || 0);
  const [w, f = ''] = s.split('.');
  if (f.length > d) return null;
  return (BigInt(w) * 10n ** BigInt(d) + BigInt((f + '0'.repeat(d)).slice(0, d) || '0')).toString();
}

const health = (wad) => (wad == null ? null : Number(BigInt(wad)) / 1e18);
const healthText = (wad) => { const h = health(wad); return h == null ? 'No debt' : h.toFixed(2); };
const fmtUsd2 = (micro) => '$' + (Number(BigInt(micro || 0)) / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const price = (micro) => '$' + (Math.floor(Number(BigInt(micro || 0)) / 1e4) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const cash = (micro) => '$' + (Number(BigInt(micro || 0) / 10000n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const owed = (micro) => '$' + (Number((BigInt(micro || 0) + 9999n) / 10000n) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const compactUsd = (n) => {
  const v = Number(n) || 0;
  if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return '$' + (v / 1e3).toFixed(v >= 10000 ? 0 : 1) + 'K';
  return '$' + v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const shortAddr = (a) => { const s = String(a || ''); return s.length > 12 ? s.slice(0, 6) + '...' + s.slice(-4) : s; };
const row = (label, value, cls = '') => '<div class="hrow' + (cls ? ' ' + cls : '') + '" style="cursor:default"><span class="grow"><b>' + esc(label) + '</b><small>' + esc(value) + '</small></span></div>';
const capUsd = (lim) => Number(BigInt(lim.perBorrowMicro)) / 1e6;
const owedUsd = (lim) => Number(BigInt(lim.outstandingMicro)) / 1e6;
const logoOf = (logo, sym) => logo
  ? '<span class="tk-mono tk-mono--img"><img class="tk-logo" src="' + esc(logo) + '" alt="" width="20" height="20" loading="lazy" decoding="async"></span>'
  : '<span class="tk-mono" aria-hidden="true">' + esc(String(sym || '').replace(/c$/i, '').slice(0, 3)) + '</span>';

const START_USD = '25';
const NAV_GAP_PCT = 5;
const REFRESH_MS = 15000;
const TYPING_MS = 350;

function smartStart(d) {
  const maxU = Number(BigInt((d && d.maxBorrow) || 0)) / 1e6;
  if (!(maxU > 0)) return START_USD;
  const pick = maxU >= 25 ? 25 : Math.max(0.01, Math.floor(maxU * 50) / 100);
  return String(Number(pick.toFixed(2)));
}

function presetsFor(d) {
  const lim = d.limits || {};
  const maxU = Number(BigInt((d && d.maxBorrow) || 0)) / 1e6;
  if (maxU > 0 && maxU < 25) {
    const out = [0.25, 0.5, 0.75, 1]
      .map((f) => Number((Math.floor(maxU * f * 100) / 100).toFixed(2)))
      .filter((v, i, arr) => v > 0 && arr.indexOf(v) === i);
    return out.map((v) => ({ val: v, label: v === Math.floor(maxU * 100) / 100 ? 'Max $' + v.toFixed(2) : '$' + v }));
  }
  const cap = capUsd(lim);
  const std = [...new Set([Math.round(cap / 5), Math.round(cap / 2), cap])].filter((n) => n > 0);
  return std.map((n) => ({ val: n, label: '$' + n }));
}

function healthTone(h, floor) {
  if (h == null) return 'is-safe';
  if (h < floor) return h < 1.25 ? 'is-bad' : 'is-warn';
  return 'is-safe';
}

function healthGaugeHtml(hfWad, lim, oracleUsdMicro, liqUsdMicro) {
  const h = health(hfWad);
  const floor = Number((lim && lim.minHealth) || 1.5);
  const tone = healthTone(h, floor);
  const pct = h == null ? 96 : Math.max(4, Math.min(96, ((h - 1.0) / 1.5) * 90 + 6));
  const oPx = oracleUsdMicro ? Number(BigInt(oracleUsdMicro)) / 1e6 : 0;
  const lPx = liqUsdMicro ? Number(BigInt(liqUsdMicro)) / 1e6 : 0;
  const cushion = (oPx > 0 && lPx > 0 && lPx < oPx) ? ((oPx - lPx) / oPx) * 100 : null;
  const badge = h == null
    ? 'Safe (no debt)'
    : h < 1.0 ? 'Liquidatable (' + h.toFixed(2) + ')'
    : h < 1.25 ? 'Alert zone (' + h.toFixed(2) + ')'
    : h < floor ? 'Below ' + floor.toFixed(2) + ' floor (' + h.toFixed(2) + ')'
    : 'Healthy (' + h.toFixed(2) + ')';
  return '<div class="bw-meter-box">'
    + '<div class="bw-meter-head"><b>Health meter</b><span class="bw-meter-badge ' + tone + '">' + esc(badge) + '</span></div>'
    + '<div class="bw-meter" aria-hidden="true"><span class="bw-meter-pin" style="left:' + pct.toFixed(1) + '%"></span></div>'
    + '<div class="bw-meter-foot"><span>1.00 liquidates</span><span>' + floor.toFixed(2) + ' DOVI floor</span><span>' + (cushion != null ? '-' + cushion.toFixed(1) + '% cushion' : '2.50+ safe') + '</span></div>'
    + '</div>';
}

const tabBtn = (id, label, on, n) => '<button class="seg-b" role="tab" type="button" id="tab-' + id + '" aria-controls="pane-' + id + '" aria-selected="' + (on ? 'true' : 'false') + '" data-bt="' + id + '">' + esc(label) + (n ? ' <span class="seg-n">' + n + '</span>' : '') + '</button>';
const pill = (k, v, cls = '') => '<div class="hc-pill"><span class="hc-pk">' + esc(k) + '</span><span class="hc-pv' + (cls ? ' ' + cls : '') + '">' + esc(v) + '</span></div>';

function heroStats(pf, lim) {
  const hasAny = pf && (BigInt(pf.debt || 0) > 0n || BigInt(pf.value || 0) > 0n || BigInt(pf.lent || 0) > 0n);
  if (!hasAny) {
    return '<div class="bw-hero-grid">'
      + pill('Per borrow', '$' + capUsd(lim))
      + pill('Account cap', '$' + owedUsd(lim))
      + pill('Min health', Number(lim.minHealth).toFixed(2))
      + pill('DOVI LTV cap', lim.maxLltvPct + '%')
      + '</div>';
  }
  const h = health(pf.health);
  const floor = Number(lim.minHealth);
  const hCls = h == null ? 'bw-pv--safe' : healthTone(h, floor).replace('is-', 'bw-pv--');
  return '<div class="bw-hero-grid">'
    + pill('Owed', owed(pf.debt))
    + pill('Collateral', fmtUsd2(pf.value))
    + pill('USDC supplied', fmtUsd2(pf.lent || 0))
    + pill('Lowest health', h == null ? 'No debt' : h.toFixed(2), hCls)
    + '</div>';
}

function loansPane(pf, lim, logoBySym = new Map()) {
  const floor = Number(lim.minHealth);
  const list = (pf && pf.markets) || [];
  if (!list.length) {
    return '<div class="empty" style="margin-top:10px"><div class="big" aria-hidden="true">' + icon('money', 34) + '</div><h3>Nothing borrowed or supplied yet</h3><p>Supply a stock as collateral to borrow USDC, or lend USDC into any stock market to earn interest.</p><button class="btn mint sm" type="button" data-bt="markets">Browse markets</button></div>';
  }
  const h = health(pf.health);
  const worst = list.filter((m) => m.health != null).sort((a, b) => (BigInt(a.health) < BigInt(b.health) ? -1 : 1))[0];
  const cards = list.map((m) => {
    const logo = logoBySym.get(String(m.symbol).toUpperCase()) || null;
    const colBig = BigInt(m.collateral || 0);
    const debtBig = BigInt(m.debt || 0);
    const lentBig = BigInt(m.lent || 0);
    const colLine = colBig > 0n ? units(colBig, m.decimals) + ' ' + m.symbol + ' (' + fmtUsd2(m.value) + ')' : 'None';
    return '<article class="bw-pos-card">'
      + '<div class="bw-pos-head">'
      + '<div class="bw-pos-id">' + logoOf(logo, m.symbol) + '<div><b>' + esc(m.symbol) + ' at ' + esc(String(m.lltvPct)) + '% LTV</b><small>Oracle price ' + esc(price(m.oracleUsdMicro)) + '</small></div></div>'
      + '<button class="btn sm mint" type="button" data-mk="' + esc(m.marketId) + '">Manage</button>'
      + '</div>'
      + '<div class="bw-pos-metrics">'
      + '<div><small>Collateral</small><b>' + esc(colLine) + '</b></div>'
      + '<div><small>Owed</small><b>' + esc(debtBig > 0n ? owed(debtBig) : '$0.00') + '</b></div>'
      + '<div><small>USDC supplied</small><b>' + esc(lentBig > 0n ? fmtUsd2(lentBig) : '$0.00') + '</b></div>'
      + '<div><small>Liquidates at</small><b>' + esc(m.liquidationUsdMicro ? price(m.liquidationUsdMicro) : 'No debt') + '</b></div>'
      + '</div>'
      + (debtBig > 0n ? healthGaugeHtml(m.health, lim, m.oracleUsdMicro, m.liquidationUsdMicro) : '')
      + '</article>';
  }).join('');

  return (h != null && h < floor
    ? '<div class="warn" style="margin-top:12px;display:block"><b>Health ' + esc(h.toFixed(2)) + ' is under the ' + floor.toFixed(2) + ' floor.</b> Repay some USDC or supply more collateral.'
      + (worst ? '<div><button class="btn mint sm" type="button" data-protect="' + esc(worst.marketId) + '" style="margin-top:8px">Protect ' + esc(worst.symbol) + '</button></div>' : '') + '</div>'
    : '')
    + '<div class="bw-pos-cards">' + cards + '</div>';
}

function tokenCard(t, lim, extraBySym = new Map()) {
  const usable = t.markets.filter((m) => m.lltvPct <= lim.maxLltvPct);
  const top = usable[0] || null;
  const overN = t.markets.length - usable.length;
  const ex = extraBySym.get(String(t.symbol).toUpperCase()) || {};
  const balUnits = ex.balUnits || 0n;
  const totalLiq = usable.reduce((sum, m) => sum + (Number(m.liquidityUsd) || 0), 0);
  const subtitle = usable.length
    ? (ex.name && ex.name !== t.symbol ? ex.name + ' | ' : '') + usable.length + (usable.length === 1 ? ' usable market' : ' usable markets') + ' | ' + compactUsd(totalLiq) + ' liquidity'
    : 'Above DOVI ' + lim.maxLltvPct + '% LTV cap (view only)';
  const chips = usable.length ? usable.map((m) => m.lltvPct + '%').join(' / ') : t.markets.map((m) => m.lltvPct + '%').join(' / ');
  return '<button class="hrow bw-mrow" type="button" data-tk="' + esc(t.symbol) + '">' + logoOf(t.logo, t.symbol)
    + '<span class="grow"><span class="bw-mrow-top"><b>' + esc(t.symbol) + '</b>'
    + (balUnits > 0n ? '<span class="bw-hold-pill">You hold ' + esc(units(balUnits, t.decimals)) + '</span>' : '')
    + '</span><small>' + esc(subtitle) + '</small></span>'
    + '<span class="end bw-mkt-end"><span class="chip sm">' + esc(chips) + '</span>'
    + (top && overN > 0 ? '<span class="bw-cap-tag">+' + overN + ' over cap</span>' : '')
    + '</span></button>';
}

const MSORT = [['lltv', 'Loan to value'], ['liquidity', 'Liquidity'], ['name', 'Name'], ['markets', 'Most markets']];

function marketsPane(list, lim, extraBySym = new Map(), error = null) {
  const heldCount = list.filter((t) => ((extraBySym.get(String(t.symbol).toUpperCase()) || {}).balUnits || 0n) > 0n).length;
  const state = { q: '', sort: 'lltv', usable: false, heldOnly: false };
  const depth = (t) => t.markets.filter((m) => m.lltvPct <= lim.maxLltvPct).reduce((m, x) => Math.max(m, Number(x.liquidityUsd) || 0), 0)
    || Math.max(0, ...t.markets.map((m) => Number(m.liquidityUsd) || 0));
  const usable = (t) => t.markets.some((m) => m.lltvPct <= lim.maxLltvPct);
  const held = (t) => ((extraBySym.get(String(t.symbol).toUpperCase()) || {}).balUnits || 0n) > 0n;
  const bestLltv = (t) => (t.markets.find((m) => m.lltvPct <= lim.maxLltvPct) || t.markets[0] || { lltvPct: 0 }).lltvPct;
  const shown = () => {
    const q = state.q.trim().toLowerCase();
    return list
      .filter((t) => !state.usable || usable(t))
      .filter((t) => !state.heldOnly || held(t))
      .filter((t) => {
        if (!q) return true;
        const ex = extraBySym.get(String(t.symbol).toUpperCase()) || {};
        return String(t.symbol).toLowerCase().includes(q) || String(ex.name || '').toLowerCase().includes(q);
      })
      .slice()
      .sort((a, b) => {
        if (state.sort === 'name') return String(a.symbol).localeCompare(String(b.symbol));
        if (state.sort === 'markets') return b.markets.length - a.markets.length || bestLltv(b) - bestLltv(a);
        if (state.sort === 'liquidity') return depth(b) - depth(a);
        return bestLltv(b) - bestLltv(a) || depth(b) - depth(a);
      });
  };
  const cards = () => {
    const rows = shown();
    if (!rows.length) return '<div class="empty"><h3>Nothing matches</h3><p>Try another stock name or ticker, or clear your filters.</p></div>';
    return rows.map((t) => tokenCard(t, lim, extraBySym)).join('');
  };
  const html = list.length
    ? '<div class="card" style="margin-top:12px"><h2 class="mini">Your stocks as collateral</h2>'
      + '<div class="bw-tools">'
      + '<input class="input" id="mq" type="search" placeholder="Search stock or ticker" aria-label="Search your stocks" autocomplete="off">'
      + '<span class="bw-flabel">Sort</span><div class="bw-fchips" role="group" aria-label="Sort markets">'
      + MSORT.map(([k, l]) => '<button class="bw-fchip" type="button" data-ms="' + k + '" aria-pressed="' + (state.sort === k) + '">' + esc(l) + '</button>').join('')
      + '</div><span class="bw-flabel">Filter</span><div class="bw-fchips" role="group" aria-label="Filter markets">'
      + '<button class="bw-fchip" type="button" id="muse" aria-pressed="false">DOVI lendable</button>'
      + (heldCount > 0 ? '<button class="bw-fchip" type="button" id="mheld" aria-pressed="false">Stocks you hold (' + heldCount + ')</button>' : '')
      + '</div></div><div id="mlist" class="listcard">' + cards() + '</div>'
      + '<p class="note">Loan to value is set by each Morpho market. Higher LTV borrows more and liquidates sooner. DOVI only borrows against markets at ' + lim.maxLltvPct + '% or less.</p></div>'
    : '<div class="card" style="margin-top:12px"><h2 class="mini">Your stocks as collateral</h2>'
      + '<div class="empty"><div class="big" aria-hidden="true">' + icon('chart', 34) + '</div><h3>No market for your stocks yet</h3><p>None of the stock tokens enabled on DOVI has a Morpho USDC market right now' + (error ? '. Market list unavailable: ' + esc(error) : '') + '.</p></div></div>';
  const wire = (root) => {
    const q = root.querySelector('#mq');
    const out = root.querySelector('#mlist');
    if (!q || !out) return;
    const draw = () => { out.innerHTML = cards(); };
    q.addEventListener('input', () => { state.q = q.value; draw(); });
    root.querySelectorAll('[data-ms]').forEach((b) => b.addEventListener('click', () => {
      state.sort = b.dataset.ms;
      root.querySelectorAll('[data-ms]').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.ms === state.sort)));
      draw();
    }));
    const f = root.querySelector('#muse');
    if (f) f.addEventListener('click', () => { state.usable = !state.usable; f.setAttribute('aria-pressed', String(state.usable)); draw(); });
    const h = root.querySelector('#mheld');
    if (h) h.addEventListener('click', () => { state.heldOnly = !state.heldOnly; h.setAttribute('aria-pressed', String(state.heldOnly)); draw(); });
  };
  return { html, wire };
}

function marketSpotlight(t, m, d) {
  const apr = d.rate ? d.rate.aprPct.toFixed(2) + '%' : '-';
  const lendApy = d.rate ? d.rate.lendApyPct.toFixed(2) + '%' : '-';
  const util = d.rate ? Math.max(0, Math.min(100, d.rate.utilizationPct)) : 0;
  const liqMicro = BigInt(d.liquidity || 0);
  const liqTxt = liqMicro >= 1000n * 1000000n ? compactUsd(Number(liqMicro) / 1e6) : fmtUsd2(liqMicro);
  return '<div class="bw-spot">'
    + '<div class="bw-spot-top">'
    + '<div class="bw-spot-id">' + logoOf(t.logo, t.symbol) + '<div><h3>' + esc(t.symbol) + ' at ' + esc(String(m.lltvPct)) + '% LTV</h3><small>' + esc(t.name || t.symbol) + ' | Morpho Base</small></div></div>'
    + '<div class="bw-spot-px"><b>' + esc(price(d.oracle.usdMicro)) + '</b><small>Oracle price</small></div>'
    + '</div>'
    + '<div class="bw-spot-kpis">'
    + '<div><small>Borrow APR</small><b>' + esc(apr) + '</b></div>'
    + '<div><small>Lend APY</small><b>' + esc(lendApy) + '</b></div>'
    + '<div><small>Free USDC</small><b>' + esc(liqTxt) + '</b></div>'
    + '</div>'
    + (d.rate ? '<div class="bw-util"><div class="bw-util-top"><span>Market utilization</span><span>' + util.toFixed(1) + '%</span></div><div class="bw-util-bar"><span style="width:' + util.toFixed(1) + '%"></span></div></div>' : '')
    + '</div>';
}

function walletBlock(d) {
  const stock = BigInt(d.wallet.stock);
  const liqMicro = BigInt(d.liquidity || 0);
  const liqTxt = liqMicro >= 1000n * 1000000n ? compactUsd(Number(liqMicro) / 1e6) : fmtUsd2(liqMicro);
  const rows = d.wallet.address
    ? row('Your wallet', units(d.wallet.stock, d.token.decimals) + ' ' + d.token.symbol + (stock === 0n ? ' (none yet)' : '') + ' and ' + fmtUsd2(d.wallet.usdc) + ' USDC')
      + (BigInt(d.supplied || 0) > 0n ? row('If you supplied', units(d.supplied, d.token.decimals) + ' ' + d.token.symbol + ' as collateral') : '')
    : row('Wallet', 'No wallet is linked to this account yet, so there is no balance to read');
  return '<div class="listcard">' + rows
    + row('Market oracle', shortAddr(d.market.oracle) + ' prices ' + d.token.symbol + ' at ' + price(d.oracle.usdMicro))
    + (d.nav ? row('DOVI stock chart', '$' + Number(d.nav.priceUsd).toFixed(2) + (d.nav.stale ? ', US closed' : '')) : '')
    + (d.rate ? row('Borrow rate', d.rate.aprPct.toFixed(2) + '% APR (' + d.rate.apyPct.toFixed(2) + '% APY compounded)') : '')
    + (d.rate ? row('Lend rate', d.rate.lendApyPct.toFixed(2) + '% APY, ' + d.rate.utilizationPct.toFixed(2) + '% utilized') : '')
    + row('Available liquidity', liqTxt + ' USDC free in this market')
    + '</div>';
}

function navWarn(d) {
  if (!d.nav || !d.oracle) return '';
  const o = Number(BigInt(d.oracle.usdMicro)) / 1e6;
  const n = Number(d.nav.priceUsd);
  if (!(n > 0)) return '';
  if (Math.abs(o - n) / n * 100 < NAV_GAP_PCT) return '';
  return '<div class="warn" style="margin-top:10px">Oracle says ' + esc(price(d.oracle.usdMicro)) + ' and DOVI chart says $' + n.toFixed(2) + '. The market oracle determines liquidation.</div>';
}

function positionBlock(d) {
  const p = d.position;
  const sym = d.token.symbol;
  const lent = BigInt(p.lent || 0);
  if (BigInt(p.collateral) === 0n && BigInt(p.debt) === 0n && lent === 0n) return '';
  return '<h2 class="mini" style="margin-top:16px">Your position here</h2><div class="listcard">'
    + row('Collateral', units(p.collateral, d.token.decimals) + ' ' + sym + ' worth ' + fmtUsd2(p.value))
    + row('Borrowed', owed(p.debt) + ' USDC')
    + row('Health factor', healthText(p.health) + ' (1.00 liquidates)')
    + row('Liquidates at', p.liquidationUsdMicro ? price(p.liquidationUsdMicro) + ' per ' + sym : 'No debt, no liquidation price')
    + (lent > 0n ? row('USDC supplied', fmtUsd2(p.lent) + (d.rate ? ', earning ' + d.rate.lendApyPct.toFixed(2) + '% APY' : '')) : '')
    + '</div>'
    + (BigInt(p.debt) > 0n ? healthGaugeHtml(p.health, d.limits, d.oracle.usdMicro, p.liquidationUsdMicro) : '');
}

function whatIfBlock(d) {
  const w = d.whatIf;
  const sym = d.token.symbol;
  const floor = Number(d.limits.minHealth);
  let out = '';
  if (w) {
    out += '<div class="listcard">'
      + row('Health after borrow', 'Borrowing ' + fmtUsd2(w.borrow) + ' puts health at ' + healthText(w.health))
      + row('Liquidates at', w.liquidationUsdMicro ? price(w.liquidationUsdMicro) + ' per ' + sym : 'n/a')
      + '</div>';
    if (w.health && BigInt(w.health) > 0n) out += healthGaugeHtml(w.health, d.limits, d.oracle.usdMicro, w.liquidationUsdMicro);
    if (!w.allowed) out += '<div class="warn" style="margin-top:8px">' + esc(w.reason || 'That borrow is not allowed.') + '</div>';
    else if (health(w.health) != null && health(w.health) < floor) out += '<div class="warn" style="margin-top:8px">Leaves you under the ' + floor.toFixed(2) + ' DOVI health floor.</div>';
    if (w.withSupply) out += '<p class="note">If you also supply ' + esc(units(d.supplied, d.token.decimals)) + ' ' + esc(sym) + ': health ' + esc(healthText(w.withSupply.health)) + ', liquidates at ' + (w.withSupply.liquidationUsdMicro ? esc(price(w.withSupply.liquidationUsdMicro)) : 'n/a') + '.</p>';
  }
  const hasSupplyRoom = BigInt(d.maxBorrowWithSupply) > BigInt(d.maxBorrow);
  out += '<p class="note">Max borrowable now at ' + floor.toFixed(2) + ' health: <b>' + esc(cash(d.maxBorrow)) + '</b>'
    + (hasSupplyRoom ? ' (up to <b>' + esc(cash(d.maxBorrowWithSupply)) + '</b> if you supply your ' + esc(units(d.wallet.stock, d.token.decimals)) + ' ' + esc(sym) + ')' : '')
    + '.</p>';
  return out;
}

function protectBlock(d) {
  const pr = d.protect;
  const h = health(d.position.health);
  if (!pr || h == null || h >= pr.floor) return '';
  if (d.borrowEnabled === false || Number(d.market.lltvPct) > Number(d.limits.maxLltvPct)) return '';
  const sym = d.token.symbol;
  const landed = (wad) => (wad == null ? 'no debt left' : (Number(BigInt(wad)) / 1e18).toFixed(2));
  const usdc = BigInt(d.wallet.usdc);
  const stock = BigInt(d.wallet.stock);
  return '<div class="warn" style="display:block;margin-bottom:12px"><b>Health ' + esc(h.toFixed(2)) + ' is under the ' + pr.floor.toFixed(2) + ' floor.</b> At 1.00 the position can be liquidated.'
    + (BigInt(pr.repayNeedMicro) > 0n && usdc > 0n
      ? '<div><button class="btn mint sm" type="button" data-p="repay" style="margin-top:8px">Repay ' + esc(fmtUsd2(pr.repayMicro)) + ' USDC</button></div>'
        + '<p class="note" style="margin:6px 0 0">Health after: ' + esc(landed(pr.repayHealth)) + (pr.canRepay ? '.' : '. All your USDC; ' + esc(fmtUsd2(pr.repayNeedMicro)) + ' reaches ' + pr.floor.toFixed(2) + '.') + '</p>'
      : '')
    + (BigInt(pr.supplyNeedUnits) > 0n && stock > 0n
      ? '<div><button class="btn ghost sm" type="button" data-p="supply" style="margin-top:8px">Supply ' + esc(units(pr.supplyUnits, d.token.decimals)) + ' ' + sym + '</button></div>'
        + '<p class="note" style="margin:6px 0 0">Health after: ' + esc(landed(pr.supplyHealth)) + (pr.canSupply ? '.' : '. All your ' + esc(sym) + '; ' + esc(units(pr.supplyNeedUnits, d.token.decimals)) + ' reaches ' + pr.floor.toFixed(2) + '.') + '</p>'
      : '')
    + (usdc === 0n && stock === 0n ? '<p class="note" style="margin:6px 0 0">Add USDC or ' + esc(sym) + ' to top up your health factor.</p>' : '')
    + '</div>';
}

function actionsBlock(d) {
  const lim = d.limits;
  const on = d.borrowEnabled !== false;
  const allowed = on && Number(d.market.lltvPct) <= Number(lim.maxLltvPct);
  const collateral = BigInt(d.position.collateral);
  const debt = BigInt(d.position.debt);
  const stock = BigInt(d.wallet.stock);
  const usdc = BigInt(d.wallet.usdc);
  const lent = BigInt(d.position.lent || 0);
  const can = {
    supply: allowed && stock > 0n,
    borrow: allowed && BigInt(d.maxBorrow) > 0n,
    repay: allowed && debt > 0n,
    withdraw: allowed && collateral > 0n,
    lend: allowed && usdc > 0n,
    unlend: allowed && lent > 0n,
  };
  const main = can.repay ? 'repay' : can.borrow ? 'borrow' : can.supply ? 'supply' : can.lend ? 'lend' : can.withdraw ? 'withdraw' : null;
  const earn = d.rate ? d.rate.lendApyPct : null;
  const why = {
    supply: !allowed ? 'Above DOVI limit' : stock === 0n ? 'No ' + d.token.symbol + ' held' : 'Add ' + d.token.symbol + ' collateral',
    borrow: !allowed ? 'Above DOVI limit' : BigInt(d.maxBorrow) === 0n ? 'No borrow room' : 'Up to ' + cash(d.maxBorrow) + ' USDC',
    repay: !allowed ? 'Above DOVI limit' : debt === 0n ? 'Nothing owed' : 'Owe ' + owed(debt),
    withdraw: !allowed ? 'Above DOVI limit' : collateral === 0n ? 'No collateral here' : 'Take collateral out',
    lend: !allowed ? 'Above DOVI limit' : usdc === 0n ? 'No USDC held' : earn != null ? 'Earn ' + earn.toFixed(2) + '% APY' : 'Supply USDC',
    unlend: !allowed ? 'Above DOVI limit' : lent === 0n ? 'None supplied' : 'Take ' + fmtUsd2(lent) + ' back',
  };
  const ICON = { supply: 'plus', borrow: 'money', repay: 'check', withdraw: 'up', lend: 'down', unlend: 'back' };
  const tile = (k, label) => '<button class="bw-act' + (main === k ? ' is-main' : '') + '" type="button" data-act="' + k + '"' + (can[k] ? '' : ' disabled') + '>'
    + '<span class="bw-act-ic" aria-hidden="true">' + icon(ICON[k], 18) + '</span>'
    + '<span class="bw-act-tx"><b>' + esc(label) + '</b><small>' + esc(why[k]) + '</small></span></button>';
  const group = (title, keys, labels) => '<h2 class="mini" style="margin-top:14px">' + title + '</h2><div class="bw-acts">' + keys.map((k, i) => tile(k, labels[i])).join('') + '</div>';
  const note = !on ? 'Borrowing is paused right now.'
    : Number(d.market.lltvPct) > Number(lim.maxLltvPct) ? 'DOVI does not borrow against this market, it is above ' + lim.maxLltvPct + '% loan to value.' : '';
  return (note ? '<p class="hint" style="margin:0 0 8px">' + esc(note) + '</p>' : '')
    + group('Your loan', ['supply', 'borrow', 'repay', 'withdraw'], ['Supply', 'Borrow', 'Repay', 'Withdraw'])
    + group('USDC lending', ['lend', 'unlend'], ['Lend USDC', 'Withdraw USDC']);
}

const DONE = {
  supply: 'Your shares are collateral now.',
  borrow: 'USDC has been sent to your wallet.',
  repay: 'Your debt in this market is closed.',
  repayPartial: 'Your repayment has been applied.',
  withdraw: 'Your shares are back in your wallet.',
  lend: 'Your USDC is supplied and earning interest.',
  unlend: 'Your supplied USDC is back in your wallet.',
};

function openAction(t, m, kind, pos, onDone, prefill = '') {
  const label = { supply: 'Supply ' + t.symbol, borrow: 'Borrow USDC', repay: 'Repay USDC', withdraw: 'Withdraw ' + t.symbol, lend: 'Lend USDC', unlend: 'Withdraw USDC' }[kind] || 'Borrow';
  const s = sheet('<h2>' + esc(label) + '</h2><div id="abody"></div>', { label });
  const body = s.el.querySelector('#abody');
  const floor = Number(pos.limits.minHealth);
  const err = (msg) => { const el = body.querySelector('#aerr'); if (el) el.textContent = msg; };

  const hint = {
    supply: 'Lock shares as collateral on Morpho. You can withdraw anytime while your position stays healthy.',
    borrow: 'USDC is sent directly to your wallet, backed by your collateral. At ' + m.lltvPct + '% LTV a price drop liquidates.',
    repay: 'Repay some or all of your USDC debt in this market. Closing it all resets the USDC approval to zero.',
    withdraw: 'Withdraw collateral shares while keeping health at ' + floor.toFixed(2) + ' or higher.',
    lend: 'Supply USDC into the ' + t.symbol + ' market to earn variable lending APY.',
    unlend: 'Withdraw your full supplied USDC balance plus accrued interest back to your wallet.',
  }[kind];

  const sharePctVal = (rawBig, pct) => {
    const part = (rawBig * BigInt(pct)) / 100n;
    return unitsText(part, pos.token.decimals);
  };
  const microPctVal = (rawBig, pct) => {
    const part = (rawBig * BigInt(pct)) / 100n;
    const n = Number(part) / 1e6;
    return (Math.floor(n * 100) / 100).toFixed(2);
  };

  const form = () => {
    let fieldHtml = '';
    if (kind === 'unlend') {
      fieldHtml = '<div class="listcard">'
        + row('Market', t.symbol + ' at ' + m.lltvPct + '% LTV')
        + row('Withdrawing', fmtUsd2(pos.position.lent) + ' USDC (full position)')
        + (pos.rate ? row('Current APY', pos.rate.lendApyPct.toFixed(2) + '% a year') : '')
        + '</div>';
    } else if (kind === 'repay') {
      fieldHtml = '<label class="field" for="aamt">Amount in USD</label>'
        + '<input class="input" id="aamt" inputmode="decimal" autocomplete="off" value="' + esc(prefill) + '" placeholder="Leave empty to close all">'
        + '<div class="bw-qchips">'
        + [25, 50, 75].map((p) => '<button class="bw-qchip" type="button" data-qpct="' + p + '">' + p + '%</button>').join('')
        + '<button class="bw-qchip" type="button" data-qall="1">Close all</button></div>'
        + '<p class="hint">Wallet: ' + esc(fmtUsd2(pos.wallet.usdc)) + ' USDC | Owed: ' + esc(owed(pos.position.debt)) + '</p>';
    } else if (kind === 'lend') {
      fieldHtml = '<label class="field" for="aamt">Amount in USD</label>'
        + '<input class="input" id="aamt" inputmode="decimal" autocomplete="off" value="' + esc(prefill) + '" placeholder="e.g. 1.00">'
        + '<div class="bw-qchips">'
        + [25, 50, 75, 100].map((p) => '<button class="bw-qchip" type="button" data-qpct="' + p + '">' + (p === 100 ? 'Max' : p + '%') + '</button>').join('')
        + '</div>'
        + '<p class="hint">Available: ' + esc(fmtUsd2(pos.wallet.usdc)) + ' USDC' + (pos.rate ? ' | Earning ' + pos.rate.lendApyPct.toFixed(2) + '% APY' : '') + '</p>';
    } else if (kind === 'borrow') {
      const initBorrow = prefill || smartStart(pos);
      fieldHtml = '<label class="field" for="aamt">Amount in USD</label>'
        + '<input class="input" id="aamt" inputmode="decimal" autocomplete="off" value="' + esc(initBorrow) + '" placeholder="0.00">'
        + '<div class="bw-qchips">'
        + [25, 50, 75, 100].map((p) => '<button class="bw-qchip" type="button" data-qpct="' + p + '">' + (p === 100 ? 'Max' : p + '%') + '</button>').join('')
        + '</div>'
        + '<p class="hint">Available to borrow here: ' + esc(cash(pos.maxBorrow)) + ' USDC</p>';
    } else {
      const availBig = BigInt(kind === 'supply' ? pos.wallet.stock : pos.position.collateral);
      fieldHtml = '<label class="field" for="aamt">Shares of ' + esc(t.symbol) + '</label>'
        + '<input class="input" id="aamt" inputmode="decimal" autocomplete="off" value="' + esc(prefill) + '" placeholder="0.0">'
        + '<div class="bw-qchips">'
        + [25, 50, 75, 100].map((p) => '<button class="bw-qchip" type="button" data-qpct="' + p + '">' + (p === 100 ? 'Max' : p + '%') + '</button>').join('')
        + '</div>'
        + '<p class="hint">Available: ' + esc(units(availBig, pos.token.decimals)) + ' ' + esc(t.symbol) + '</p>';
    }
    body.innerHTML = '<p class="hint">' + esc(hint) + '</p>' + fieldHtml
      + '<button class="btn mint block" id="ago" type="button" style="margin-top:12px">' + (kind === 'unlend' ? 'Review withdrawal' : 'Continue') + '</button>'
      + '<p class="err" id="aerr"></p>';

    const input = body.querySelector('#aamt');
    body.querySelectorAll('[data-qpct]').forEach((qb) => qb.addEventListener('click', () => {
      if (!input) return;
      const pct = Number(qb.dataset.qpct);
      if (kind === 'supply') input.value = sharePctVal(BigInt(pos.wallet.stock), pct);
      else if (kind === 'withdraw') input.value = sharePctVal(BigInt(pos.position.collateral), pct);
      else if (kind === 'lend') input.value = microPctVal(BigInt(pos.wallet.usdc), pct);
      else if (kind === 'borrow') input.value = microPctVal(BigInt(pos.maxBorrow), pct);
      else if (kind === 'repay') {
        const cap = BigInt(pos.position.debt) < BigInt(pos.wallet.usdc) ? BigInt(pos.position.debt) : BigInt(pos.wallet.usdc);
        input.value = microPctVal(cap, pct);
      }
      err('');
    }));
    const qAll = body.querySelector('[data-qall]');
    if (qAll && input) qAll.addEventListener('click', () => { input.value = ''; err(''); });
    body.querySelector('#ago').addEventListener('click', (e) => run(e.currentTarget));
  };

  const run = async (btn) => {
    const input = body.querySelector('#aamt');
    const text = input ? input.value.trim() : '';
    const req = { token: t.address, lltv: m.lltvPct, action: kind };
    if (kind === 'borrow' || kind === 'lend') {
      const micro = toMicro(text);
      if (micro == null || micro <= 0n) return err('Enter a valid USD amount.');
      req.amountMicro = micro.toString();
    } else if (kind === 'repay' && text) {
      const micro = toMicro(text);
      if (micro == null || micro <= 0n) return err('Enter a valid USD amount, or leave empty to close all.');
      req.amountMicro = micro.toString();
    } else if (kind === 'supply' || kind === 'withdraw') {
      const u = toUnits(text, t.decimals);
      if (u == null || BigInt(u) <= 0n) return err('Enter a number of shares.');
      req.amountUnits = u;
    }
    let r;
    try { r = await busy(btn, () => api('/api/v1/borrow/prepare', { method: 'POST', body: req })); }
    catch (e) { return err(errorText(e)); }
    confirm(r);
  };

  const confirm = (r) => {
    const sm = r.summary || {};
    const sym = sm.symbol || t.symbol;
    const lines = [];
    if (sm.kind === 'supply') lines.push(['Supplying', units(BigInt(sm.collateral) - BigInt(sm.collateralBefore), t.decimals) + ' ' + sym], ['Approval', 'Exact amount only']);
    if (sm.kind === 'borrow') lines.push(['Borrowing', fmtUsd2(sm.amount) + ' USDC'], ['Owed after', owed(sm.debt)]);
    if (sm.kind === 'repay' && sm.partial) lines.push(['Repaying', fmtUsd2(sm.amount) + ' USDC'], ['Owed after', owed(sm.debt)], ['Approval', fmtUsd2(sm.approve) + ' USDC (exact)']);
    if (sm.kind === 'repay' && !sm.partial) lines.push(['Closing debt', owed(sm.debtBefore) + ' USDC'], ['Approval', fmtUsd2(sm.approve) + ' USDC (reset to zero in batch)']);
    if (sm.kind === 'withdraw') lines.push(['Withdrawing', units(BigInt(sm.collateralBefore) - BigInt(sm.collateral), t.decimals) + ' ' + sym]);
    if (sm.kind === 'lend') lines.push(['Supplying', fmtUsd2(sm.amount) + ' USDC'], ['Supplied after', fmtUsd2(sm.lent)], ['Approval', 'Exact amount only']);
    if (sm.kind === 'unlend') lines.push(['Withdrawing', fmtUsd2(sm.amount) + ' USDC'], ['Supplied after', fmtUsd2(sm.lent)]);
    if (sm.apyPct != null && (sm.kind === 'lend' || sm.kind === 'unlend')) lines.push([sm.kind === 'lend' ? 'Earning' : 'Current APY', Number(sm.apyPct).toFixed(2) + '% a year']);
    if (sm.kind !== 'lend' && sm.kind !== 'unlend') lines.push(['Health after', healthText(sm.health)]);
    if (sm.liquidationUsdMicro) lines.push(['Liquidates at', price(sm.liquidationUsdMicro) + ' per ' + sym]);
    body.innerHTML = linesHtml(lines.map(([labelText, value]) => ({ label: labelText, value })))
      + (sm.kind === 'borrow' ? '<div class="warn" style="margin-top:10px">A stock price drop liquidates the position. The market oracle determines liquidation.</div>' : '')
      + '<button class="btn mint block" id="asign" type="button" style="margin-top:12px">Sign with wallet</button>'
      + '<button class="btn block ghost" id="aback" type="button" style="margin-top:8px">Back</button>'
      + '<p class="note">Your wallet asks before anything is sent. DOVI never signs for you.</p>'
      + '<p class="err" id="aerr"></p>';
    body.querySelector('#asign').addEventListener('click', (e) => sign(e.currentTarget, r, lines));
    body.querySelector('#aback').addEventListener('click', form);
  };

  const sign = async (btn, r, lines) => {
    let sent = null;
    try { sent = await busy(btn, () => wallet.sendCalls(r.calls.map((c) => ({ to: c.to, data: c.data })))); }
    catch (e) { return err(errorText(e)); }
    try { await api('/api/v1/borrow/confirm', { method: 'POST', body: { marketId: r.market.id, action: r.action, txHash: sent && sent.hash } }); } catch { /* chain truth */ }
    const msg = (r.action === 'repay' && r.summary && r.summary.partial) ? DONE.repayPartial : (DONE[r.action] || 'Transaction confirmed on Base.');
    const txHash = sent && /^0x[0-9a-fA-F]{64}$/.test(String(sent.hash || '')) ? sent.hash : '';
    const txLink = txHash ? '<a class="bw-txlink" href="https://basescan.org/tx/' + esc(txHash) + '" target="_blank" rel="noopener">View on BaseScan &#8599;</a>' : '';
    body.innerHTML = '<div class="rv ok"><div class="okmark" aria-hidden="true"><svg viewBox="0 0 52 52" width="58" height="58"><circle cx="26" cy="26" r="24" fill="none" stroke="currentColor" stroke-width="3" class="oc"/><path d="M15 27l8 8 14-16" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" class="op"/></svg></div>'
      + '<h3>Confirmed</h3><p class="rv-ok-body">' + esc(msg) + '</p>'
      + linesHtml(lines.map(([labelText, value]) => ({ label: labelText, value })))
      + txLink + '</div>'
      + '<button class="btn mint block" id="aclose" type="button" style="margin-top:12px">Done</button>';
    confetti(22);
    body.querySelector('#aclose').addEventListener('click', s.close);
    toast({ title: 'Confirmed', body: msg });
    if (onDone) onDone();
  };

  form();
}

function openMarket(t, m, onHome) {
  let timer = null;
  let tick = null;
  let input = null;
  let cur = null;
  const s = sheet('<h2>' + esc(t.symbol) + ' at ' + esc(String(m.lltvPct)) + '%</h2>'
    + '<p class="hint">Morpho USDC market backed by ' + esc(t.symbol) + ' on Base.</p>'
    + '<div id="mbody"><div class="skeleton" style="height:220px;border-radius:18px"></div></div>'
    + '<button class="btn block ghost" id="mc" type="button" style="margin-top:12px">Close</button>', { label: 'Borrow market', onClose: () => { clearInterval(tick); clearTimeout(timer); } });
  const body = s.el.querySelector('#mbody');
  const base = '/api/v1/borrow/position?token=' + encodeURIComponent(t.address) + '&lltv=' + encodeURIComponent(String(m.lltvPct)) + '&fresh=1';
  const asked = () => (input && toMicro(input.value) ? toMicro(input.value).toString() : '');

  const draw = (d) => {
    cur = d;
    const initVal = smartStart(d);
    const chips = presetsFor(d);
    body.innerHTML = '<div id="mspot">' + marketSpotlight(t, m, d) + '</div>'
      + '<div id="mprotect">' + protectBlock(d) + '</div>'
      + '<div id="macts">' + actionsBlock(d) + '</div>'
      + '<div id="mlive">' + positionBlock(d) + '</div>'
      + '<h2 class="mini" style="margin-top:16px">Borrow simulator</h2>'
      + '<input class="input" id="wamt" inputmode="decimal" value="' + esc(initVal) + '" autocomplete="off" aria-label="Borrow amount in USD">'
      + '<div class="bw-qchips">' + chips.map((c) => '<button class="bw-qchip" type="button" data-amt="' + c.val + '">' + esc(c.label) + '</button>').join('') + '</div>'
      + '<div id="wres" aria-live="polite" style="margin-top:10px">' + whatIfBlock(d) + '</div>'
      + '<div id="mfacts" style="margin-top:16px">' + walletBlock(d) + navWarn(d) + '</div>';
    input = body.querySelector('#wamt');
    const refreshSim = async () => {
      const typed = String(input.value || '').trim();
      if (typed && !toMicro(typed)) { body.querySelector('#wres').innerHTML = '<p class="hint">Enter a dollar amount like 5.00.</p>'; return; }
      try {
        const nd = await api(base + (asked() ? '&borrow=' + asked() : ''));
        cur = nd;
        body.querySelector('#wres').innerHTML = whatIfBlock(nd);
      } catch (e) { body.querySelector('#wres').innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; }
    };
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(refreshSim, TYPING_MS); });
    body.onclick = (ev) => {
      const amtBtn = ev.target.closest('[data-amt]');
      if (amtBtn && input) { input.value = amtBtn.dataset.amt; refreshSim(); return; }
      const actBtn = ev.target.closest('[data-act]');
      if (actBtn && cur) {
        const act = actBtn.dataset.act;
        let pre = '';
        if (act === 'borrow' && input && toMicro(input.value) != null && toMicro(input.value) <= BigInt(cur.maxBorrow || 0)) {
          pre = input.value.trim();
        }
        openAction(t, m, act, cur, () => { load(); if (onHome) onHome(); }, pre);
        return;
      }
      const pBtn = ev.target.closest('[data-p]');
      if (pBtn && cur && cur.protect) {
        const k = pBtn.dataset.p;
        const pre = k === 'repay'
          ? (BigInt(cur.protect.repayMicro) >= BigInt(cur.position.debt) ? '' : unitsText(cur.protect.repayMicro, 6))
          : unitsText(cur.protect.supplyUnits, cur.token.decimals);
        openAction(t, m, k, cur, () => { load(); if (onHome) onHome(); }, pre);
      }
    };
    if (asked()) refreshSim();
  };

  const load = async () => {
    try { draw(await api(base + '&borrow=' + toMicro(START_USD))); }
    catch (e) { body.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; }
  };

  tick = setInterval(async () => {
    if (document.hidden || !input) return;
    try {
      const d = await api(base + (asked() ? '&borrow=' + asked() : ''));
      cur = d;
      const ms = body.querySelector('#mspot'); if (ms) ms.innerHTML = marketSpotlight(t, m, d);
      const mp = body.querySelector('#mprotect'); if (mp) mp.innerHTML = protectBlock(d);
      const ma = body.querySelector('#macts'); if (ma) ma.innerHTML = actionsBlock(d);
      const live = body.querySelector('#mlive'); if (live) live.innerHTML = positionBlock(d);
      const facts = body.querySelector('#mfacts'); if (facts) facts.innerHTML = walletBlock(d) + navWarn(d);
      const res = body.querySelector('#wres'); if (res) res.innerHTML = whatIfBlock(d);
    } catch { /* retain last good values */ }
  }, REFRESH_MS);

  s.el.querySelector('#mc').addEventListener('click', s.close);
  load();
}

export async function renderBorrow(root, session, nav = {}) {
  root.innerHTML = backBar('Borrow', 'Borrow USDC against stocks you already hold.', 'borrow', { back: 'money', backLabel: 'Money' })
    + '<div class="skeleton" style="height:220px;border-radius:22px"></div>';
  const [mktRes, pfRes, tokRes] = await Promise.allSettled([
    api('/api/v1/borrow/markets'),
    api('/api/v1/borrow/portfolio'),
    api('/api/tokens'),
  ]);
  if (mktRes.status !== 'fulfilled') {
    root.innerHTML = backBar('Borrow', '', 'borrow', { back: 'money', backLabel: 'Money' }) + '<p class="err">' + esc(errorText(mktRes.reason)) + '</p>';
    return;
  }
  const d = mktRes.value;
  const pf = pfRes.status === 'fulfilled' ? pfRes.value : null;
  const tokInfo = tokRes.status === 'fulfilled' && tokRes.value && tokRes.value.enabled ? tokRes.value : null;

  const extraBySym = new Map();
  const logoBySym = new Map();
  const list = d.markets || [];
  for (const t of list) if (t.logo) logoBySym.set(String(t.symbol).toUpperCase(), t.logo);
  if (tokInfo && Array.isArray(tokInfo.tokens)) {
    const bals = tokInfo.balances || {};
    for (const tk of tokInfo.tokens) {
      const k = String(tk.symbol).toUpperCase();
      const b = bals[tk.symbol];
      extraBySym.set(k, { name: tk.name, priceUsd: tk.priceUsd, balUnits: BigInt((b && b.units) || 0) });
      if (tk.logo) logoBySym.set(k, tk.logo);
    }
  }

  const lim = d.limits;
  const countOpen = (p) => (p ? p.markets.filter((m) => BigInt(m.debt || 0) > 0n || BigInt(m.collateral || 0) > 0n || BigInt(m.lent || 0) > 0n).length : 0);
  const openN = countOpen(pf);
  const startTab = nav.arg === 'loans' ? 'loans' : 'markets';
  const mp = marketsPane(list, lim, extraBySym, d.error);

  root.innerHTML = backBar('Borrow', 'Borrow USDC against stocks you already hold.', 'borrow', { back: 'money', backLabel: 'Money' })
    + '<section class="hero-card hero-card--pro" aria-label="Borrow against stocks">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="lk-pro-top"><div class="lk-pro-copy"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Borrow on Base</span><h2 class="lk-pro-copy-h">Borrow against your stocks</h2><p>Supply tokenized shares as collateral to borrow USDC, or lend USDC into stock markets. Up to $' + capUsd(lim) + ' per borrow, $' + owedUsd(lim) + ' total, ' + Number(lim.minHealth).toFixed(2) + ' min health.</p></div>' + COIN + '</div>'
    + '<div id="hero-stats">' + heroStats(pf, lim) + '</div>'
    + '</section>'
    + '<div class="seg" role="tablist" aria-label="Borrow" style="margin-top:14px">'
    + tabBtn('markets', 'Markets', startTab === 'markets', 0) + tabBtn('loans', 'My loans', startTab === 'loans', openN)
    + '</div>'
    + '<section id="pane-markets" role="tabpanel" aria-labelledby="tab-markets"' + (startTab === 'markets' ? '' : ' hidden') + '>'
    + mp.html
    + '</section>'
    + '<section id="pane-loans" role="tabpanel" aria-labelledby="tab-loans"' + (startTab === 'loans' ? '' : ' hidden') + '><div id="loans-body">' + loansPane(pf, lim, logoBySym) + '</div></section>';

  const setTab = (name) => {
    root.querySelectorAll('.seg-b[data-bt]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.bt === name)));
    for (const k of ['markets', 'loans']) { const pane = root.querySelector('#pane-' + k); if (pane) pane.hidden = k !== name; }
  };
  mp.wire(root);
  const marketById = new Map();
  for (const t of list) for (const m of t.markets) marketById.set(String(m.id), { t, m });

  const openToken = (symbol) => {
    const t = list.find((x) => x.symbol === symbol);
    if (!t) return;
    const usableM = t.markets.filter((mm) => mm.lltvPct <= lim.maxLltvPct);
    const overM = t.markets.filter((mm) => mm.lltvPct > lim.maxLltvPct);
    const rowHtml = (mm, isOver) => '<button class="hrow" type="button" data-mkt="' + esc(String(mm.lltvPct)) + '"' + (isOver ? ' style="opacity:.7"' : '') + '>'
      + '<span class="grow"><b>' + esc(mm.loan) + ' against ' + esc(t.symbol) + '</b>'
      + '<small>' + esc(String(mm.lltvPct)) + '% LTV | ' + esc(compactUsd(mm.liquidityUsd || 0)) + ' available</small></span>'
      + '<span class="end"><span class="chip sm">' + (isOver ? 'Cap ' + lim.maxLltvPct + '%' : 'Open') + '</span></span></button>';
    const s = sheet('<h2>' + esc(t.symbol) + ' markets</h2><p class="hint">Choose a Morpho USDC market on Base for ' + esc(t.symbol) + '.</p>'
      + (usableM.length ? '<div class="listcard">' + usableM.map((mm) => rowHtml(mm, false)).join('') + '</div>' : '')
      + (overM.length ? '<p class="bw-sep">Above DOVI ' + lim.maxLltvPct + '% cap (view only)</p><div class="listcard">' + overM.map((mm) => rowHtml(mm, true)).join('') + '</div>' : '')
      + '<p class="note">Borrowing requires at least ' + Number(lim.minHealth).toFixed(2) + ' health, max $' + capUsd(lim) + ' per borrow, and $' + owedUsd(lim) + ' total across all markets.</p>'
      + '<button class="btn block ghost" id="tk-c" type="button">Close</button>', { label: 'Markets' });
    s.el.querySelectorAll('[data-mkt]').forEach((mb) => mb.addEventListener('click', () => {
      const mm = t.markets.find((x) => String(x.lltvPct) === mb.dataset.mkt);
      if (!mm) return;
      s.close();
      openMarket(t, mm, refreshHome);
    }));
    s.el.querySelector('#tk-c').addEventListener('click', s.close);
  };

  root.addEventListener('click', (e) => {
    const b = e.target.closest('[data-bt]');
    if (b) return setTab(b.dataset.bt);
    const tk = e.target.closest('[data-tk]');
    if (tk) return openToken(tk.dataset.tk);
    const mk = e.target.closest('[data-mk]');
    if (mk) { const hit = marketById.get(mk.dataset.mk); if (hit) openMarket(hit.t, hit.m, refreshHome); return; }
    const pr = e.target.closest('[data-protect]');
    if (pr) { const hit = marketById.get(pr.dataset.protect); if (hit) openMarket(hit.t, hit.m, refreshHome); }
  });

  const refreshHome = async () => {
    let p = null;
    try { p = await api('/api/v1/borrow/portfolio'); } catch { return; }
    const hs = root.querySelector('#hero-stats'); if (hs) hs.innerHTML = heroStats(p, lim);
    const lb = root.querySelector('#loans-body'); if (lb) lb.innerHTML = loansPane(p, lim, logoBySym);
    const tl = root.querySelector('#tab-loans');
    if (tl) {
      const n = countOpen(p);
      tl.innerHTML = 'My loans' + (n ? ' <span class="seg-n">' + n + '</span>' : '');
    }
  };

  const auto = setInterval(async () => {
    if (!root.isConnected) { clearInterval(auto); return; }
    if (document.hidden) return;
    await refreshHome();
  }, REFRESH_MS * 2);

  void session;
}
