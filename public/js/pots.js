// Pots: named sub balances. A pot either sits in the books alone or is backed by a claim on Base
// that holds the money until it is withdrawn or refunded. The screen is a list plus one pot at a
// time, and #pots/<id> is a real address so a pot can be linked and the back button works.
import { api } from './api.js?v=8be0a82316';
import { esc, usd, validAmount } from './format.js?v=8be0a82316';
import { busy, errorText, toast, sheet } from './ui.js?v=8be0a82316';
import { backBar } from './flow.js?v=8be0a82316';
import { confetti } from './fx.js?v=8be0a82316';
import * as wallet from './wallet.js?v=8be0a82316';

const naira = (kobo) => '\u20a6' + (Number(kobo || 0) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const money = (micro, cur) => (String(cur || 'USD').toUpperCase() === 'NGN' ? naira(micro) : usd(micro));
const day = (sec) => new Date(Number(sec) * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const stampOf = (ms) => new Date(Number(ms)).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const scan = (hash) => 'https://basescan.org/tx/' + encodeURIComponent(String(hash));
const plural = (n, one, many) => (n === 1 ? one : many || one + 's');

const TEMPLATES = [
  { name: 'Tax reserve', purpose: 'VAT and company tax', target: '' },
  { name: 'Emergency fund', purpose: 'Rainy day buffer', target: '1000' },
  { name: 'Rent', purpose: 'Monthly housing', target: '' },
  { name: 'Travel', purpose: 'Flights and stays', target: '500' },
  { name: 'Stock trading', purpose: 'Money set aside to buy dips', target: '' },
];

const JAR = '<svg viewBox="0 0 160 160" fill="none" aria-hidden="true" class="pots-jar">'
  + '<defs>'
  + '<radialGradient id="pjGlow" cx="50%" cy="44%" r="58%"><stop offset="0" stop-color="#24e47d" stop-opacity=".2"/><stop offset="1" stop-color="#24e47d" stop-opacity="0"/></radialGradient>'
  + '<linearGradient id="pjGlass" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#5cf0a0" stop-opacity=".34"/><stop offset="1" stop-color="#0c6f45" stop-opacity=".16"/></linearGradient>'
  + '<linearGradient id="pjCoin" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffe59b"/><stop offset="1" stop-color="#e0a100"/></linearGradient>'
  + '</defs>'
  + '<circle cx="80" cy="80" r="64" fill="url(#pjGlow)"/>'
  + '<circle cx="80" cy="80" r="58" stroke="rgba(12,111,69,.18)" stroke-width="1.4" stroke-dasharray="3 7"/>'
  + '<circle cx="80" cy="80" r="47" stroke="rgba(12,111,69,.1)"/>'
  + '<path d="M52 76c0-8 6-14 14-14h28c8 0 14 6 14 14v32c0 12-9 20-28 20s-28-8-28-20z" fill="url(#pjGlass)" stroke="#0c6f45" stroke-opacity=".55" stroke-width="1.8"/>'
  + '<rect x="58" y="50" width="44" height="13" rx="6.5" fill="#0c6f45" fill-opacity=".16" stroke="#0c6f45" stroke-opacity=".55" stroke-width="1.8"/>'
  + '<path d="M60 56h40" stroke="#0c6f45" stroke-opacity=".3" stroke-width="1.4" stroke-linecap="round"/>'
  + '<ellipse cx="80" cy="104" rx="22" ry="6.4" fill="url(#pjCoin)"/>'
  + '<ellipse cx="80" cy="99" rx="22" ry="6.4" fill="url(#pjCoin)"/>'
  + '<ellipse cx="80" cy="94" rx="22" ry="6.4" fill="#ffe59b"/>'
  + '<ellipse cx="80" cy="94" rx="14" ry="3.9" fill="none" stroke="#e0a100" stroke-opacity=".55"/>'
  + '<path d="M62 82c0-4 1-8 3-11" stroke="#fff" stroke-opacity=".5" stroke-width="2.6" stroke-linecap="round"/>'
  + '<path d="M120 44l2.2 5.8 5.8 2.2-5.8 2.2-2.2 5.8-2.2-5.8-5.8-2.2 5.8-2.2z" fill="#e0a100" fill-opacity=".7"/>'
  + '<path d="M40 96l1.6 4.4 4.4 1.6-4.4 1.6-1.6 4.4-1.6-4.4-4.4-1.6 4.4-1.6z" fill="#24e47d" fill-opacity=".55"/>'
  + '</svg>';

/* what this pot is, where its money is, and what can be done next */
function stateOf(p) {
  if (p.closed) return { key: 'closed', badge: 'Closed', line: 'This pot is closed. Its history stays here.', tone: '' };
  if (!p.claimId) return { key: 'books', badge: null, line: '', tone: '' };
  const expired = p.claimStatus === 'funded' && Number(p.claimExpiry) * 1000 < Date.now();
  if (expired) return { key: 'expired', badge: 'Expired', line: 'The claim expired on ' + day(p.claimExpiry) + '. Refund it and the money comes back.', tone: 'warn' };
  if (p.claimStatus === 'claimed') return { key: 'settled', badge: 'Settled', line: 'The claim was withdrawn to your wallet.', tone: '' };
  if (p.claimStatus === 'returned') return { key: 'returned', badge: 'Refunded', line: 'The claim was refunded to your wallet.', tone: '' };
  if (p.claimStatus === 'draft') return { key: 'draft', badge: 'Unfinished', line: 'A funding was started but never confirmed. Open the activity for the receipt.', tone: 'warn' };
  return { key: 'chain', badge: 'On Base', line: 'Held on Base in a claim only you can withdraw, until ' + day(p.claimExpiry) + '.', tone: '' };
}

function pctOf(p, total) {
  if (p.progress != null) return Math.max(0, Math.min(100, Number(p.progress)));
  const t = Number(total || 0);
  return t > 0 ? Math.max(0, Math.min(100, Math.round((Number(p.balance) / t) * 100))) : 0;
}

function ring(pct, size, stroke, label) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(100, Number(pct) || 0));
  const left = c - (c * p) / 100;
  return '<span class="pots-ringwrap" style="width:' + size + 'px;height:' + size + 'px;--c:' + c.toFixed(2) + '">'
    + '<svg class="pots-ring" viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="true">'
    + '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" class="pots-ring-t" stroke-width="' + stroke + '"/>'
    + '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" class="pots-ring-v" stroke-width="' + stroke + '" stroke-dasharray="' + c.toFixed(2) + '" stroke-dashoffset="' + left.toFixed(2) + '" transform="rotate(-90 ' + size / 2 + ' ' + size / 2 + ')"/>'
    + '</svg><b class="pots-ring-n">' + (label != null ? esc(label) : Math.round(p) + '%') + '</b></span>';
}

