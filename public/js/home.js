import { openAddMoney } from './addmoney.js?v=dbf246e27a';
import { openNairaOnramp } from './onramp.js?v=dbf246e27a';
import { nairaOptions, openNairaSell } from './naira.js?v=dbf246e27a';
import { openBills } from './bills.js?v=dbf246e27a';
import { openTxDetail, openDetail } from './activity.js?v=dbf246e27a';
import { api } from './api.js?v=dbf246e27a';
import { microToDecimal } from './send.js?v=dbf246e27a';
import { esc, usd, timeAgo, safeHref } from './format.js?v=dbf246e27a';
import { sheet, copy, toast, errorText } from './ui.js?v=dbf246e27a';
import { chipsHtml } from './chains.js?v=dbf246e27a';
import { particles, countUp } from './fx.js?v=dbf246e27a';
import { icon, iconTile } from './icons.js?v=dbf246e27a';

let notifHandler = null;
let liveTimer = null;
let visHandler = null;

export async function renderHome(root, session, { go }) {
  const u = session.user || {};
  const id0 = Array.isArray(u.identities) && u.identities[0] ? u.identities[0].label : '';
  const first = String(u.name || u.display_name || u.handle || id0 || '').replace(/^@/, '').split(/[\s._-]+/)[0];
  root.innerHTML = [
    '<div class="hub stagger">',
    '<div class="hub-head"><div><span class="kick">' + (first ? 'Hi ' + esc(first) : 'Home') + '</span><h1>Your dollars, ready.</h1><p>Send by handle, cash out to naira, or let the agent do it.</p></div><button class="btn sm ghost" data-a="receive" type="button">' + icon('qr', 15) + 'Receive</button></div>',
    '<section class="hero-card hero-card--pro" aria-label="Balance">',
    '<div class="hc-aurora" aria-hidden="true"></div>',
    '<div class="lbl"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Total balance</span><span class="hc-r"><button class="hc-eye" id="bal-eye" type="button" aria-label="Hide balance" aria-pressed="false">Hide</button><span class="chip live sm">' + icon('globe', 12) + 'Base</span></span></div>',
    '<div class="bal" id="bal"><span class="skeleton" style="display:inline-block;width:190px;height:52px;background:rgba(255,255,255,.12)"></span></div>',
    '<div class="sub" id="ngn">USDC and stocks on Base</div>',
    '<div class="hc-split">',
    '<button class="hc-pill" data-a="money" type="button"><span class="hc-pk">Cash (USDC)</span><b class="hc-pv" id="hc-cash">--</b></button>',
    '<button class="hc-pill hc-pill--stk" data-a="stocks" type="button"><span class="hc-pk" id="hc-stk-lbl">Stocks</span><b class="hc-pv" id="hc-stk">--</b></button>',
    '</div>',
    '<div class="acts">',
    '<button class="act" data-a="add" type="button"><span class="ai" aria-hidden="true">' + icon('plus', 19) + '</span>Add</button>',
    '<button class="act" data-a="send" type="button"><span class="ai" aria-hidden="true">' + icon('send', 19) + '</span>Send</button>',
    '<button class="act" data-a="request" type="button"><span class="ai" aria-hidden="true">' + icon('down', 19) + '</span>Request</button>',
    '<button class="act" data-a="cashout" type="button"><span class="ai" aria-hidden="true">' + icon('bank', 19) + '</span>Cash out</button>',
    '</div></section>',
    '<div id="inc"></div>',
    '<section class="ratecard" id="rate" aria-label="Naira rate" hidden><span class="itile t-ink">' + icon('bounce', 20) + '</span><div class="grow"><small>Naira right now</small><b id="rv"></b></div><button class="btn sm" data-a="cashout" type="button">Cash out</button></section>',
    '<div class="split">',
    '<div>',
    '<h2 class="sec">Do more</h2>',
    '<div class="destgrid">',
    '<button class="dest" data-a="send" type="button">' + iconTile('send') + '<b>Send to a handle</b><small>X handle or email, they claim with one login.</small></button>',
    '<button class="dest" data-a="money" type="button">' + iconTile('bank', 'lilac') + '<b>Cash out to naira</b><small>253 banks, rate locked before you confirm.</small></button>',
    '<button class="dest" data-a="business" type="button">' + iconTile('business', 'gold') + '<b>Pay your team</b><small>Payroll, invoices and books in one place.</small></button>',
    '<button class="dest" data-a="links" type="button">' + iconTile('link', 'blue') + '<b>Get paid</b><small>Your pay-me link, ready to paste anywhere.</small></button>',
    '<button class="dest" data-a="bills" type="button">' + iconTile('cards', 'gold') + '<b>Bills</b><small>Airtime, data, TV and power, paid in USDC.</small></button>',
    '<button class="dest" data-a="onramp" type="button">' + iconTile('bank', 'blue') + '<b>Add with naira</b><small>Transfer naira from your bank, receive USDC here.</small></button>',
    '</div>',
    '<h2 class="sec">Recent <a href="#activity">See all</a></h2><div class="list" id="rc"><div class="skeleton" style="height:60px"></div></div>',
    '</div>',
    '<div class="side">',
    '<form class="agent-card" id="ag"><span class="ag-ic" aria-hidden="true">' + icon('spark', 20) + '</span><span class="kick">DOVI agent</span><h2>Say it in words.</h2><p>Send, request or check in plain English. DOVI shows the preview and waits for your yes.</p><div class="ag-in"><label class="sr" for="agq">Ask DOVI</label><input id="agq" class="ag-field" maxlength="200" autocomplete="off" placeholder="Send $20 to @ada"><button type="submit" aria-label="Ask">' + icon('up', 18) + '</button></div></form>',
    '<h2 class="sec">Quick pay</h2><div class="listcard"><button class="hrow" data-a="batch" type="button">' + iconTile('users', 'lilac') + '<span class="grow"><b>Pay many people</b><small>A list, one confirmation.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="autopay" type="button">' + iconTile('spark', 'gold') + '<span class="grow"><b>Pay from X</b><small>Tweet a payment.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="giveaways" type="button">' + iconTile('star', 'blue') + '<span class="grow"><b>Giveaways</b><small>Pick winners from a post.</small></span><span class="end">' + icon('up', 16) + '</span></button></div>',
    '<div class="chips" id="ch" aria-label="Networks" style="margin-top:12px"></div>',
    '</div>',
    '</div>',
    '</div>'
  ].join('');
  particles(root.querySelector('.fxp'), 14);
  root.querySelector('#ag').addEventListener('submit', (e) => { e.preventDefault(); const q = root.querySelector('#agq').value.trim(); if (q) { try { sessionStorage.setItem('dovi.ask', q); } catch { /* storage blocked, the question is not carried over */ } } go('agent'); });

  function loadIncoming() {
    Promise.all([
      api('/api/claims/incoming').catch(() => ({ incoming: [] })),
      api('/api/requests').catch(() => ({ incoming: [] })),
    ]).then(([claims, reqs]) => {
      const el = root.querySelector('#inc'); if (!el) return;
      const waiting = (claims.incoming || []).map((c) => '<a class="dest wide ink" style="text-decoration:none;margin:0 0 10px" href="' + esc(safeHref(c.path)) + '">' + iconTile('down') + '<span class="grow"><b>Waiting for you: ' + esc(usd(c.amountMicro)) + '</b><small>From ' + esc(c.from) + '. Tap to claim.</small></span><span class="end">' + icon('up', 18) + '</span></a>');
      const asks = (reqs.incoming || []).map((r) => {
        const payTo = r.fromHandle || '';
        const who = payTo || r.from || 'Someone';
        const canPay = /^@?[A-Za-z0-9_]{1,15}$/.test(payTo) || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payTo);
        return '<div class="dest wide" style="margin:0 0 10px">' + iconTile('down') + '<span class="grow"><b>' + esc(who) + ' asked for ' + esc(usd(r.amountMicro)) + '</b><small>' + (r.note ? esc(r.note) : 'Pay it, or decline.') + '</small></span><span class="end" style="display:flex;gap:6px">' + (canPay ? '<button class="btn sm mint" type="button" data-pay="1" data-to="' + esc(payTo) + '" data-amt="' + esc(r.amountMicro) + '" data-note="' + esc(r.note || '') + '">Pay</button>' : '') + '<button class="btn sm ghost" type="button" data-dec="' + esc(r.id) + '">Decline</button></span></div>';
      });
      el.innerHTML = waiting.concat(asks).join('');
    }).catch(() => {});
  }
  loadIncoming();
  chipsHtml().then((h) => { const el = root.querySelector('#ch'); if (el) el.innerHTML = h; }).catch(() => {});

  const bal = root.querySelector('#bal');
  const eyeBtn = root.querySelector('#bal-eye');
  let balHidden = false;
  try { balHidden = localStorage.getItem('dovi.bal.hide') === '1'; } catch { balHidden = false; }
  let fx = null;
  let cashUsd = null;
  let stocksUsd = 0;
  let stocksHeld = 0;
  let lastTotal = -1;

  const fmtUsd2 = (v) => {
    const n = Number.isFinite(v) ? Math.max(0, v) : 0;
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  };
  const fmtSplit = (v) => {
    const n = Number.isFinite(v) ? Math.max(0, v) : 0;
    const s = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const [w, f = '00'] = s.split('.');
    return '<span class="bal-cur">$</span><span class="bal-w">' + w + '</span><span class="bal-f">.' + f + '</span>';
  };
  const syncEye = () => {
    if (!eyeBtn) return;
    eyeBtn.textContent = balHidden ? 'Show' : 'Hide';
    eyeBtn.setAttribute('aria-label', balHidden ? 'Show balance' : 'Hide balance');
    eyeBtn.setAttribute('aria-pressed', String(balHidden));
  };
  syncEye();

  const paintPortfolio = (animate = false) => {
    if (cashUsd == null) return;
    const total = cashUsd + (stocksUsd || 0);
    const ngnEl = root.querySelector('#ngn');
    const cashEl = root.querySelector('#hc-cash');
    const stkEl = root.querySelector('#hc-stk');
    const stkLbl = root.querySelector('#hc-stk-lbl');
    if (balHidden) {
      bal.innerHTML = '<span class="bal-w">••••••</span>';
      if (cashEl) cashEl.textContent = '••••';
      if (stkEl) stkEl.textContent = '••••';
      if (ngnEl) ngnEl.textContent = 'Balance hidden. Tap Show to reveal.';
      return;
    }
    const changed = Math.abs(total - lastTotal) >= 0.005 || !bal.dataset.done;
    lastTotal = total;
    bal.dataset.done = '1';
    if (animate && changed) {
      const from = Number(bal.dataset.raw || 0);
      bal.dataset.raw = String(total);
      const t0 = performance.now();
      const dur = 520;
      const step = (now) => {
        if (!bal.isConnected || balHidden) return;
        const p = Math.min(1, (now - t0) / dur);
        const e = 1 - (1 - p) ** 3;
        bal.innerHTML = fmtSplit(from + (total - from) * e);
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    } else {
      bal.dataset.raw = String(total);
      bal.innerHTML = fmtSplit(total);
    }
    if (cashEl) cashEl.textContent = fmtUsd2(cashUsd);
    if (stkLbl) stkLbl.textContent = stocksHeld > 0 ? 'Stocks (' + stocksHeld + ')' : 'Stocks';
    if (stkEl) {
      stkEl.textContent = stocksUsd > 0 ? fmtUsd2(stocksUsd) : 'Explore';
      stkEl.classList.toggle('has-val', stocksUsd > 0);
    }
    if (ngnEl) {
      if (fx && fx.available) {
        const nf = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 });
        ngnEl.textContent = 'About ₦' + nf.format(total * fx.rate) + ' at ₦' + nf.format(fx.rate) + ' per $1';
      } else {
        ngnEl.textContent = 'USDC and stocks on Base';
      }
    }
  };
  if (eyeBtn) eyeBtn.addEventListener('click', () => {
    balHidden = !balHidden;
    try { localStorage.setItem('dovi.bal.hide', balHidden ? '1' : '0'); } catch { /* ignore */ }
    syncEye();
    paintPortfolio(false);
  });

  api('/api/public/fx').then((r) => {
    fx = r;
    const card = root.querySelector('#rate'); const rv = root.querySelector('#rv');
    if (card && rv && r && r.available) { rv.textContent = '₦' + Number(r.rate).toLocaleString('en-NG') + ' per $1'; card.hidden = false; }
    paintPortfolio(false);
  }).catch(() => {});

  let balSeq = 0;
  async function refreshBalance() {
    if (!session.address) return;
    const my = ++balSeq;
    try {
      const b = await api('/api/wallet/balance?address=' + encodeURIComponent(session.address)); if (my !== balSeq) return;
      const changed = String(session.balanceMicro) !== String(b.micro) || !bal.dataset.done;
      session.balanceMicro = b.micro;
      cashUsd = Number(b.micro) / 1e6;
      bal.classList.remove('err');
      paintPortfolio(changed);
    } catch (e) {
      if (my !== balSeq || bal.dataset.done) return;
      bal.classList.add('err'); bal.innerHTML = 'Balance unavailable <button class="linkbtn" type="button" id="rb">Retry</button>'; bal.title = errorText(e);
      const rb = bal.querySelector('#rb'); if (rb) rb.addEventListener('click', () => { bal.classList.remove('err'); bal.textContent = '...'; refreshBalance(); });
    }
  }
  refreshBalance();

  let recentItems = [];
  const RC_LABEL = {
    claim_funded: 'Sent to', claim_received: 'Received from', claim_returned: 'Returned to you',
    send: 'Sent to', receive: 'Received from', topup: 'Added via', withdraw: 'Withdrew to',
    swap: 'Swapped', token_sent: 'Sent to', token_received: 'Received from', token_returned: 'Returned from', token_gift_sent: 'Gift sent to', token_gift_received: 'Gift received from', token_gift_returned: 'Gift returned from',
  };
  function loadRecent() {
    api('/api/activity?limit=8').then((a0) => {
      recentItems = (a0.activity || []).filter((x) => !['claim_sent', 'claim_expired'].includes(x.kind)).slice(0, 5);
      const rc = root.querySelector('#rc'); if (!rc) return; rc.dataset.ok = '1';
      rc.innerHTML = recentItems.length ? recentItems.map((x, idx) => {
        const inb = ['claim_received', 'receive', 'claim_returned', 'topup', 'token_received', 'token_returned', 'token_gift_received', 'token_gift_returned'].includes(x.kind);
        const ret = x.kind === 'claim_returned' || x.kind === 'token_returned' || x.kind === 'token_gift_returned';
        const isSwap = x.kind === 'swap';
        const ico = ret ? '↩' : isSwap ? '⇄' : inb ? '↙' : '↗';
        const lbl = RC_LABEL[x.kind] || (inb ? 'Received' : 'Sent');
        const cp = !ret && x.counterparty ? String(x.counterparty).trim() : '';
        const title = cp ? (lbl + ' ' + cp) : lbl.replace(/\s+(?:to|from|via)$/i, '');
        const amtText = x.amountText ? esc(x.amountText) : (isSwap ? '' : inb ? '+' : '-') + esc(usd(x.amountMicro).replace('-', ''));
        return '<button class="item tap" type="button" data-ridx="' + idx + '" style="width:100%;text-align:left"><div class="ico' + (inb ? ' in' : '') + '" aria-hidden="true">' + ico + '</div><div class="mid"><div class="t">' + esc(title) + '</div><div class="d">' + esc(timeAgo(x.createdAt)) + '</div></div><div class="amt' + (inb ? ' pos' : '') + '">' + amtText + '</div></button>';
      }).join('') : '<div class="empty"><div class="big" aria-hidden="true">' + icon('send', 30) + '</div><h3>Send your first dollars</h3><p>Type a handle or an email. They claim it with one login.</p><button class="btn mint" data-a="send" type="button">Send dollars</button></div>';
    }).catch(() => { const rc = root.querySelector('#rc'); if (rc && !rc.dataset.ok) rc.innerHTML = ''; });
  }
  loadRecent();
  function loadStocksSummary() {
    api('/api/tokens').then((info) => {
      if (!info || !Array.isArray(info.tokens) || !root.isConnected) return;
      const num = (v) => Number(String(v == null ? '' : v).replace(/,/g, ''));
      let total = 0; let held = 0;
      for (const x of info.tokens) {
        if (x.test) continue;
        const u = num((info.balances && info.balances[x.symbol] && info.balances[x.symbol].text) || '0');
        const p = Number(x.priceUsd);
        if (Number.isFinite(u) && u > 0) {
          held++;
          if (Number.isFinite(p) && p > 0) total += u * p;
        }
      }
      stocksUsd = total;
      stocksHeld = held;
      paintPortfolio(true);
    }).catch(() => {});
  }
  loadStocksSummary();

  const stopLive = () => {
    if (notifHandler) document.removeEventListener('dovi:notification', notifHandler);
    if (visHandler) document.removeEventListener('visibilitychange', visHandler);
    if (liveTimer) clearInterval(liveTimer);
    notifHandler = null; visHandler = null; liveTimer = null;
  };
  stopLive();
  const refreshAll = () => { if (!root.isConnected || !root.querySelector('#bal')) { stopLive(); return; } refreshBalance(); loadStocksSummary(); loadRecent(); loadIncoming(); };
  notifHandler = refreshAll; document.addEventListener('dovi:notification', refreshAll);
  visHandler = () => { if (document.visibilityState === 'visible') refreshAll(); };
  document.addEventListener('visibilitychange', visHandler);
  liveTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshAll(); }, 15000);

  root.addEventListener('click', async (ev) => {
    const rbtn = ev.target.closest('[data-ridx]');
    if (rbtn) {
      const item = recentItems[Number(rbtn.dataset.ridx)];
      if (item) {
        if (item.ref && /^0x[0-9a-f]{64}$/i.test(item.ref) && ['claim_funded', 'claim_received', 'claim_returned'].includes(item.kind)) {
          openDetail(item.ref, { reload: loadRecent, preview: item });
        } else {
          openTxDetail(item);
        }
      }
      return;
    }
    const pay = ev.target.closest('[data-pay]');
    if (pay) {
      const to = pay.getAttribute('data-to') || '';
      const amount = microToDecimal(pay.getAttribute('data-amt') || '0');
      const note = pay.getAttribute('data-note') || '';
      try { sessionStorage.setItem('dovi.pay', JSON.stringify({ to, amount, note })); } catch { /* the send form stays empty */ }
      return go('send');
    }
    const dec = ev.target.closest('[data-dec]');
    if (dec) {
      try {
        await api('/api/requests/' + encodeURIComponent(dec.getAttribute('data-dec')) + '/decline', { method: 'POST', body: {} });
        toast({ title: 'Request declined', ms: 2000 });
        loadIncoming();
      } catch (e) { toast({ title: 'Could not decline', body: errorText(e), tone: 'bad', icon: '!' }); }
      return;
    }
    const a = ev.target.closest('[data-a]'); if (!a) return;
    const k = a.dataset.a;
    if (k === 'send') return go('send');
    if (k === 'batch') return go('batch');
    if (k === 'autopay') return go('autopay');
    if (k === 'links') return go('links');
    if (k === 'invite') return go('invite');
    if (k === 'giveaways') return go('giveaways');
    if (k === 'withdraw') return go('withdraw');
    if (k === 'activity') return go('activity');
    if (k === 'agent') return go('agent');
    if (k === 'money' || k === 'business' || k === 'you' || k === 'stocks') return go(k);
    if (k === 'swap') return swapSheet(session, refreshBalance);
    if (k === 'request') return requestSheet();
    if (k === 'receive') return receiveSheet(session);
    if (k === 'add') return openAddMoney(session, { onDone: () => setTimeout(refreshBalance, 500) });
    if (k === 'bills') return openBills(session, { onDone: () => setTimeout(refreshBalance, 500) });
    if (k === 'onramp') return openNairaOnramp(session, { onDone: () => setTimeout(refreshBalance, 800) });
    if (k === 'cashout') {
      const o = await nairaOptions();
      if (!o) return toast({ title: 'Cashout is resting', body: 'The naira rail is not configured on this network yet.', tone: 'warn', icon: '!' });
      return openNairaSell(session, o, { onDone: () => setTimeout(refreshBalance, 500) });
    }
  });
}

