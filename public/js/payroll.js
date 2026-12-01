import { api, idem } from './api.js?v=a94284768e';
import { esc, usd, fmtDateTime, validAmount } from './format.js?v=a94284768e';
import { busy, copy, errorText, toast, sheet } from './ui.js?v=a94284768e';
import { backBar, linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=a94284768e';

const STATUS = { draft: 'Draft', processing: 'Paying', paid: 'Paid', partial: 'Partly paid', needs_attention: 'Needs attention', cancelled: 'Cancelled' };
const ITEM = { pending: 'Waiting', disbursing: 'Sending', paid: 'Paid', refunded: 'Refunded', needs_attention: 'Needs attention' };
const ngn = (kobo) => '₦' + (Number(kobo || 0) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short = (n) => 'ending ' + String(n || '').slice(-4);

function rowHtml(banks, i) {
  return '<div class="prow" data-row="' + i + '">'
    + '<div class="two"><div><label class="field" for="pb' + i + '">Bank</label><select class="input" id="pb' + i + '" data-bank>' + banks.map((b) => '<option value="' + esc(b.code) + '">' + esc(b.name) + '</option>').join('') + '</select></div>'
    + '<div><label class="field" for="pn' + i + '">Account number</label><input class="input" id="pn' + i + '" data-acct inputmode="numeric" maxlength="10" placeholder="0123456789" autocomplete="off"></div></div>'
    + '<div class="two"><div><label class="field" for="pa' + i + '">Amount in naira</label><input class="input" id="pa' + i + '" data-amt inputmode="decimal" placeholder="50000" autocomplete="off"></div>'
    + '<div><label class="field" for="ph' + i + '">Account name</label><input class="input" id="ph' + i + '" data-name maxlength="80" placeholder="Filled from the bank" autocomplete="off"></div></div>'
    + '<button class="linkbtn" type="button" data-del="' + i + '">Remove</button></div>';
}

export async function renderPayroll(root, session, { go } = {}) {
  const nav = { back: 'business', backLabel: 'Business' };
  root.innerHTML = backBar('Payroll', 'Pay many bank accounts from one approval.', 'payroll', nav) + '<div class="skeleton" style="height:260px"></div>';
  let banks = [];
  let limits = null;
  try {
    const b = await api('/api/v1/banks');
    banks = b.banks || [];
  } catch { banks = []; }
  limits = await api('/api/v1/rails/limits').then((r) => r.limits).catch(() => null);

  if (!banks.length) {
    root.innerHTML = backBar('Payroll', '', '', nav) + '<div class="empty"><div class="big" aria-hidden="true">🏦</div><h3>Naira payouts are not switched on</h3><p>Payroll needs the naira rail. Try again once it is live.</p><a class="btn" href="#business">Back to Business</a></div>';
    return;
  }

  root.innerHTML = backBar('Payroll', 'Pay many bank accounts from one approval.', 'payroll', nav)
    + '<form class="card" id="pf" novalidate>'
    + '<label class="field" for="pt" style="margin-top:0">Run title</label><input class="input" id="pt" maxlength="60" placeholder="November payroll" autocomplete="off">'
    + '<div id="prows">' + rowHtml(banks, 0) + '</div>'
    + '<div class="rv-actions" style="margin-top:10px"><button class="btn ghost" id="padd" type="button">Add another person</button></div>'
    + '<div class="rows" id="psum" style="margin-top:14px"></div>'
    + (limits && limits.perTransferKobo ? '<p class="note">One transfer can be at most ' + esc(ngn(limits.perTransferKobo)) + '.' : '')
    + '<p class="err" id="pmsg" role="alert" hidden></p>'
    + '<button class="btn block mint lg" id="pgo" type="submit" style="margin-top:12px">Review payroll</button>'
    + '</form>'
    + '<h2 class="sec">Recent runs</h2><div class="list" id="plist"><div class="skeleton" style="height:56px"></div></div>';

  const f = root.querySelector('#pf');
  const rows = root.querySelector('#prows');
  const msg = root.querySelector('#pmsg');
  let n = 1;

  const wire = (row) => {
    const del = row.querySelector('[data-del]');
    if (del) del.addEventListener('click', () => { if (rows.children.length > 1) { row.remove(); updateSum(); } });
    const acct = row.querySelector('[data-acct]');
    const bank = row.querySelector('[data-bank]');
    const name = row.querySelector('[data-name]');
    const lookup = async () => {
      if (!/^\d{10}$/.test(acct.value)) return;
      try {
        const r = await api('/api/v1/payouts/resolve-account', { method: 'POST', body: { bankCode: bank.value, accountNumber: acct.value } });
        if (r.data && r.data.accountName) { name.value = r.data.accountName; name.dataset.resolved = '1'; }
        else if (!name.dataset.resolved) name.placeholder = 'Bank did not return a name';
      } catch (e) { if (e.status !== 400) name.placeholder = 'Could not check that account'; }
    };
    acct.addEventListener('blur', lookup);
    row.querySelector('[data-amt]').addEventListener('input', updateSum);
  };

  function totals() {
    let kobo = 0n;
    for (const row of rows.querySelectorAll('.prow')) {
      const raw = row.querySelector('[data-amt]').value.replace(/,/g, '').trim();
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(raw)) continue;
      const [w, fr = ''] = raw.split('.');
      kobo += BigInt(w) * 100n + BigInt((fr + '00').slice(0, 2));
    }
    return kobo;
  }

  function updateSum() {
    const kobo = totals();
    const sum = root.querySelector('#psum');
    sum.innerHTML = '<div class="r"><span>People</span><b>' + rows.querySelectorAll('.prow').length + '</b></div><div class="r"><span>Total in naira</span><b>' + esc(ngn(kobo)) + '</b></div>';
  }
  updateSum();
  wire(rows.querySelector('.prow'));

  root.querySelector('#padd').addEventListener('click', () => {
    if (rows.children.length >= 100) { toast({ title: 'A run holds up to 100 people', tone: 'bad', icon: '!' }); return; }
    rows.insertAdjacentHTML('beforeend', rowHtml(banks, n++));
    wire(rows.lastElementChild);
    updateSum();
  });

  f.addEventListener('submit', (ev) => {
    ev.preventDefault(); msg.hidden = true;
    const items = [];
    for (const row of rows.querySelectorAll('.prow')) {
      const bankCode = row.querySelector('[data-bank]').value;
      const accountNumber = row.querySelector('[data-acct]').value.trim();
      const amountNgn = row.querySelector('[data-amt]').value.trim();
      const accountName = row.querySelector('[data-name]').value.trim();
      if (!/^\d{10}$/.test(accountNumber)) { msg.hidden = false; msg.textContent = 'Every person needs a 10 digit account number.'; return; }
      if (!validAmount(amountNgn.replace(/,/g, ''))) { msg.hidden = false; msg.textContent = 'Every person needs an amount in naira.'; return; }
      items.push({ bankCode, accountNumber, amountNgn, accountName });
    }
    if (!items.length) { msg.hidden = false; msg.textContent = 'Add at least one person.'; return; }
    review({ title: f.querySelector('#pt').value.trim() || 'Payroll', items }, session, () => { loadRuns(); f.reset(); });
  });

  async function loadRuns() {
    const box = root.querySelector('#plist');
    try {
      const r = await api('/api/v1/payouts/runs');
      box.innerHTML = r.runs.length ? r.runs.map((x) => '<button class="item" type="button" data-run="' + esc(x.id) + '" style="width:100%;text-align:left"><div class="ico" aria-hidden="true">₦</div><div class="mid"><div class="t">' + esc(x.title) + '</div><div class="d">' + esc(STATUS[x.status] || x.status) + ', ' + x.paidCount + ' of ' + x.itemCount + ' paid, ' + esc(fmtDateTime(x.createdAt)) + '</div></div><div class="amt">' + esc(usd(x.totalUsdcMicro)) + '</div></button>').join('') : '<p class="hint">No payout runs yet.</p>';
      box.querySelectorAll('[data-run]').forEach((b) => b.addEventListener('click', () => openRun(b.dataset.run)));
    } catch (e) {
      box.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>';
    }
  }

  async function openRun(id) {
    const s = sheet('<h2>Run</h2><div class="skeleton" style="height:120px"></div>', { label: 'Payout run' });
    let d;
    try { d = await api('/api/v1/payouts/runs/' + id); }
    catch (e) { s.set('<h2>Run</h2><p class="err">' + esc(errorText(e)) + '</p>'); return; }
    const run = d.run;
    const rows = d.items.map((i) => '<div class="r"><span>' + esc(i.accountName) + ' ' + esc(short(i.last4)) + '</span><b>' + esc(i.amountNgnText) + ' <span class="status ' + (i.status === 'paid' ? 'done' : i.status === 'refunded' ? 'draft' : '') + '">' + esc(ITEM[i.status] || i.status) + '</span></b></div>').join('');
    s.set('<h2>' + esc(run.title) + '</h2><p class="hint">' + esc(STATUS[run.status] || run.status) + ', ' + esc(fmtDateTime(run.createdAt)) + '</p>'
      + '<div class="rows"><div class="r"><span>People</span><b>' + run.itemCount + '</b></div><div class="r"><span>Total in naira</span><b>' + esc(run.totalNgnText) + '</b></div><div class="r"><span>You paid</span><b>' + esc(usd(run.totalUsdcMicro)) + '</b></div></div>'
      + '<h3 class="sub">Each person</h3><div class="rows">' + rows + '</div>'
      + (run.status === 'draft' ? '<button class="btn block ghost" id="cancelrun" type="button" style="margin-top:12px">Cancel this run</button>' : '')
      + '<button class="btn block" id="cl" type="button" style="margin-top:10px">Close</button>');
    s.el.querySelector('#cl').addEventListener('click', s.close);
    const cancel = s.el.querySelector('#cancelrun');
    if (cancel) cancel.addEventListener('click', () => busy(cancel, async () => {
      try { await api('/api/v1/payouts/runs/' + id + '/cancel', { method: 'POST' }); s.close(); loadRuns(); }
      catch (e) { toast({ title: 'Could not cancel', body: errorText(e), tone: 'bad', icon: '!' }); }
    }));
  }

  loadRuns();
}

async function review(input, session, onDone) {
  const s = sheet('<div class="rv"><h2>Preparing</h2><div class="skeleton" style="height:150px"></div></div>', { label: 'Review payroll', cls: 'rvback' });
  let p;
  try { p = await api('/api/v1/payouts/runs', { method: 'POST', body: { ...input, idempotencyKey: idem() } }); }
  catch (e) { s.set('<div class="rv"><h2>We could not prepare that</h2><p class="err" role="alert">' + esc(errorText(e)) + '</p><button class="btn block" id="cl" type="button" style="margin-top:14px">Close</button></div>'); s.el.querySelector('#cl').addEventListener('click', s.close); return; }
  const net = await api('/api/public/cdp-config').then((c) => (c.testnet ? 'Base Sepolia' : 'Base')).catch(() => 'Base');
  s.set('<div class="rv"><h2>Review payroll</h2>' + linesHtml(p.preview.lines) + '<p class="note">' + esc(p.preview.note) + '</p><div class="rv-actions"><button class="btn block mint lg" id="go" type="button">Pay ' + p.run.itemCount + ' ' + (p.run.itemCount === 1 ? 'person' : 'people') + '</button><button class="btn block ghost" id="cancel" type="button">Cancel</button></div></div>');
  s.el.querySelector('#cancel').addEventListener('click', s.close);
  s.el.querySelector('#go').addEventListener('click', run);

  async function run() {
    const steps = [['prep', 'Run prepared'], ['send', 'Approving and sending'], ['confirm', 'Confirming on', true], ['payouts', 'Paying banks'], ['done', 'Settled']];
    s.set('<div class="rv"><h2>Paying</h2>' + stepsHtml(steps, net) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); step('prep', 'done'); s.lock(true);
    let last = 'send';
    try {
      await sendAndConfirm({ txs: [p.tx], confirm: () => api('/api/v1/payouts/runs/' + p.run.id + '/confirm', { method: 'POST', body: {} }), onStep: (i, st, t) => { last = i; step(i, st, t); } });
      last = 'payouts'; step('payouts', 'active', 'Each bank account is paid on its own');
      let d = null;
      for (let i = 0; i < 60; i++) {
        d = await api('/api/v1/payouts/runs/' + p.run.id).catch(() => null);
        if (d && ['paid', 'partial', 'needs_attention'].includes(d.run.status)) break;
        await new Promise((r) => setTimeout(r, 3000));
      }
      s.lock(false);
      if (!d) throw new Error('The run is still in progress. Check Payroll in a minute.');
      step('payouts', 'done');
      const paid = d.counts.paid || 0;
      okSheet(s, { title: paid === d.run.itemCount ? 'Payroll sent' : 'Payroll sent with returns', body: paid + ' of ' + d.run.itemCount + ' bank transfers paid. ' + (d.counts.refunded ? d.counts.refunded + ' rejected and returned to you in USDC.' : '') });
      s.el.querySelector('#dn').addEventListener('click', s.close);
      onDone();
    } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, e, last === 'send' ? run : null, s.close); }
  }
}
