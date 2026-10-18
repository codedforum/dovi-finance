import { api, until } from './api.js';
import * as wallet from './wallet.js';
import { signInSheet } from './signin.js';
import { esc, usd, inTime } from './format.js';
import { busy, errorText, $ } from './ui.js';

const id = (location.pathname.match(/\/claim\/(0x[0-9a-f]{64})/) || [])[1];
const view = $('#view');

function card(inner) { view.innerHTML = '<div class="card claim-card">' + inner + '</div><p class="note" style="text-align:center">DOVI never asks for your password or a seed phrase. Payments are held safely until the right person claims them.</p>'; }

async function main() {
  if (!id) return card('<h2>Link not valid</h2><p>This payment link is not valid. Ask the sender to send it again.</p>');
  let c;
  try { c = await api('/api/claims/' + id); } catch (e) { return card('<h2>Payment not found</h2><p>' + esc(e.message) + '</p><a class="btn" href="/">Go to DOVI</a>'); }
  const amt = usd(c.amountMicro);
  if (c.status === 'pending') return card('<div class="from">' + esc(c.from) + ' is sending you</div><div class="amt">' + esc(amt) + '</div><p>This payment is not ready yet. Check back in a minute.</p>');
  if (c.status === 'claimed') return card('<h2>Already claimed</h2><p>This payment of ' + esc(amt) + ' was claimed. If that was you, open DOVI to see it.</p><a class="btn mint" href="/app">Open DOVI</a>');
  if (c.status === 'returned') return card('<h2>Payment returned</h2><p>The sender took this payment back.</p>');
  if (c.status === 'expired') return card('<h2>This payment expired</h2><p>It was not claimed in time. The sender can take it back, or send it again.</p>');
  const forX = c.kind === 'x';
  card('<div class="from">' + esc(c.from) + ' sent you</div><div class="amt">' + esc(amt) + '</div><p>For <b>' + esc(c.to) + '</b>. ' + esc(inTime(c.expiry)) + '.</p>' + (c.note ? '<p class="note">"' + esc(c.note) + '"</p>' : '') + '<button class="btn block mint" id="cl" type="button">Claim ' + esc(amt) + '</button><p class="hint">' + (forX ? 'Sign in as ' + esc(c.to) + ' on X to claim.' : 'Sign in with ' + esc(c.to) + ' to claim.') + '</p><div id="m" class="err" role="alert" hidden></div>');
  const msg = $('#m');
  $('#cl').addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    msg.hidden = true;
    try {
      let me = null;
      if ((await api('/api/auth/me')).identity) me = await api('/api/me');
      if (!me) { const ok = await signInSheet({ title: 'Sign in to claim', lead: forX ? 'Use the X account ' + c.to + '.' : 'Use the email ' + c.to + '.', next: '/claim/' + id }); if (!ok) return; me = await api('/api/me'); }
      await busy(btn, async () => {
        await wallet.start();
        const address = await wallet.address();
        await api('/api/me/address', { method: 'POST', body: { address } });
        const p = await api('/api/claims/' + id + '/prepare-claim', { method: 'POST', body: { address } });
        await wallet.sendCalls([{ to: p.tx.to, data: p.tx.data }]);
        await until(() => api('/api/claims/' + id + '/claimed', { method: 'POST', body: {} }), { tries: 40, delay: 2000 });
      });
      card('<div class="tick" style="width:72px;height:72px;border-radius:50%;background:rgba(36,228,125,.2);color:var(--green-d);display:grid;place-items:center;margin:0 auto 12px;font-size:36px" aria-hidden="true">✓</div><h2>You got ' + esc(amt) + '</h2><p>It is in your new DOVI account. No wallet to install and no seed phrase.</p><a class="btn mint" href="/app">Open DOVI</a>');
    } catch (e) { msg.hidden = false; msg.textContent = errorText(e); }
  });
}
main().catch((e) => card('<h2>Something went wrong</h2><p>' + esc(errorText(e)) + '</p>'));
