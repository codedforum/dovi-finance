'use strict';
/* Money that arrives from outside the app.

   Nothing in the send path sees a plain USDC transfer to a DOVI address, so without a scan it exists
   on chain and nowhere the person would look. The scan has to book each transfer exactly once, and
   must not double-count something another operation already settled. */
const test = require('node:test');
const assert = require('node:assert/strict');
const inbound = require('../server/inbound');
const { makeCtx, user, ADDR } = require('./helpers');
const identity = require('../server/identity');

const ALICE = ADDR.alice;
const hash = (n) => '0x' + String(n).repeat(64).slice(0, 64);
const incoming = (n, value = 250000, from = '0x00000000000000000000000000000000000fee1', block = 100) => ({ txHash: hash(n), from, to: ALICE, value: BigInt(value), blockNumber: block });

function setup() {
  const ctx = makeCtx({ env: { DOVI_CLAIM_CONTRACT: '0x1111111111111111111111111111111111111111' } });
  const alice = user(ctx, 'email:alice@b.co');
  identity.setAddress(ctx.db, alice.id, 'base', ALICE);
  return { ctx, alice };
}

test('an outside transfer is booked as received and announced, with a working link', async () => {
  const { ctx, alice } = setup();
  ctx.chain.usdcIn.push(incoming(1));
  assert.equal(await inbound.scan(ctx, alice.id), 1);
  const row = ctx.db.prepare("SELECT * FROM activity WHERE user_id = ? AND kind = 'receive'").get(alice.id);
  assert.equal(row.ref, hash(1), 'the transaction is the reference');
  assert.equal(row.amount_micro, '250000');
  assert.equal(ctx.events.length, 1, 'the person is told');
  assert.equal(ctx.events[0].type, 'payment_received');
  assert.equal(ctx.events[0].ref, hash(1));
  assert.equal(ctx.events[0].action.href, '/app#activity', 'the notice opens the row it is about');
});

test('the same transfer is never booked twice', async () => {
  const { ctx, alice } = setup();
  ctx.chain.usdcIn.push(incoming(2));
  await inbound.scan(ctx, alice.id);
  await inbound.scan(ctx, alice.id, { force: true });
  const n = ctx.db.prepare("SELECT COUNT(*) AS n FROM activity WHERE user_id = ? AND kind = 'receive'").get(alice.id).n;
  assert.equal(n, 1);
  assert.equal(ctx.events.filter((e) => e.type === 'payment_received').length, 1);
});

test('a transfer another operation already settled is skipped', async () => {
  const { ctx, alice } = setup();
  const used = incoming(3);
  ctx.chain.usdcIn.push(used);
  ctx.db.prepare('INSERT INTO consumed_transfers (tx_hash, kind, ref, created_at) VALUES (?, ?, ?, ?)').run(used.txHash.toLowerCase(), 'send', '1:' + used.txHash, 1);
  assert.equal(await inbound.scan(ctx, alice.id, { force: true }), 0);
  // and a claim settlement is skipped by its own column
  const claimed = incoming(4);
  ctx.chain.usdcIn.push(claimed);
  ctx.db.prepare("INSERT INTO claims (id, claim_tx, status, sender_user_id, sender_address, recipient_kind, recipient_label, recipient_provider_id, recipient_hash, amount_micro, fee_micro, expiry, created_at, updated_at) VALUES (?, ?, 'claimed', ?, '0xbox', 'email', 'x@y.z', 'x@y.z', '0xh', 1, 0, 9999999999, 1, 1)").run('c1', claimed.txHash, alice.id);
  assert.equal(await inbound.scan(ctx, alice.id, { force: true }), 0);
});

test('an account with no wallet, or no reader, books nothing', async () => {
  const ctx = makeCtx({ env: { DOVI_CLAIM_CONTRACT: '0x1111111111111111111111111111111111111111' } });
  const u = user(ctx, 'email:bob@b.co');
  assert.equal(await inbound.scan(ctx, u.id, { force: true }), 0);
  const s = setup();
  s.ctx.chain.findUsdcIn = undefined;
  assert.equal(await inbound.scan(s.ctx, s.alice.id, { force: true }), 0);
});