function stateBadge(st) {
  if (!st.badge) return '';
  const tone = st.key === 'chain' ? 'gold' : st.key === 'expired' || st.key === 'draft' ? 'warn' : 'ok';
  return '<span class="pots-badge ' + tone + '">' + esc(st.badge) + '</span>';
}

function potCard(p, total, i) {
  const st = stateOf(p);
  const pct = pctOf(p, total);
  const goal = p.targetAmount != null;
  const reached = goal && Number(p.progress) >= 100;
  const primary = st.key === 'expired'
    ? '<button class="btn sm mint" type="button" data-refund="' + esc(p.id) + '">Refund</button>'
    : st.key === 'chain'
      ? '<button class="btn sm mint" type="button" data-wd="' + esc(p.id) + '">Withdraw</button>'
      : '<button class="btn sm mint" type="button" data-fund="' + esc(p.id) + '">Fund on Base</button>';
  const secondary = st.key === 'books' && Number(p.balance) > 0
    ? '<button class="btn sm ghost" type="button" data-out="' + esc(p.id) + '">Take out</button>'
    : '';
  return '<article class="card pots-card' + (reached ? ' is-reached' : '') + '" data-pot="' + esc(p.id) + '" style="--i:' + (Number(i) || 0) + '">'
    + '<button class="pots-open" type="button" data-open="' + esc(p.id) + '">'
    + ring(pct, 58, 6)
    + '<span class="pots-mid"><span class="pots-name">' + esc(p.name) + stateBadge(st) + '</span>'
    + (p.purpose ? '<small>' + esc(p.purpose) + '</small>' : '')
    + '<small class="pots-goal">' + (goal ? esc(money(p.balance, p.currency)) + ' of ' + esc(money(p.targetAmount, p.currency)) + (reached ? ', goal reached' : '') : esc(money(p.balance, p.currency)) + ' set aside') + '</small></span>'
    + '<span class="pots-amt">' + esc(money(p.balance, p.currency)) + '</span>'
    + '</button>'
    + '<div class="pots-foot">' + primary + secondary + '<span class="sp"></span><span class="pots-when">' + esc(day(Number(p.createdAt) / 1000)) + '</span></div>'
    + '</article>';
}

function potDetailHead(p) {
  const st = stateOf(p);
  const goal = p.targetAmount != null;
  const pct = pctOf(p, 1);
  return '<section class="hero-card hero-card--pro pots-hero" aria-label="' + esc(p.name) + '">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="pots-hero-top">' + ring(pct, 92, 8) + '<div class="pots-hero-copy"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Pot</span>'
    + '<h1 class="pots-h1">' + esc(p.name) + '</h1>'
    + (p.purpose ? '<p class="pots-sub">' + esc(p.purpose) + '</p>' : '')
    + '<p class="pots-bal">' + esc(money(p.balance, p.currency)) + '</p>'
    + (goal ? '<p class="pots-sub">' + Math.round(pct) + '% of ' + esc(money(p.targetAmount, p.currency)) + '</p>' : '')
    + '</div></div>'
    + '<div class="pots-state">' + stateBadge(st) + (st.line ? '<span>' + esc(st.line) + (p.claimTx ? ' <a href="' + esc(scan(p.claimTx)) + '" target="_blank" rel="noopener">Receipt</a>' : '') + '</span>' : '<span>Money in the books, not on chain yet.</span>') + '</div>'
    + '</section>';
}

/* Every entry has a page: what it was, how much, when, the claim behind it and the receipt.
   Shared by the pot screen and the Activity screen. */
