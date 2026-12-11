import { api } from './api.js?v=22c82d45fc';
import { esc, usd, timeAgo, validAmount } from './format.js?v=22c82d45fc';
import { busy, copy, errorText, toast, sheet } from './ui.js?v=22c82d45fc';
import { confetti } from './fx.js?v=22c82d45fc';

const IC = {
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.9 2H22l-7.6 8.7L23 22h-6.9l-5.4-7-6.2 7H1.4l8.1-9.3L1 2h7.1l4.9 6.4L18.9 2Zm-1.2 18h1.9L6.4 3.9H4.4L17.7 20Z" fill="currentColor" stroke="none"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>',
  qr: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
};

const ART_SVG = '<svg class="lk-art" viewBox="0 0 120 120" fill="none" aria-hidden="true">'
  + '<circle cx="60" cy="60" r="46" stroke="rgba(36,228,125,.24)" stroke-width="1.5" stroke-dasharray="4 6" class="lk-orbit"/>'
  + '<circle cx="60" cy="60" r="30" fill="rgba(36,228,125,.14)" stroke="rgba(36,228,125,.42)" stroke-width="1.5"/>'
  + '<path d="M51 67a7 7 0 0 0 9.9 0l5-5a7 7 0 0 0-9.9-9.9l-2 2M69 53a7 7 0 0 0-9.9 0l-5 5a7 7 0 0 0 9.9 9.9l2-2" stroke="#5cf0a0" stroke-width="2.6" stroke-linecap="round"/>'
  + '<circle cx="96" cy="34" r="5" fill="#24e47d" class="lk-dot"/>'
  + '<circle cx="26" cy="84" r="3.5" fill="#d8ffe9" opacity=".7" class="lk-dot"/>'
  + '</svg>';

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