async function swapSheet(session, refresh) {
  const nopt = await nairaOptions();
  if (nopt) return openNairaSell(session, nopt, { onDone: () => setTimeout(refresh, 500) });
  const s = sheet('<h2>Swap to naira or other fiat</h2><p class="hint"><span class="status draft">Coming soon</span></p><div class="card" style="margin-top:12px"><p style="margin-top:0">Soon you will be able to swap your USDC to naira or another local currency and send it to your bank account, peer to peer or through a licensed partner.</p><p class="note">You will see the rate before you confirm. Availability depends on your country. Nothing here moves money yet.</p></div><button class="btn block" id="sw-ok" type="button" style="margin-top:12px">Got it</button>', { label: 'Swap to naira or other fiat' });
  s.el.querySelector('#sw-ok').addEventListener('click', s.close);
}

function receiveSheet(session) {
  const addr = session.address || (session.user && session.user.address) || '';
  const body = addr
    ? '<h2>Receive</h2><p class="hint">Share your handle so people can send to you, or use this address.</p><div class="card" style="margin-top:12px"><p class="note" style="margin-top:0">Your address on Base</p><div class="linkbox"><span id="ad">' + esc(addr) + '</span><button class="btn sm" id="cpa" type="button">Copy</button></div><p class="note">Only send USDC on Base to this address. Other networks can be lost.</p></div>'
    : '<h2>Receive</h2><p class="hint">Your wallet is still connecting. Try again in a moment.</p>';
  const s = sheet(body, { label: 'Receive' });
  const copyBtn = s.el.querySelector('#cpa');
  if (copyBtn) copyBtn.addEventListener('click', async () => { if (await copy(addr)) toast({ title: 'Address copied', ms: 2000 }); });
}

