import { api, idem, until } from './api.js';
import * as wallet from './wallet.js';
import { esc, usd, validAmount } from './format.js';
import { busy, copy, errorText, toast } from './ui.js';

export function microToDecimal(micro) {
  const m = BigInt(micro); const w = m / 1000000n; const f = String(m % 1000000n).padStart(6, '0').replace(/0+$/, '');
  return f ? w + '.' + f : String(w);
}

export async function review({ to, amount, note }, session) {
  const address = session.address;
  const prep = await api('/api/send/prepare', { method: 'POST', body: { to, amount, address } });
  if (prep.mode === 'direct') return { mode: 'direct', prep, to, amount };
  const draft = await api('/api/claims/draft', { method: 'POST', body: { to, amount, note, address, idempotencyKey: idem() } });
  return { mode: 'claim', draft, to, amount };
}

export async function approve(r, session) {
  if (r.mode === 'direct') {
    await wallet.sendCalls([{ to: r.prep.tx.to, data: r.prep.tx.data }]);
    await until(() => api('/api/send/confirmed', { method: 'POST', body: { address: session.address, to: r.prep.to, amount: microToDecimal(r.prep.amountMicro), label: r.prep.target.label } }), { tries: 40, delay: 2000 });
    return { mode: 'direct', label: r.prep.target.label, amountMicro: r.prep.amountMicro };
  }
  await wallet.sendCalls(r.draft.txs.map((t) => ({ to: t.to, data: t.data })));
  const v = await until(() => api('/api/claims/' + r.draft.claimId + '/funded', { method: 'POST', body: {} }), { tries: 40, delay: 2000 });
  return { mode: 'claim', link: r.draft.link, label: r.draft.to, amountMicro: r.draft.amountMicro, claimId: v.claimId };
}

export function previewHtml(r) {
  const lines = (r.mode === 'direct' ? r.prep.preview.lines : r.draft.preview.lines);
  const note = r.mode === 'direct' ? r.prep.preview.note : r.draft.preview.note;
  const to = r.mode === 'direct' ? r.prep.target.label : r.draft.to;
  return '<div class="card"><div class="rows"><div class="r"><span>To</span><b>' + esc(to) + '</b></div>' + lines.map((l, i) => '<div class="r' + (i === lines.length - 1 ? ' total' : '') + '"><span>' + esc(l.label) + '</span><b>' + esc(l.value) + '</b></div>').join('') + '</div><p class="note">' + esc(note) + '</p></div>';
}

export function successHtml(res) {
  if (res.mode === 'direct') return '<div class="success"><div class="tick" aria-hidden="true">✓</div><h2>Sent</h2><p>' + esc(usd(res.amountMicro)) + ' is on its way to ' + esc(res.label) + '.</p></div>';
  const text = 'I sent you ' + usd(res.amountMicro) + ' on DOVI. Claim it with one login: ' + res.link;
  return '<div class="success"><div class="tick" aria-hidden="true">✓</div><h2>Ready to claim</h2><p>' + esc(usd(res.amountMicro)) + ' is waiting for ' + esc(res.label) + '. Send them this link.</p><div class="linkbox"><span id="lk">' + esc(res.link) + '</span><button class="btn sm" id="cp" type="button">Copy</button></div><a class="btn block mint" target="_blank" rel="noopener" href="https://twitter.com/intent/tweet?text=' + encodeURIComponent(text) + '">Share on X</a><p class="note">If they do not claim it in time, you can take it back from Activity. No fee is charged then.</p></div>';
}

export function renderSend(root, session, { onDone } = {}) {
  root.innerHTML = '<h2 class="sec">Send dollars</h2><form class="card" id="sf" novalidate><label class="field" for="to" style="margin-top:0">To</label><input class="input" id="to" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="@handle or email"><p class="hint">They do not need a wallet. They sign in and claim it.</p><label class="field" for="am">Amount in USD</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="am" inputmode="decimal" autocomplete="off" placeholder="5.00"></div><label class="field" for="nt">Note (optional)</label><input class="input" id="nt" maxlength="140" placeholder="For lunch"><div id="msg" class="err" role="alert" hidden></div><button class="btn block mint" type="submit" style="margin-top:16px">Review</button></form><div id="rv"></div>';
  const form = root.querySelector('#sf'); const msg = root.querySelector('#msg'); const rv = root.querySelector('#rv');
  const fail = (e) => { msg.hidden = false; msg.textContent = errorText(e); };
  form.addEventListener('submit', async (ev) => {
    ev.preventDefault(); msg.hidden = true; rv.innerHTML = '';
    const to = form.querySelector('#to').value.trim(); const amount = form.querySelector('#am').value.trim(); const note = form.querySelector('#nt').value.trim();
    if (!to) return fail(new Error('Enter an X handle or an email.'));
    if (!validAmount(amount)) return fail(new Error('Enter an amount like 5 or 5.50.'));
    try {
      const r = await busy(form.querySelector('button'), () => review({ to, amount, note }, session));
      rv.innerHTML = '<h2 class="sec">Review</h2>' + previewHtml(r) + '<button class="btn block mint" id="go" type="button" style="margin-top:14px">Approve and send</button><button class="btn block ghost" id="cancel" type="button" style="margin-top:10px">Cancel</button>';
      rv.querySelector('#cancel').addEventListener('click', () => { rv.innerHTML = ''; });
      rv.querySelector('#go').addEventListener('click', async (e) => {
        try {
          const res = await busy(e.currentTarget, () => approve(r, session));
          root.innerHTML = successHtml(res) + '<button class="btn block ghost" id="again" type="button" style="margin-top:12px">Send another</button>';
          const cp = root.querySelector('#cp'); if (cp) cp.addEventListener('click', async () => { if (await copy(res.link)) toast({ title: 'Link copied', icon: '✓', ms: 2000 }); });
          root.querySelector('#again').addEventListener('click', () => renderSend(root, session, { onDone }));
          if (onDone) onDone();
        } catch (er) { fail(er); }
      });
    } catch (e) { fail(e); }
  });
}