function qrSvg(qrcode, text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

async function openQrModal(title, url, sub) {
  const s = sheet('<div class="rv" style="text-align:center"><h2>' + esc(title) + '</h2><p class="hint">' + esc(sub) + '</p><div class="lk-qrmodal" id="qrm"><div class="skeleton" style="width:200px;height:200px;margin:0 auto"></div></div><div class="linkbox" style="margin-top:12px"><span>' + esc(url) + '</span><button class="btn sm" id="qrcp" type="button">Copy</button></div><button class="btn block ghost" id="qrcl" type="button" style="margin-top:10px">Close</button></div>', { label: title });
  s.el.querySelector('#qrcl').addEventListener('click', s.close);
  s.el.querySelector('#qrcp').addEventListener('click', async () => { if (await copy(url)) toast({ title: 'Link copied', ms: 2000 }); });
  try {
    const q = await loadQr();
    const box = s.el.querySelector('#qrm');
    if (box) box.innerHTML = qrSvg(q, url);
  } catch { /* fallback to URL */ }
}

async function shareLink(title, url, text) {
  if (navigator.share) {
    try { await navigator.share({ title, text, url }); return; } catch { /* fall through */ }
  }
  if (await copy(url)) toast({ title: 'Link copied', body: 'Ready to paste anywhere.', ms: 2200 });
}

function fmtUsd2(micro) {
  const n = Number(micro || 0) / 1e6;
  return '$' + (Number.isFinite(n) ? n : 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function payMeHtml(d) {
  const tweet = 'You can pay me in dollars with just my X handle. No wallet needed: ' + d.payMeUrl;
  const totalMicro = (d.links || []).reduce((acc, l) => acc + Number(l.totalMicro || 0), 0);
  const activeCount = (d.links || []).filter((l) => l.active).length;
  const totalPayments = (d.links || []).reduce((acc, l) => acc + Number(l.payments || 0), 0);
  return '<section class="hero-card hero-card--pro lk-hero--pro" aria-label="Your pay-me link">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="lk-pro-top">'
    + '<div class="lk-pro-copy"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Pay-me link live</span><h2>Get paid with one link.</h2><p>Drop it in your X bio, WhatsApp or DMs. Anyone can pay ' + esc(d.handle) + ' with one login.</p></div>'
    + ART_SVG
    + '</div>'
    + '<div class="lk-stats">'
    + '<div class="lk-stat"><span>Collected</span><b>' + esc(fmtUsd2(totalMicro)) + '</b></div>'
    + '<div class="lk-stat"><span>Payments</span><b>' + esc(String(totalPayments)) + '</b></div>'
    + '<div class="lk-stat"><span>Active links</span><b>' + esc(String(activeCount)) + '</b></div>'
    + '</div>'
    + '<div class="lk-url lk-url--pro"><span id="pm">' + esc(d.payMeUrl) + '</span><button class="btn sm mint" id="cpm" type="button">Copy</button></div>'
    + '<div class="lk-acts lk-acts--pro">'
    + '<button class="btn sm ghost" id="pm-qr" type="button">' + IC.qr + ' QR code</button>'
    + '<button class="btn sm ghost" id="pm-share" type="button">' + IC.share + ' Share</button>'
    + '<a class="btn sm ghost" target="_blank" rel="noopener" href="' + esc(d.payMeUrl) + '">Preview</a>'
    + '<a class="btn sm ghost" target="_blank" rel="noopener" href="https://x.com/intent/post?text=' + encodeURIComponent(tweet) + '">' + IC.x + ' Post on X</a>'
    + '</div>'
    + '</section>';
}

function rowHtml(l) {
  const pays = l.payments ? l.payments + (l.payments === 1 ? ' payment' : ' payments') + ', ' + fmtUsd2(l.totalMicro) : 'No payments yet';
  return '<div class="lk-row lk-card' + (l.active ? '' : ' off') + '" data-code="' + esc(l.code) + '">'
    + '<div class="lk-mid">'
    + '<div class="lk-rhead"><b>' + esc(l.title) + '</b><span class="chip sm ' + (l.active ? 'live' : '') + '">' + (l.active ? 'Live' : 'Paused') + '</span></div>'
    + '<small>' + (l.amountMicro ? esc(fmtUsd2(l.amountMicro)) : 'Any amount') + ' | ' + esc(pays) + ' | ' + esc(timeAgo(l.createdAt)) + '</small>'
    + '<span class="lk-u">' + esc(l.url) + '</span>'
    + '</div>'
    + '<div class="lk-btns">'
    + '<button class="btn sm mint" data-cp type="button">Copy</button>'
    + '<button class="btn sm ghost" data-qr type="button">QR</button>'
    + '<a class="btn sm ghost" target="_blank" rel="noopener" href="' + esc(l.url) + '">Open</a>'
    + '<button class="btn sm ghost" data-tg type="button">' + (l.active ? 'Pause' : 'Resume') + '</button>'
    + '</div></div>';
}

function invoiceRowHtml(inv) {
  const isPaid = inv.status === 'paid';
  const isCancelled = inv.status === 'cancelled';
  const statusClass = isPaid ? 'paid' : isCancelled ? 'cancelled' : 'issued';
  const amountStr = inv.currency === 'NGN' && inv.amountFormattedNgn ? inv.amountFormattedNgn + ' (' + inv.amountFormattedUsd + ')' : inv.amountFormattedUsd;
  return '<div class="lk-row lk-card" data-inv-id="' + esc(inv.id) + '" data-code="' + esc(inv.code) + '"><div class="lk-mid"><div class="lk-rhead"><b>' + esc(inv.invoiceNumber) + '</b> <span class="inv-status ' + statusClass + '" style="font-size:11px;padding:2px 8px;border-radius:999px;background:' + (isPaid ? '#dcfce7;color:#15803d' : isCancelled ? '#fee2e2;color:#b91c1c' : '#e0f2fe;color:#0369a1') + '">' + esc(inv.status) + '</span></div><small>' + esc(inv.title) + ', ' + esc(inv.customerName) + ', ' + esc(amountStr) + '</small><span class="lk-u">' + esc(inv.publicUrl) + '</span></div><div class="lk-btns"><button class="btn sm mint" data-cp-inv type="button">Copy</button><a class="btn sm ghost" target="_blank" rel="noopener" href="' + esc(inv.publicUrl) + '">View</a>' + (!isPaid && !isCancelled ? '<button class="btn sm ghost" data-cancel-inv type="button" style="color:#b91c1c">Cancel</button>' : '') + '</div></div>';
}

export async function renderLinks(root, session) {
  root.innerHTML = '<div class="skeleton" style="height:220px"></div><div class="skeleton" style="height:220px;margin-top:14px"></div>';
  let d;
  try {
    d = await api('/api/paylinks');
  } catch (e) {
    root.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>';
    return;
  }

  if (!d.handle) {
    root.innerHTML = '<div class="page"><h2 class="sec">Payment links</h2><section class="hero-card hero-card--pro lk-hero--pro"><div class="hc-aurora" aria-hidden="true"></div><div class="lk-pro-top"><div class="lk-pro-copy"><span class="hc-title">One step to start</span><h2>Get paid with a link.</h2><p>Link your X account to get a pay-me link and reusable payment links for your work. They use your @handle.</p></div>' + ART_SVG + '</div><div class="lk-acts lk-acts--pro"><a class="btn mint" href="/app#account">Link X in Account</a></div></section></div>';
    return;
  }

  let activeTab = 'links';
  let invoicesList = [];

  const loadInvoices = async () => {
    try {
      const res = await api('/api/v1/invoices');
      invoicesList = res.invoices || [];
    } catch {
      invoicesList = [];
    }
  };

  const draw = () => {
    root.innerHTML = '<div class="seg-head"><h2 class="sec">Payments & Invoicing</h2><div class="seg-pills"><button class="btn sm ' + (activeTab === 'links' ? 'mint' : 'ghost') + '" id="tab-links" type="button">Payment Links</button><button class="btn sm ' + (activeTab === 'invoices' ? 'mint' : 'ghost') + '" id="tab-invoices" type="button">Invoices</button></div></div>';

    if (activeTab === 'links') {
      const presets = ['Tip jar', 'Design retainer', 'Consultation', 'Workshop ticket'];
      const amts = [['', 'Any'], ['5', '$5'], ['10', '$10'], ['25', '$25'], ['50', '$50'], ['100', '$100']];
      root.innerHTML += payMeHtml(d)
        + '<h3 class="mini">Create a reusable link</h3>'
        + '<form class="card lk-form" id="lf" novalidate>'
        + '<div class="lk-presets" aria-label="Templates">' + presets.map((p) => '<button type="button" class="chip" data-pre="' + esc(p) + '">' + esc(p) + '</button>').join('') + '</div>'
        + '<label class="field" for="lt" style="margin-top:8px">Link name</label>'
        + '<input class="input" id="lt" maxlength="60" placeholder="Logo design, Tip jar, Workshop ticket">'
        + '<label class="field" for="la">Amount in USD (optional)</label>'
        + '<div class="amount-chips" id="lk-amts">' + amts.map(([v, l]) => '<button type="button" class="chip pc" data-v="' + v + '">' + l + '</button>').join('') + '</div>'
        + '<div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="la" inputmode="decimal" autocomplete="off" placeholder="Leave blank for any amount"></div>'
        + '<div id="lm" class="err" role="alert" hidden></div>'
        + '<button class="btn block mint" type="submit" style="margin-top:14px">Create payment link</button>'
        + '</form>'
        + '<h3 class="mini">Your links (' + (d.links || []).length + ')</h3>'
        + '<div class="lk-list" id="ll">' + (d.links.length ? d.links.map(rowHtml).join('') : '<div class="empty"><h3>No reusable links yet</h3><p>Pick a template above and create your first link in seconds. Every link tracks its own payments.</p></div>') + '</div>';

      const cpm = root.querySelector('#cpm');
      cpm.addEventListener('click', async () => {
        if (await copy(d.payMeUrl)) {
          const prev = cpm.textContent;
          cpm.textContent = 'Copied!';
          setTimeout(() => { if (cpm.isConnected) cpm.textContent = prev; }, 1600);
          toast({ title: 'Pay-me link copied', ms: 2000 });
        }
      });
      root.querySelector('#pm-qr').addEventListener('click', () => openQrModal('Pay ' + d.handle, d.payMeUrl, 'Scan with any phone camera to pay in USDC on Base.'));
      root.querySelector('#pm-share').addEventListener('click', () => shareLink('Pay ' + d.handle + ' on DOVI', d.payMeUrl, 'Send me dollars on DOVI with one login:'));

      root.querySelectorAll('[data-pre]').forEach((b) => b.addEventListener('click', () => {
        root.querySelector('#lt').value = b.dataset.pre;
        root.querySelector('#lt').focus();
      }));
      root.querySelectorAll('#lk-amts .pc').forEach((b) => b.addEventListener('click', () => {
        root.querySelector('#la').value = b.dataset.v;
        root.querySelectorAll('#lk-amts .pc').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      }));

      const lm = root.querySelector('#lm');
      root.querySelector('#lf').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        lm.hidden = true;
        const title = root.querySelector('#lt').value.trim();
        const amount = root.querySelector('#la').value.trim();
        if (title.length < 2) { lm.hidden = false; lm.textContent = 'Give the link a name.'; return; }
        if (amount && !validAmount(amount)) { lm.hidden = false; lm.textContent = 'Enter an amount like 5 or 5.50, or leave it empty.'; return; }
        try {
          const r = await busy(root.querySelector('#lf button[type=submit]'), () => api('/api/paylinks', { method: 'POST', body: { title, amount: amount || undefined } }));
          d.links.unshift(r.link);
          draw();
          confetti(38);
          toast({ title: 'Link created', body: r.link.title, ms: 3000 });
        } catch (e) {
          lm.hidden = false;
          lm.textContent = errorText(e);
        }
      });

      root.querySelectorAll('.lk-row').forEach((row) => {
        const code = row.dataset.code;
        const l = d.links.find((x) => x.code === code);
        if (!l) return;
        row.querySelector('[data-cp]').addEventListener('click', async (e) => {
          if (await copy(l.url)) {
            const b = e.currentTarget; const prev = b.textContent;
            b.textContent = 'Copied!';
            setTimeout(() => { if (b.isConnected) b.textContent = prev; }, 1600);
            toast({ title: 'Link copied', ms: 2000 });
          }
        });
        const qrBtn = row.querySelector('[data-qr]');
        if (qrBtn) qrBtn.addEventListener('click', () => openQrModal(l.title, l.url, l.amountMicro ? 'Fixed amount: ' + fmtUsd2(l.amountMicro) + ' USDC' : 'Scan to pay any amount'));
        row.querySelector('[data-tg]').addEventListener('click', async (e) => {
          try {
            const r = await busy(e.currentTarget, () => api('/api/paylinks/' + code + '/active', { method: 'POST', body: { active: !l.active } }));
            Object.assign(l, r.link);
            draw();
          } catch (er) {
            toast({ title: 'Could not change that link', body: errorText(er), tone: 'bad', icon: '!' });
          }
        });
      });
    } else {
      // Invoices Tab
      root.innerHTML += '<div class="card" style="margin-bottom:20px"><div style="display:flex;align-items:center;gap:10px;margin-bottom:12px"><span class="lk-ic">' + IC.file + '</span><div><b style="font-size:16px">Create Business Invoice</b><p style="font-size:13px;color:var(--muted);margin:2px 0 0">Issue itemized invoices payable in USDC or Nigerian bank transfer.</p></div></div><form id="inv-form" novalidate><div class="lk-grid2"><label class="field">Customer Name<input class="input" id="inv-cust" required placeholder="Acme Corp"></label><label class="field">Customer Email (optional)<input class="input" id="inv-email" type="email" placeholder="billing@acme.corp"></label></div><div class="lk-grid2" style="margin-top:8px"><label class="field">Invoice Title<input class="input" id="inv-title" required placeholder="Software Architecture & Review"></label><label class="field">Currency<select class="input" id="inv-cur"><option value="USD">USD ($)</option><option value="NGN">NGN (₦)</option></select></label></div><div style="margin-top:14px"><b style="font-size:12px;text-transform:uppercase;letter-spacing:.06em;color:var(--muted)">Line Items</b><div id="inv-items" style="display:grid;gap:8px;margin-top:8px"><div class="item-row lk-grid3"><input class="input item-desc" placeholder="Item description" required><input class="input item-qty" type="number" min="1" value="1" placeholder="Qty"><input class="input item-price" placeholder="Unit Price"></div></div><button class="btn sm ghost" id="add-item-btn" type="button" style="margin-top:8px">+ Add Item</button></div><div id="inv-err" class="err" role="alert" style="margin-top:10px" hidden></div><button class="btn block mint" type="submit" style="margin-top:16px">Issue Invoice</button></form></div><h3 class="mini">Issued Invoices</h3><div class="lk-list" id="inv-list">' + (invoicesList.length ? invoicesList.map(invoiceRowHtml).join('') : '<div class="empty"><h3>No invoices yet</h3><p>Create your first business invoice above to bill clients across Base and bank rails.</p></div>') + '</div>';

      const addItemBtn = root.querySelector('#add-item-btn');
      const itemsContainer = root.querySelector('#inv-items');
      if (addItemBtn && itemsContainer) {
        addItemBtn.addEventListener('click', () => {
          const div = document.createElement('div');
          div.className = 'item-row lk-grid3';
          div.innerHTML = '<input class="input item-desc" placeholder="Item description" required><input class="input item-qty" type="number" min="1" value="1" placeholder="Qty"><input class="input item-price" placeholder="Unit Price"><button class="btn sm ghost rm-item-btn" type="button" style="color:#b91c1c">×</button>';
          div.querySelector('.rm-item-btn').addEventListener('click', () => div.remove());
          itemsContainer.appendChild(div);
        });
      }

      const invForm = root.querySelector('#inv-form');
      const invErr = root.querySelector('#inv-err');
      if (invForm) {
        invForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          invErr.hidden = true;
          const customerName = root.querySelector('#inv-cust').value.trim();
          const customerEmail = root.querySelector('#inv-email').value.trim();
          const title = root.querySelector('#inv-title').value.trim();
          const currency = root.querySelector('#inv-cur').value;

          const rows = root.querySelectorAll('#inv-items .item-row');
          const lineItems = [];
          for (const r of rows) {
            const desc = r.querySelector('.item-desc').value.trim();
            const qty = parseInt(r.querySelector('.item-qty').value || '1', 10);
            const unitPrice = r.querySelector('.item-price').value.trim();
            if (desc) lineItems.push({ description: desc, quantity: qty, unitPrice });
          }

          if (!customerName || customerName.length < 2) { invErr.hidden = false; invErr.textContent = 'Enter customer name.'; return; }
          if (!title || title.length < 2) { invErr.hidden = false; invErr.textContent = 'Enter invoice title.'; return; }
          if (lineItems.length === 0) { invErr.hidden = false; invErr.textContent = 'Add at least one item.'; return; }

          try {
            await busy(invForm.querySelector('button[type="submit"]'), () => api('/api/v1/invoices', {
              method: 'POST',
              body: { customerName, customerEmail: customerEmail || undefined, title, currency, lineItems },
            }));
            await loadInvoices();
            draw();
            confetti(38);
            toast({ title: 'Invoice issued', body: title, ms: 3000 });
          } catch (e) {
            invErr.hidden = false;
            invErr.textContent = errorText(e);
          }
        });
      }

      root.querySelectorAll('[data-cp-inv]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const row = btn.closest('.lk-row');
          const inv = invoicesList.find((x) => x.id === row.dataset.invId);
          if (inv && await copy(inv.publicUrl)) toast({ title: 'Invoice link copied', ms: 2000 });
        });
      });

      root.querySelectorAll('[data-cancel-inv]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const row = btn.closest('.lk-row');
          const invId = row.dataset.invId;
          try {
            await busy(btn, () => api('/api/v1/invoices/' + invId + '/cancel', { method: 'POST', body: {} }));
            await loadInvoices();
            draw();
            toast({ title: 'Invoice cancelled', ms: 2500 });
          } catch (e) {
            toast({ title: 'Could not cancel', body: errorText(e), tone: 'bad', icon: '!' });
          }
        });
      });
    }

    root.querySelector('#tab-links').addEventListener('click', () => { activeTab = 'links'; draw(); });
    root.querySelector('#tab-invoices').addEventListener('click', async () => {
      activeTab = 'invoices';
      await loadInvoices();
      draw();
    });
  };

  draw();
  void session;
}
