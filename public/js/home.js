import { api } from './api.js';
import * as wallet from './wallet.js';
import { esc, usd, timeAgo } from './format.js';
import { sheet, copy, toast, errorText, busy } from './ui.js';
import { chipsHtml } from './chains.js';

export async function renderHome(root, session, { go }) {
  root.innerHTML = '<div class="hero-card"><div class="lbl">Your dollars on Base</div><div class="bal" id="bal"><span class="skeleton" style="display:inline-block;width:150px;height:44px;background:rgba(255,255,255,.15)"></span></div><div class="sub">USDC. Not a bank deposit.</div></div><div class="acts"><button class="act" data-a="send" type="button"><span class="ai" aria-hidden="true">↗</span>Send</button><button class="act" data-a="request" type="button"><span class="ai" aria-hidden="true">↙</span>Request</button><button class="act" data-a="add" type="button"><span class="ai" aria-hidden="true">＋</span>Add money</button><button class="act" data-a="receive" type="button"><span class="ai" aria-hidden="true">⌗</span>Receive</button></div><div class="chips" id="ch" aria-label="Networks"></div><h2 class="sec">Recent <a href="#activity">See all</a></h2><div class="list" id="rc"><div class="skeleton" style="height:60px"></div></div>';
  chipsHtml().then((h) => { const el = root.querySelector('#ch'); if (el) el.innerHTML = h; }).catch(() => {});
  const bal = root.querySelector('#bal');
  async function refreshBalance() {
    try { const b = await api('/api/wallet/balance?address=' + encodeURIComponent(session.address)); bal.textContent = usd(b.micro); session.balanceMicro = b.micro; }
    catch (e) { bal.textContent = '—'.replace('—', 'Unavailable'); bal.title = errorText(e); }
  }
  refreshBalance();
  api('/api/activity?limit=3').then((a) => {
    const rc = root.querySelector('#rc'); if (!rc) return;
    rc.innerHTML = a.activity.length ? a.activity.map((x) => { const inb = ['claim_received', 'receive', 'claim_returned'].includes(x.kind); const ret = x.kind === 'claim_returned'; return '<div class="item"><div class="ico' + (inb ? ' in' : '') + '" aria-hidden="true">' + (ret ? '↩' : inb ? '↙' : '↗') + '</div><div class="mid"><div class="t">' + (ret ? 'Returned to you' : inb ? 'Received' : 'Sent') + (!ret && x.counterparty ? ' to ' + esc(x.counterparty) : '') + '</div><div class="d">' + esc(timeAgo(x.createdAt)) + '</div></div><div class="amt' + (inb ? ' pos' : '') + '">' + (inb ? '+' : '-') + esc(usd(x.amountMicro).replace('-', '')) + '</div></div>'; }).join('') : '<div class="empty"><div class="big" aria-hidden="true">✉</div><h3>Send your first dollars</h3><p>Type a handle or an email. They claim it with one login.</p><button class="btn mint" data-a="send" type="button">Send dollars</button></div>';
  }).catch(() => { const rc = root.querySelector('#rc'); if (rc) rc.innerHTML = ''; });
  document.addEventListener('dovi:notification', refreshBalance);

  root.addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-a]'); if (!a) return;
    const k = a.dataset.a;
    if (k === 'send') return go('send');
    if (k === 'request') return requestSheet();
    if (k === 'receive') return receiveSheet(session);
    if (k === 'add') { try { const r = await busy(a, () => api('/api/onramp/url', { method: 'POST', body: { address: session.address } })); window.open(r.url, '_blank', 'noopener'); } catch (e) { toast({ title: 'Could not open Add money', body: errorText(e), tone: 'bad', icon: '!' }); } }
  });
}

function receiveSheet(session) {
  const s = sheet('<h2>Receive</h2><p class="hint">Share your handle so people can send to you, or use this address.</p><div class="card" style="margin-top:12px"><p class="note" style="margin-top:0">Your address on Base</p><div class="linkbox"><span id="ad">' + esc(session.address) + '</span><button class="btn sm" id="cpa" type="button">Copy</button></div><p class="note">Only send USDC on the Base network to this address. Other networks are not supported yet.</p></div>', { label: 'Receive' });
  s.el.querySelector('#cpa').addEventListener('click', async () => { if (await copy(session.address)) toast({ title: 'Address copied', ms: 2000 }); });
}

function requestSheet() {
  const s = sheet('<h2>Request money</h2><p class="hint">Ask an X handle or an email for money. They see it in DOVI.</p><form id="rf" novalidate><label class="field" for="rt">From</label><input class="input" id="rt" placeholder="@handle or email" autocapitalize="none" autocomplete="off"><label class="field" for="ra">Amount in USD</label><input class="input" id="ra" inputmode="decimal" placeholder="10.00"><label class="field" for="rn">Note (optional)</label><input class="input" id="rn" maxlength="140" placeholder="For dinner"><div id="rm" class="err" role="alert" hidden></div><button class="btn block mint" style="margin-top:14px" type="submit">Send request</button></form>', { label: 'Request money' });
  const f = s.el.querySelector('#rf'); const rm = s.el.querySelector('#rm');
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); rm.hidden = true;
    try {
      const r = await busy(f.querySelector('button'), () => api('/api/requests', { method: 'POST', body: { to: f.querySelector('#rt').value.trim(), amount: f.querySelector('#ra').value.trim(), note: f.querySelector('#rn').value.trim() } }));
      s.close(); toast({ title: 'Request sent', body: r.delivered ? r.to + ' will see it in DOVI.' : r.to + ' is not on DOVI yet, so they will not see it until they join.' });
    } catch (er) { rm.hidden = false; rm.textContent = errorText(er); }
  });
}
