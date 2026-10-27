import { api, idem } from './api.js?v=dev';
import { esc, usd, fmtDateTime } from './format.js?v=dev';
import { busy, copy, errorText, toast, sheet } from './ui.js?v=dev';
import { backBar, linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=dev';

const AMOUNT = /^\$?\d+(\.\d{1,6})?$/;
const HANDLE = /^@?[A-Za-z0-9_]{1,15}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function parseLines(text, defaultAmount) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const parts = line.split(/[\s,;\t]+/).filter(Boolean);
    const amt = parts.find((p) => AMOUNT.test(p));
    const to = parts.find((p) => p !== amt && (EMAIL.test(p) || HANDLE.test(p)));
    if (!amt && !to) continue;
    if (!amt && /^(handle|username|user|email|to|recipient)$/i.test(parts[0]) ) continue;
    const amount = amt ? amt.replace(/^\$/, '') : (defaultAmount || '');
    const bad = !to ? 'No handle or email found.' : (!amount || !AMOUNT.test(amount) ? 'Add an amount, or set the same amount for everyone.' : '');
    out.push({ line: raw.trim(), to: to || '', amount, error: bad });
  }
  return out;
}

const shareText = (it) => it.to + ' you have ' + usd(it.amountMicro) + ' waiting on DOVI. Claim it with one login: ' + it.link;
const csv = (items) => 'recipient,amount,link\n' + items.map((i) => [i.to, usd(i.amountMicro).replace('$', ''), i.link].join(',')).join('\n');

function approveBit(i, on) {
  if (!on || !i.needsRelease) return '';
  if (i.released) return '<span class="chip sm">Approved</span>';
  return i.status === 'funded' ? '<button class="btn sm mint" data-rel="' + esc(i.claimId) + '" type="button">Approve</button>' : '';
}

function resultItems(b, approve = false) {
  return '<div class="card"><div class="rows">' + b.items.map((i) => '<div class="r bi"><span><b>' + esc(i.to) + '</b><small>' + esc(usd(i.amountMicro)) + ' &middot; ' + esc(i.status) + '</small></span><span class="bi-a">' + approveBit(i, approve) + '<button class="btn sm ghost" data-cp="' + esc(i.link) + '" type="button">Copy link</button>' + (i.kind === 'x' ? '<a class="btn sm" target="_blank" rel="noopener" href="https://x.com/intent/tweet?text=' + encodeURIComponent(shareText(i)) + '">Post on X</a>' : '') + '</span></div>').join('') + '</div></div>';
}

function wireCopies(el, b) {
  el.querySelectorAll('[data-cp]').forEach((x) => x.addEventListener('click', async () => { if (await copy(x.dataset.cp)) toast({ title: 'Link copied', ms: 1800 }); }));
  const all = el.querySelector('#cpall'); if (all) all.addEventListener('click', async () => { if (await copy(b.items.map(shareText).join('\n'))) toast({ title: 'All messages copied', ms: 2000 }); });
  const cs = el.querySelector('#cpcsv'); if (cs) cs.addEventListener('click', async () => { if (await copy(csv(b.items))) toast({ title: 'CSV copied', ms: 2000 }); });
}

export function openBatch(id) {
  const s = sheet('<div class="rv"><div class="skeleton" style="height:240px"></div></div>', { label: 'Batch', cls: 'rvback' });
  api('/api/batches/' + id).then((b) => {
    s.set('<div class="rv"><h2>' + esc(b.title || 'Batch payout') + '</h2><p class="hint">' + esc(b.count) + ' payments, ' + esc(usd(b.totalMicro)) + ' with fees. Sent ' + esc(fmtDateTime(b.fundedAt || b.createdAt)) + '.</p><p class="note">' + Object.entries(b.counts).map(([k, v]) => esc(v + ' ' + k)).join(', ') + '</p>' + (b.lockUntil ? '<p class="note">Locked for them until ' + esc(fmtDateTime(b.lockUntil * 1000)) + '. You cannot take these back before then.</p>' : '') + (b.payOnDelivery ? '<p class="note">Pay on delivery. People can claim only after you approve them.</p><button class="btn block mint" id="relall" type="button" style="margin-bottom:10px">Approve everyone</button>' : '') + resultItems(b, true) + '<div class="rv-actions"><button class="btn block" id="cpall" type="button">Copy all messages</button><button class="btn block ghost" id="cpcsv" type="button">Copy as CSV</button></div></div>');
    wireCopies(s.el, b);
    const again = () => { s.close(); openBatch(id); };
    s.el.querySelectorAll('[data-rel]').forEach((x) => x.addEventListener('click', async () => { try { await busy(x, () => api('/api/claims/' + x.dataset.rel + '/release', { method: 'POST', body: {} })); toast({ title: 'Approved', ms: 2000 }); again(); } catch (e) { toast({ title: 'Could not approve', body: errorText(e), tone: 'bad', icon: '!' }); } }));
    const ra = s.el.querySelector('#relall'); if (ra) ra.addEventListener('click', async () => { try { const r = await busy(ra, () => api('/api/batches/' + id + '/release', { method: 'POST', body: {} })); toast({ title: r.released + ' approved', ms: 2500 }); again(); } catch (e) { toast({ title: 'Could not approve', body: errorText(e), tone: 'bad', icon: '!' }); } });
  }).catch((e) => s.set('<div class="rv"><h2>Batch</h2><p class="err">' + esc(errorText(e)) + '</p></div>'));
}

