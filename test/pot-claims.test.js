'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { makeCtx, user, ADDR } = require('./helpers');
const ledger = require('../server/ledger');
const claims = require('../server/claims');
const { recipientHash } = require('../server/ids');

const AMOUNT = 5000000n;

function world() {
  const ctx = makeCtx();
  const alice = user(ctx, 'email:alice@mail.com', [['email', 'alice@mail.com', 'alice@mail.com']]);
  const bob = user(ctx, 'x:555', [['x', '555', '@bob']]);
  const pot = ledger.createPot(ctx, { userId: alice.id, name: 'Rent' });
  return { ctx, alice, bob, pot };
}

const fund = (w, over = {}) => ledger.fundPot(w.ctx, { userId: w.alice.id, potId: w.pot.id, amountMicro: AMOUNT, senderAddress: ADDR.alice, ...over });
const claimRow = (w, id) => w.ctx.db.prepare('SELECT * FROM claims WHERE id = ?').get(id);

function onchainCreate(w, claimId) {
  const row = claimRow(w, claimId);
  w.ctx.chain.onchainCreate(claimId, { sender: ADDR.alice, amount: row.amount_micro, fee: row.fee_micro, expiry: row.expiry, recipientHash: row.recipient_hash });
  return row;
}

const seedWallet = (w, micro = 20000000) => ledger.bookNairaBuy(w.ctx, { userId: w.alice.id, ref: 'seed', ngnKobo: 100, usdcMicro: micro });

function potLink(w) {
  return w.ctx.db.prepare('SELECT claim_id FROM ledger_pots WHERE id = ?').get(w.pot.id).claim_id;
}

test('funding a pot creates a draft claim to its owner, with the pot id set', () => {
  const w = world();
  const out = fund(w);
  assert.equal(out.claim.status, 'draft');
  assert.equal(out.claim.potId, w.pot.id);
  assert.equal(out.claim.to, 'Rent');
  assert.equal(out.claim.txs.length, 2);
  const row = claimRow(w, out.claim.claimId);
  assert.equal(row.recipient_kind, 'self');
  assert.equal(row.pot_id, w.pot.id);
  assert.equal(row.recipient_hash.toLowerCase(), recipientHash('self', ADDR.alice).toLowerCase());
  assert.equal(potLink(w), out.claim.claimId);
  assert.equal(out.pot.claimId, out.claim.claimId);
});

test('a normal self send still throws self_send, and self is refused outside a pot', () => {
  const w = world();
  assert.throws(
    () => claims.createDraft(w.ctx, { userId: w.alice.id, senderAddress: ADDR.alice, kind: 'email', providerId: 'alice@mail.com', label: 'alice', amountMicro: AMOUNT }),
    (e) => e.code === 'self_send',
  );
  assert.throws(
    () => claims.createDraft(w.ctx, { userId: w.alice.id, senderAddress: ADDR.alice, kind: 'self', providerId: ADDR.alice, label: 'me', amountMicro: AMOUNT }),
    (e) => e.code === 'bad_kind',
  );
});

test('double funding is refused while a claim is open', () => {
  const w = world();
  fund(w);
  assert.throws(() => fund(w), (e) => e.code === 'pot_backed');
});

test('confirm refuses a claim whose on chain amount does not match', async () => {
  const w = world();
  const out = fund(w);
  const row = claimRow(w, out.claim.claimId);
  w.ctx.chain.onchainCreate(out.claim.claimId, { sender: ADDR.alice, amount: BigInt(row.amount_micro) + 1n, fee: row.fee_micro, expiry: row.expiry, recipientHash: row.recipient_hash });
  await assert.rejects(ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xabc' }), (e) => e.code === 'mismatch');
  assert.equal(claimRow(w, out.claim.claimId).status, 'draft');
  assert.equal(w.ctx.db.prepare("SELECT COUNT(*) AS n FROM pot_events").get().n, 0);
});

test('confirm refuses when nothing is on chain yet', async () => {
  const w = world();
  const out = fund(w);
  await assert.rejects(ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xabc' }), (e) => e.code === 'not_funded_yet');
  assert.equal(w.ctx.db.prepare("SELECT COUNT(*) AS n FROM pot_events").get().n, 0);
});

test('withdraw settles the claim, clears the pot link and records a withdraw event', async () => {
  const w = world();
  const out = fund(w);
  onchainCreate(w, out.claim.claimId);
  await ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xfund' });
  assert.equal(ledger.potView(w.ctx, w.alice.id, w.pot.id).balance, 5000000);

  const prep = await ledger.withdrawPot(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  assert.equal(prep.tx.to, w.ctx.cfg.claim.contract);
  assert.equal(prep.recipient.toLowerCase(), ADDR.alice.toLowerCase());

  w.ctx.clock.t += 1000;
  w.ctx.chain.onchainClaim(out.claim.claimId);
  await ledger.confirmPotWithdraw(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xclaim' });

  assert.equal(potLink(w), null);
  assert.equal(ledger.potView(w.ctx, w.alice.id, w.pot.id).balance, 0);
  const ev = w.ctx.db.prepare("SELECT * FROM pot_events WHERE pot_id = ? AND kind = 'withdraw'").all(w.pot.id);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].tx_hash, '0xclaim');
  assert.equal(ev[0].claim_id, out.claim.claimId);
});

test('a pot with a claim cannot be closed or moved in the books', () => {
  const w = world();
  fund(w);
  assert.throws(() => ledger.closePot(w.ctx, { userId: w.alice.id, potId: w.pot.id }), (e) => e.code === 'pot_onchain');
  assert.throws(() => ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'wallet_usdc', toCode: 'pot:' + w.pot.id, amount: 1 }), (e) => e.code === 'pot_onchain');
  assert.throws(() => ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'pot:' + w.pot.id, toCode: 'wallet_usdc', amount: 1 }), (e) => e.code === 'pot_onchain');
});

