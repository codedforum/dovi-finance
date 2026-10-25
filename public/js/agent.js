import { api } from './api.js?v=dev';
import { esc, usd } from './format.js?v=dev';
import { approve as approveSend, review, previewHtml, successHtml, microToDecimal } from './send.js?v=dev';
import { busy, copy, errorText, toast } from './ui.js?v=dev';

export function renderAgent(root, session) {
  root.innerHTML = '<h2 class="sec">Ask DOVI</h2><div class="chat" id="chat" aria-live="polite"><div class="bubble bot">Hi. I can check your balance, show your history, send money to an X handle or an email, and request money. I never move money until you approve it.</div></div><div class="quick"><button class="chip" type="button" data-q="how much do I have">Balance</button><button class="chip" type="button" data-q="show my history">History</button><button class="chip" type="button" data-q="send 5 to @">Send 5 to...</button></div><form class="chat-form" id="cf"><input class="input" id="ci" placeholder="Try: send 5 to @amara" autocomplete="off" aria-label="Message DOVI"><button class="btn mint" type="submit">Send</button></form>';
  const chat = root.querySelector('#chat'); const input = root.querySelector('#ci');
  setTimeout(() => { const pre = sessionStorage.getItem('dovi.ask'); if (pre) { sessionStorage.removeItem('dovi.ask'); input.value = pre; root.querySelector('#cf').requestSubmit(); } }, 0);
  const add = (cls, html) => { const d = document.createElement('div'); d.className = 'bubble ' + cls; d.innerHTML = html; chat.appendChild(d); d.scrollIntoView({ block: 'end', behavior: 'smooth' }); return d; };
  root.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => { input.value = b.dataset.q; input.focus(); if (!b.dataset.q.endsWith('@')) root.querySelector('#cf').requestSubmit(); }));
  root.querySelector('#cf').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = input.value.trim(); if (!text) return;
    input.value = ''; add('me', esc(text));
    const thinking = add('bot', '<span class="skeleton" style="display:inline-block;width:80px;height:14px"></span>');
    try {
      const r = await api('/api/agent', { method: 'POST', body: { text } });
      if (!r.ok) { thinking.innerHTML = esc(r.message || 'I could not do that.'); return; }
      if (r.intent === 'balance') {
        const { address } = session;
        const b = await api('/api/wallet/balance?address=' + encodeURIComponent(address));
        thinking.innerHTML = 'You have <b>' + esc(usd(b.micro)) + '</b> on Base.'; return;
      }
      if (r.intent === 'history') { thinking.innerHTML = r.activity.length ? 'Your latest activity:<br>' + r.activity.slice(0, 5).map((a) => esc(a.kind.replace('_', ' ')) + ' ' + esc(usd(a.amountMicro))).join('<br>') : 'No activity yet.'; return; }
      if (r.intent === 'claim') { thinking.innerHTML = esc(r.message); return; }
      thinking.innerHTML = 'Here is what I would do. Check it, then approve.' + previewHtml({ mode: 'claim', draft: { to: r.preview.lines[0].value, preview: { lines: r.preview.lines.slice(1), note: r.preview.note || '' } } }) + (r.preview.warning ? '<div class="warn">' + esc(r.preview.warning) + '</div>' : '') + '<div style="display:flex;gap:8px;margin-top:10px"><button class="btn sm mint" data-ap type="button">Approve</button><button class="btn sm ghost" data-no type="button">Cancel</button></div>';
      thinking.querySelector('[data-no]').addEventListener('click', () => { thinking.innerHTML = 'Okay, cancelled.'; });
      thinking.querySelector('[data-ap]').addEventListener('click', async (e) => {
        const apBtn = e.currentTarget;
        try {
          const a = await api('/api/agent/' + r.intentId + '/approve', { method: 'POST', body: {} });
          if (!a.ok) { thinking.innerHTML = esc(a.message); return; }
          if (a.action.type === 'create_request') { await api('/api/requests', { method: 'POST', body: { to: a.action.label, amount: microToDecimal(a.action.amountMicro), note: a.action.note } }); thinking.innerHTML = 'Request sent to ' + esc(a.action.label) + '.'; return; }
          const rv = await review({ to: a.action.label, amount: microToDecimal(a.action.amountMicro), note: a.action.note }, session);
          const res = await busy(apBtn, () => approveSend(rv, session));
          thinking.innerHTML = successHtml(res);
          const cp = thinking.querySelector('#cp'); if (cp) cp.addEventListener('click', async () => { if (await copy(res.link)) toast({ title: 'Link copied', ms: 2000 }); });
        } catch (er) { thinking.innerHTML = '<span class="err">' + esc(errorText(er)) + '</span>'; }
      });
    } catch (e) { thinking.innerHTML = '<span class="err">' + esc(errorText(e)) + '</span>'; }
  });
}
