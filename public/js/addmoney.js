import { api } from './api.js?v=22c82d45fc';
import { esc, usd, validAmount } from './format.js?v=22c82d45fc';
import { sheet, busy, copy, errorText, toast } from './ui.js?v=22c82d45fc';
import { nairaOptions, openNairaBuy } from './naira.js?v=22c82d45fc';
import { confetti } from './fx.js?v=22c82d45fc';

const PRESETS = ['10', '25', '50'];
const SUPPORT = { coinbase: 'https://help.coinbase.com/', transak: 'https://support.transak.com/', faucet: 'https://faucet.circle.com/' };
const TICK = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export function roundUpCents(micro) { const c = (BigInt(micro) + 9999n) / 10000n; return (c / 100n) + '.' + String(c % 100n).padStart(2, '0'); }
function microOf(text) { const [w, f = ''] = String(text).split('.'); return BigInt(w || '0') * 1000000n + BigInt((f + '000000').slice(0, 6)); }
function region() { try { return /-NG$/i.test(navigator.language || '') || /Lagos/.test(Intl.DateTimeFormat().resolvedOptions().timeZone || '') ? 'NG' : 'OTHER'; } catch { return 'OTHER'; } }

async function balanceOf(session) { return BigInt((await api('/api/wallet/balance?address=' + encodeURIComponent(session.address))).micro); }

function loadQr() {
  if (window.qrcode) return Promise.resolve(window.qrcode);
  return new Promise((res, rej) => {
    const el = document.createElement('script');
    el.src = '/js/qrcode.min.js';
    el.onload = () => res(window.qrcode);
    el.onerror = rej;
    document.head.appendChild(el);
  });
}

export async function openAddMoney(session, { needMicro = null, onDone = null } = {}) {
  const [nopt, iopt] = await Promise.all([
    nairaOptions().catch(() => null),
    api('/api/intents/options').catch(() => null),
  ]);
  const chains = (iopt && iopt.enabled ? (iopt.chains || []).filter((c) => c.id !== 'base' && c.assetId) : []);
  const addr = session.address || (session.user && session.user.address) || '';
  const need = needMicro ? 'You need ' + usd(String(BigInt(needMicro))) + ' more. ' : '';
  const row = (id, badge, title, sub) => '<button class="dest am-opt" id="' + id + '" type="button"><div class="am-opt-top"><b>' + title + '</b><span class="chip sm">' + badge + '</span></div><small>' + sub + '</small></button>';
  const baseBox = addr
    ? '<div class="hero-card hero-card--pro am-base"><div class="hc-aurora" aria-hidden="true"></div><div class="lbl"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Receive USDC on Base</span><span class="chip live sm">Zero fee</span></div><div class="am-qr-row"><div class="am-qr" id="am-qr"><div class="skeleton" style="width:92px;height:92px"></div></div><div class="am-addr-col"><small class="am-albl">Your Base wallet address</small><span class="am-addr">' + esc(addr) + '</span><button class="btn sm mint" id="am-cp" type="button" style="margin-top:8px">Copy address</button></div></div><p class="am-warn">Only send USDC on Base to this address.</p></div>'
    : '';
  const rows = (nopt ? row('an', nopt.simulated ? 'Test' : 'Instant', 'Add from Naira bank', 'Transfer naira from any Nigerian bank and receive USDC here.') : '')
    + (chains.length ? row('ac', 'Cross-chain', 'Receive from another chain', 'USDC on ' + esc(chains.map((c) => c.name).join(', ')) + ' via a one-time address.') : '')
    + row('acd', 'Card / Apple Pay', 'Buy with card', 'Fund with debit card or Apple Pay via Coinbase / Transak.');
  const s = sheet('<div class="rv am"><h2>Receive & add money</h2><p class="hint">' + esc(need) + 'Deposit USDC on Base directly, or fund from Naira, another chain, or card.</p>' + baseBox + '<div class="am-opts">' + rows + '</div><button class="btn block ghost" id="acl" type="button" style="margin-top:8px">Close</button></div>', { label: 'Receive and add money' });
  s.el.querySelector('#acl').addEventListener('click', s.close);
  if (addr) {
    loadQr().then((qr) => {
      const box = s.el.querySelector('#am-qr');
      if (!box) return;
      const q = qr(0, 'M'); q.addData(addr); q.make();
      box.innerHTML = q.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
    }).catch(() => {});
    const cp = s.el.querySelector('#am-cp');
    if (cp) cp.addEventListener('click', async () => {
      if (await copy(addr)) {
        cp.textContent = 'Copied!';
        setTimeout(() => { if (cp.isConnected) cp.textContent = 'Copy address'; }, 1600);
        toast({ title: 'Base address copied', ms: 2000 });
      }
    });
  }
  const an = s.el.querySelector('#an');
  if (an) an.addEventListener('click', () => { s.close(); openNairaBuy(session, nopt, { onDone }); });
  const ac = s.el.querySelector('#ac');
  if (ac) ac.addEventListener('click', () => { s.close(); openIntentsDeposit(session, { onDone }); });
  const acd = s.el.querySelector('#acd');
  if (acd) acd.addEventListener('click', () => { s.close(); openCardAddMoney(session, { needMicro, onDone }); });
}

