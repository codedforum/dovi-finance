'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const { setAddress } = require('../server/identity');
const invoices = require('../server/invoices');

function setupCtx() {
  const ctx = makeCtx({ env: { DOVI_NETWORK: 'sepolia', DOVI_NAIRA: '1' } });
  ctx.env = { DOVI_NAIRA: '1' };
  ctx.fetch = async () => ({ ok: true, json: async () => ({ rates: { NGN: 1500 }, time_last_update_unix: 1 }) });
  ctx.executor = {
    async address() { return '0x00000000000000000000000000000000000e0ec1'; }
  };
  return ctx;
}

test('invoices: create, list, view, and line items calculation in USD', async () => {
  const ctx = setupCtx();
  const u = user(ctx, 'invmerchant');

  const inv = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Design and Development',
    customerName: 'Acme Corp',
    customerEmail: 'billing@acme.corp',
    currency: 'USD',
    lineItems: [
      { description: 'Landing page design', quantity: 1, unitPrice: '500' },
      { description: 'Frontend coding', quantity: 2, unitPrice: '250' }
    ],
    dueDays: 14
  });

  assert.ok(inv.id);
  assert.ok(inv.invoiceNumber.startsWith('INV-'));
  assert.equal(inv.customerName, 'Acme Corp');
  assert.equal(inv.currency, 'USD');
  assert.equal(inv.amountMicro, '1000000000');
  assert.equal(inv.amountFormattedUsd, '$1,000.00');
  assert.equal(inv.lineItems.length, 2);
  assert.equal(inv.status, 'issued');

  const list = invoices.listInvoices(ctx, u.id);
  assert.equal(list.length, 1);
  assert.equal(list[0].invoiceNumber, inv.invoiceNumber);

  const pub = invoices.publicView(ctx, inv.code);
  assert.ok(pub);
  assert.equal(pub.customerName, 'Acme Corp');
  assert.equal(pub.status, 'issued');
  assert.equal(pub.amountMicro, '1000000000');
});

test('invoices: create in NGN with auto-calculated USD equivalent', async () => {
  const ctx = setupCtx();
  const u = user(ctx, 'invmerchantngn');

  const inv = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Consulting Retainer',
    customerName: 'Tech Hub Lagos',
    currency: 'NGN',
    lineItems: [
      { description: 'Strategy session', quantity: 1, unitPrice: '150000' }
    ]
  });

  assert.equal(inv.currency, 'NGN');
  assert.ok(inv.amountKobo);
  assert.equal(inv.amountKobo, '15000000');
  assert.equal(inv.amountFormattedNgn, '₦150,000.00');
  assert.ok(BigInt(inv.amountMicro) > 0n);
});

test('invoices: cancel and mark paid transitions', async () => {
  const ctx = setupCtx();
  const u = user(ctx, 'invtransitions');

  const inv1 = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Brand Assets',
    customerName: 'Client A',
    currency: 'USD',
    lineItems: [{ description: 'Logo kit', quantity: 1, unitPrice: '100' }]
  });

  const cancelled = invoices.cancelInvoice(ctx, { userId: u.id, id: inv1.id });
  assert.equal(cancelled.status, 'cancelled');

  const inv2 = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Mobile App Wireframes',
    customerName: 'Client B',
    currency: 'USD',
    lineItems: [{ description: 'Wireframes', quantity: 1, unitPrice: '200' }]
  });

  const paid = invoices.markPaid(ctx, { code: inv2.code, paymentRef: '0xtesttx123' });
  assert.equal(paid.status, 'paid');
  assert.equal(paid.paymentRef, '0xtesttx123');
  assert.ok(paid.paidAt > 0);
  const pays = ctx.events.filter((e) => e.type === 'invoice_paid' && e.ref === inv2.code);
  assert.equal(pays.length, 1);
  assert.equal(pays[0].privateTitle, 'Your invoice was paid');
  invoices.markPaid(ctx, { code: inv2.code, paymentRef: '0xtesttx123' });
  assert.equal(ctx.events.filter((e) => e.type === 'invoice_paid' && e.ref === inv2.code).length, 1);

  assert.throws(() => {
    invoices.cancelInvoice(ctx, { userId: u.id, id: inv2.id });
  }, (err) => err.code === 'already_paid');
});

test('invoices: dynamic pay session creation', async () => {
  const ctx = setupCtx();
  const u = user(ctx, 'invsession');
  setAddress(ctx.db, u.id, 'base', ADDR.alice);

  const inv = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'Hosting Fee',
    customerName: 'Client C',
    currency: 'NGN',
    lineItems: [{ description: 'Server hosting', quantity: 1, unitPrice: '50000' }]
  });

  const paySession = await invoices.createPaySession(ctx, inv.code);
  assert.ok(paySession.session);
  assert.ok(paySession.session.bankDetails);
  assert.ok(paySession.session.bankDetails.bankName);

  const updatedInv = invoices.getInvoice(ctx, inv.code);
  assert.equal(updatedInv.dynamicAccountId, paySession.session.sessionId);
});

test('invoices: strict FX mode fails closed without a fresh quote and PDF renders business identity', async () => {
  const ctx = setupCtx();
  ctx.env.DOVI_STRICT_FX = '1';
  const u = user(ctx, 'invstrict');
  assert.throws(() => {
    invoices.createInvoice(ctx, {
      userId: u.id,
      title: 'Audit',
      customerName: 'Acme',
      currency: 'NGN',
      lineItems: [{ description: 'Review', quantity: 1, unitPrice: '15000' }],
    });
  }, (e) => e.code === 'rate_unavailable');

  const inv = invoices.createInvoice(ctx, {
    userId: u.id,
    title: 'USD Advisory',
    customerName: 'Acme',
    currency: 'USD',
    lineItems: [{ description: 'Advisory', quantity: 1, unitPrice: '250' }],
  });
  const pdfBuf = require('../server/pdf').invoicePdf({
    ...inv,
    business: { name: 'SmartCoded Labs Ltd', address: '12 Admiralty Way', country: 'Nigeria', regNumber: 'RC123456', taxId: 'TIN-99', email: 'support@dovi.finance' },
  });
  const text = pdfBuf.toString('latin1');
  assert.match(text, /SmartCoded Labs Ltd/);
  assert.match(text, /RC123456/);
  assert.match(text, /support@dovi\.finance/);
});
