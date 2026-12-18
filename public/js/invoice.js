'use strict';
import { api } from './api.js?v=8be0a82316';
import { esc, timeAgo } from './format.js?v=8be0a82316';
import { busy, copy, errorText, toast } from './ui.js?v=8be0a82316';

function getInvoiceCode() {
  const path = window.location.pathname;
  const parts = path.split('/').filter(Boolean);
  if (parts.length >= 2 && (parts[0] === 'invoice' || parts[0] === 'i')) {
    return parts[1];
  }
  const params = new URLSearchParams(window.location.search);
  return params.get('code') || '';
}

function startCountdown(el, initialSeconds) {
  let remaining = initialSeconds;
  const update = () => {
    if (remaining <= 0) {
      el.textContent = 'Session Expired';
      el.style.background = '#fee2e2';
      el.style.color = '#b91c1c';
      return;
    }
    const mins = Math.floor(remaining / 60);
    const secs = remaining % 60;
    el.textContent = '⏱ Dynamic Session: ' + mins + ':' + String(secs).padStart(2, '0') + ' remaining';
    if (remaining < 300) {
      el.style.background = '#fef3c7';
      el.style.color = '#b45309';
    }
    remaining--;
    setTimeout(update, 1000);
  };
  update();
}

function showInvoiceState(root, title, body) {
  root.innerHTML = '<div class="card paycard"><div class="pay-gone"><span aria-hidden="true">?</span><h2>' + esc(title) + '</h2><p>' + esc(body) + '</p><a class="btn block" href="/app">Go to DOVI</a></div></div>';
}

function invoiceMissing(err) {
  if (!err) return false;
  if (err.status === 404 || err.code === 'not_found') return true;
  return /invoice not found/i.test(String(err.message || ''));
}

