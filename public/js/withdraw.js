import { api } from './api.js?v=8be0a82316';
import { esc, usd, fmtDateTime, validAmount } from './format.js?v=8be0a82316';
import { busy, copy, errorText, toast, sheet } from './ui.js?v=8be0a82316';
import { nairaOptions, openNairaSell } from './naira.js?v=8be0a82316';
import { openChainWithdraw } from './chainwithdraw.js?v=8be0a82316';
import { backBar, linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=8be0a82316';
import { openTxDetail } from './activity.js?v=8be0a82316';
import { confetti } from './fx.js?v=8be0a82316';

const WD_ART = '<svg class="lk-art" viewBox="0 0 120 120" fill="none" aria-hidden="true">'
  + '<circle cx="60" cy="60" r="46" stroke="rgba(36,228,125,.24)" stroke-width="1.5" stroke-dasharray="4 6" class="lk-orbit"/>'
  + '<circle cx="60" cy="60" r="30" fill="rgba(36,228,125,.14)" stroke="rgba(36,228,125,.42)" stroke-width="1.5"/>'
  + '<path d="M48 72 72 48M54 48h18v18" stroke="#5cf0a0" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>'
  + '<circle cx="94" cy="34" r="4.5" fill="#24e47d" class="lk-dot"/>'
  + '</svg>';

const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);

async function pollPrivate(id, step) {
  for (let i = 0; i < 90; i++) {
    const w = await api('/api/withdraw/' + id);
    if (w.status === 'done') return w;
    if (['refunded', 'failed'].includes(w.status)) throw new Error('The private route could not finish. Your USDC is refunded to your DOVI account.');
    step('route', 'active', 'Private route in progress, usually under a minute');
    await new Promise((r) => setTimeout(r, 4000));
  }
  throw new Error('Still in progress. Check Activity in a few minutes.');
}