export function openPotEvent(e, potName) {
  const word = { fund: 'Funded on Base', withdraw: 'Withdrawn', refund: 'Refunded', move_in: 'Added from wallet', move_out: 'Taken out to wallet' }[e.kind] || e.kind;
  const short = (h) => String(h).slice(0, 10) + '\u2026' + String(h).slice(-6);
  const rows = [
    ['When', esc(stampOf(e.createdAt))],
    ['Pot', esc(potName || 'Pot')],
    ['Type', esc(word)],
    ['Amount', esc(usd(e.amountMicro))],
    ['Token', esc(e.token || 'USDC')],
    e.claimId ? ['Claim', '<span class="mono">' + esc(short(e.claimId)) + '</span>'] : null,
    e.txHash ? ['Transaction', '<span class="mono">' + esc(short(e.txHash)) + '</span>'] : null,
    ['Reference', '<span class="mono">' + esc(String(e.id).slice(0, 24)) + '</span>'],
  ].filter(Boolean).map(([k, v]) => '<div class="r"><span>' + esc(k) + '</span><b>' + v + '</b></div>').join('');
  const s = sheet('<div class="rv"><div class="dh"><h2>' + esc(word) + '</h2><span class="chip sm">' + esc(potName || 'Pot') + '</span></div>'
    + '<p class="act-amt">' + esc(usd(e.amountMicro)) + '</p>'
    + '<div class="card rv-rows"><div class="rows">' + rows + '</div></div>'
    + (e.txHash ? '<a class="btn block ghost" href="' + esc(scan(e.txHash)) + '" target="_blank" rel="noopener" style="margin-top:12px">View on the block explorer</a>' : '')
    + '<button class="btn block" id="ev-c" type="button" style="margin-top:8px">Close</button></div>', { label: 'Pot activity details', cls: 'rvback' });
  s.el.querySelector('#ev-c').addEventListener('click', s.close);
}