test('pot activity returns events newest first and pages', async () => {
  const w = world();
  const out = fund(w);
  onchainCreate(w, out.claim.claimId);
  await ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xfund' });
  w.ctx.clock.t += 1000;
  await ledger.withdrawPot(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  w.ctx.chain.onchainClaim(out.claim.claimId);
  w.ctx.clock.t += 1000;
  await ledger.confirmPotWithdraw(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xclaim' });

  const first = ledger.potActivity(w.ctx, { userId: w.alice.id, potId: w.pot.id, limit: 1, offset: 0 });
  assert.equal(first.total, 2);
  assert.equal(first.events.length, 1);
  assert.equal(first.events[0].kind, 'withdraw');
  const second = ledger.potActivity(w.ctx, { userId: w.alice.id, potId: w.pot.id, limit: 1, offset: 1 });
  assert.equal(second.events[0].kind, 'fund');
  assert.equal(second.events[0].amountMicro, '5000000');
  assert.equal(second.events[0].txHash, '0xfund');
});

test('funding escrows the amount plus the fee, and a refund returns both', async () => {
  const w = world();
  const out = fund(w);
  assert.equal(out.claim.feeMicro, '50000');
  assert.equal(out.claim.totalMicro, '5050000');

  onchainCreate(w, out.claim.claimId);
  await ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xfund' });
  const feeRow = w.ctx.db.prepare("SELECT side, CAST(amount AS TEXT) AS amount FROM ledger_postings p JOIN ledger_accounts a ON a.id = p.account_id WHERE a.code = 'expense_fees'").get();
  assert.equal(feeRow.side, 'debit');
  assert.equal(String(feeRow.amount), '50000');

  w.ctx.clock.t += 8 * 24 * 3600 * 1000;
  await assert.rejects(ledger.withdrawPot(w.ctx, { userId: w.alice.id, potId: w.pot.id }), (e) => e.code === 'expired');
  const prep = await ledger.refundPot(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  assert.equal(prep.tx.to, w.ctx.cfg.claim.contract);
  w.ctx.chain.onchainReclaim(out.claim.claimId);
  await ledger.confirmPotRefund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xback' });

  assert.equal(potLink(w), null);
  assert.equal(ledger.potView(w.ctx, w.alice.id, w.pot.id).balance, 0);
  const refunded = w.ctx.db.prepare("SELECT side, CAST(amount AS TEXT) AS amount FROM ledger_postings p JOIN ledger_accounts a ON a.id = p.account_id WHERE a.code = 'expense_fees' AND side = 'credit'").get();
  assert.equal(String(refunded.amount), '50000');
  const ev = w.ctx.db.prepare("SELECT * FROM pot_events WHERE pot_id = ? AND kind = 'refund'").all(w.pot.id);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].tx_hash, '0xback');
});

test('a pot that never held money can be deleted once, with the confirmation word', () => {
  const w = world();
  const out = ledger.deletePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, confirm: 'delete' });
  assert.equal(out.deleted, true);
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_pots WHERE id = ?').get(w.pot.id).n, 0);
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_accounts WHERE user_id = ? AND code = ?').get(w.alice.id, 'pot:' + w.pot.id).n, 0);
  assert.throws(() => ledger.deletePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, confirm: 'delete' }), (e) => e.code === 'not_found');
});

test('deleting a pot needs the confirmation word and the owner', () => {
  const w = world();
  assert.throws(() => ledger.deletePot(w.ctx, { userId: w.alice.id, potId: w.pot.id }), (e) => e.code === 'confirm_required');
  assert.throws(() => ledger.deletePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, confirm: 'yes' }), (e) => e.code === 'confirm_required');
  assert.throws(() => ledger.deletePot(w.ctx, { userId: w.bob.id, potId: w.pot.id, confirm: 'delete' }), (e) => e.code === 'not_found');
  assert.equal(w.ctx.db.prepare('SELECT COUNT(*) AS n FROM ledger_pots WHERE id = ?').get(w.pot.id).n, 1);
});

