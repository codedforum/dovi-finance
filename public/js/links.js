import { api } from './api.js?v=a94284768e';
import { esc, usd, timeAgo, validAmount } from './format.js?v=a94284768e';
import { busy, copy, errorText, toast } from './ui.js?v=a94284768e';

const IC = {
  link: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/></svg>',
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.9 2H22l-7.6 8.7L23 22h-6.9l-5.4-7-6.2 7H1.4l8.1-9.3L1 2h7.1l4.9 6.4L18.9 2Zm-1.2 18h1.9L6.4 3.9H4.4L17.7 20Z" fill="currentColor" stroke="none"/></svg>',
  file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg>'
};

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

function payMeHtml(d) {
  const tweet = 'You can pay me in dollars with just my X handle. No wallet needed: ' + d.payMeUrl;
  return '<div class="lk-hero"><div class="lk-h-top"><span class="lk-ic">' + IC.link + '</span><div><b>Your pay-me link</b><p>Put it in your bio. Anyone can pay your ' + esc(d.handle) + ' with a sign in and one tap.</p></div></div><div class="lk-url"><span id="pm">' + esc(d.payMeUrl) + '</span><button class="btn sm" id="cpm" type="button">Copy</button></div><div class="lk-qr" id="qr" aria-label="QR code for your pay-me link"></div><div class="lk-acts"><a class="btn sm ghost" target="_blank" rel="noopener" href="' + esc(d.payMeUrl) + '">Preview</a><a class="btn sm ghost" target="_blank" rel="noopener" href="https://x.com/intent/post?text=' + encodeURIComponent(tweet) + '">' + IC.x + ' Share on X</a></div></div>';
}

function rowHtml(l) {
  const meta = (l.payments ? l.payments + (l.payments === 1 ? ' payment' : ' payments') + ', ' + usd(l.totalMicro) : 'No payments yet') + ', made ' + timeAgo(l.createdAt);
  return '<div class="lk-row' + (l.active ? '' : ' off') + '" data-code="' + esc(l.code) + '"><div class="lk-mid"><b>' + esc(l.title) + '</b><small>' + (l.amountMicro ? esc(usd(l.amountMicro)) : 'Any amount') + ', ' + esc(meta) + '</small><span class="lk-u">' + esc(l.url) + '</span></div><div class="lk-btns"><button class="btn sm ghost" data-cp type="button">Copy</button><button class="btn sm ghost" data-tg type="button">' + (l.active ? 'Turn off' : 'Turn on') + '</button></div></div>';
}

function invoiceRowHtml(inv) {
  const isPaid = inv.status === 'paid';
  const isCancelled = inv.status === 'cancelled';
  const statusClass = isPaid ? 'paid' : isCancelled ? 'cancelled' : 'issued';
  const amountStr = inv.currency === 'NGN' && inv.amountFormattedNgn ? inv.amountFormattedNgn + ' (' + inv.amountFormattedUsd + ')' : inv.amountFormattedUsd;
  return '<div class="lk-row" data-inv-id="' + esc(inv.id) + '" data-code="' + esc(inv.code) + '"><div class="lk-mid"><div style="display:flex;align-items:center;gap:8px"><b>' + esc(inv.invoiceNumber) + '</b> <span class="inv-status ' + statusClass + '" style="font-size:11px;padding:2px 8px;border-radius:999px;background:' + (isPaid ? '#dcfce7;color:#15803d' : isCancelled ? '#fee2e2;color:#b91c1c' : '#e0f2fe;color:#0369a1') + '">' + esc(inv.status) + '</span></div><small>' + esc(inv.title) + ', ' + esc(inv.customerName) + ', ' + esc(amountStr) + '</small><span class="lk-u">' + esc(inv.publicUrl) + '</span></div><div class="lk-btns"><button class="btn sm ghost" data-cp-inv type="button">Copy</button><a class="btn sm ghost" target="_blank" rel="noopener" href="' + esc(inv.publicUrl) + '">View</a>' + (!isPaid && !isCancelled ? '<button class="btn sm ghost" data-cancel-inv type="button" style="color:#b91c1c">Cancel</button>' : '') + '</div></div>';
}

