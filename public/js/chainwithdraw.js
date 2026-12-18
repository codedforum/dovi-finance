import { api } from './api.js?v=dbf246e27a';
import { esc, usd, validAmount } from './format.js?v=dbf246e27a';
import { sheet, busy, copy, errorText, toast } from './ui.js?v=dbf246e27a';
import { linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=dbf246e27a';

const short = (a) => a.slice(0, 6) + '…' + a.slice(-4);

export async function openChainWithdraw(session, { onDone = null } = {}) {
  const iopt = await api('/api/intents/options').catch(() => null);
  if (!iopt || !iopt.enabled) { toast({ title: 'Cross-chain withdrawals are not on yet', ms: 3000 }); return; }
  const chains = (iopt.chains || []).filter((c) => c.id !== 'base' && c.assetId);
  if (!chains.length) { toast({ title: 'No chains are open right now', ms: 3000 }); return; }
  let chain = chains[0].id;
  let amount = '25';
  const s = sheet('<div class="rv"><div class="skeleton" style="height:220px"></div></div>', { label: 'Withdraw to another chain' });
  const chips = () => chains.map((c) => '<button type="button" class="chip pc" data-c="' + esc(c.id) + '" aria-pressed="' + (c.id === chain) + '">' + esc(c.name) + '</button>').join('');
  function form() {
    s.set('<div class="rv am"><h2>Withdraw to another chain</h2><p class="hint">Send USDC from your DOVI account to a wallet on another chain. We quote it first and show the exact amount they receive.</p>'
      + '<div class="am-chips" id="cc">' + chips() + '</div>'
      + '<label class="field" for="ct">Destination address</label><input class="input mono" id="ct" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="Address on the selected chain">'
      + '<label class="field" for="ca">Amount</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="ca" inputmode="decimal" autocomplete="off" value="' + esc(amount) + '" aria-label="Amount in USD"></div>'
      + '<div id="am-err" class="err" role="alert" hidden></div>'
      + '<button class="btn block mint" id="cgo" type="button">Review withdrawal</button>'
      + '<button class="btn block ghost" id="ccl" type="button" style="margin-top:8px">Cancel</button></div>');
    s.el.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', () => { chain = b.dataset.c; s.el.querySelectorAll('.pc').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.c === chain))); }));
    s.el.querySelector('#ca').addEventListener('input', (e) => { amount = e.target.value.trim(); });
    s.el.querySelector('#ccl').addEventListener('click', s.close);
    s.el.querySelector('#cgo').addEventListener('click', review);
  }
  async function review(ev) {
    const err = s.el.querySelector('#am-err'); err.hidden = true;
    const to = s.el.querySelector('#ct').value.trim();
    if (!to) { err.hidden = false; err.textContent = 'Enter the destination address.'; return; }
    if (!validAmount(amount)) { err.hidden = false; err.textContent = 'Enter an amount like 5 or 5.50.'; return; }
    let p;
    try { p = await busy(ev && ev.currentTarget, () => api('/api/intents/withdraw', { method: 'POST', body: { chain, to, amount } })); }
    catch (e) { if (e && e.code === 'pin_cancelled') return; err.hidden = false; err.textContent = errorText(e); return; }
    const lines = [
      { label: 'To', value: short(p.recipient || to) },
      { label: 'Chain', value: chain },
      { label: 'You send', value: usd(p.amountIn) },
      { label: 'Network fee', value: '$0.00' },
      { label: 'They receive', value: usd(p.receive || p.expectedOut || p.amountIn) },
    ];
    s.set('<div class="rv"><h2>Review withdrawal</h2>' + linesHtml(lines) + '<p class="note">One-time address. If the transfer fails, the USDC returns to your DOVI account.</p><div class="rv-actions"><button class="btn block mint lg" id="go" type="button">Withdraw ' + esc(usd(p.amountIn)) + '</button><button class="btn block ghost" id="cancel" type="button">Cancel</button></div></div>');
    s.el.querySelector('#cancel').addEventListener('click', s.close);
    s.el.querySelector('#go').addEventListener('click', run);
    async function run() {
      const steps = [['send', 'Sending from your DOVI account'], ['confirm', 'Waiting for the rail'], ['done', 'Arrived on ' + chain]];
      s.set('<div class="rv"><h2>Withdrawing</h2>' + stepsHtml(steps, 'NEAR Intents') + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
      const step = stepper(s.el); s.lock(true);
      let last = 'send';
      let submitted = false;
      try {
        await sendAndConfirm({
          txs: [p.tx],
          confirm: async (txHash) => {
            if (txHash && !submitted) {
              submitted = true;
              await api('/api/intents/' + p.id + '/submit', { method: 'POST', body: { txHash } }).catch(() => {});
            }
            const cur = await api('/api/intents/' + p.id);
            if (cur.status === 'success') return cur;
            if (['refunded', 'failed', 'incomplete'].includes(cur.status)) throw new Error('The rail could not finish. The USDC returns to your DOVI account.');
            return undefined;
          },
          onStep: (i, st, t) => { last = i; step(i, st, t); },
        });
        s.lock(false);
        okSheet(s, { title: 'Withdrawal sent', body: esc(usd(p.receive || p.expectedOut || p.amountIn)) + ' is on its way to ' + esc(short(to)) + ' on ' + esc(chain) + '.' });
        s.el.querySelector('#dn').addEventListener('click', s.close);
        if (onDone) onDone();
      } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, e, last === 'send' ? run : null, s.close); }
    }
  }
  form();
}