test('a pot holding money, or a claim, is never deleted', async () => {
  const w = world();
  seedWallet(w);
  ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'wallet_usdc', toCode: 'pot:' + w.pot.id, amount: 2000000 });
  assert.throws(() => ledger.deletePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, confirm: 'delete' }), (e) => e.code === 'pot_not_empty');

  const two = world();
  const out = fund(two);
  assert.throws(() => ledger.deletePot(two.ctx, { userId: two.alice.id, potId: two.pot.id, confirm: 'delete' }), (e) => e.code === 'pot_onchain');
  onchainCreate(two, out.claim.claimId);
  await ledger.confirmPotFund(two.ctx, { userId: two.alice.id, potId: two.pot.id, txHash: '0xf' });
  assert.throws(() => ledger.deletePot(two.ctx, { userId: two.alice.id, potId: two.pot.id, confirm: 'delete' }), (e) => e.code === 'pot_onchain');
});

test('a pot with book history is closed, never deleted, so the books stay intact', async () => {
  const w = world();
  const out = fund(w);
  onchainCreate(w, out.claim.claimId);
  await ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xfund' });
  await ledger.withdrawPot(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  w.ctx.chain.onchainClaim(out.claim.claimId);
  await ledger.confirmPotWithdraw(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xclaim' });
  assert.equal(ledger.potView(w.ctx, w.alice.id, w.pot.id).balance, 0);
  assert.throws(() => ledger.deletePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, confirm: 'delete' }), (e) => e.code === 'pot_has_history');
  assert.equal(ledger.closePot(w.ctx, { userId: w.alice.id, potId: w.pot.id }).closed, true);
  assert.equal(ledger.listPots(w.ctx, w.alice.id).pots.some((x) => x.id === w.pot.id), false);
});

test('the pot view carries the claim state so the screen shows where the money is', async () => {
  const w = world();
  const out = fund(w);
  assert.equal(ledger.potView(w.ctx, w.alice.id, w.pot.id).claimStatus, 'draft');
  onchainCreate(w, out.claim.claimId);
  await ledger.confirmPotFund(w.ctx, { userId: w.alice.id, potId: w.pot.id, txHash: '0xfund' });
  const v = ledger.potView(w.ctx, w.alice.id, w.pot.id);
  assert.equal(v.claimStatus, 'funded');
  assert.equal(v.claimTx, '0xfund');
  assert.ok(v.claimExpiry > 0);
  assert.equal(v.claimId, out.claim.claimId);
});

test('a book move shows up in the pot activity, and a closed pot still has a page', () => {
  const w = world();
  seedWallet(w);
  ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'wallet_usdc', toCode: 'pot:' + w.pot.id, amount: 12500000 });
  const act = ledger.potActivity(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  assert.equal(act.total, 1);
  assert.equal(act.events[0].kind, 'move_in');
  assert.equal(act.events[0].amountMicro, '12500000');
  w.ctx.clock.t += 1000;
  ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'pot:' + w.pot.id, toCode: 'wallet_usdc', amount: 2500000 });
  const act2 = ledger.potActivity(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  assert.deepEqual(act2.events.map((e) => e.kind), ['move_out', 'move_in']);
  ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'pot:' + w.pot.id, toCode: 'wallet_usdc', amount: 10000000 });
  ledger.closePot(w.ctx, { userId: w.alice.id, potId: w.pot.id });
  assert.equal(ledger.listPots(w.ctx, w.alice.id).pots.length, 0);
  const one = ledger.getPot(w.ctx, w.alice.id, w.pot.id).pot;
  assert.equal(one.closed, true);
  assert.equal(Number(one.balance), 0);
});

test('a pot target can be set, kept and cleared through rename', () => {
  const w = world();
  assert.equal(ledger.renamePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, targetAmount: '250000000' }).targetAmount, 250000000);
  assert.equal(ledger.renamePot(w.ctx, { userId: w.alice.id, potId: w.pot.id }).targetAmount, 250000000, 'leaving it out keeps it');
  assert.equal(ledger.renamePot(w.ctx, { userId: w.alice.id, potId: w.pot.id, targetAmount: null }).targetAmount, null);
});

test('the all pots feed carries the pot name for the Activity screen', () => {
  const w = world();
  seedWallet(w);
  ledger.move(w.ctx, { userId: w.alice.id, fromCode: 'wallet_usdc', toCode: 'pot:' + w.pot.id, amount: 5000000 });
  const feed = ledger.potActivityAll(w.ctx, { userId: w.alice.id, limit: 10 });
  assert.equal(feed.total, 1);
  assert.equal(feed.events[0].kind, 'move_in');
  assert.equal(feed.events[0].potName, 'Rent');
  assert.equal(feed.events[0].amountMicro, '5000000');
});