export async function openCardAddMoney(session, { needMicro = null, onDone = null } = {}) {
  const cfg = await api('/api/public/cdp-config').catch(() => ({}));
  const testnet = !!cfg.testnet;
  let ids = [];
  if (!testnet) { const p = await api('/api/onramp/providers').catch(() => ({ providers: [] })); ids = (p.providers || []).map((x) => (typeof x === 'string' ? x : x.id)); }
  const provider = testnet ? 'faucet' : (region() === 'NG' && ids.includes('transak') ? 'transak' : 'coinbase');
  const nopt = await nairaOptions();
  const before = await balanceOf(session).catch(() => 0n);
  const missing = needMicro != null && BigInt(needMicro) > before ? BigInt(needMicro) - before : null;
  const first = missing ? roundUpCents(missing) : null;
  let amount = first || '25';
  let timer = null; let closed = false;
  const s = sheet('<div class="rv"><div class="skeleton" style="height:260px"></div></div>', { label: 'Add money', onClose: () => { closed = true; clearInterval(timer); } });

  const chips = () => (first && !PRESETS.includes(first) ? [first] : []).concat(PRESETS).map((c) => '<button type="button" class="chip pc" data-v="' + c + '" aria-pressed="' + (c === amount) + '">$' + c + '</button>').join('');
  const provName = provider === 'faucet' ? 'the test faucet' : provider === 'transak' ? 'Transak' : 'Coinbase';
  function form() {
    const title = missing ? 'Add $' + first + ' to continue' : (testnet ? 'Get test USDC' : 'Add money');
    const lead = testnet
      ? 'This is a test network, so this gives test USDC and no real money moves. The faucet adds 10 test USDC at a time.'
      : (provider === 'transak' ? 'Pay in naira with a Nigerian bank or card through Transak. Availability and limits depend on your country.' : 'Pay by card or Apple Pay through Coinbase. Availability and limits depend on your country.');
    const summary = testnet ? 'You get 10 test USDC from the faucet.' : 'You pay about $' + esc(amount) + ' and get about ' + esc(amount) + ' USDC. ' + esc(provName) + ' shows the exact fee before you pay.';
    s.set('<div class="rv am"><h2>' + esc(title) + '</h2><p class="hint">' + esc(lead) + '</p>' + (missing ? '<div class="am-need"><span>Your balance</span><b>' + esc(usd(before.toString())) + '</b><span>You need</span><b>' + esc(usd(String(BigInt(needMicro)))) + '</b></div>' : '') + (testnet ? '' : '<div class="am-chips" id="ac">' + chips() + '</div><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="aa" inputmode="decimal" autocomplete="off" value="' + esc(amount) + '" aria-label="Amount in USD"></div>') + '<p class="note" id="as">' + summary + '</p><div id="am-err" class="err" role="alert" hidden></div><button class="btn block mint" id="ago" type="button" style="margin-top:12px">' + (missing ? 'Add $' + esc(first) + (onDone ? ' and continue' : '') : (testnet ? 'Get 10 test USDC' : 'Continue to ' + esc(provName))) + '</button>' + (nopt ? '<button class="btn block" id="ang" type="button" style="margin-top:8px">Pay with naira' + (nopt.simulated ? ' (test)' : '') + '</button>' : '') + '<button class="btn block ghost" id="aoc" type="button" style="margin-top:8px">Receive from another chain</button>' + '<button class="btn block ghost" id="acl" type="button" style="margin-top:8px">Cancel</button></div>');
    s.el.querySelector('#acl').addEventListener('click', s.close);
    const ng = s.el.querySelector('#ang');
    if (ng) ng.addEventListener('click', () => { s.close(); openNairaBuy(session, nopt, { onDone }); });
    const oc = s.el.querySelector('#aoc');
    if (oc) oc.addEventListener('click', () => { s.close(); openIntentsDeposit(session, { onDone }); });
    const aa = s.el.querySelector('#aa');
    if (aa) {
      const sync = () => { amount = aa.value.trim(); s.el.querySelectorAll('.pc').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === amount))); const as = s.el.querySelector('#as'); if (as && validAmount(amount)) as.textContent = 'You pay about $' + amount + ' and get about ' + amount + ' USDC. ' + provName + ' shows the exact fee before you pay.'; };
      aa.addEventListener('input', sync);
      s.el.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', () => { aa.value = b.dataset.v; sync(); }));
    }
    s.el.querySelector('#ago').addEventListener('click', go);
  }

  async function go(ev) {
    const err = s.el.querySelector('#am-err'); err.hidden = true;
    if (!testnet && !validAmount(amount)) { err.hidden = false; err.textContent = 'Enter an amount like 25 or 25.50.'; return; }
    try {
      if (testnet) await busy(ev.currentTarget, () => api('/api/faucet/usdc', { method: 'POST', body: { address: session.address } }));
      else { const r = await busy(ev.currentTarget, () => api('/api/onramp/url', { method: 'POST', body: { address: session.address, amount, provider } })); window.open(r.url, '_blank', 'noopener'); }
    } catch (e) { err.hidden = false; err.textContent = errorText(e); return; }
    watch();
  }

  function watch() {
    const t0 = Date.now(); const limitMs = 15 * 60 * 1000;
    const stepsHtml = (st) => '<ol class="steps" aria-live="polite">' + [['wait', testnet ? 'Requesting test USDC' : 'Waiting for your payment'], ['way', 'Funds on the way'], ['done', 'Added to your account']].map((x, i) => '<li class="' + (i < st ? 'done' : i === st ? 'active' : 'todo') + '"><span class="si" aria-hidden="true"></span><div><b>' + x[1] + '</b></div></li>').join('') + '</ol>';
    const draw = (st, extra = '') => s.set('<div class="rv am"><h2>' + (testnet ? 'Adding test USDC' : 'Adding money') + '</h2>' + stepsHtml(st) + '<p class="note">' + (testnet ? 'It usually arrives in a few seconds.' : 'Finish the payment in the window we opened. Your balance updates here by itself.') + '</p>' + extra + '<button class="btn block ghost" id="acl" type="button" style="margin-top:10px">Close</button></div>');
    draw(testnet ? 1 : 0);
    s.el.querySelector('#acl').addEventListener('click', s.close);
    clearInterval(timer);
    timer = setInterval(async () => {
      if (closed) return clearInterval(timer);
      let now;
      try { now = await balanceOf(session); } catch { return; }
      if (now > before) {
        clearInterval(timer);
        const added = now - before;
        try { await api('/api/topup/confirmed', { method: 'POST', body: { address: session.address, before: before.toString(), after: now.toString(), provider } }); } catch { /* the activity entry is best effort */ }
        toast({ title: 'Added ' + usd(added.toString()), body: 'It is in your DOVI account.', ms: 4000 });
        s.set('<div class="rv am ok"><div class="okmark" aria-hidden="true" style="color:var(--green-d)">' + TICK + '</div><h2>Added ' + esc(usd(added.toString())) + '</h2><p class="rv-sub">Your balance is now ' + esc(usd(now.toString())) + '.</p><button class="btn block mint" id="adn" type="button">' + (onDone && missing ? 'Continue' : 'Done') + '</button></div>');
        const fin = () => { s.close(); if (onDone) onDone(); };
        s.el.querySelector('#adn').addEventListener('click', fin);
        if (onDone && missing) setTimeout(() => { if (!closed) fin(); }, 1400);
        return;
      }
      if (Date.now() - t0 > 5000 && !testnet) draw(1);
      if (Date.now() - t0 > limitMs) {
        clearInterval(timer);
        draw(1, '<div class="warn">We have not seen the money arrive after 15 minutes. Check that the payment went through with ' + esc(provName) + ', then press Check again. If it did, it can take longer for a bank.</div><a class="btn block ghost" style="margin-top:10px" target="_blank" rel="noopener" href="' + esc(SUPPORT[provider]) + '">Contact ' + esc(provName) + ' support</a><button class="btn block mint" id="ack" type="button" style="margin-top:10px">Check again</button>');
        const ck = s.el.querySelector('#ack'); if (ck) ck.addEventListener('click', watch);
      }
    }, testnet ? 3000 : 5000);
  }
  form();
}


