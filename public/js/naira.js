import { api } from './api.js?v=dev';
import { esc, usd } from './format.js?v=dev';
import { sheet, busy, copy, errorText, toast } from './ui.js?v=dev';
import { linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=dev';

const NGN = '₦';
const commas = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export function ngn(kobo) { const v = BigInt(kobo); const w = v / 100n; const c = v % 100n; return NGN + commas(w) + (c ? '.' + String(c).padStart(2, '0') : ''); }
const money = (n) => (Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export async function nairaOptions() {
  try { const o = await api('/api/naira/options'); return o && o.available ? o : null; } catch { return null; }
}

const DONE = ['completed', 'failed', 'expired', 'needs_attention'];
function poll(id, onTick, isClosed, ms = 4000) {
  let stop = false;
  (async () => {
    for (let i = 0; i < 450 && !stop && !isClosed(); i++) {
      try { const o = await api('/api/naira/orders/' + id); onTick(o); if (DONE.includes(o.status)) return; } catch { /* the next round tries again */ }
      await new Promise((r) => setTimeout(r, ms));
    }
  })();
  return () => { stop = true; };
}

const testBanner = '<p class="hint" role="note"><b>Test mode.</b> No real naira moves. The USDC is test USDC on Base Sepolia.</p>';
const attention = '<p class="err" role="alert">This order needs a person to look at it. Your money is safe and the DOVI team has been told. Keep the reference below when you ask for help.</p>';

/* naira in: pay by bank transfer, receive USDC in the DOVI account */
export async function openNairaBuy(session, opts, { onDone = null } = {}) {
  let closed = false; let stopPoll = () => {};
  const s = sheet('<div class="rv"><div class="skeleton" style="height:240px"></div></div>', { label: 'Pay with naira', onClose: () => { closed = true; stopPoll(); } });
  const feeF = 1 - (opts.feeBps || 0) / 10000;
  const preview = (text) => { const n = Number(String(text).replace(/,/g, '')); return n > 0 && opts.rate ? '$' + money((n / opts.rate) * feeF) : null; };

  function form(err = '') {
    s.set('<div class="rv"><h2>Pay with naira</h2>' + (opts.simulated ? testBanner : '') +
      '<p class="hint">Send naira by bank transfer from your own bank account. The USDC lands in your DOVI account.</p>' +
      '<label class="field" for="nga">Amount in naira</label><div class="amount-wrap"><span class="cur" aria-hidden="true">' + NGN + '</span><input class="input" id="nga" inputmode="decimal" autocomplete="off" placeholder="5,000"></div>' +
      '<p class="note" id="ngp" aria-live="polite">Rate ' + (opts.rate ? NGN + money(opts.rate) + ' per $1' : 'not available') + ', fee ' + (opts.feeBps / 100).toFixed(1) + '%. Between ' + esc(ngn(opts.minNgnKobo)) + ' and ' + esc(ngn(opts.maxNgnKobo)) + '.</p>' +
      '<p class="err" id="nge" role="alert"' + (err ? '' : ' hidden') + '>' + esc(err) + '</p>' +
      '<div class="rv-actions"><button class="btn block mint lg" id="ngg" type="button">Continue</button><button class="btn block ghost" id="ngc" type="button">Cancel</button></div></div>');
    const a = s.el.querySelector('#nga'); const p = s.el.querySelector('#ngp');
    a.addEventListener('input', () => { const v = preview(a.value); p.textContent = v ? 'You get about ' + v + ' of USDC after the ' + (opts.feeBps / 100).toFixed(1) + '% fee.' : 'Rate ' + (opts.rate ? NGN + money(opts.rate) + ' per $1' : 'not available') + '.'; });
    s.el.querySelector('#ngc').addEventListener('click', s.close);
    s.el.querySelector('#ngg').addEventListener('click', async (ev) => {
      const e = s.el.querySelector('#nge'); e.hidden = true;
      try { const o = await busy(ev.currentTarget, () => api('/api/naira/buy', { method: 'POST', body: { amountNgn: a.value.trim() } })); pay(o); }
      catch (x) { e.hidden = false; e.textContent = errorText(x); }
    });
  }

  function pay(o) {
    const exp = o.pay.amountExpectedKobo;
    s.set('<div class="rv"><h2>Pay ' + esc(ngn(exp)) + '</h2>' + (o.simulated ? testBanner : '') +
      '<p class="hint">Transfer exactly this amount, from a bank account in your own name, to the account below. It works for this order only.</p>' +
      linesHtml([{ label: 'Bank', value: o.pay.bankName }, { label: 'Account number', value: o.pay.accountNumber }, { label: 'Account name', value: o.pay.accountName }, { label: 'Amount', value: ngn(exp) }, { label: 'You get', value: usd(o.usdcMicro) }]) +
      '<button class="btn block ghost" id="ngk" type="button" style="margin-top:10px">Copy account number</button>' +
      '<ol class="steps" aria-live="polite"><li class="active"><span class="si" aria-hidden="true"></span><div><b id="ngs">Waiting for your payment</b><small id="ngt"></small></div></li></ol>' +
      '<p class="err" id="nge" role="alert" hidden></p>' +
      '<div class="rv-actions">' + (o.simulated && opts.rail === 'sim' ? '<button class="btn block mint lg" id="ngp" type="button">I have paid (test)</button>' : '') + '<button class="btn block ghost" id="ngc" type="button">Close</button></div></div>');
    s.el.querySelector('#ngk').addEventListener('click', () => copy(o.pay.accountNumber).then(() => toast({ title: 'Copied', ms: 1800 })));
    s.el.querySelector('#ngc').addEventListener('click', s.close);
    const note = s.el.querySelector('#ngt');
    note.textContent = opts.simulated && opts.rail === 'kora' ? 'Test mode: the partner sandbox completes the payment by itself in about 2 minutes.' : 'This usually takes a few minutes.';
    const sp = s.el.querySelector('#ngp');
    if (sp) sp.addEventListener('click', async (ev) => { try { const r = await busy(ev.currentTarget, () => api('/api/naira/buy/' + o.id + '/test-paid', { method: 'POST', body: {} })); settle(r); } catch (x) { const e = s.el.querySelector('#nge'); e.hidden = false; e.textContent = errorText(x); } });
    stopPoll = poll(o.id, settle, () => closed);
  }

  function settle(o) {
    if (closed) return;
    if (o.status === 'completed') {
      stopPoll();
      toast({ title: 'Added ' + usd(o.usdcMicro), body: 'It is in your DOVI account.', ms: 4000 });
      okSheet(s, { title: 'Added ' + esc(usd(o.usdcMicro)), body: 'Your naira payment arrived as USDC in your DOVI account.' });
      s.el.querySelector('#dn').addEventListener('click', () => { s.close(); if (onDone) onDone(); });
      if (onDone) onDone();
    } else if (o.status === 'expired' || o.status === 'failed') {
      stopPoll();
      s.set('<div class="rv"><h2>' + (o.status === 'expired' ? 'This order expired' : 'The payment did not go through') + '</h2><p class="hint">' + (o.status === 'expired' ? 'We did not receive the payment in time. If you already sent it, contact support with the reference below.' : 'Nothing was added to your account.') + '</p><p class="note mono">Reference ' + esc(o.id) + '</p><button class="btn block" id="ngc" type="button">Close</button></div>');
      s.el.querySelector('#ngc').addEventListener('click', s.close);
    } else if (o.status === 'needs_attention') {
      stopPoll();
      s.set('<div class="rv"><h2>We are checking this order</h2>' + attention + '<p class="note mono">Reference ' + esc(o.id) + '</p><button class="btn block" id="ngc" type="button">Close</button></div>');
      s.el.querySelector('#ngc').addEventListener('click', s.close);
    } else if (o.status === 'crediting') { const t = s.el.querySelector('#ngs'); if (t) t.textContent = 'Payment received, adding your USDC'; }
  }
  form();
}

/* naira out: send USDC from the DOVI account, receive naira in a bank account */
export async function openNairaSell(session, opts, { onDone = null } = {}) {
  let closed = false; let stopPoll = () => {};
  const s = sheet('<div class="rv"><div class="skeleton" style="height:300px"></div></div>', { label: 'Cash out to naira', onClose: () => { closed = true; stopPoll(); } });
  const feeF = 1 - (opts.feeBps || 0) / 10000;
  const short = (b) => b.bankName + ' ending ' + b.last4;

  function form(err = '', keep = {}) {
    s.set('<div class="rv"><h2>Cash out to naira</h2>' + (opts.simulated ? testBanner : '') +
      '<p class="hint">Send USDC from your DOVI account and receive naira in your own bank account.</p>' +
      '<label class="field" for="sla">Amount in USDC</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="sla" inputmode="decimal" autocomplete="off" placeholder="10.00" value="' + esc(keep.amount || '') + '"></div>' +
      '<p class="note" id="slp" aria-live="polite">Rate ' + (opts.rate ? NGN + money(opts.rate) + ' per $1' : 'not available') + ', fee ' + (opts.feeBps / 100).toFixed(1) + '%.</p>' +
      '<label class="field" for="slb">Bank</label><select class="input" id="slb">' + ['<option value="">Choose your bank</option>'].concat(opts.banks.map((b) => '<option value="' + esc(b.code) + '"' + (keep.bank === b.code ? ' selected' : '') + '>' + esc(b.name) + '</option>')).join('') + '</select>' +
      '<label class="field" for="sln">Account number</label><input class="input mono" id="sln" inputmode="numeric" maxlength="10" autocomplete="off" placeholder="10 digits" value="' + esc(keep.account || '') + '">' +
      '<label class="field" for="slm">Account name</label><input class="input" id="slm" autocomplete="off" placeholder="As your bank shows it" value="' + esc(keep.name || '') + '">' +
      '<p class="err" id="sle" role="alert"' + (err ? '' : ' hidden') + '>' + esc(err) + '</p>' +
      '<div class="rv-actions"><button class="btn block mint lg" id="slg" type="button">Review</button><button class="btn block ghost" id="slc" type="button">Cancel</button></div></div>');
    const a = s.el.querySelector('#sla'); const p = s.el.querySelector('#slp');
    const upd = () => { const n = Number(a.value); p.textContent = n > 0 && opts.rate ? 'You get about ' + NGN + money(n * opts.rate * feeF) + ' after the ' + (opts.feeBps / 100).toFixed(1) + '% fee.' : 'Rate ' + (opts.rate ? NGN + money(opts.rate) + ' per $1' : 'not available') + '.'; };
    a.addEventListener('input', upd); upd();
    s.el.querySelector('#slc').addEventListener('click', s.close);
    s.el.querySelector('#slg').addEventListener('click', async (ev) => {
      const e = s.el.querySelector('#sle'); e.hidden = true;
      const input = { amount: a.value.trim(), bank: s.el.querySelector('#slb').value, account: s.el.querySelector('#sln').value.trim(), name: s.el.querySelector('#slm').value.trim() };
      try { const r = await busy(ev.currentTarget, () => api('/api/naira/sell/prepare', { method: 'POST', body: { amount: input.amount, bank: { bankCode: input.bank, accountNumber: input.account, accountName: input.name } } })); review(r, input); }
      catch (x) { e.hidden = false; e.textContent = errorText(x); }
    });
  }

  function review(p, input) {
    s.set('<div class="rv"><h2>Review cash out</h2>' + (p.simulated ? testBanner : '') + linesHtml(p.preview.lines) + '<p class="note">' + esc(p.preview.note) + '</p><div class="rv-actions"><button class="btn block mint lg" id="slo" type="button">Cash out ' + esc(usd(p.usdcMicro)) + '</button><button class="btn block ghost" id="slx" type="button">Back</button></div></div>');
    s.el.querySelector('#slx').addEventListener('click', () => form('', { amount: input.amount, bank: input.bank, account: input.account, name: input.name }));
    s.el.querySelector('#slo').addEventListener('click', run);
    async function run() {
      s.set('<div class="rv"><h2>Cashing out</h2>' + stepsHtml([['send', 'Approving and sending'], ['confirm', 'Confirming on', true], ['pay', 'Sending naira to your bank'], ['done', 'Naira sent']], 'Base') + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
      const step = stepper(s.el); s.lock(true);
      let last = 'send';
      try {
        let o = await sendAndConfirm({ txs: [p.tx], confirm: () => api('/api/naira/sell/' + p.orderId + '/confirm', { method: 'POST', body: {} }), onStep: (i, st, t) => { last = i; if (i !== 'done') step(i, st, t); } });
        last = 'pay'; step('pay', 'active', 'Your USDC arrived. The naira payout is on its way.');
        s.lock(false);
        stopPoll = poll(p.orderId, (x) => {
          if (closed) return;
          if (x.status === 'completed') { stopPoll(); step('pay', 'done'); step('done', 'done'); finish(x); }
          else if (x.status === 'needs_attention') { stopPoll(); s.set('<div class="rv"><h2>We are checking your payout</h2>' + attention + '<p class="note mono">Reference ' + esc(x.id) + '</p><button class="btn block" id="slc" type="button">Close</button></div>'); s.el.querySelector('#slc').addEventListener('click', s.close); }
        }, () => closed, 3000);
        if (o && o.status === 'completed') finish(o);
      } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, e, last === 'send' ? run : null, s.close); }
    }
    function finish(x) {
      okSheet(s, { title: 'Naira sent', body: esc(ngn(x.ngnKobo)) + ' is on its way to ' + esc(short(x.bank)) + '.' + (x.simulated ? ' This was a test, so no real naira moved.' : '') });
      s.el.querySelector('#dn').addEventListener('click', s.close);
      if (onDone) onDone();
    }
  }
  form();
}