export async function renderLinks(root, session) {
  root.innerHTML = '<div class="skeleton" style="height:160px"></div><div class="skeleton" style="height:220px;margin-top:14px"></div>';
  let d;
  try {
    d = await api('/api/paylinks');
  } catch (e) {
    root.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>';
    return;
  }

  if (!d.handle) {
    root.innerHTML = '<h2 class="sec">Payment links</h2><div class="lk-hero"><div class="lk-h-top"><span class="lk-ic">' + IC.link + '</span><div><b>Get paid with a link</b><p>Link your X account to get a pay-me link and reusable payment links for your work. They use your @handle.</p></div></div><div class="lk-acts"><a class="btn mint" href="/app#account">Link X in Account</a></div></div>';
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
    root.innerHTML = '<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px"><h2 class="sec" style="margin:0">Payments & Invoicing</h2><div class="tabs" style="display:flex;gap:4px;background:var(--border,#e5e2d9);padding:3px;border-radius:10px"><button class="btn sm ' + (activeTab === 'links' ? 'mint' : 'ghost') + '" id="tab-links" type="button">Payment Links</button><button class="btn sm ' + (activeTab === 'invoices' ? 'mint' : 'ghost') + '" id="tab-invoices" type="button">Invoices</button></div></div>';

    if (activeTab === 'links') {
      root.innerHTML += payMeHtml(d) + '<h3 class="mini">Reusable links</h3><form class="card lk-form" id="lf" novalidate><label class="field" for="lt" style="margin-top:0">Name</label><input class="input" id="lt" maxlength="60" placeholder="Logo design, Tip jar, Workshop ticket"><label class="field" for="la">Amount in USD (optional)</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="la" inputmode="decimal" autocomplete="off" placeholder="Optional"></div><div id="lm" class="err" role="alert" hidden></div><button class="btn block mint" type="submit" style="margin-top:14px">Create link</button></form><div class="lk-list" id="ll">' + (d.links.length ? d.links.map(rowHtml).join('') : '<div class="empty"><h3>No links yet</h3><p>Create one above and share it. Each link counts the payments it brings in.</p></div>') + '</div>';

      loadQr().then((q) => {
        const box = root.querySelector('#qr');
        if (box) box.innerHTML = qrSvg(q, d.payMeUrl) + '<small>Scan to pay ' + esc(d.handle) + '</small>';
      }).catch(() => {});

      root.querySelector('#cpm').addEventListener('click', async () => {
        if (await copy(d.payMeUrl)) toast({ title: 'Link copied', ms: 2000 });
      });

      const lm = root.querySelector('#lm');
      root.querySelector('#lf').addEventListener('submit', async (ev) => {
        ev.preventDefault();
        lm.hidden = true;
        const title = root.querySelector('#lt').value.trim();
        const amount = root.querySelector('#la').value.trim();
        if (title.length < 2) { lm.hidden = false; lm.textContent = 'Give the link a name.'; return; }
        if (amount && !validAmount(amount)) { lm.hidden = false; lm.textContent = 'Enter an amount like 5 or 5.50, or leave it empty.'; return; }
        try {
          const r = await busy(root.querySelector('#lf button'), () => api('/api/paylinks', { method: 'POST', body: { title, amount: amount || undefined } }));
          d.links.unshift(r.link);
          draw();
          toast({ title: 'Link created', body: r.link.title, ms: 3000 });
        } catch (e) {
          lm.hidden = false;
          lm.textContent = errorText(e);
        }
      });

      root.querySelectorAll('.lk-row').forEach((row) => {
        const code = row.dataset.code;
        row.querySelector('[data-cp]').addEventListener('click', async () => {
          const l = d.links.find((x) => x.code === code);
          if (await copy(l.url)) toast({ title: 'Link copied', ms: 2000 });
        });
        row.querySelector('[data-tg]').addEventListener('click', async (e) => {
          const l = d.links.find((x) => x.code === code);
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
      root.innerHTML += '<div class="card" style="margin-bottom:20px"><div style="display:flex;align-items:center;gap:10px;margin-bottom:12px"><span class="lk-ic">' + IC.file + '</span><div><b style="font-size:16px">Create Business Invoice</b><p style="font-size:13px;color:var(--sub,#666);margin:2px 0 0">Issue itemized invoices payable in USDC or dynamic Nigerian bank transfer.</p></div></div><form id="inv-form" novalidate><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px"><label class="field">Customer Name<input class="input" id="inv-cust" required placeholder="Acme Corp"></label><label class="field">Customer Email (optional)<input class="input" id="inv-email" type="email" placeholder="billing@acme.corp"></label></div><div style="display:grid;grid-template-columns:2fr 1fr;gap:12px;margin-top:8px"><label class="field">Invoice Title<input class="input" id="inv-title" required placeholder="Software Architecture & Review"></label><label class="field">Currency<select class="input" id="inv-cur"><option value="USD">USD ($)</option><option value="NGN">NGN (₦)</option></select></label></div><div style="margin-top:14px"><b style="font-size:13px;text-transform:uppercase;color:var(--sub,#666)">Line Items</b><div id="inv-items" style="display:grid;gap:8px;margin-top:8px"><div class="item-row" style="display:grid;grid-template-columns:3fr 1fr 1fr;gap:8px"><input class="input item-desc" placeholder="Item description" required><input class="input item-qty" type="number" min="1" value="1" placeholder="Qty"><input class="input item-price" placeholder="Unit Price"></div></div><button class="btn sm ghost" id="add-item-btn" type="button" style="margin-top:8px">+ Add Item</button></div><div id="inv-err" class="err" role="alert" style="margin-top:10px" hidden></div><button class="btn block mint" type="submit" style="margin-top:16px">Issue Invoice</button></form></div><h3 class="mini">Issued Invoices</h3><div class="lk-list" id="inv-list">' + (invoicesList.length ? invoicesList.map(invoiceRowHtml).join('') : '<div class="empty"><h3>No invoices yet</h3><p>Create your first business invoice above to bill clients across web3 and traditional banking.</p></div>') + '</div>';

      const addItemBtn = root.querySelector('#add-item-btn');
      const itemsContainer = root.querySelector('#inv-items');
      if (addItemBtn && itemsContainer) {
        addItemBtn.addEventListener('click', () => {
          const div = document.createElement('div');
          div.className = 'item-row';
          div.style.cssText = 'display:grid;grid-template-columns:3fr 1fr 1fr auto;gap:8px;margin-top:6px';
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
            if (desc) {
              lineItems.push({ description: desc, quantity: qty, unitPrice });
            }
          }

          if (!customerName || customerName.length < 2) {
            invErr.hidden = false; invErr.textContent = 'Enter customer name.'; return;
          }
          if (!title || title.length < 2) {
            invErr.hidden = false; invErr.textContent = 'Enter invoice title.'; return;
          }
          if (lineItems.length === 0) {
            invErr.hidden = false; invErr.textContent = 'Add at least one item.'; return;
          }

          try {
            const res = await busy(invForm.querySelector('button[type="submit"]'), () => api('/api/v1/invoices', {
              method: 'POST',
              body: { customerName, customerEmail: customerEmail || undefined, title, currency, lineItems }
            }));
            await loadInvoices();
            draw();
            toast({ title: 'Invoice issued', body: res.invoice.invoiceNumber, ms: 3000 });
          } catch (e) {
            invErr.hidden = false;
            invErr.textContent = errorText(e);
          }
        });
      }

      root.querySelectorAll('#inv-list .lk-row').forEach((row) => {
        const id = row.dataset.invId;
        const code = row.dataset.code;
        const cpBtn = row.querySelector('[data-cp-inv]');
        if (cpBtn) {
          cpBtn.addEventListener('click', async () => {
            const inv = invoicesList.find((x) => String(x.id) === String(id));
            if (inv && await copy(inv.publicUrl)) toast({ title: 'Invoice link copied', ms: 2000 });
          });
        }
        const cancelBtn = row.querySelector('[data-cancel-inv]');
        if (cancelBtn) {
          cancelBtn.addEventListener('click', async () => {
            if (!confirm('Are you sure you want to cancel this invoice?')) return;
            try {
              await busy(cancelBtn, () => api('/api/v1/invoices/' + id + '/cancel', { method: 'POST' }));
              await loadInvoices();
              draw();
              toast({ title: 'Invoice cancelled', ms: 2000 });
            } catch (er) {
              toast({ title: 'Could not cancel invoice', body: errorText(er), tone: 'bad' });
            }
          });
        }
      });
    }

    const tLinks = root.querySelector('#tab-links');
    const tInvoices = root.querySelector('#tab-invoices');
    if (tLinks) {
      tLinks.addEventListener('click', () => {
        activeTab = 'links';
        draw();
      });
    }
    if (tInvoices) {
      tInvoices.addEventListener('click', async () => {
        activeTab = 'invoices';
        await loadInvoices();
        draw();
      });
    }
  };

  draw();
}