export async function renderWithdraw(root, session, { go }) {
  const nav = { back: 'money', backLabel: 'Money' };
  root.innerHTML = backBar('Withdraw', 'Move your USDC to a Base wallet you control.', 'withdraw', nav) + '<div class="skeleton" style="height:260px"></div>';
  const opts = await api('/api/withdraw/options').catch(() => null);
  const iopt = await api('/api/intents/options').catch(() => null);
  const ichains = (iopt && iopt.enabled ? (iopt.chains || []).filter((c) => c.id !== 'base' && c.assetId) : []);
  const nopt = await nairaOptions();
  if (!opts) { root.innerHTML = backBar('Withdraw', '', '', nav) + '<p class="err" role="alert">Withdrawals are not available right now.</p>'; return; }
  let route = 'public';
  root.innerHTML = backBar('Withdraw', 'Move your USDC to a Base wallet you control.', 'withdraw', nav) +
    '<section class="hero-card hero-card--pro wd-bal" aria-label="Available to withdraw"><div class="hc-aurora" aria-hidden="true"></div><div class="lk-pro-top"><div class="lk-pro-copy"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Available to withdraw</span><div class="bal" id="wb"><span class="skeleton" style="display:inline-block;width:150px;height:44px;background:rgba(255,255,255,.12)"></span></div><p>USDC on Base. Public or private route, zero DOVI fee.</p></div>' + WD_ART + '</div></section>' +
    (nopt ? '<div class="card" id="wsw"><b>Cash out to naira</b>' + (nopt.simulated ? ' <span class="status draft">Test</span>' : '') + '<p class="note" style="margin:6px 0 10px">Send USDC from your DOVI account and receive naira in your own Nigerian bank account.</p><button class="btn block mint" id="wng" type="button">Cash out to naira</button></div>' : '<div class="card" id="wsw"><b>Swap to naira or other fiat</b> <span class="status draft">Coming soon</span><p class="note" style="margin:6px 0 0">Cash out to your bank, peer to peer or through a licensed partner. Availability depends on your country.</p></div>') +
    (ichains.length ? '<div class="card"><b>To another chain</b><p class="note" style="margin:6px 0 10px">Send USDC to Solana, NEAR, Robinhood and more chains.</p><button class="btn block ghost" id="wcn" type="button">Withdraw to another chain</button></div>' : '') + '<form class="card" id="wf" novalidate><label class="field" for="wa" style="margin-top:0">Wallet address on Base</label><input class="input mono" id="wa" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="0x…">' +
    '<label class="field" for="wm">Amount</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="wm" inputmode="decimal" placeholder="0.00" autocomplete="off"></div><button class="linkbtn" id="wx" type="button">Withdraw everything</button>' +
    '<fieldset class="routes" id="wr"><legend class="field">Route</legend>' +
    '<label class="route on"><input type="radio" name="rt" value="public" checked><span><b>Public</b><small>Straight to your wallet. Fastest. Anyone can see it came from your DOVI account.</small></span></label>' +
    '<label class="route' + (opts.private.available ? '' : ' off') + '"><input type="radio" name="rt" value="private"' + (opts.private.available ? '' : ' disabled') + '><span><b>Private</b><small>' + (opts.private.available ? 'Hides the link between your DOVI account and this wallet. Amount and timing stay visible, and DOVI can still see it.' : esc(opts.private.reason)) + '</small></span></label>' +
    (nopt ? '' : '<label class="route off"><input type="radio" name="rt" value="fiat" disabled><span><b>To naira or other cash</b><small>' + esc(opts.fiat.reason) + '</small></span></label>') + '</fieldset>' +
    '<p class="err" id="wmsg" role="alert" hidden></p><button class="btn block mint lg" id="wgo" type="submit">Review withdrawal</button></form>' +
    '<h2 class="sec">Recent withdrawals</h2><div class="list" id="wh"><div class="skeleton" style="height:56px"></div></div>';
  const wng = root.querySelector('#wng');
  const wcn = root.querySelector('#wcn');
  if (wcn) wcn.addEventListener('click', () => openChainWithdraw(session, { onDone: () => { loadHist(); refreshBal(); } }));
  const bal = root.querySelector('#wb'); const f = root.querySelector('#wf'); const msg = root.querySelector('#wmsg');
  const refreshBal = () => {
    if (!session.address) { bal.textContent = 'Connecting…'; return Promise.resolve(); }
    return api('/api/wallet/balance?address=' + encodeURIComponent(session.address))
      .then((b) => {
        session.balanceMicro = b.micro;
        const n = Number(b.micro || 0) / 1e6;
        const s = (Number.isFinite(n) ? Math.max(0, n) : 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const [w, f = '00'] = s.split('.');
        bal.innerHTML = '<span class="bal-cur">$</span><span class="bal-w">' + w + '</span><span class="bal-f">.' + f + '</span>';
      })
      .catch(() => { bal.textContent = 'Unavailable'; });
  };
  if (wng) wng.addEventListener('click', () => openNairaSell(session, nopt, { onDone: () => { loadHist(); refreshBal(); } }));
  refreshBal();
  f.querySelector('#wx').addEventListener('click', () => {
    if (session.balanceMicro) {
      const m = BigInt(String(session.balanceMicro));
      const w = m / 1000000n;
      const frac = String(m % 1000000n).padStart(6, '0').replace(/0+$/, '');
      f.querySelector('#wm').value = frac ? w + '.' + frac : String(w);
    } else toast({ title: 'Waiting for wallet balance', ms: 2000 });
  });
  f.querySelectorAll('input[name=rt]').forEach((r) => r.addEventListener('change', () => { route = r.value; f.querySelectorAll('.route').forEach((l) => l.classList.toggle('on', l.querySelector('input').checked)); }));
  let histRows = [];
  const loadHist = () => api('/api/withdraw').then((r) => {
    histRows = r.withdrawals || [];
    const el = root.querySelector('#wh'); if (!el) return;
    el.innerHTML = histRows.length ? histRows.map((w, i) => '<button class="item tap" type="button" data-widx="' + i + '" style="width:100%;text-align:left"><div class="ico" aria-hidden="true">&#8599;</div><div class="mid"><b>To ' + esc(short(w.to)) + '</b><small>' + esc(w.route === 'private' ? 'Private' : 'Public') + ', ' + esc(w.status) + ', ' + esc(fmtDateTime(w.createdAt)) + '</small></div><div class="amt">' + esc(usd(w.amountMicro)) + '</div></button>').join('') : '<p class="hint">No withdrawals yet.</p>';
  }).catch((e) => { const el = root.querySelector('#wh'); if (el) el.innerHTML = '<p class="err" role="alert">' + esc(errorText(e)) + '</p>'; });
  loadHist();
  root.querySelector('#wh').addEventListener('click', (ev) => {
    const b = ev.target.closest('[data-widx]'); if (!b) return;
    const w = histRows[Number(b.dataset.widx)]; if (!w) return;
    openTxDetail({ kind: 'withdraw', counterparty: w.to, amountMicro: w.amountMicro, createdAt: w.createdAt, status: w.status, ref: w.txHash || w.id });
  });
  f.addEventListener('submit', (ev) => {
    ev.preventDefault(); msg.hidden = true;
    const to = f.querySelector('#wa').value.trim(); const amount = f.querySelector('#wm').value.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(to)) { msg.hidden = false; msg.textContent = 'Enter a valid Base wallet address, starting with 0x.'; return; }
    if (!validAmount(amount)) { msg.hidden = false; msg.textContent = 'Enter an amount like 5 or 5.50.'; return; }
    if (!session.address) { msg.hidden = false; msg.textContent = 'Your wallet is still connecting. Try again in a moment.'; return; }
    review({ to, amount, route }, session, () => { f.reset(); loadHist(); refreshBal(); });
  });
}

