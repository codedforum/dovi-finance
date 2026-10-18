import { api, until } from './api.js';
import * as wallet from './wallet.js';
import { esc, usd, timeAgo, inTime } from './format.js';
import { busy, copy, errorText, toast } from './ui.js';

const KIND = { claim_sent: ['↗', 'Sent'], claim_received: ['↙', 'Received'], claim_returned: ['↩', 'Returned'], send: ['↗', 'Sent'], receive: ['↙', 'Received'] };

export async function reclaim(claimId) {
  const p = await api('/api/claims/' + claimId + '/prepare-reclaim', { method: 'POST', body: {} });
  await wallet.sendCalls([{ to: p.tx.to, data: p.tx.data }]);
  return until(() => api('/api/claims/' + claimId + '/reclaimed', { method: 'POST', body: {} }), { tries: 40, delay: 2000 });
}

function claimRow(c) {
  const open = ['funded', 'expired'].includes(c.status);
  return '<div class="item" data-claim="' + esc(c.claimId) + '"><div class="ico" aria-hidden="true">✉</div><div class="mid"><div class="t">To ' + esc(c.to) + '</div><div class="d"><span class="status ' + esc(c.status) + '">' + esc({ funded: 'Waiting to be claimed', expired: 'Expired', claimed: 'Claimed', returned: 'Returned', draft: 'Not sent' }[c.status] || c.status) + '</span>' + (c.status === 'funded' ? ' ' + esc(inTime(c.expiry)) : '') + '</div>' + (open ? '<div class="row-acts"><button class="btn sm ghost" data-copy="' + esc(c.link) + '" type="button">Copy link</button><button class="btn sm danger" data-reclaim="' + esc(c.claimId) + '" type="button">Take it back</button></div>' : '') + '</div><div class="amt">' + esc(usd(c.amountMicro)) + '</div></div>';
}

export async function renderActivity(root) {
  root.innerHTML = '<h2 class="sec">Waiting to be claimed</h2><div class="list" id="cl"><div class="skeleton" style="height:70px"></div></div><h2 class="sec">History</h2><div class="list" id="al"><div class="skeleton" style="height:60px"></div><div class="skeleton" style="height:60px"></div></div>';
  const cl = root.querySelector('#cl'); const al = root.querySelector('#al');
  async function load() {
    try {
      const [c, a] = await Promise.all([api('/api/claims'), api('/api/activity?limit=30')]);
      const waiting = c.claims.filter((x) => ['funded', 'expired'].includes(x.status));
      cl.innerHTML = waiting.length ? waiting.map(claimRow).join('') : '<div class="empty"><div class="big" aria-hidden="true">✉</div><h3>Nothing waiting</h3><p>Payments you send to someone new show up here until they claim them.</p></div>';
      al.innerHTML = a.activity.length ? a.activity.map((x) => { const k = KIND[x.kind] || ['•', x.kind]; const inb = ['claim_received', 'receive', 'claim_returned'].includes(x.kind); return '<div class="item"><div class="ico' + (inb ? ' in' : '') + '" aria-hidden="true">' + esc(k[0]) + '</div><div class="mid"><div class="t">' + esc(k[1]) + (x.counterparty && x.kind !== 'claim_returned' ? ' to ' + esc(x.counterparty) : '') + '</div><div class="d">' + esc(timeAgo(x.createdAt)) + '</div></div><div class="amt' + (inb ? ' pos' : '') + '">' + (inb ? '+' : '-') + esc(usd(x.amountMicro).replace('-', '')) + '</div></div>'; }).join('') : '<div class="empty"><div class="big" aria-hidden="true">🕘</div><h3>No activity yet</h3><p>Send your first dollars to see them here.</p></div>';
    } catch (e) { cl.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; al.innerHTML = ''; }
  }
  root.addEventListener('click', async (ev) => {
    const cp = ev.target.closest('[data-copy]'); if (cp) { if (await copy(cp.dataset.copy)) toast({ title: 'Link copied', ms: 2000 }); return; }
    const rc = ev.target.closest('[data-reclaim]');
    if (rc && window.confirm('Take this payment back? You will get the full amount and pay no fee.')) {
      try { await busy(rc, () => reclaim(rc.dataset.reclaim)); toast({ title: 'Payment returned to you', body: 'No fee was charged.' }); load(); } catch (e) { toast({ title: 'Could not take it back', body: errorText(e), tone: 'bad', icon: '!' }); }
    }
  });
  document.addEventListener('dovi:notification', load);
  await load();
}