async function renderInvoice() {
  const root = document.getElementById('view');
  const code = getInvoiceCode();

  if (!code) {
    showInvoiceState(root, 'Invoice not found', 'This invoice link is not valid or was withdrawn.');
    return;
  }

  let res;
  try {
    res = await api('/api/v1/invoices/public/' + encodeURIComponent(code));
  } catch (err) {
    if (invoiceMissing(err)) showInvoiceState(root, 'Invoice not found', 'This invoice link is not valid or was withdrawn.');
    else showInvoiceState(root, 'Could not load invoice', errorText(err));
    return;
  }

  const inv = res.invoice;
  const isPaid = inv.status === 'paid';
  const isCancelled = inv.status === 'cancelled';

  let itemsHtml = '';
  if (Array.isArray(inv.lineItems)) {
    itemsHtml = inv.lineItems.map((item) => {
      const unit = inv.currency === 'NGN' && item.unitPriceKobo ? '₦' + (Number(item.unitPriceKobo) / 100).toLocaleString() : '$' + (Number(item.unitPriceMicro) / 1000000).toFixed(2);
      const total = inv.currency === 'NGN' && item.totalKobo ? '₦' + (Number(item.totalKobo) / 100).toLocaleString() : '$' + (Number(item.totalMicro) / 1000000).toFixed(2);
      return '<tr><td><b>' + esc(item.description) + '</b></td><td class="num">' + esc(item.quantity) + '</td><td class="num">' + esc(unit) + '</td><td class="num"><b>' + esc(total) + '</b></td></tr>';
    }).join('');
  }

  let paymentBoxHtml = '';
  if (isPaid) {
    paymentBoxHtml = '<div class="inv-pay-box" style="background:#f0fdf4;border-color:#bbf7d0"><h3 style="color:#15803d">Invoice Paid</h3><p style="margin:0;font-size:14px;color:#166534">This invoice has been settled on-chain. Reference: ' + esc(inv.paymentRef || 'Settled') + '</p></div>';
  } else if (isCancelled) {
    paymentBoxHtml = '<div class="inv-pay-box" style="background:#fef2f2;border-color:#fecaca"><h3 style="color:#b91c1c">Invoice Cancelled</h3><p style="margin:0;font-size:14px;color:#991b1b">This invoice has been voided by the issuer.</p></div>';
  } else {
    paymentBoxHtml = '<div class="inv-pay-box"><h3>Payment Options</h3><p style="font-size:14px;color:var(--sub,#666);margin:0 0 16px">Choose your preferred settlement rail to pay this invoice.</p><div style="display:flex;gap:12px;flex-wrap:wrap"><a class="btn mint" href="/pay/' + encodeURIComponent(inv.handle.replace(/^@/, '')) + '?amount=' + encodeURIComponent((Number(inv.amountMicro) / 1000000).toFixed(2)) + '&note=' + encodeURIComponent(inv.invoiceNumber) + '">Pay with USDC (Base)</a><button class="btn ghost" id="dyn-pay-btn" type="button">Pay via Dynamic Bank Transfer (NGN)</button></div><div id="dyn-pay-container" hidden></div></div>';
  }

  root.innerHTML = '<div class="inv-card"><div class="inv-header"><div><div class="inv-brand"><img src="/mark.svg" alt="" width="28" height="28"> DOVI</div><div class="inv-num">' + esc(inv.invoiceNumber) + '</div></div><div><span class="inv-status ' + esc(inv.status) + '">' + esc(inv.status) + '</span><div style="font-size:12px;color:var(--sub,#666);text-align:right;margin-top:6px">Issued ' + esc(new Date(inv.createdAt).toLocaleDateString()) + '</div></div></div><div class="inv-parties"><div><h4>Billed By</h4><p>@' + esc(inv.handle.replace(/^@/, '')) + '</p></div><div><h4>Billed To</h4><p><b>' + esc(inv.customerName) + '</b></p>' + (inv.customerEmail ? '<p style="font-size:13px;color:var(--sub,#666)">' + esc(inv.customerEmail) + '</p>' : '') + '</div></div><table class="inv-table"><thead><tr><th>Description</th><th class="num">Qty</th><th class="num">Unit Price</th><th class="num">Total</th></tr></thead><tbody>' + itemsHtml + '</tbody></table><div class="inv-summary"><div class="inv-summary-table">' + (inv.amountFormattedNgn ? '<div class="inv-summary-row"><span>Amount in NGN:</span><span>' + esc(inv.amountFormattedNgn) + '</span></div>' : '') + '<div class="inv-summary-row total"><span>Total Due:</span><span>' + esc(inv.amountFormattedUsd) + '</span></div></div></div>' + paymentBoxHtml + '<div class="btn-wrap" style="margin-top:20px;display:flex;justify-content:flex-end"><button class="btn sm ghost" id="inv-print" type="button">Print / PDF</button></div></div>';

  document.getElementById('inv-print').addEventListener('click', () => window.print());
  const dynBtn = document.getElementById('dyn-pay-btn');
  const dynContainer = document.getElementById('dyn-pay-container');
  if (dynBtn && dynContainer) {
    dynBtn.addEventListener('click', async () => {
      try {
        const payRes = await busy(dynBtn, () => api('/api/v1/invoices/public/' + encodeURIComponent(code) + '/pay-session', { method: 'POST' }));
        const s = payRes.session;
        const b = s.bankDetails || {};
        dynContainer.hidden = false;
        dynBtn.hidden = true;
        dynContainer.innerHTML = '<div class="dyn-box"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><b>Dynamic Virtual Account</b><span class="dyn-countdown" id="dyn-timer">⏱ Session Active</span></div><p style="font-size:13px;color:var(--sub,#666);margin:0 0 12px">Transfer exactly the invoice amount from any Nigerian banking app. Settles automatically to merchant.</p><div style="font-size:14px;display:grid;gap:8px"><div><span style="color:var(--sub,#666)">Bank:</span> <b>' + esc(b.bankName) + '</b></div><div style="display:flex;align-items:center;gap:8px"><span style="color:var(--sub,#666)">Account Number:</span> <b style="font-size:16px;letter-spacing:0.05em">' + esc(b.accountNumber) + '</b><button class="btn sm ghost" id="cp-acct" type="button">Copy</button></div><div><span style="color:var(--sub,#666)">Account Name:</span> <b>' + esc(b.accountName) + '</b></div></div></div>';
        const timerEl = document.getElementById('dyn-timer');
        if (timerEl && s.expiresInSeconds) {
          startCountdown(timerEl, s.expiresInSeconds);
        }
        const cpBtn = document.getElementById('cp-acct');
        if (cpBtn) {
          cpBtn.addEventListener('click', async () => {
            if (await copy(b.accountNumber)) toast({ title: 'Account number copied', ms: 2000 });
          });
        }
      } catch (e) {
        toast({ title: 'Could not generate session', body: errorText(e), tone: 'bad' });
      }
    });
  }
}

document.addEventListener('DOMContentLoaded', renderInvoice);
