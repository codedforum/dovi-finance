import { api } from './api.js?v=8be0a82316';
import { esc, usd, fmtDateTime } from './format.js?v=8be0a82316';
import { busy, copy, errorText, toast, sheet } from './ui.js?v=8be0a82316';
import { backBar } from './flow.js?v=8be0a82316';

const STATUS = { issued: 'Issued', paid: 'Paid', cancelled: 'Cancelled' };
const money = (inv) => (inv.currency === 'NGN' && inv.amountFormattedNgn ? inv.amountFormattedNgn : usd(inv.amountMicro));

function itemRow(i) {
  return '<div class="irow" data-item="' + i + '">'
    + '<label class="field" for="id' + i + '">What</label><input class="input" id="id' + i + '" data-desc maxlength="120" placeholder="Design work">'
    + '<div class="two"><div><label class="field" for="iq' + i + '">Qty</label><input class="input" id="iq' + i + '" data-qty inputmode="numeric" value="1" maxlength="6"></div>'
    + '<div><label class="field" for="ip' + i + '">Unit price</label><input class="input" id="ip' + i + '" data-price inputmode="decimal" placeholder="500"></div></div>'
    + '<button class="linkbtn" type="button" data-remove="' + i + '">Remove item</button></div>';
}

export async function renderInvoices(root, session) {
  const nav = { back: 'business', backLabel: 'Business' };
  root.innerHTML = backBar('Invoices', 'Bill a client, get paid in USDC or naira.', 'invoices', nav) + '<div class="skeleton" style="height:260px"></div>';

  let list = [];
  try { list = (await api('/api/v1/invoices')).invoices || []; } catch (e) {
    root.innerHTML = backBar('Invoices', '', '', nav) + '<p class="err">' + esc(errorText(e)) + '</p>';
    return;
  }

  root.innerHTML = backBar('Invoices', 'Bill a client, get paid in USDC or naira.', 'invoices', nav)
    + '<form class="card" id="if" novalidate>'
    + '<label class="field" for="it" style="margin-top:0">Title</label><input class="input" id="it" maxlength="80" placeholder="Brand sprint" autocomplete="off">'
    + '<div class="two"><div><label class="field" for="ic">Client name</label><input class="input" id="ic" maxlength="80" placeholder="Acme" autocomplete="off"></div>'
    + '<div><label class="field" for="ie">Client email</label><input class="input" id="ie" type="email" maxlength="120" placeholder="billing@acme.com" autocomplete="off"></div></div>'
    + '<div class="two"><div><label class="field" for="icur">Currency</label><select class="input" id="icur"><option value="USD">US dollars</option><option value="NGN">Naira</option></select></div>'
    + '<div><label class="field" for="idue">Days to pay</label><input class="input" id="idue" inputmode="numeric" value="7" maxlength="2"></div></div>'
    + '<div id="items">' + itemRow(0) + '</div>'
    + '<button class="btn ghost" id="iadd" type="button" style="margin-top:8px">Add item</button>'
    + '<p class="err" id="imsg" role="alert" hidden></p>'
    + '<button class="btn block mint lg" id="igo" type="submit" style="margin-top:14px">Create invoice</button>'
    + '</form>'
    // What the client will see, while it is being written: the same fields, no surprises.
    + '<aside class="inv-preview" id="ipv" aria-label="Preview of the invoice" aria-live="polite"></aside>'
    + '<h2 class="sec">Your invoices</h2><div class="list" id="ilist"></div>';

  const f = root.querySelector('#if');
  const items = root.querySelector('#items');
  const msg = root.querySelector('#imsg');
  const pv = root.querySelector('#ipv');
  let n = 1;

  /* The preview reads the form, it never writes to it, and it says what it cannot know yet
     instead of showing a confident zero. */
  const fmtPreview = (v, cur) => (cur === 'NGN' ? '₦' : '$') + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  function paint() {
    if (!pv || !pv.isConnected) return;
    const cur = f.querySelector('#icur').value;
    const title = f.querySelector('#it').value.trim();
    const client = f.querySelector('#ic').value.trim();
    const email = f.querySelector('#ie').value.trim();
    const due = f.querySelector('#idue').value.trim();
    const rows = [...items.querySelectorAll('.irow')].map((r) => ({
      d: r.querySelector('[data-desc]').value.trim(),
      q: Number(r.querySelector('[data-qty]').value || 0),
      p: Number(r.querySelector('[data-price]').value || 0),
    })).filter((x) => x.d || x.p);
    const total = rows.reduce((a, x) => a + x.q * x.p, 0);
    const when = new Date(Date.now() + (Number(due) || 0) * 86400000);
    pv.innerHTML = '<div class="ipv-card">'
      + '<div class="ipv-h"><span class="ipv-brand">DOVI</span><span class="ipv-tag">Preview</span></div>'
      + '<h3 class="ipv-title">' + esc(title || 'Your invoice') + '</h3>'
      + '<div class="ipv-parties"><div><small>From</small><b>You</b></div><div><small>Billed to</small><b>' + esc(client || 'Client name') + '</b>' + (email ? '<span>' + esc(email) + '</span>' : '') + '</div></div>'
      + '<div class="ipv-when"><span>Due ' + esc(when.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })) + '</span><span>' + (cur === 'NGN' ? 'Naira' : 'US dollars') + '</span></div>'
      + (rows.length ? '<table class="ipv-t"><tbody>' + rows.map((x) => '<tr><td>' + esc(x.d || 'Item') + '<small>' + x.q + ' x ' + fmtPreview(x.p, cur) + '</small></td><td class="num">' + fmtPreview(x.q * x.p, cur) + '</td></tr>').join('') + '</tbody></table>' : '<p class="ipv-empty">Add an item and it appears here.</p>')
      + '<div class="ipv-total"><span>Total due</span><b>' + fmtPreview(total, cur) + '</b></div>'
      + '</div>';
  }
  f.addEventListener('input', paint);
  f.addEventListener('change', paint);
  items.addEventListener('click', () => setTimeout(paint, 0));
  paint();

  const wire = (row) => {
    const rm = row.querySelector('[data-remove]');
    if (rm) rm.addEventListener('click', () => { if (items.children.length > 1) row.remove(); });
  };
  wire(items.querySelector('.irow'));
  root.querySelector('#iadd').addEventListener('click', () => {
    if (items.children.length >= 30) { toast({ title: 'An invoice holds up to 30 items', tone: 'bad', icon: '!' }); return; }
    items.insertAdjacentHTML('beforeend', itemRow(n++));
    wire(items.lastElementChild);
  });

  f.addEventListener('submit', (ev) => {
    ev.preventDefault(); msg.hidden = true;
    const title = f.querySelector('#it').value.trim();
    const customerName = f.querySelector('#ic').value.trim();
    const currency = f.querySelector('#icur').value;
    const lineItems = [];
    for (const row of items.querySelectorAll('.irow')) {
      const description = row.querySelector('[data-desc]').value.trim();
      const quantity = Number(row.querySelector('[data-qty]').value || 1);
      const unitPrice = row.querySelector('[data-price]').value.trim();
      if (!description && !unitPrice) continue;
      if (!description) { msg.hidden = false; msg.textContent = 'Every item needs a description.'; return; }
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(unitPrice)) { msg.hidden = false; msg.textContent = 'Every item needs a price.'; return; }
      lineItems.push({ description, quantity, unitPrice });
    }
    if (title.length < 2) { msg.hidden = false; msg.textContent = 'Give the invoice a title.'; return; }
    if (customerName.length < 2) { msg.hidden = false; msg.textContent = 'Add the client name.'; return; }
    if (!lineItems.length) { msg.hidden = false; msg.textContent = 'Add at least one line item.'; return; }

    busy(f.querySelector('#igo'), async () => {
      try {
        const out = await api('/api/v1/invoices', { method: 'POST', body: { title, customerName, customerEmail: f.querySelector('#ie').value.trim(), currency, lineItems, dueDays: Number(f.querySelector('#idue').value || 7) } });
        f.reset(); items.innerHTML = itemRow(0); wire(items.querySelector('.irow'));
        created(out.invoice);
        load();
      } catch (e) { msg.hidden = false; msg.textContent = errorText(e); }
    });
  });

  function created(inv) {
    const s = sheet('<h2>Invoice ready</h2><p class="hint">' + esc(inv.invoiceNumber) + ' for ' + esc(inv.customerName) + '.</p>'
      + '<div class="card"><div class="rows"><div class="r"><span>Amount</span><b>' + esc(money(inv)) + '</b></div><div class="r"><span>Due</span><b>' + esc(fmtDateTime(inv.dueAt)) + '</b></div></div></div>'
      + '<label class="field" for="link">Share this link</label><input class="input mono" id="link" readonly value="' + esc(inv.publicUrl) + '">'
      + '<div class="rv-actions" style="margin-top:12px"><button class="btn mint" id="cpy" type="button">Copy link</button><a class="btn ghost" href="' + esc(inv.publicUrl) + '" target="_blank" rel="noopener">Open page</a></div>'
      + '<button class="btn block" id="cl" type="button" style="margin-top:12px">Close</button>', { label: 'Invoice ready' });
    s.el.querySelector('#cpy').addEventListener('click', () => copy(inv.publicUrl).then(() => toast({ title: 'Link copied', ms: 1800 })).catch(() => {}));
    s.el.querySelector('#cl').addEventListener('click', s.close);
  }

  async function load() {
    const box = root.querySelector('#ilist');
    try {
      const r = await api('/api/v1/invoices');
      const rows = r.invoices || [];
      box.innerHTML = rows.length ? rows.map((inv) => '<div class="item"><div class="ico" aria-hidden="true">§</div><div class="mid"><div class="t">' + esc(inv.title) + ' for ' + esc(inv.customerName) + '</div><div class="d">' + esc(inv.invoiceNumber) + ', ' + esc(STATUS[inv.status] || inv.status) + ', ' + esc(fmtDateTime(inv.createdAt)) + '</div></div><div class="amt">' + esc(money(inv)) + '</div></div>'
        + '<div class="rv-actions" style="margin:0 0 10px 46px"><button class="btn sm ghost" type="button" data-open="' + esc(inv.id) + '">Details</button><button class="btn sm ghost" type="button" data-copy="' + esc(inv.publicUrl) + '">Copy link</button><a class="btn sm ghost" href="/api/v1/invoices/' + esc(inv.id) + '/pdf">PDF</a></div>').join('') : '<p class="hint">No invoices yet.</p>';
      box.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => details(b.dataset.open)));
      box.querySelectorAll('[data-copy]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copy).then(() => toast({ title: 'Link copied', ms: 1800 })).catch(() => {})));
    } catch (e) { box.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; }
  }

  async function details(id) {
    const s = sheet('<h2>Invoice</h2><div class="skeleton" style="height:120px"></div>', { label: 'Invoice' });
    let inv;
    try { inv = (await api('/api/v1/invoices/' + id)).invoice; }
    catch (e) { s.set('<h2>Invoice</h2><p class="err">' + esc(errorText(e)) + '</p>'); return; }
    const lines = (inv.lineItems || []).map((li) => '<div class="r"><span>' + esc(li.description) + ' x' + li.quantity + '</span><b>' + esc(inv.currency === 'NGN' ? '₦' + (Number(li.totalKobo || 0) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2 }) : usd(li.totalMicro)) + '</b></div>').join('');
    s.set('<h2>' + esc(inv.title) + '</h2><p class="hint">' + esc(inv.invoiceNumber) + ' for ' + esc(inv.customerName) + ', ' + esc(STATUS[inv.status] || inv.status) + '</p>'
      + '<div class="rows">' + lines + '<div class="r"><span>Total</span><b>' + esc(money(inv)) + '</b></div>' + (inv.currency === 'NGN' ? '<div class="r"><span>About</span><b>' + esc(usd(inv.amountMicro)) + '</b></div>' : '') + '</div>'
      + '<label class="field" for="dl">Payment link</label><input class="input mono" id="dl" readonly value="' + esc(inv.publicUrl) + '">'
      + '<div class="rv-actions" style="margin-top:12px"><a class="btn ghost" href="/api/v1/invoices/' + esc(inv.id) + '/pdf">Download PDF</a><a class="btn ghost" href="' + esc(inv.publicUrl) + '" target="_blank" rel="noopener">Open page</a></div>'
      + (inv.status === 'issued' ? '<button class="btn block ghost" id="cxl" type="button" style="margin-top:12px">Cancel invoice</button>' : '')
      + '<button class="btn block" id="cl" type="button" style="margin-top:10px">Close</button>');
    s.el.querySelector('#cl').addEventListener('click', s.close);
    const cxl = s.el.querySelector('#cxl');
    if (cxl) cxl.addEventListener('click', () => busy(cxl, async () => {
      try { await api('/api/v1/invoices/' + id + '/cancel', { method: 'POST' }); s.close(); load(); }
      catch (e) { toast({ title: 'Could not cancel', body: errorText(e), tone: 'bad', icon: '!' }); }
    }));
  }

  load();
}