test('the activity route scans first, so the row is there when the list is read', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'server', 'app.js'), 'utf8');
  assert.ok(src.includes("require('./inbound').scan(ctx, user.id)"), 'the scan runs before the list is read');
  const at = src.indexOf("require('./inbound').scan(ctx, user.id)");
  assert.ok(at < src.indexOf('listActivity(ctx.db, user.id'), 'and it runs first');
});

test('the walk resumes from a cursor instead of re-reading the same hour of chain', async () => {
  const { ctx, alice } = setup();
  // A chain that records what was asked for, so a second scan can be compared with the first.
  const asked = [];
  ctx.chain.blockNumber = async () => 10000;
  ctx.chain.findUsdcIn = async ({ fromBlock, toBlock }) => { asked.push([String(fromBlock), String(toBlock)]); return []; };
  await inbound.scan(ctx, alice.id, { force: true });
  const first = asked.length;
  assert.ok(first > 0);
  assert.equal(asked[0][0], String(10000 - Number(inbound.WINDOW)), 'a first scan covers the recent window');
  assert.equal(asked[asked.length - 1][1], '10000', 'and reaches the head');
  asked.length = 0;
  await inbound.scan(ctx, alice.id, { force: true });
  assert.equal(asked.length, 0, 'nothing is re-read when there is no new block');
  ctx.chain.blockNumber = async () => 10050;
  await inbound.scan(ctx, alice.id, { force: true });
  assert.equal(asked.length, 1, 'the next scan reads only what is new');
  assert.equal(asked[0][0], '10001');
  assert.equal(asked[0][1], '10050');
});

test('a timed-out walk keeps its progress, so the next open continues where it stopped', async () => {
  const { ctx, alice } = setup();
  ctx.chain.blockNumber = async () => 100000;
  const asked = [];
  // Pretend every call is slow enough to blow the budget after the first chunk.
  const realNow = Date.now; let t = 0;
  Date.now = () => (t += 6000);
  try {
    ctx.chain.findUsdcIn = async ({ fromBlock }) => { asked.push(String(fromBlock)); return []; };
    await inbound.scan(ctx, alice.id, { force: true });
  } finally { Date.now = realNow; }
  assert.equal(asked.length, 1, 'one chunk was within budget');
  const next = ctx.db.prepare("SELECT v FROM kv WHERE k = ?").get('inbound:block:' + alice.id).v;
  assert.equal(next, String(BigInt(asked[0]) + 190n), 'the cursor sits just past the chunk that was read');
});

test('a received notice names who sent it, by handle when the sender has a DOVI account', async () => {
  const { ctx, alice } = setup();
  const bob = user(ctx, 'email:bob@b.co');
  ctx.db.prepare('UPDATE users SET display_name = ? WHERE id = ?').run('Bob Obi', bob.id);
  identity.setAddress(ctx.db, bob.id, 'base', ADDR.bob);
  ctx.chain.usdcIn.push(incoming(9, 300000, ADDR.bob));
  await inbound.scan(ctx, alice.id, { force: true });
  const evt = ctx.events.find((e) => e.type === 'payment_received');
  assert.equal(evt.title, 'You received $0.30 from Bob Obi');
  // A sender with no DOVI account is still identified, just by address.
  ctx.chain.usdcIn.push(incoming(10, 100000, '0x00000000000000000000000000000000000fee1', 150));
  // A new transfer can only appear in a block the cursor has not passed yet.
  ctx.chain.blockNumber = async () => 200;
  await inbound.scan(ctx, alice.id, { force: true });
  const second = ctx.events.filter((e) => e.type === 'payment_received')[1];
  assert.match(second.title, /^You received \$0\.10 from 0x0000…fee1$/);
});