/* Receive USDC from another chain through NEAR Intents 1-Click. Address + live QR, no signature. */
export async function openIntentsDeposit(session, { onDone = null } = {}) {
  const opts = await api('/api/intents/options').catch(() => null);
  if (!opts || !opts.enabled) { toast({ title: 'Cross-chain deposits are not on yet', ms: 3000 }); return; }
  const chains = (opts.chains || []).filter((c) => c.id !== 'base' && c.assetId);
  if (!chains.length) { toast({ title: 'No chains are open right now', ms: 3000 }); return; }
  let chain = chains[0].id;
  let amount = '25';
  let timer = null;
  const s = sheet('<div class="rv"><div class="skeleton" style="height:240px"></div></div>', { label: 'Receive from another chain', onClose: () => clearInterval(timer) });

  const chainName = () => (chains.find((c) => c.id === chain) || {}).name || chain;
  const chips = () => chains.map((c) => '<button type="button" class="chip pc" data-c="' + esc(c.id) + '" aria-pressed="' + (c.id === chain) + '">' + esc(c.name) + '</button>').join('');
  const amtChips = () => ['10', '25', '50', '100'].map((v) => '<button type="button" class="chip ac" data-v="' + v + '" aria-pressed="' + (v === amount) + '">$' + v + '</button>').join('');

  function form() {
    s.set('<div class="rv am"><h2>Receive from another chain</h2><p class="hint">Send USDC from Solana, Arbitrum, Ethereum, Polygon, Optimism or NEAR. It settles as USDC on Base in your DOVI wallet.</p>'
      + '<div class="hero-card hero-card--pro am-base"><div class="hc-aurora" aria-hidden="true"></div><div class="lbl"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>NEAR 1-Click bridge</span><span class="chip live sm">Live</span></div><p class="sub" style="margin:6px 0 0;position:relative;z-index:1">One-time address, live QR code, usually settles on Base in under 60 seconds.</p></div>'
      + '<label class="field" style="margin-top:4px">Source network</label>'
      + '<div class="am-chips" id="ic">' + chips() + '</div>'
      + '<label class="field" for="ia">Amount in USD</label>'
      + '<div class="am-chips" id="iamts">' + amtChips() + '</div>'
      + '<div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="ia" inputmode="decimal" autocomplete="off" value="' + esc(amount) + '" aria-label="Amount in USD"></div>'
      + '<p class="note" id="is">You send $' + esc(amount) + ' USDC on ' + esc(chainName()) + ' and receive USDC on Base, usually in under 60 seconds.</p>'
      + '<div id="am-err" class="err" role="alert" hidden></div>'
      + '<button class="btn block mint" id="igo" type="button">Get one-time deposit address</button>'
      + '<button class="btn block ghost" id="icl" type="button" style="margin-top:8px">Cancel</button></div>');
    const sync = () => {
      s.el.querySelectorAll('.pc').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.c === chain)));
      s.el.querySelectorAll('.ac').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === amount)));
      const n = s.el.querySelector('#is'); if (n) n.textContent = 'You send $' + amount + ' USDC on ' + chainName() + ' and receive USDC on Base, usually in under 60 seconds.';
    };
    s.el.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', () => { chain = b.dataset.c; sync(); }));
    s.el.querySelectorAll('.ac').forEach((b) => b.addEventListener('click', () => { amount = b.dataset.v; s.el.querySelector('#ia').value = amount; sync(); }));
    s.el.querySelector('#ia').addEventListener('input', (e) => { amount = e.target.value.trim(); sync(); });
    s.el.querySelector('#icl').addEventListener('click', s.close);
    s.el.querySelector('#igo').addEventListener('click', go);
  }

  async function go(ev) {
    const err = s.el.querySelector('#am-err'); err.hidden = true;
    if (!validAmount(amount)) { err.hidden = false; err.textContent = 'Enter an amount like 25 or 25.50.'; return; }
    let q;
    try { q = await busy(ev.currentTarget, () => api('/api/intents/deposit', { method: 'POST', body: { chain, amount } })); }
    catch (e) { err.hidden = false; err.textContent = errorText(e); return; }
    wait(q);
  }

  function wait(q) {
    const left = () => { const t = q.deadline ? Date.parse(q.deadline) - Date.now() : 0; return t > 0 ? Math.ceil(t / 60000) + ' min left' : 'expiring'; };
    const netLabel = chainName();
    s.set('<div class="rv am">'
      + '<h2>Send on ' + esc(netLabel) + '</h2>'
      + '<div class="hero-card hero-card--pro am-base"><div class="hc-aurora" aria-hidden="true"></div>'
      + '<div class="lbl"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Send on ' + esc(netLabel) + '</span><span class="chip live sm" id="ileft">' + esc(left()) + '</span></div>'
      + '<div class="am-qr-row"><div class="am-qr" id="iqr"><div class="skeleton" style="width:88px;height:88px"></div></div>'
      + '<div class="am-addr-col"><small class="am-albl">Exact amount to send</small><b style="display:block;font-size:20px;color:#5cf0a0;margin:2px 0 6px">' + esc(usd(q.amountIn)) + ' USDC</b>'
      + '<small class="am-albl">One-time address on ' + esc(netLabel) + '</small><span class="am-addr">' + esc(q.depositAddress) + '</span>'
      + (q.depositMemo ? '<small class="am-albl" style="margin-top:6px">Memo (required)</small><span class="am-addr">' + esc(q.depositMemo) + '</span>' : '')
      + '<button class="btn sm mint" id="icp" type="button" style="margin-top:8px">Copy address</button></div></div>'
      + '<p class="am-warn">One-time address for this deposit only. Usually lands on Base in under 60 seconds.</p></div>'
      + '<ol class="steps" id="isteps" aria-live="polite"><li class="active" data-st="0"><span class="si"></span><div><b>Waiting for your transfer on ' + esc(netLabel) + '</b></div></li><li class="todo" data-st="1"><span class="si"></span><div><b>Bridging to USDC on Base</b></div></li><li class="todo" data-st="2"><span class="si"></span><div><b>Credited to your DOVI wallet</b></div></li></ol>'
      + '<button class="btn block ghost" id="iback" type="button" style="margin-top:8px">Change chain or amount</button>'
      + '<button class="btn block ghost" id="icl" type="button" style="margin-top:6px">Close</button></div>');
    loadQr().then((qr) => {
      const box = s.el.querySelector('#iqr');
      if (!box) return;
      const qrObj = qr(0, 'M'); qrObj.addData(q.depositAddress); qrObj.make();
      box.innerHTML = qrObj.createSvgTag({ cellSize: 3, margin: 2, scalable: true });
    }).catch(() => {});
    const icp = s.el.querySelector('#icp');
    icp.addEventListener('click', async () => {
      if (await copy(q.depositAddress)) {
        icp.textContent = 'Copied!';
        setTimeout(() => { if (icp.isConnected) icp.textContent = 'Copy address'; }, 1600);
        toast({ title: netLabel + ' deposit address copied', ms: 2000 });
      }
    });
    s.el.querySelector('#iback').addEventListener('click', () => { clearInterval(timer); form(); });
    s.el.querySelector('#icl').addEventListener('click', s.close);
    clearInterval(timer);
    timer = setInterval(async () => {
      const lf = s.el.querySelector('#ileft'); if (lf) lf.textContent = left();
      let cur;
      try { cur = await api('/api/intents/' + q.id); } catch { return; }
      if (cur.status === 'pending' || cur.status === 'processing') {
        const l0 = s.el.querySelector('[data-st="0"]'); const l1 = s.el.querySelector('[data-st="1"]');
        if (l0) l0.className = 'done';
        if (l1) l1.className = 'active';
      }
      if (cur.status === 'success') {
        clearInterval(timer);
        confetti(48);
        toast({ title: 'Deposit arrived', body: 'USDC is in your DOVI account.', ms: 4000 });
        s.set('<div class="rv am ok"><div class="okmark" aria-hidden="true" style="color:var(--green-d)">' + TICK + '</div><h2>Deposit arrived</h2><p class="rv-sub">' + esc(usd(cur.expectedOut || q.expectedOut || q.amountIn)) + ' is in your DOVI account on Base.</p><button class="btn block mint" id="idn" type="button">Done</button></div>');
        s.el.querySelector('#idn').addEventListener('click', () => { s.close(); if (onDone) onDone(); });
        return;
      }
      if (['refunded', 'failed', 'incomplete'].includes(cur.status)) {
        clearInterval(timer);
        s.set('<div class="rv am"><h2>That deposit did not complete</h2><p class="note">Status: ' + esc(cur.status) + '. Funds return to the sending address automatically.</p><button class="btn block" id="icl2" type="button">Close</button></div>');
        s.el.querySelector('#icl2').addEventListener('click', s.close);
      }
    }, 4000);
  }

  form();
}
