import { openAddMoney } from './addmoney.js?v=a94284768e';
import { nairaOptions, openNairaSell } from './naira.js?v=a94284768e';
import { mountTokens } from './tokens.js?v=a94284768e';
import { api } from './api.js?v=a94284768e';
import { esc, usd, timeAgo, safeHref } from './format.js?v=a94284768e';
import { sheet, copy, toast, errorText } from './ui.js?v=a94284768e';
import { chipsHtml } from './chains.js?v=a94284768e';
import { particles, countUp } from './fx.js?v=a94284768e';
import { icon, iconTile } from './icons.js?v=a94284768e';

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
    '<section class="hero-card" aria-label="Balance"><div class="lbl"><span>Your dollars</span><span class="chip live sm">' + icon('globe', 12) + 'Base</span></div><div class="bal" id="bal"><span class="skeleton" style="display:inline-block;width:190px;height:56px;background:rgba(255,255,255,.15)"></span></div><div class="sub">USDC on Base. Not a bank deposit.</div><div class="sub" id="ngn" hidden></div><div class="acts">',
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
    '</div>',
    '<h2 class="sec">Recent <a href="#activity">See all</a></h2><div class="list" id="rc"><div class="skeleton" style="height:60px"></div></div>',
    '<div id="tok"></div>',
    '</div>',
    '<div class="side">',
    '<form class="agent-card" id="ag"><span class="ag-ic" aria-hidden="true">' + icon('spark', 20) + '</span><span class="kick">DOVI agent</span><h1>Say it in words.</h1><p>Send, request or check in plain English. DOVI shows the preview and waits for your yes.</p><div class="ag-in"><label class="sr" for="agq">Ask DOVI</label><input id="agq" class="ag-field" maxlength="200" autocomplete="off" placeholder="Send $20 to @ada"><button type="submit" aria-label="Ask">' + icon('up', 18) + '</button></div></form>',
    '<h2 class="sec">Quick pay</h2><div class="listcard"><button class="hrow" data-a="batch" type="button">' + iconTile('users', 'lilac') + '<span class="grow"><b>Pay many people</b><small>A list, one confirmation.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="autopay" type="button">' + iconTile('spark', 'gold') + '<span class="grow"><b>Pay from X</b><small>Tweet a payment.</small></span><span class="end">' + icon('up', 16) + '</span></button><button class="hrow" data-a="giveaways" type="button">' + iconTile('star', 'blue') + '<span class="grow"><b>Giveaways</b><small>Pick winners from a post.</small></span><span class="end">' + icon('up', 16) + '</span></button></div>',
    '<div class="chips" id="ch" aria-label="Networks" style="margin-top:12px"></div>',
    '</div>',
    '</div>',
    '</div>'
  ].join('');
  particles(root.querySelector('.fxp'), 14);
  root.querySelector('#ag').addEventListener('submit', (e) => { e.preventDefault(); const q = root.querySelector('#agq').value.trim(); if (q) { try { sessionStorage.setItem('dovi.ask', q); } catch { /* storage blocked, the question is not carried over */ } } go('agent'); });

  function loadIncoming() {
    api('/api/claims/incoming').then((r) => {
      const el = root.querySelector('#inc'); if (!el) return; const list = r.incoming || [];
      el.innerHTML = list.map((c) => '<a class="dest wide ink" style="text-decoration:none;margin:0 0 10px" href="' + esc(safeHref(c.path)) + '">' + iconTile('down') + '<span class="grow"><b>Waiting for you: ' + esc(usd(c.amountMicro)) + '</b><small>From ' + esc(c.from) + '. Tap to claim.</small></span><span class="end">' + icon('up', 18) + '</span></a>').join('');
    }).catch(() => {});
  }
  loadIncoming();
  chipsHtml().then((h) => { const el = root.querySelector('#ch'); if (el) el.innerHTML = h; }).catch(() => {});

  const bal = root.querySelector('#bal');
  let fx = null;
  const showNgn = () => {
    const el = root.querySelector('#ngn'); if (!el || !fx || !fx.available || session.balanceMicro == null) return;
    const usdc = Number(session.balanceMicro) / 1e6; const n = new Intl.NumberFormat('en-NG', { maximumFractionDigits: 0 });
    el.hidden = false; el.textContent = 'About ₦' + n.format(usdc * fx.rate) + ' at ₦' + n.format(fx.rate) + ' per $1.';
  };
  api('/api/public/fx').then((r) => {
    fx = r;
    const card = root.querySelector('#rate'); const rv = root.querySelector('#rv');
    if (card && rv && r && r.available) { rv.textContent = '₦' + Number(r.rate).toLocaleString('en-NG') + ' per $1'; card.hidden = false; }
    showNgn();
  }).catch(() => {});

  let balSeq = 0;
  async function refreshBalance() {
    if (!session.address) return;
    const my = ++balSeq;
    try {
      const b = await api('/api/wallet/balance?address=' + encodeURIComponent(session.address)); if (my !== balSeq) return;
      const changed = String(session.balanceMicro) !== String(b.micro) || !bal.dataset.done;
      session.balanceMicro = b.micro; bal.classList.remove('err');
      if (changed) { bal.dataset.done = '1'; countUp(bal, Number(b.micro), (v) => usd(Math.round(v))); }
      showNgn();
    } catch (e) {
      if (my !== balSeq || bal.dataset.done) return;
      bal.classList.add('err'); bal.innerHTML = 'Balance unavailable <button class="linkbtn" type="button" id="rb">Retry</button>'; bal.title = errorText(e);
      const rb = bal.querySelector('#rb'); if (rb) rb.addEventListener('click', () => { bal.classList.remove('err'); bal.textContent = '...'; refreshBalance(); });
    }
  }
  refreshBalance();

  function loadRecent() {
    api('/api/activity?limit=8').then((a0) => {
      const a = { activity: a0.activity.filter((x) => !['claim_sent', 'claim_expired'].includes(x.kind)).slice(0, 4) };
      const rc = root.querySelector('#rc'); if (!rc) return; rc.dataset.ok = '1';
      rc.innerHTML = a.activity.length ? a.activity.map((x) => {
        const inb = ['claim_received', 'receive', 'claim_returned', 'topup'].includes(x.kind); const ret = x.kind === 'claim_returned';
        return '<div class="item"><div class="ico' + (inb ? ' in' : '') + '" aria-hidden="true">' + (ret ? '↩' : inb ? '↙' : '↗') + '</div><div class="mid"><div class="t">' + (ret ? 'Returned to you' : inb ? 'Received' : 'Sent') + (!ret && x.counterparty ? (inb ? ' from ' : ' to ') + esc(x.counterparty) : '') + '</div><div class="d">' + esc(timeAgo(x.createdAt)) + '</div></div><div class="amt' + (inb ? ' pos' : '') + '">' + (inb ? '+' : '-') + esc(usd(x.amountMicro).replace('-', '')) + '</div></div>';
      }).join('') : '<div class="empty"><div class="big" aria-hidden="true">' + icon('send', 30) + '</div><h3>Send your first dollars</h3><p>Type a handle or an email. They claim it with one login.</p><button class="btn mint" data-a="send" type="button">Send dollars</button></div>';
    }).catch(() => { const rc = root.querySelector('#rc'); if (rc && !rc.dataset.ok) rc.innerHTML = ''; });
  }
  loadRecent();
  mountTokens(root, session);

  const stopLive = () => {
    if (notifHandler) document.removeEventListener('dovi:notification', notifHandler);
    if (visHandler) document.removeEventListener('visibilitychange', visHandler);
    if (liveTimer) clearInterval(liveTimer);
    notifHandler = null; visHandler = null; liveTimer = null;
  };
  stopLive();
  const refreshAll = () => { if (!root.isConnected || !root.querySelector('#bal')) { stopLive(); return; } refreshBalance(); loadRecent(); loadIncoming(); };
  notifHandler = refreshAll; document.addEventListener('dovi:notification', refreshAll);
  visHandler = () => { if (document.visibilityState === 'visible') refreshAll(); };
  document.addEventListener('visibilitychange', visHandler);
  liveTimer = setInterval(() => { if (document.visibilityState === 'visible') refreshAll(); }, 15000);

  root.addEventListener('click', async (ev) => {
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
    if (k === 'money' || k === 'business' || k === 'you') return go(k);
    if (k === 'swap') return swapSheet(session, refreshBalance);
    if (k === 'request') return requestSheet();
    if (k === 'receive') return receiveSheet(session);
    if (k === 'add') return openAddMoney(session, { onDone: () => setTimeout(refreshBalance, 500) });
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
  const s = sheet('<h2>Receive</h2><p class="hint">Share your handle so people can send to you, or use this address.</p><div class="card" style="margin-top:12px"><p class="note" style="margin-top:0">Your address on Base</p><div class="linkbox"><span id="ad">' + esc(session.address) + '</span><button class="btn sm" id="cpa" type="button">Copy</button></div><p class="note">Only send USDC on Base to this address. Other networks can be lost.</p></div>', { label: 'Receive' });
  s.el.querySelector('#cpa').addEventListener('click', async () => { if (await copy(session.address)) toast({ title: 'Address copied', ms: 2000 }); });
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