export async function renderBatch(root, session, { go }) {
  root.innerHTML = backBar('Pay many people', 'Giveaways, bounties, campaign payouts. One list, one approval, one claim link each.', 'batch') +
    '<form class="card" id="bf" novalidate><label class="field" for="bt" style="margin-top:0">Name (optional)</label><input class="input" id="bt" maxlength="80" placeholder="October giveaway" autocomplete="off">' +
    '<label class="field" for="bl">Who gets paid</label><textarea class="input" id="bl" rows="7" spellcheck="false" autocapitalize="none" placeholder="@amara 5&#10;@kofi 5&#10;lena@mail.com 10"></textarea>' +
    '<p class="hint">One person per line: an X handle or an email, then the amount. Commas and spreadsheet paste work.</p>' +
    '<label class="field" for="bd">Same amount for everyone (optional)</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="bd" inputmode="decimal" placeholder="5" autocomplete="off"></div>' +
    '<div id="bopts"></div><div id="bp" aria-live="polite"></div><p class="err" id="bm" role="alert" hidden></p><button class="btn block mint lg" id="br" type="submit">Review</button></form>' +
    '<h2 class="sec">Past batches</h2><div class="list" id="bh"><div class="skeleton" style="height:60px"></div></div>';
  const f = root.querySelector('#bf'); const msg = root.querySelector('#bm'); const prev = root.querySelector('#bp');
  api('/api/public/cdp-config').then((c) => {
    if (!c.lockEnabled) return;
    f.querySelector('#bopts').innerHTML = '<div class="protect"><b>Protect the payouts</b><label class="field" for="bk">Lock the money for them</label><select class="input" id="bk"><option value="">No lock</option><option value="24">1 day</option><option value="72">3 days</option><option value="168">7 days</option></select><p class="hint">A locked payment cannot be taken back by you before the lock ends. They know their money is safe.</p><label class="swrow"><span>I approve each payment before it can be claimed</span><input type="checkbox" role="switch" id="bpod"></label><p class="hint">Pay on delivery. Money is held in escrow, and each person can claim only after you approve them.</p></div>';
  }).catch(() => {});
  const ta = f.querySelector('#bl'); const def = f.querySelector('#bd');
  let pre = null; try { pre = sessionStorage.getItem('dovi.batchlines'); sessionStorage.removeItem('dovi.batchlines'); } catch { pre = null; }
  const redraw = () => {
    const rows = parseLines(ta.value, def.value.trim().replace(/^\$/, ''));
    const ok = rows.filter((r) => !r.error); const total = ok.reduce((s, r) => s + Math.round(Number(r.amount) * 1e6), 0);
    prev.innerHTML = rows.length ? '<div class="bprev"><b>' + ok.length + ' of ' + rows.length + ' lines ready</b>' + (ok.length ? ' &middot; ' + esc(usd(total)) + ' before the fee' : '') + rows.filter((r) => r.error).slice(0, 4).map((r) => '<p class="hint" style="color:var(--red);margin:4px 0 0">' + esc(r.line.slice(0, 40)) + ': ' + esc(r.error) + '</p>').join('') + '</div>' : '';
  };
  ta.addEventListener('input', redraw); def.addEventListener('input', redraw);
  if (pre) { ta.value = String(pre).slice(0, 4000); redraw(); }
  const loadHistory = () => api('/api/batches').then((r) => {
    const el = root.querySelector('#bh'); if (!el) return;
    el.innerHTML = r.batches.length ? r.batches.map((b) => '<button class="item" data-b="' + esc(b.batchId) + '" type="button"><div class="ico" aria-hidden="true">&#8599;</div><div class="mid"><b>' + esc(b.title || 'Batch payout') + '</b><small>' + esc(b.count) + ' payments &middot; ' + esc(fmtDateTime(b.fundedAt || b.createdAt)) + '</small></div><div class="amt">' + esc(usd(b.totalMicro)) + '</div></button>').join('') : '<p class="hint">No batches yet.</p>';
    el.querySelectorAll('[data-b]').forEach((x) => x.addEventListener('click', () => openBatch(x.dataset.b)));
  }).catch(() => {});
  loadHistory();
  f.addEventListener('submit', (ev) => {
    ev.preventDefault(); msg.hidden = true;
    const rows = parseLines(ta.value, def.value.trim().replace(/^\$/, ''));
    if (!rows.length) { msg.hidden = false; msg.textContent = 'Add at least one line.'; return; }
    if (rows.some((r) => r.error)) { msg.hidden = false; msg.textContent = 'Fix the lines marked above first.'; return; }
    const lk = f.querySelector('#bk'); const pod = f.querySelector('#bpod');
    review({ title: f.querySelector('#bt').value.trim(), items: rows.map((r) => ({ to: r.to, amount: r.amount })), lockHours: lk && lk.value ? Number(lk.value) : undefined, payOnDelivery: pod && pod.checked ? true : undefined }, session, () => { ta.value = ''; redraw(); loadHistory(); });
  });
}