export async function renderPots(root, session, { arg } = {}) {
  root.innerHTML = '<div class="page pots"><div class="skeleton" style="height:220px"></div></div>';
  let data;
  const limits = await api('/api/me/summary').then((sm) => sm.limits).catch(() => null);
  const minUsd = limits ? Number(limits.minMicro) / 1e6 : 0;
  try { data = await api('/api/v1/ledger/pots'); }
  catch (e) { root.innerHTML = '<div class="page pots">' + backBar('Pots', '', '', { back: 'money', backLabel: 'Money' }) + '<p class="err">' + esc(errorText(e)) + '</p></div>'; return; }

  let wrap = null;
  const byId = (id) => data.pots.find((p) => p.id === id) || null;
  if (arg && byId(arg)) return renderDetail(root, session, data, byId(arg));
  if (arg) {
    let one = null;
    try { one = (await api('/api/v1/ledger/pots/' + encodeURIComponent(arg))).pot; } catch { one = null; }
    if (one) return renderDetail(root, session, data, one);
    toast({ title: 'That pot is gone', body: 'It may have been deleted.', icon: 'i' });
  }

  root.innerHTML = '';
  wrap = document.createElement('div');
  wrap.className = 'page pots';
  root.appendChild(wrap);

  const S = { q: '', filter: 'all', sort: 'new' };
  const counts = () => ({
    all: data.pots.length,
    base: data.pots.filter((p) => p.claimId).length,
    goals: data.pots.filter((p) => p.targetAmount != null).length,
    empty: data.pots.filter((p) => Number(p.balance) === 0).length,
  });
  const onBase = data.pots.filter((p) => p.claimId).reduce((a, p) => a + Number(p.balance), 0);

  function visible() {
    const q = S.q.trim().toLowerCase();
    let list = data.pots.filter((p) => {
      if (S.filter === 'base' && !p.claimId) return false;
      if (S.filter === 'goals' && p.targetAmount == null) return false;
      if (S.filter === 'empty' && Number(p.balance) !== 0) return false;
      return !q || String(p.name).toLowerCase().includes(q) || String(p.purpose || '').toLowerCase().includes(q);
    });
    if (S.sort === 'big') list = list.slice().sort((a, b) => Number(b.balance) - Number(a.balance));
    else if (S.sort === 'goal') list = list.slice().sort((a, b) => pctOf(b, data.total) - pctOf(a, data.total));
    else if (S.sort === 'name') list = list.slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
    return list;
  }

  function paint() {
    const n = counts();
    const list = visible();
    const box = wrap.querySelector('#pot-list');
    if (!data.pots.length) {
      box.innerHTML = '<div class="pots-empty"><div class="pots-empty-art">' + JAR + '</div><h3>No pots yet</h3><p>Name a pot for the money you want to keep apart, like tax, rent or a trading stack. Money in a pot is still yours, it is just labelled.</p><button class="btn mint" type="button" id="pe-new">Create your first pot</button><div class="pots-tpl">' + TEMPLATES.slice(0, 4).map((t) => '<button class="chip" type="button" data-tpl="' + esc(t.name) + '">' + esc(t.name) + '</button>').join('') + '</div></div>';
      box.querySelector('#pe-new').addEventListener('click', () => openCreate());
      box.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => openCreate(TEMPLATES.find((t) => t.name === b.dataset.tpl))));
      return;
    }
    if (!list.length) { box.innerHTML = '<p class="note">No pot matches that. Clear the search or pick another filter.</p>'; return; }
    box.innerHTML = list.map((p, i) => potCard(p, data.total, i)).join('');
    box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => { location.hash = 'pots/' + b.dataset.open; }));
    box.querySelectorAll('[data-fund]').forEach((b) => b.addEventListener('click', () => fund(byId(b.dataset.fund))));
    box.querySelectorAll('[data-wd]').forEach((b) => b.addEventListener('click', () => withdraw(byId(b.dataset.wd))));
    box.querySelectorAll('[data-refund]').forEach((b) => b.addEventListener('click', () => refund(byId(b.dataset.refund))));
    box.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', () => takeOutSheet(byId(b.dataset.out))));
  }

  wrap.innerHTML = '<div class="potshead"><div><h1 class="pots-title">Pots</h1><p class="pots-lede">Set money aside in named pots. A pot held on Base keeps its money in a claim only you can withdraw.</p></div><button class="btn mint" type="button" id="pot-new">New pot</button></div>'
    + '<section class="card pots-sum" aria-label="Held in pots">'
    + '<div class="pots-sum-main"><div><small>Held in pots</small><b class="pots-total" id="pot-total">' + esc(money(data.total, data.currency)) + '</b><span class="pots-sum-sub" id="pot-sub">' + esc(data.pots.length ? data.pots.length + ' ' + plural(data.pots.length, 'pot') + ', ' + counts().base + ' on Base' : 'Nothing set aside yet') + '</span></div>'
    + '<span class="pots-sum-side" id="pot-base">' + esc(money(onBase, data.currency)) + '<small>on Base</small></span></div>'
    + '</section>'
    + '<div class="card pots-tools">'
    + '<label class="pots-search"><span class="sr">Search pots</span><input class="input" id="pot-q" type="search" placeholder="Search pots" autocomplete="off"></label>'
    + '<div class="pots-filters" role="group" aria-label="Filter pots">' + [['all', 'All'], ['base', 'On Base'], ['goals', 'Goals'], ['empty', 'Empty']].map(([k, l]) => '<button class="chip" type="button" data-f="' + k + '" aria-pressed="' + (k === 'all') + '">' + l + '<span class="pots-n" data-fn="' + k + '"></span></button>').join('') + '<label class="pots-sort"><span class="sr">Sort pots</span><select id="pot-sort"><option value="new">Newest</option><option value="big">Biggest</option><option value="goal">Closest to goal</option><option value="name">Name</option></select></label></div>'
    + '</div>'
    + '<div id="pot-list" class="pots-grid"></div>';

  const paintCounts = () => {
    const n = counts();
    wrap.querySelectorAll('[data-fn]').forEach((el) => { el.textContent = String(n[el.dataset.fn] ?? 0); });
  };

  wrap.querySelector('#pot-new').addEventListener('click', () => openCreate());
  wrap.querySelector('#pot-q').addEventListener('input', (ev) => { S.q = ev.target.value; paint(); });
  wrap.querySelector('#pot-sort').addEventListener('change', (ev) => { S.sort = ev.target.value; paint(); });
  wrap.querySelectorAll('[data-f]').forEach((b) => b.addEventListener('click', () => {
    S.filter = b.dataset.f;
    wrap.querySelectorAll('[data-f]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    paint();
  }));

  async function refresh() {
    if (!wrap) return;
    try {
      data = await api('/api/v1/ledger/pots');
      const t = wrap.querySelector('#pot-total'); if (t) t.textContent = money(data.total, data.currency);
      const sub = wrap.querySelector('#pot-sub'); if (sub) sub.textContent = data.pots.length ? data.pots.length + ' ' + plural(data.pots.length, 'pot') + ', ' + counts().base + ' on Base' : 'Nothing set aside yet';
      const ob = wrap.querySelector('#pot-base'); if (ob) ob.innerHTML = esc(money(data.pots.filter((p) => p.claimId).reduce((a, p) => a + Number(p.balance), 0), data.currency)) + '<small>on Base</small>';
      paintCounts(); paint();
    } catch (e) { toast({ title: 'Could not refresh', body: errorText(e), tone: 'bad', icon: '!' }); }
  }

  function openCreate(pre = null) {
    const tplCard = (t, i) => '<button class="pots-tplcard" type="button" data-tpl="' + i + '"><span class="pots-tpl-ic" aria-hidden="true">' + ['\u25a4', '\u26a1', '\u2302', '\u2708', '\u2197'][i % 5] + '</span><span><b>' + esc(t.name) + '</b><small>' + esc(t.purpose) + '</small></span></button>';
    const s = sheet('<h2>New pot</h2><p class="hint">A name, and a target if you are saving toward something.</p>'
      + '<div class="pots-tplwrap" role="group" aria-label="Start from a template">' + TEMPLATES.map(tplCard).join('') + '</div>'
      + '<label class="field" for="nn">Pot name</label><input class="input" id="nn" maxlength="40" autocomplete="off" placeholder="Tax reserve" value="' + esc(pre ? pre.name : '') + '">'
      + '<div class="pots-grid2"><div><label class="field" for="nt">Target in dollars, optional</label><input class="input" id="nt" inputmode="decimal" placeholder="500" value="' + esc(pre ? pre.target : '') + '"></div>'
      + '<div><label class="field" for="np">Why, optional</label><input class="input" id="np" maxlength="120" placeholder="VAT and company tax" value="' + esc(pre ? pre.purpose : '') + '"></div></div>'
      + '<div class="pots-preview" id="nprev" aria-live="polite"></div>'
      + '<p class="err" id="nmsg" role="alert" hidden></p><div class="pots-acts"><button class="btn block mint" id="ngo" type="button">Create pot</button></div>', { label: 'New pot' });
    const m = s.el.querySelector('#nmsg');
    const nn = s.el.querySelector('#nn'); const nt = s.el.querySelector('#nt'); const np = s.el.querySelector('#np');
    function preview() {
      const name = nn.value.trim() || 'Your pot';
      const target = nt.value.trim();
      const goal = target && validAmount(target) ? Number(target) : null;
      s.el.querySelector('#nprev').innerHTML = ring(0, 46, 5, '$0') + '<span><b>' + esc(name) + '</b><small>' + (goal ? 'Goal ' + esc(usd(Math.round(goal * 1e6))) : 'No target, just a place to keep money') + '</small></span>';
    }
    [nn, nt].forEach((el) => el.addEventListener('input', preview));
    s.el.querySelectorAll('[data-tpl]').forEach((b) => b.addEventListener('click', () => {
      const t = TEMPLATES[Number(b.dataset.tpl)];
      nn.value = t.name; nt.value = t.target; np.value = t.purpose;
      s.el.querySelectorAll('.pots-tplcard').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      preview(); nt.focus();
    }));
    preview();
    s.el.querySelector('#ngo').addEventListener('click', () => busy(s.el.querySelector('#ngo'), async () => {
      m.hidden = true;
      const name = nn.value.trim();
      const target = nt.value.trim();
      if (name.length < 2) { m.hidden = false; m.textContent = 'Give the pot a name.'; return; }
      if (target && !validAmount(target)) { m.hidden = false; m.textContent = 'The target must be an amount like 500.'; return; }
      try {
        const r = await api('/api/v1/ledger/pots', { method: 'POST', body: { name, targetAmount: target || null, purpose: np.value.trim() || null } });
        s.close(); confetti(40); toast({ title: 'Pot created', ms: 2000 });
        await refresh();
        if (r && r.pot && r.pot.id) location.hash = 'pots/' + r.pot.id;
      } catch (e) { m.hidden = false; m.textContent = errorText(e); }
    }));
  }

  /* funding signs two calls: the allowance, then the claim to the pot owner */
  function fund(pot) {
    const chips = (minUsd > 0 && minUsd < 5 ? [String(minUsd)] : []).concat(['5', '10', '25', '50', '100']);
    const s = sheet('<h2>Fund ' + esc(pot.name) + '</h2><p class="hint">This moves USDC from your wallet into a claim on Base that only you can withdraw. The receipt is kept on the pot.</p>'
      + '<div class="amount-chips">' + chips.map((v) => '<button type="button" class="chip pc" data-v="' + v + '">$' + v + '</button>').join('') + '</div>'
      + '<label class="field" for="fa">Amount in dollars</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="fa" inputmode="decimal" placeholder="' + (minUsd ? minUsd.toFixed(2) : '0.00') + '" autocomplete="off"></div>'
      + (minUsd ? '<p class="hint" id="fmin">The minimum for a claim on Base is ' + esc(usd(Math.round(minUsd * 1e6))) + '.</p>' : '')
      + '<p class="hint">The DOVI fee is charged only when you withdraw, and you get it back if the claim expires.</p>'
      + '<p class="err" id="fm" role="alert" hidden></p><div class="pots-acts"><button class="btn block mint" id="fg" type="button">Sign and fund</button></div>', { label: 'Fund pot' });
    s.el.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', () => { s.el.querySelector('#fa').value = b.dataset.v; }));
    s.el.querySelector('#fg').addEventListener('click', () => busy(s.el.querySelector('#fg'), async () => {
      const amount = s.el.querySelector('#fa').value.trim();
      const m = s.el.querySelector('#fm');
      m.hidden = true;
      if (!validAmount(amount)) { m.hidden = false; m.textContent = 'Enter an amount like 5 or 5.50.'; return; }
      if (minUsd && Number(amount) < minUsd) { m.hidden = false; m.textContent = 'The minimum for a claim on Base is ' + usd(Math.round(minUsd * 1e6)) + '.'; return; }
      try {
        const d = await api('/api/v1/ledger/pots/' + pot.id + '/fund', { method: 'POST', body: { amount, address: await wallet.address() } });
        try {
          await wallet.sendCalls(d.claim.txs.map((t) => ({ to: t.to, data: t.data })));
        } catch (walletErr) {
          await api('/api/v1/ledger/pots/' + pot.id + '/fund/cancel', { method: 'POST', body: {} }).catch(() => {});
          throw walletErr;
        }
        await api('/api/v1/ledger/pots/' + pot.id + '/confirm', { method: 'POST', body: {} });
        s.close(); confetti(36); toast({ title: 'Pot funded on Base', ms: 2400 });
        await settled(pot);
      } catch (e) { m.hidden = false; m.textContent = errorText(e); }
    }));
  }

  async function settled(pot) {
    if (!wrap) { location.reload(); return; }
    await refresh();
    location.hash = 'pots/' + pot.id;
  }

  function withdraw(pot) {
    const s = sheet('<h2>Withdraw from ' + esc(pot.name) + '</h2><p class="hint">This claims the money back to your wallet. The claim fee is taken now, the rest returns.</p>'
      + '<p class="err" id="wm" role="alert" hidden></p><div class="pots-acts"><button class="btn block mint" id="wg" type="button">Sign and withdraw</button></div>', { label: 'Withdraw' });
    s.el.querySelector('#wg').addEventListener('click', () => busy(s.el.querySelector('#wg'), async () => {
      const m = s.el.querySelector('#wm'); m.hidden = true;
      try {
        const d = await api('/api/v1/ledger/pots/' + pot.id + '/withdraw', { method: 'POST' });
        await wallet.sendCalls([{ to: d.tx.to, data: d.tx.data }]);
        await api('/api/v1/ledger/pots/' + pot.id + '/withdraw/confirm', { method: 'POST', body: {} });
        s.close(); toast({ title: 'Back in your wallet', ms: 2400 });
        await settled(pot);
      } catch (e) { m.hidden = false; m.textContent = errorText(e); }
    }));
  }

  function refund(pot) {
    const s = sheet('<h2>Refund ' + esc(pot.name) + '</h2><p class="hint">The claim expired, so the whole amount and the fee come back to your wallet.</p>'
      + '<p class="err" id="rm2" role="alert" hidden></p><div class="pots-acts"><button class="btn block mint" id="rg2" type="button">Sign and refund</button></div>', { label: 'Refund' });
    s.el.querySelector('#rg2').addEventListener('click', () => busy(s.el.querySelector('#rg2'), async () => {
      const m = s.el.querySelector('#rm2'); m.hidden = true;
      try {
        const d = await api('/api/v1/ledger/pots/' + pot.id + '/refund', { method: 'POST' });
        await wallet.sendCalls([{ to: d.tx.to, data: d.tx.data }]);
        await api('/api/v1/ledger/pots/' + pot.id + '/refund/confirm', { method: 'POST', body: {} });
        s.close(); toast({ title: 'Refunded in full', ms: 2400 });
        await settled(pot);
      } catch (e) { m.hidden = false; m.textContent = errorText(e); }
    }));
  }

  /* A pot balance that lives only in the books can be moved back to the wallet. The reverse is not
     offered on the pot page any more: money in a pot should be real money, funded on Base. */
  function takeOutSheet(pot) {
    const s = sheet('<h2>Take money out of ' + esc(pot.name) + '</h2><p class="hint">Moves the balance from the pot back to your wallet in the books. This pot holds no claim on Base, so there is nothing to withdraw on chain.</p>'
      + '<div class="amount-chips">' + ['1', '5', '10', '25', '50'].map((v) => '<button type="button" class="chip pc" data-v="' + v + '">$' + v + '</button>').join('') + '</div>'
      + '<label class="field" for="ma">Amount in dollars</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="ma" inputmode="decimal" placeholder="0.00" autocomplete="off"></div>'
      + '<p class="err" id="mm" role="alert" hidden></p><div class="pots-acts"><button class="btn block mint" id="mg" type="button">Move to wallet</button></div>', { label: 'Move money' });
    s.el.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', () => { s.el.querySelector('#ma').value = b.dataset.v; }));
    s.el.querySelector('#mg').addEventListener('click', () => busy(s.el.querySelector('#mg'), async () => {
      const amount = s.el.querySelector('#ma').value.trim();
      const m = s.el.querySelector('#mm'); m.hidden = true;
      if (!validAmount(amount)) { m.hidden = false; m.textContent = 'Enter an amount like 5 or 5.50.'; return; }
      try {
        await api('/api/v1/ledger/pots/' + pot.id + '/move', { method: 'POST', body: { direction: 'out', amount } });
        s.close(); toast({ title: 'Moved back to your wallet', ms: 2200 });
        location.reload();
      } catch (e) { m.hidden = false; m.textContent = errorText(e); }
    }));
  }

  paintCounts();
  paint();
  void session;

  /* ---------- one pot ---------- */

  async function renderDetail(rootEl, sessionEl, list, pot) {
    rootEl.innerHTML = '';
    const page = document.createElement('div');
    page.className = 'page pots pots-detail';
    rootEl.appendChild(page);
    let act = { events: [], total: 0, offset: 0 };
    const loadAct = async (offset = 0) => {
      const d = await api('/api/v1/ledger/pots/' + pot.id + '/activity?limit=20&offset=' + offset);
      act = offset ? { events: act.events.concat(d.events), total: d.total, offset: act.offset + d.events.length } : { events: d.events, total: d.total, offset: d.events.length };
    };
    try { await loadAct(0); } catch { /* the list still works without the feed */ }

    const st = stateOf(pot);
    const goal = pot.targetAmount != null;
    const pct = pctOf(pot, list.total);
    const actions = [];
    if (st.key === 'closed') {
      // nothing moves on a closed pot, the page is a record
    } else if (st.key === 'expired') actions.push(['<button class="btn mint" type="button" data-refund>Refund</button>']);
    else if (st.key === 'chain') actions.push(['<button class="btn mint" type="button" data-wd>Withdraw</button>']);
    else if (st.key === 'books') actions.push(['<button class="btn mint" type="button" data-fund>Fund on Base</button>']);
    if (st.key === 'books') {
      /* no "add money": a pot only really holds money once it is funded on Base. A balance that
         sits in the books can still be taken out, so it is never stranded. */
      if (Number(pot.balance) > 0) actions.push(['<button class="btn ghost" type="button" data-mvout>Take out</button>']);
    }
    actions.push(['<button class="btn ghost" type="button" data-link>Copy link</button>']);
    actions.push(['<button class="btn ghost" type="button" data-manage>Manage</button>']);

    const kindWord = { fund: 'Funded on Base', withdraw: 'Withdrawn', refund: 'Refunded', move_in: 'Added from wallet', move_out: 'Taken out to wallet' };
    const kindIcon = { fund: '\u2191', withdraw: '\u2193', refund: '\u21a9', move_in: '\u2192', move_out: '\u2190' };
    const paintAct = () => {
      const box = page.querySelector('#pot-act');
      if (!box) return;
      box.innerHTML = act.events.length
        ? '<div class="listcard pots-events">' + act.events.map((e) => '<button class="hrow pots-ev" type="button" data-ev="' + esc(e.id) + '"><span class="pots-ev-ic" aria-hidden="true">' + (kindIcon[e.kind] || '\u2022') + '</span><span class="grow"><b>' + esc(kindWord[e.kind] || e.kind) + '</b><small>' + esc(stampOf(e.createdAt)) + '</small></span><span class="end"><b>' + esc(usd(e.amountMicro)) + '</b><small>' + (e.txHash ? 'Receipt' : 'Details') + '</small></span></button>').join('') + '</div>'
        + (act.total > act.events.length ? '<button class="btn ghost block" type="button" id="pot-more" style="margin-top:10px">Show more</button>' : '')
        : '<p class="note">Nothing has moved in this pot yet.</p>';
      const more = box.querySelector('#pot-more');
      if (more) more.addEventListener('click', () => busy(more, async () => { await loadAct(act.offset); paintAct(); }));
      box.querySelectorAll('[data-ev]').forEach((b) => b.addEventListener('click', () => {
        const e = act.events.find((x) => String(x.id) === b.dataset.ev);
        if (e) openPotEvent(e, pot.name);
      }));
    };

    if (goal && Number(pot.progress) >= 100) confetti(34);
    page.innerHTML = backBar(pot.name, pot.purpose || 'One pot at a time.', 'pots', { back: 'pots', backLabel: 'Pots' })
      + potDetailHead(pot)
      + '<div class="pots-actions">' + actions.join('') + '</div>'
      + '<section class="card pots-stats"><h2 class="mini">The numbers</h2><div class="pots-stat-grid">'
      + '<div><small>Balance</small><b>' + esc(money(pot.balance, pot.currency)) + '</b></div>'
      + '<div><small>' + (goal ? 'Target' : 'Progress') + '</small><b>' + (goal ? esc(money(pot.targetAmount, pot.currency)) : Math.round(pct) + '%') + '</b></div>'
      + '<div><small>' + (goal ? 'To go' : 'Share of pots') + '</small><b>' + (goal ? esc(money(Math.max(0, Number(pot.targetAmount) - Number(pot.balance)), pot.currency)) : Math.round(pct) + '%') + '</b></div>'
      + '<div><small>Opened</small><b>' + esc(day(Number(pot.createdAt) / 1000)) + '</b></div>'
      + '</div></section>'
      + '<section class="card"><div class="pots-sec-h"><h2 class="mini">Activity</h2>' + (act.events.length ? '<button class="btn sm ghost" type="button" id="pot-csv">Export CSV</button>' : '') + '</div><div id="pot-act"></div></section>';
    paintAct();

    const csv = page.querySelector('#pot-csv');
    if (csv) csv.addEventListener('click', () => {
      const rows = [['date', 'kind', 'amount_usdc', 'claim_id', 'tx_hash']].concat(act.events.map((e) => [new Date(Number(e.createdAt)).toISOString(), e.kind, (Number(e.amountMicro) / 1e6).toFixed(2), e.claimId || '', e.txHash || '']));
      const body = rows.map((r) => r.map((v) => '"' + String(v).replace(/"/g, '""') + '"').join(',')).join('\n');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv' }));
      a.download = 'pot-' + pot.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() + '.csv';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });

    const reload = () => location.reload();
    page.querySelector('[data-fund]')?.addEventListener('click', () => fund(pot));
    page.querySelector('[data-wd]')?.addEventListener('click', () => withdraw(pot));
    page.querySelector('[data-refund]')?.addEventListener('click', () => refund(pot));
    page.querySelector('[data-mvout]')?.addEventListener('click', () => takeOutSheet(pot));
    page.querySelector('[data-link]')?.addEventListener('click', () => copy(location.origin + '/app#pots/' + pot.id).then(() => toast({ title: 'Link copied', body: 'Anyone with access to your account can open this pot page.', ms: 2200 })).catch(() => toast({ title: 'Could not copy', tone: 'bad', icon: '!' })));
    page.querySelector('[data-manage]')?.addEventListener('click', () => manage(pot, reload));
    void sessionEl;
  }

  function manage(pot, after) {
    const canClose = !pot.closed && Number(pot.balance) === 0 && !pot.claimId;
    const s = sheet('<h2>' + esc(pot.name) + '</h2>'
      + '<label class="field" for="rn">Name</label><input class="input" id="rn" maxlength="40" value="' + esc(pot.name) + '">'
      + '<label class="field" for="rp">Why, optional</label><input class="input" id="rp" maxlength="120" value="' + esc(pot.purpose || '') + '">'
      + '<label class="field" for="rt">Target in ' + (String(pot.currency || 'USD').toUpperCase() === 'NGN' ? 'naira' : 'dollars') + ', empty to clear</label><input class="input" id="rt" inputmode="decimal" value="' + esc(pot.targetAmount != null ? (Number(pot.targetAmount) / (String(pot.currency || 'USD').toUpperCase() === 'NGN' ? 100 : 1e6)).toString() : '') + '" placeholder="No target">'
      + '<p class="err" id="rm" role="alert" hidden></p>'
      + '<div class="pots-acts"><button class="btn block mint" id="rg" type="button">Save</button></div>'
      + '<div class="pots-danger">' + (pot.closed ? (Number(pot.balance) === 0 && !pot.claimId ? '<button class="btn block ghost danger" id="rd" type="button">Delete this pot</button>' : '<p class="note">This pot is closed. Withdraw or refund the claim, then empty it, to delete it.</p>') : (canClose
        ? '<button class="btn block ghost" id="rc" type="button">Close this pot</button><button class="btn block ghost danger" id="rd" type="button">Delete this pot</button>'
        : '<p class="note">' + (pot.claimId ? 'Withdraw or refund the claim before closing or deleting this pot.' : 'Empty the pot before closing it.') + '</p>')) + '</div>', { label: 'Manage pot' });
    const m = s.el.querySelector('#rm');
    s.el.querySelector('#rg').addEventListener('click', () => busy(s.el.querySelector('#rg'), async () => {
      m.hidden = true;
      const target = s.el.querySelector('#rt').value.trim();
      if (target && !validAmount(target)) { m.hidden = false; m.textContent = 'The target must be an amount like 500.'; return; }
      try {
        await api('/api/v1/ledger/pots/' + pot.id + '/rename', { method: 'POST', body: { name: s.el.querySelector('#rn').value, purpose: s.el.querySelector('#rp').value, targetAmount: target || null } });
        s.close(); toast({ title: 'Pot saved', ms: 1800 }); after && after();
      } catch (e) { m.hidden = false; m.textContent = errorText(e); }
    }));
    const rc = s.el.querySelector('#rc');
    if (rc) rc.addEventListener('click', () => busy(rc, async () => {
      try { await api('/api/v1/ledger/pots/' + pot.id + '/close', { method: 'POST' }); s.close(); toast({ title: 'Pot closed', ms: 1800 }); location.hash = 'pots'; }
      catch (e) { toast({ title: 'Could not close', body: errorText(e), tone: 'bad', icon: '!' }); }
    }));
    const rd = s.el.querySelector('#rd');
    if (rd) rd.addEventListener('click', () => confirmDelete(pot, s, after));
  }

  function confirmDelete(pot, previous, after) {
    const s = sheet('<h2>Delete ' + esc(pot.name) + '?</h2><p class="hint">This removes the pot for good. It holds no money and nothing in the books refers to it, so no record is lost.</p>'
      + '<label class="field" for="dw">Type delete to confirm</label><input class="input" id="dw" autocomplete="off" placeholder="delete">'
      + '<p class="err" id="dm" role="alert" hidden></p><div class="pots-acts"><button class="btn block ghost danger" id="dg" type="button" disabled>Delete pot</button></div>', { label: 'Delete pot' });
    const input = s.el.querySelector('#dw');
    const go = s.el.querySelector('#dg');
    input.addEventListener('input', () => { go.disabled = input.value.trim().toLowerCase() !== 'delete'; });
    go.addEventListener('click', () => busy(go, async () => {
      try {
        await api('/api/v1/ledger/pots/' + pot.id + '/delete', { method: 'POST', body: { confirm: 'delete' } });
        if (previous) previous.close();
        s.close(); toast({ title: 'Pot deleted', ms: 2200 });
        if (after) after(); else location.hash = 'pots';
      } catch (e) { const m = s.el.querySelector('#dm'); m.hidden = false; m.textContent = errorText(e); }
    }));
  }
}
