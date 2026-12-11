import { api } from './api.js?v=22c82d45fc';
import { esc } from './format.js?v=22c82d45fc';
import { sheet, busy, copy, toast, errorText } from './ui.js?v=22c82d45fc';

const naira = (kobo) => '₦' + (Number(kobo) / 100).toLocaleString('en-NG');
const usd = (minor) => '$' + (Number(minor) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 2 });

/* Add money with naira. The partner issues a one-time bank account and pays USDC to this
   person's own Base address, so nothing sits with us in between. */
export async function openNairaOnramp(session, opts = {}) {
  const s = sheet('<h2>Add money</h2><div class="skeleton" style="height:120px;margin-top:10px"></div>', { label: 'Add money with naira' });
  let terms = null;
  try { terms = await api('/api/onramp/terms'); } catch (e) { terms = null; }
  if (!terms || !terms.enabled) {
    s.set('<div class="rv"><h2>Add money with naira</h2><p class="hint">Transfer naira from your bank and get USDC. Built and waiting on the bank partner key, nothing is charged until it is switched on.</p><div class="rv-foot"><button class="btn block" id="ok" type="button">Close</button></div></div>');
    s.el.querySelector('#ok').addEventListener('click', s.close);
    return;
  }

  let timer = null;
  const stop = () => { if (timer) { clearInterval(timer); timer = null; } };
  s.el.addEventListener('click', (e) => { if (e.target.closest('.x')) stop(); });

  function form(err = '') {
    s.set('<div class="rv"><h2>Add money</h2>'
      + '<p class="hint" role="note">Transfer naira from any Nigerian bank and receive USDC in this wallet. Rate ' + naira(terms.rate * 100) + ' per dollar.</p>'
      + '<label class="field" for="nra">Amount in naira</label><input class="input" id="nra" inputmode="decimal" autocomplete="off" placeholder="' + (Number(terms.minimumKobo) / 100) + '">'
      + '<p class="hint">Minimum ' + naira(terms.minimumKobo) + '</p>'
      + (err ? '<p class="err" role="alert">' + esc(err) + '</p>' : '')
      + '<div class="rv-foot" id="rf"><button class="btn block mint" id="nrgo" type="button">Get account</button></div></div>');
    s.el.querySelector('#nrgo').addEventListener('click', (e) => create(e.currentTarget));
  }

  async function create(btn) {
    const amountNgn = Number(String(s.el.querySelector('#nra').value || '').trim());
    if (!(amountNgn > 0)) return form('Enter the amount in naira.');
    let d = null;
    try { d = await busy(btn, () => api('/api/onramp/create', { method: 'POST', body: { amountNgn } })); } catch (e) { return form(errorText(e)); }
    if (!d || !d.ok) return form('Could not open an account (' + String((d && d.error) || 'no answer') + ').');
    instruction(d);
  }

  function instruction(d) {
    const b = d.bank || {};
    s.set('<div class="rv"><h2>Transfer ' + naira(d.amountKobo) + '</h2>'
      + '<p class="hint">Send exactly this to the account below. It expires, so use it now.</p>'
      + '<div class="card" style="margin:10px 0"><div class="rows">'
      + '<div class="r"><span>Bank</span><b>' + esc(b.name || '') + '</b></div>'
      + '<div class="r"><span>Account</span><b class="mono">' + esc(b.accountNumber || '') + '</b></div>'
      + '<div class="r"><span>Name</span><b>' + esc(b.accountName || '') + '</b></div>'
      + '<div class="r"><span>You get</span><b>' + usd(d.usdcMinor) + '</b></div>'
      + '</div></div>'
      + (Array.isArray(d.note) && d.note.length ? '<p class="hint">' + esc(d.note.join(' ')) + '</p>' : '')
      + '<p class="hint" id="nrstat" aria-live="polite">' + esc(label(d.status)) + '</p>'
      + '<div class="rv-foot" id="rf"><button class="btn block" id="nrcopy" type="button">Copy account number</button>'
      + '<button class="btn block ghost" id="nrdone" type="button" style="margin-top:8px">Done</button></div></div>');
    s.el.querySelector('#nrcopy').addEventListener('click', async () => { if (await copy(b.accountNumber)) toast({ title: 'Account number copied', ms: 1800 }); });
    s.el.querySelector('#nrdone').addEventListener('click', () => { stop(); s.close(); if (opts.onDone) opts.onDone(); });
    stop();
    timer = setInterval(() => poll(d.reference), 6000);
  }

  async function poll(reference) {
    let v = null;
    try { v = await api('/api/onramp/' + encodeURIComponent(reference)); } catch (e) { return; }
    if (!v || !v.ok) return;
    const el = s.el.querySelector('#nrstat');
    if (el) el.textContent = label(v.status);
    if (v.status === 'completed') {
      stop();
      s.set('<div class="rv"><h2>Money added</h2><p class="hint">' + usd(v.usdcMinor) + ' arrived in your wallet.</p><div class="rv-foot"><button class="btn block mint" id="nrok" type="button">Done</button></div></div>');
      s.el.querySelector('#nrok').addEventListener('click', () => { s.close(); if (opts.onDone) opts.onDone(); });
    } else if (v.status === 'expired' || v.status === 'failed') {
      stop();
      const el2 = s.el.querySelector('#nrstat');
      if (el2) el2.textContent = label(v.status) + ' Open a new one.';
    }
  }

  function label(status) {
    return { awaiting_deposit: 'Waiting for your transfer', processing: 'Received, converting', completed: 'Done, USDC delivered', failed: 'The transfer failed', expired: 'That account expired' }[status] || 'Waiting for your transfer';
  }

  void session;
  form();
}