function requestSheet() {
  const s = sheet('<h2>Request money</h2><p class="hint">Ask an X handle or an email for money. They see it in DOVI.</p><form id="rf" novalidate><label class="field" for="rt">From</label><input class="input" id="rt" placeholder="@handle or email" autocapitalize="none" autocomplete="off"><label class="field" for="ra">Amount in USD</label><input class="input" id="ra" inputmode="decimal" placeholder="10.00"><label class="field" for="rn">Note (optional)</label><input class="input" id="rn" maxlength="140" placeholder="For dinner"><div id="rm" class="err" role="alert" hidden></div><button class="btn block mint" style="margin-top:14px" type="submit">Send request</button></form>', { label: 'Request money' });
  const f = s.el.querySelector('#rf'); const rm = s.el.querySelector('#rm');
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); rm.hidden = true;
    try {
      const btn = f.querySelector('button'); btn.classList.add('busy');
      const r = await api('/api/requests', { method: 'POST', body: { to: f.querySelector('#rt').value.trim(), amount: f.querySelector('#ra').value.trim(), note: f.querySelector('#rn').value.trim() } });
      btn.classList.remove('busy');
      if (!r) return;
      s.close(); toast({ title: 'Request sent', body: r.delivered ? r.to + ' will see it in DOVI.' : r.to + ' is not on DOVI yet, so they will not see it until they join.' });
    } catch (er) { rm.hidden = false; rm.textContent = errorText(er); }
  });
}