async function review(input, session, onDone) {
  const s = sheet('<div class="rv"><h2>Checking your list</h2><div class="skeleton" style="height:140px"></div></div>', { label: 'Review batch', cls: 'rvback' });
  let d;
  try { d = await api('/api/batches/draft', { method: 'POST', body: { ...input, address: session.address, idempotencyKey: idem() } }); }
  catch (e) {
    const det = e.details || null;
    s.set('<div class="rv"><h2>Fix these lines</h2>' + (det ? '<ul class="plain">' + det.map((x) => '<li><b>Line ' + esc(x.line) + '</b>: ' + esc(x.message) + '</li>').join('') + '</ul>' : '<p class="err" role="alert">' + esc(errorText(e)) + '</p>') + '<button class="btn block" id="cl" type="button" style="margin-top:14px">Back to the list</button></div>');
    s.el.querySelector('#cl').addEventListener('click', s.close); return;
  }
  const net = await api('/api/public/cdp-config').then((c) => (c.testnet ? 'Base Sepolia' : 'Base')).catch(() => 'Base');
  const view = () => {
    s.set('<div class="rv"><h2>Review batch</h2><p class="hint">' + esc(d.title || 'Batch payout') + '</p>' + linesHtml(d.preview.lines.concat(d.lockUntil ? [{ label: 'Locked until', value: fmtDateTime(d.lockUntil * 1000) }] : []).concat(d.payOnDelivery ? [{ label: 'Claims open', value: 'After you approve' }] : [])) + '<div class="card"><div class="rows">' + d.items.slice(0, 8).map((i) => '<div class="r"><span>' + esc(i.to) + '</span><b>' + esc(usd(i.amountMicro)) + '</b></div>').join('') + (d.items.length > 8 ? '<div class="r"><span>and ' + (d.items.length - 8) + ' more</span><b></b></div>' : '') + '</div></div><p class="note">' + esc(d.preview.note) + '</p><div class="rv-actions"><button class="btn block mint lg" id="go" type="button">Approve and send ' + esc(usd(d.totalMicro)) + '</button><button class="btn block ghost" id="cancel" type="button">Cancel</button></div></div>');
    s.el.querySelector('#cancel').addEventListener('click', s.close);
    s.el.querySelector('#go').addEventListener('click', run);
  };
  async function run() {
    s.set('<div class="rv"><h2>Sending ' + esc(d.count) + ' payments</h2>' + stepsHtml([['prep', 'Batch prepared'], ['send', 'Approving and sending'], ['confirm', 'Confirming on', true], ['done', 'Claim links ready']], net) + '<div class="rv-foot" id="rf">Keep this window open. It usually takes under a minute.</div></div>');
    const step = stepper(s.el); step('prep', 'done'); s.lock(true);
    let last = 'send';
    try {
      const b = await sendAndConfirm({ txs: d.txs, confirm: () => api('/api/batches/' + d.batchId + '/funded', { method: 'POST', body: {} }), onStep: (i, st, t) => { last = i; step(i, st, t); } });
      s.lock(false);
      okSheet(s, { title: b.count + ' payments sent', body: esc(usd(b.totalMicro)) + ' is waiting. Share each link, or post on X.', extra: '<div style="max-height:34vh;overflow:auto;margin-top:12px">' + resultItems(b) + '</div><div class="rv-actions"><button class="btn block ghost" id="cpall" type="button">Copy all messages</button><button class="btn block ghost" id="cpcsv" type="button">Copy as CSV</button></div>', doneLabel: 'Done' });
      wireCopies(s.el, b); s.el.querySelector('#dn').addEventListener('click', s.close);
      if (onDone) onDone();
    } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, e, last === 'send' ? run : null, s.close); }
  }
  view();
}
