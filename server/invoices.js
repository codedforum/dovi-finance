'use strict';
const crypto = require('node:crypto');
const { parseUsd, formatUsd, MoneyError } = require('./money');
const { parseNgn, ngnText } = require('./naira');
const { userIdentities } = require('./identity');
const dynamicAccounts = require('./dynamic-accounts');
const { ngnQuote } = require('./fx');
const ledger = require('./ledger');

class InvoiceError extends Error {
  constructor(code, message, status = 400) {
    super(message || code);
    this.name = 'InvoiceError';
    this.code = code;
    this.status = status;
  }
}

const ALPHABET = '23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';
const CODE_RE = /^[2-9a-hj-km-np-zA-HJ-NP-Z]{10}$/;
const nowMs = (ctx) => (ctx.now ? ctx.now() : Date.now());

function newCode(db) {
  for (let n = 0; n < 10; n++) {
    let s = '';
    for (let i = 0; i < 10; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (!db.prepare('SELECT 1 FROM invoices WHERE code = ?').get(s)) return s;
  }
  throw new InvoiceError('code_failed', 'Could not generate unique invoice code.', 500);
}

function generateInvoiceNumber(db) {
  const year = new Date().getUTCFullYear();
  const count = db.prepare('SELECT COUNT(*) AS c FROM invoices').get().c;
  const num = String(Number(count) + 1).padStart(4, '0');
  const inv = 'INV-' + year + '-' + num;
  const exists = db.prepare('SELECT 1 FROM invoices WHERE invoice_number = ?').get(inv);
  if (!exists) return inv;
  const randomSuffix = crypto.randomInt(1000, 9999);
  return 'INV-' + year + '-' + randomSuffix;
}

/* uses a fresh cached live rate when present; under strict FX mode refuses to guess */
function rateNow(ctx) {
  const c = ctx && ctx.fxCache;
  const now = nowMs(ctx);
  if (c && c.v && c.v.available && c.v.rate > 0 && (!c.at || now - c.at < 24 * 3600 * 1000)) return Number(c.v.rate);
  if (ctx && ctx.env && ctx.env.DOVI_STRICT_FX === '1') {
    throw new InvoiceError('rate_unavailable', 'The naira exchange rate is temporarily unavailable.', 503);
  }
  return 1500;
}

function xHandleOf(ctx, userId) {
  const x = userIdentities(ctx.db, userId).find((i) => i.kind === 'x');
  return x && x.label ? String(x.label) : null;
}

function sanitizeString(str, maxLen = 100) {
  return String(str || '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function parseLineItems(items, currency) {
  if (!Array.isArray(items) || items.length === 0) {
    throw new InvoiceError('empty_items', 'Add at least one item to the invoice.');
  }
  if (items.length > 30) {
    throw new InvoiceError('too_many_items', 'An invoice can have at most 30 items.');
  }

  let totalMicro = 0n;
  let totalKobo = 0n;

  const parsed = items.map((item, idx) => {
    const desc = sanitizeString(item.description || item.desc || item.name, 120);
    if (desc.length < 2) {
      throw new InvoiceError('bad_item', 'Line item ' + (idx + 1) + ' must have a description.');
    }

    const qty = Math.max(1, parseInt(item.quantity || item.qty || 1, 10));
    if (isNaN(qty) || qty > 100000) {
      throw new InvoiceError('bad_qty', 'Quantity on item ' + (idx + 1) + ' must be between 1 and 100,000.');
    }

    if (currency === 'NGN') {
      const rawPrice = item.unitPrice || item.price || item.amount;
      const unitKobo = parseNgn(rawPrice);
      const lineKobo = unitKobo * BigInt(qty);
      totalKobo += lineKobo;
      return {
        description: desc,
        quantity: qty,
        unitPriceKobo: unitKobo.toString(),
        totalKobo: lineKobo.toString()
      };
    } else {
      const rawPrice = item.unitPrice || item.price || item.amount;
      const unitMicro = parseUsd(rawPrice);
      const lineMicro = unitMicro * BigInt(qty);
      totalMicro += lineMicro;
      return {
        description: desc,
        quantity: qty,
        unitPriceMicro: unitMicro.toString(),
        totalMicro: lineMicro.toString()
      };
    }
  });

  return { items: parsed, totalMicro, totalKobo };
}

function createInvoice(ctx, {
  userId,
  title,
  customerName,
  customerEmail,
  currency = 'USD',
  lineItems = [],
  dueDays = 7,
  paymentMethod = 'any'
}) {
  const sanitizedTitle = sanitizeString(title, 80);
  if (sanitizedTitle.length < 2) {
    throw new InvoiceError('bad_title', 'Provide an invoice title of at least 2 characters.');
  }

  const sanitizedCustomer = sanitizeString(customerName, 80);
  if (sanitizedCustomer.length < 2) {
    throw new InvoiceError('bad_customer', 'Customer name must be at least 2 characters.');
  }

  const cleanEmail = sanitizeString(customerEmail, 120);
  const cur = String(currency).toUpperCase() === 'NGN' ? 'NGN' : 'USD';

  const { items, totalMicro, totalKobo } = parseLineItems(lineItems, cur);

  let finalMicro = totalMicro;
  let finalKobo = totalKobo;
  let fxRateMilli = '1500000';

  if (cur === 'NGN') {
    const rateNumber = rateNow(ctx);
    fxRateMilli = Math.round(rateNumber * 1000).toString();
    const dollars = Number(totalKobo) / (100 * rateNumber);
    finalMicro = BigInt(Math.round(dollars * 1000000));
  } else {
    finalKobo = 0n;
  }

  if (finalMicro < 100000n) {
    throw new InvoiceError('amount_too_low', 'Invoice total must be at least $0.10.');
  }

  const now = nowMs(ctx);
  const dueDaysNum = Math.max(1, Math.min(60, parseInt(dueDays || 7, 10)));
  const dueAt = now + dueDaysNum * 24 * 60 * 60 * 1000;

  const code = newCode(ctx.db);
  const invoiceNumber = generateInvoiceNumber(ctx.db);

  ctx.db.prepare(`
    INSERT INTO invoices (
      invoice_number, code, user_id, customer_name, customer_email,
      title, currency, amount_micro, amount_kobo, fx_rate_milli,
      line_items_json, status, payment_method, due_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?)
  `).run(
    invoiceNumber,
    code,
    userId,
    sanitizedCustomer,
    cleanEmail || null,
    sanitizedTitle,
    cur,
    finalMicro.toString(),
    finalKobo ? finalKobo.toString() : null,
    fxRateMilli,
    JSON.stringify(items),
    paymentMethod,
    dueAt,
    now,
    now
  );

  return getInvoice(ctx, code, userId);
}

function getInvoice(ctx, idOrCode, userId = null) {
  let row;
  if (typeof idOrCode === 'number' || /^\d+$/.test(String(idOrCode))) {
    row = ctx.db.prepare('SELECT * FROM invoices WHERE id = ?').get(idOrCode);
  } else {
    row = ctx.db.prepare('SELECT * FROM invoices WHERE code = ?').get(String(idOrCode));
  }
  if (!row) return null;
  if (userId && row.user_id !== userId) {
    throw new InvoiceError('forbidden', 'Access denied to this invoice.', 403);
  }

  let lineItems = [];
  try {
    lineItems = JSON.parse(row.line_items_json || '[]');
  } catch {
    lineItems = [];
  }

  const handle = xHandleOf(ctx, row.user_id);
  const baseUrl = (ctx.cfg && ctx.cfg.payBaseUrl) || 'https://dovi.finance';

  return {
    id: row.id,
    invoiceNumber: row.invoice_number,
    code: row.code,
    userId: row.user_id,
    handle: handle || 'Merchant',
    customerName: row.customer_name,
    customerEmail: row.customer_email,
    title: row.title,
    currency: row.currency,
    amountMicro: row.amount_micro,
    amountFormattedUsd: formatUsd(BigInt(row.amount_micro)),
    amountKobo: row.amount_kobo,
    amountFormattedNgn: row.amount_kobo ? ngnText(BigInt(row.amount_kobo)) : null,
    fxRateMilli: row.fx_rate_milli,
    lineItems,
    status: row.status,
    settledVia: row.settled_via || null,
    paymentMethod: row.payment_method,
    dynamicAccountId: row.dynamic_account_id,
    paidAt: row.paid_at,
    paymentRef: row.payment_ref,
    dueAt: row.due_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    publicUrl: baseUrl + '/invoice/' + row.code
  };
}

function listInvoices(ctx, userId) {
  const rows = ctx.db.prepare('SELECT * FROM invoices WHERE user_id = ? ORDER BY id DESC').all(userId);
  return rows.map((r) => {
    let lineItems = [];
    try { lineItems = JSON.parse(r.line_items_json || '[]'); } catch { lineItems = []; }
    return {
      id: r.id,
      invoiceNumber: r.invoice_number,
      code: r.code,
      customerName: r.customer_name,
      title: r.title,
      currency: r.currency,
      amountMicro: r.amount_micro,
      amountFormattedUsd: formatUsd(BigInt(r.amount_micro)),
      amountKobo: r.amount_kobo,
      amountFormattedNgn: r.amount_kobo ? ngnText(BigInt(r.amount_kobo)) : null,
      status: r.status,
      itemsCount: lineItems.length,
      dueAt: r.due_at,
      createdAt: r.created_at,
      publicUrl: (ctx.cfg ? ctx.cfg.payBaseUrl : 'https://dovi.finance') + '/invoice/' + r.code
    };
  });
}

function cancelInvoice(ctx, { userId, id }) {
  const inv = getInvoice(ctx, id, userId);
  if (!inv) throw new InvoiceError('not_found', 'Invoice not found.', 404);
  if (inv.status === 'paid') {
    throw new InvoiceError('already_paid', 'Cannot cancel an invoice that has already been paid.', 409);
  }

  const now = nowMs(ctx);
  ctx.db.prepare("UPDATE invoices SET status = 'cancelled', updated_at = ? WHERE id = ?").run(now, inv.id);
  return getInvoice(ctx, inv.id, userId);
}

function publicView(ctx, code) {
  const inv = getInvoice(ctx, code);
  if (!inv) return null;
  return {
    invoiceNumber: inv.invoiceNumber,
    code: inv.code,
    handle: inv.handle,
    customerName: inv.customerName,
    title: inv.title,
    currency: inv.currency,
    amountMicro: inv.amountMicro,
    amountFormattedUsd: inv.amountFormattedUsd,
    amountKobo: inv.amountKobo,
    amountFormattedNgn: inv.amountFormattedNgn,
    lineItems: inv.lineItems,
    status: inv.status,
    settledVia: inv.settledVia || null,
    paymentMethod: inv.paymentMethod,
    dynamicAccountId: inv.dynamicAccountId,
    paidAt: inv.paidAt,
    paymentRef: inv.paymentRef,
    dueAt: inv.dueAt,
    createdAt: inv.createdAt
  };
}

const MAX_SESSIONS_PER_HOUR = 5;
const SESSION_WINDOW_MS = 60 * 60 * 1000;

function formatPaySession(ctx, inv, order, rate) {
  const now = nowMs(ctx);
  const pay = order.pay || null;
  const expiresAt = order.expiresAt || (pay && pay.expiresAt) || null;
  return {
    invoiceNumber: inv.invoiceNumber,
    rate,
    session: {
      sessionId: order.id,
      currency: 'NGN',
      amountKobo: order.ngnKobo,
      usdcMicro: order.usdcMicro,
      rateMilli: order.rateMilli,
      status: order.status,
      expiresAt,
      expiresInSeconds: expiresAt ? Math.max(0, Math.floor((expiresAt - now) / 1000)) : 0,
      bankDetails: pay ? { bankName: pay.bankName, accountNumber: pay.accountNumber, accountName: pay.accountName, amountExpectedKobo: pay.amountExpectedKobo } : null,
      destinationAsset: 'USDC',
      targetChain: 'Base',
    },
  };
}

async function createPaySession(ctx, code) {
  const inv = getInvoice(ctx, code);
  if (!inv) throw new InvoiceError('not_found', 'Invoice not found.', 404);
  if (inv.status === 'paid') throw new InvoiceError('already_paid', 'This invoice has already been settled.', 409);
  if (inv.status === 'cancelled') throw new InvoiceError('cancelled', 'This invoice has been cancelled.', 409);

  const now = nowMs(ctx);
  const existing = ctx.db.prepare(
    "SELECT * FROM naira_orders WHERE invoice_code = ? AND side = 'buy' AND status IN ('awaiting_payment', 'crediting') ORDER BY created_at DESC LIMIT 1"
  ).get(inv.code);

  if (existing) {
    let pay = null;
    try { pay = existing.pay_json ? JSON.parse(existing.pay_json) : null; } catch { pay = null; }
    const exp = existing.expires_at != null ? Number(existing.expires_at) : (pay && pay.expiresAt != null ? Number(pay.expiresAt) : null);
    const expired = existing.status === 'awaiting_payment' && exp != null && exp <= now;
    if (!expired) {
      const rate = existing.rate_milli != null && Number.isFinite(Number(existing.rate_milli)) ? Number(existing.rate_milli) / 1000 : rateNow(ctx);
      return formatPaySession(ctx, inv, {
        id: existing.id,
        ngnKobo: existing.ngn_kobo,
        usdcMicro: existing.usdc_micro,
        rateMilli: existing.rate_milli,
        status: existing.status,
        expiresAt: exp,
        pay,
      }, rate);
    }
    ctx.db.prepare("UPDATE naira_orders SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'awaiting_payment'").run(now, existing.id);
  }

  const recent = ctx.db.prepare(
    "SELECT COUNT(*) AS n FROM naira_orders WHERE invoice_code = ? AND side = 'buy' AND created_at > ?"
  ).get(inv.code, now - SESSION_WINDOW_MS).n;
  if (Number(recent) >= MAX_SESSIONS_PER_HOUR) {
    throw new InvoiceError('too_many_sessions', 'Too many payment sessions requested for this invoice. Try again later.', 429);
  }

  const live = await ngnQuote(ctx);
  const rate = live.available ? Number(live.rate) : rateNow(ctx);
  let ngnAmount;
  if (inv.amountKobo) ngnAmount = (Number(inv.amountKobo) / 100).toFixed(2);
  else ngnAmount = ((Number(inv.amountMicro) / 1000000) * rate).toFixed(2);

  const order = await nairaBuyStart(ctx, { userId: inv.userId, amountNgn: ngnAmount, invoiceCode: inv.code });

  ctx.db.prepare('UPDATE invoices SET dynamic_account_id = ?, naira_order_id = ?, updated_at = ? WHERE id = ?')
    .run(order.id, order.id, nowMs(ctx), inv.id);

  return formatPaySession(ctx, inv, order, rate);
}

/* naira is required lazily because the naira rail reads this module back for its quoting helpers */
function nairaBuyStart(ctx, args) {
  return require('./naira').buyStart(ctx, args);
}

function markPaid(ctx, { code, paymentRef = null, method = 'direct', book = true }) {
  const inv = getInvoice(ctx, code);
  if (!inv) throw new InvoiceError('not_found', 'Invoice not found.', 404);
  if (inv.status === 'paid') return inv;

  const now = nowMs(ctx);
  const won = ctx.db.prepare("UPDATE invoices SET status = 'paid', payment_ref = ?, settled_via = ?, paid_at = ?, updated_at = ? WHERE id = ? AND status <> 'paid'")
    .run(paymentRef ? String(paymentRef) : 'manual', String(method).slice(0, 20), now, now, inv.id);
  if (book && Number(won.changes)) {
    ledger.tryBook(ctx, 'invoice paid', () => ledger.bookInvoicePaid(ctx, { userId: inv.userId, ref: inv.code, amountMicro: inv.amountMicro }));
  }
  if (Number(won.changes) && String(method) !== 'naira' && ctx.notify) {
    try { ctx.notify(inv.userId, { type: 'invoice_paid', title: 'Invoice paid', privateTitle: 'Your invoice was paid', body: inv.title ? String(inv.title).slice(0, 180) : 'A customer paid an invoice.', amountMicro: inv.amountMicro, ref: inv.code, action: { label: 'View', href: '/app#invoices' } }); } catch { /* the invoice is already paid */ }
  }
  return getInvoice(ctx, inv.id);
}

module.exports = {
  InvoiceError,
  createInvoice,
  getInvoice,
  listInvoices,
  cancelInvoice,
  publicView,
  createPaySession,
  markPaid
};
