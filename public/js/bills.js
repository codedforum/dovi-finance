import { api } from './api.js?v=22c82d45fc';
import { esc } from './format.js?v=22c82d45fc';
import { sheet, busy, toast, errorText } from './ui.js?v=22c82d45fc';
import { linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=22c82d45fc';

const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
const naira = (n) => '₦' + Number(n).toLocaleString('en-NG');

const CATS = [
  { key: 'airtime', label: 'Airtime' },
  { key: 'data', label: 'Data' },
  { key: 'tv', label: 'TV' },
  { key: 'electricity', label: 'Power' },
];

/* Bills: airtime, data, TV and power, paid in USDC. The chain is the gate, so a bill is only
   delivered after the treasury transfer is confirmed. */
export async function openBills(session, opts = {}) {
  const s = sheet('<h2>Bills</h2><div class="skeleton" style="height:120px;margin-top:10px"></div>', { label: 'Bills' });
  let cat = null;
  try { cat = await api('/api/bills/catalog'); } catch (e) { cat = null; }
  if (!cat || !cat.enabled) {
    s.set('<div class="rv"><h2>Bills</h2><p class="hint">Airtime, data, TV and power are built and waiting on the provider keys. Nothing is charged until it is switched on.</p><div class="rv-foot"><button class="btn block" id="bk" type="button">Close</button></div></div>');
    s.el.querySelector('#bk').addEventListener('click', s.close);
    return;
  }

  let kind = 'airtime';
  let service = null;
  let variant = null;

  const servicesFor = (k) => (cat.categories.find((c) => c.category === k) || {}).services || [];

  function picker() {
    const list = servicesFor(kind);
    s.set('<div class="rv"><h2>Bills</h2>'
      + '<div class="tk-seg" role="group" aria-label="What to pay">' + CATS.map((c) => '<button class="tk-seg__btn" type="button" data-cat="' + c.key + '" aria-pressed="' + (c.key === kind) + '">' + c.label + '</button>').join('') + '</div>'
      + (list.length
        ? '<label class="field" for="bks" style="margin-top:10px">Provider</label><select class="input" id="bks">' + list.map((x) => '<option value="' + esc(x.id) + '">' + esc(x.name) + '</option>').join('') + '</select>'
        : '<p class="hint" style="margin-top:10px">No providers answered for this category right now.</p>')
      + '<div class="rv-foot" id="rf"><button class="btn block mint" id="bknext" type="button"' + (list.length ? '' : ' disabled') + '>Continue</button></div></div>');
    s.el.querySelectorAll('[data-cat]').forEach((b) => b.addEventListener('click', () => { kind = b.dataset.cat; picker(); }));
    const next = s.el.querySelector('#bknext');
    if (next) next.addEventListener('click', () => {
      const sel = s.el.querySelector('#bks');
      service = list.find((x) => x.id === sel.value) || list[0];
      form();
    });
  }

  async function form(err = '') {
    // Data and TV are priced by a plan, airtime and power by an amount.
    let vars = [];
    if (kind === 'data' || kind === 'tv') {
      try { const v = await api('/api/bills/variations/' + encodeURIComponent(service.id)); vars = (v && v.variations) || []; } catch (e) { vars = []; }
    }
    const planField = vars.length
      ? '<label class="field" for="bkv">Plan</label><select class="input" id="bkv">' + vars.map((v) => '<option value="' + esc(v.code) + '" data-amt="' + esc(v.amountNgn == null ? '' : v.amountNgn) + '">' + esc(v.name) + (v.amountNgn ? ' , ' + naira(v.amountNgn) : '') + '</option>').join('') + '</select>'
      : '';
    s.set('<div class="rv"><h2>' + esc(service.name) + '</h2>'
      + planField
      + '<label class="field" for="bkb">' + (kind === 'electricity' ? 'Meter number' : (kind === 'tv' ? 'Smartcard number' : 'Phone number')) + '</label>'
      + '<input class="input" id="bkb" inputmode="numeric" autocomplete="off" placeholder="' + (kind === 'electricity' ? '1234567890' : '08012345678') + '">'
      + (vars.length ? '' : '<label class="field" for="bka">Amount in naira</label><input class="input" id="bka" inputmode="decimal" autocomplete="off" placeholder="500">')
      + (err ? '<p class="err" role="alert">' + esc(err) + '</p>' : '')
      + '<div class="rv-foot" id="rf"><button class="btn block mint" id="bkq" type="button">Get price</button><button class="btn block ghost" id="bkback" type="button" style="margin-top:8px">Back</button></div></div>');
    s.el.querySelector('#bkback').addEventListener('click', () => picker());
    s.el.querySelector('#bkq').addEventListener('click', (e) => review(e.currentTarget, vars));
  }

  async function review(btn, vars) {
    const billersCode = String((s.el.querySelector('#bkb') || {}).value || '').trim();
    if (!billersCode) return form('Enter the number for this bill.');
    let amountNgn;
    if (vars.length) {
      const sel = s.el.querySelector('#bkv');
      const v = vars.find((x) => x.code === sel.value) || vars[0];
      variant = v;
      amountNgn = Number(v.amountNgn);
      if (!(amountNgn > 0)) return form('That plan has no price right now.');
    } else {
      amountNgn = Number(String((s.el.querySelector('#bka') || {}).value || '').trim());
      if (!(amountNgn > 0)) return form('Enter the amount in naira.');
    }
    let q = null;
    try { q = await busy(btn, () => api('/api/bills/quote', { method: 'POST', body: { serviceId: service.id, amountNgn } })); } catch (e) { return form(errorText(e)); }
    if (!q || !q.ok) return form('Could not price that (' + String((q && q.error) || 'no answer') + ').');
    const quote = q.quote;
    s.set('<div class="rv"><h2>' + esc(service.name) + '</h2>' + linesHtml([
      { label: 'Bill', value: naira(quote.ngn) },
      { label: 'You pay', value: money(Number(quote.totalMicro) / 1e6) + ' USDC' },
      { label: 'Rate', value: naira(quote.rate) + ' per $1' },
      { label: 'Fee', value: money(Number(quote.feeMicro) / 1e6) },
    ]) + '<p class="note">Paid from your USDC on Base. The bill is delivered after the transfer confirms.</p>'
      + '<div class="rv-foot" id="rf"><button class="btn block mint" id="bkpay" type="button">Pay ' + naira(quote.ngn) + '</button><button class="btn block ghost" id="bkedit" type="button" style="margin-top:8px">Edit</button></div></div>');
    s.el.querySelector('#bkedit').addEventListener('click', () => form());
    s.el.querySelector('#bkpay').addEventListener('click', (e) => pay(e.currentTarget, { billersCode, amountNgn, quote }));
  }

  async function pay(btn, { billersCode, amountNgn, quote }) {
    let prep = null;
    try {
      prep = await busy(btn, () => api('/api/bills/prepare', { method: 'POST', body: {
        serviceId: service.id, variationCode: variant ? variant.code : '', billersCode, amountNgn, phone: kind === 'airtime' || kind === 'data' ? billersCode : '',
      } }));
    } catch (e) { return form(errorText(e)); }
    if (!prep || !prep.ok) return form('The payment could not be prepared (' + String((prep && prep.error) || 'no answer') + ').');
    s.set('<div class="rv"><h2>Paying</h2>' + stepsHtml([['send', 'Sending USDC'], ['confirm', 'Confirming on', true], ['done', 'Delivered']], 'Base') + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send';
    try {
      const out = await sendAndConfirm({
        txs: [prep.tx],
        confirm: async (hash) => api('/api/bills/confirm', { method: 'POST', body: { ref: prep.ref, txHash: hash } }),
        onStep: (i, st, x) => { last = i; step(i, st, x); },
      });
      s.lock(false);
      okSheet(s, { title: 'Delivered', body: naira(quote.ngn) + ' for ' + esc(service.name) + ' is on its way.' + (out && out.tokens ? ' Token: ' + esc(out.tokens) : '') });
      if (opts.onDone) opts.onDone();
    } catch (e) {
      s.lock(false); step(last, 'fail', '');
      failFoot(s.el, /delivery_pending|202/.test(String(e && e.message)) ? 'Paid. The provider is delivering it now, check the bill status in a minute.' : errorText(e), null, s.close);
    }
  }

  picker();
  void toast; void session;
}