async function review(input, session, onDone) {
  const s = sheet('<div class="rv"><h2>Preparing</h2><div class="skeleton" style="height:140px"></div></div>', { label: 'Review withdrawal', cls: 'rvback' });
  let p;
  try { p = await api('/api/withdraw/prepare', { method: 'POST', body: input }); }
  catch (e) { if (e && e.code === 'pin_cancelled') { s.close(); return; } s.set('<div class="rv"><h2>We could not prepare that</h2><p class="err" role="alert">' + esc(errorText(e)) + '</p><button class="btn block" id="cl" type="button" style="margin-top:14px">Close</button></div>'); s.el.querySelector('#cl').addEventListener('click', s.close); return; }
  const net = await api('/api/public/cdp-config').then((c) => (c.testnet ? 'Base Sepolia' : 'Base')).catch(() => 'Base');
  s.set('<div class="rv"><h2>Review withdrawal</h2>' + linesHtml(p.preview.lines.map((l) => l)) + '<p class="note">' + esc(p.preview.note) + '</p><div class="rv-actions"><button class="btn block mint lg" id="go" type="button">Withdraw ' + esc(usd(p.amountMicro)) + '</button><button class="btn block ghost" id="cancel" type="button">Cancel</button></div></div>');
  s.el.querySelector('#cancel').addEventListener('click', s.close);
  s.el.querySelector('#go').addEventListener('click', run);
  async function run() {
    const steps = [['prep', 'Withdrawal prepared'], ['send', 'Approving and sending'], ['confirm', 'Confirming on', true]].concat(p.route === 'private' ? [['route', 'Private route']] : []).concat([['done', 'Arrived']]);
    s.set('<div class="rv"><h2>Withdrawing</h2>' + stepsHtml(steps, net) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); step('prep', 'done'); s.lock(true);
    let last = 'send';
    try {
      let w = await sendAndConfirm({ txs: [p.tx], confirm: () => api('/api/withdraw/' + p.withdrawalId + '/confirm', { method: 'POST', body: {} }), onStep: (i, st, t) => { last = i; step(i, st, t); } });
      if (p.route === 'private') { last = 'route'; step('route', 'active', ''); w = await pollPrivate(p.withdrawalId, step); step('route', 'done'); }
      s.lock(false);
      confetti(40);
      okSheet(s, { title: 'Withdrawal sent', body: esc(usd(p.receiveMicro)) + ' is on its way to ' + esc(short(p.to)) + '.' });
      s.el.querySelector('#dn').addEventListener('click', s.close);
      onDone();
    } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, e, last === 'send' ? run : null, s.close); }
  }
}
