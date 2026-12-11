import { api } from './api.js?v=22c82d45fc';
import { esc, usd, fmtDateTime } from './format.js?v=22c82d45fc';
import { $ } from './ui.js?v=22c82d45fc';

const view = $('#view');
function dur(sec) { if (sec == null) return 'Not enough data yet'; if (sec < 90) return sec + ' seconds'; if (sec < 5400) return Math.round(sec / 60) + ' minutes'; return Math.round(sec / 360) / 10 + ' hours'; }
function num(v) { if (v == null || v === '') return 0; const n = Number(v); return Number.isFinite(n) ? n : 0; }
function tile(label, value, source, cls) { return '<div class="stat ' + cls + '"><small>' + esc(label) + '</small><b>' + esc(value) + '</b><span>' + esc(source) + '</span></div>'; }

async function main() {
  let d;
  try { d = await api('/api/public/stats'); } catch { view.innerHTML = '<div class="card paycard"><div class="pay-gone"><h2>Numbers are not available right now</h2><p>Please try again in a minute.</p></div></div>'; return; }
  const p = d.payments || {};
  const syncing = d.syncing === true;
  const sent = syncing ? 0 : num(p.sent);
  const claimed = syncing ? 0 : num(p.claimed);
  const returned = syncing ? 0 : num(p.returned);
  const waiting = syncing ? 0 : num(p.waiting);
  const totalMicro = syncing ? 0 : num(p.totalMicro);
  const handles = syncing ? 0 : num(d.handlesPaid);
  const accounts = syncing ? 0 : num(d.accounts);
  const contractLink = d.contract && d.explorerAddress
    ? ' <a href="' + esc(String(d.explorerAddress) + String(d.contract)) + '" target="_blank" rel="noopener">Check the escrow contract on Basescan</a>.'
    : '';
  view.innerHTML = '<div class="card paycard"><div class="proof-top"><span class="chip ' + (d.testnet ? 'test' : 'live') + '">' + esc(d.network) + (d.testnet ? ', test network' : '') + '</span><span class="proof-st done">Live</span></div><small class="proof-k">DOVI so far</small><h1 class="live-h">Real counts, with the source under each one</h1>'
    + '<div style="margin:14px 0 18px;border-radius:18px;overflow:hidden;border:1px solid var(--line);background:var(--white)"><picture><source srcset="/brand/proof-onchain.avif" type="image/avif"><img src="/brand/proof-onchain.webp" alt="On chain escrow verification illustration in dark green 3d glass" width="1600" height="905" loading="lazy" decoding="async" style="display:block;width:100%;max-width:100%;height:auto;border-radius:18px"></picture></div>'
    + '<div class="stats" style="grid-template-columns:1fr 1fr">'
    + tile('Payments sent', String(sent), 'Payments created on the escrow contract', 't-mint')
    + tile('Total sent', usd(totalMicro), 'Sum of those payments, USDC', 't-blue')
    + tile('Claimed', String(claimed), 'Claimed on chain by the recipient', 't-gold')
    + tile('Taken back', String(returned), 'Returned on chain to the sender, no fee', 't-lilac')
    + tile('Claim rate', syncing || d.claimRatePct == null ? 'Too few yet' : d.claimRatePct + '%', 'Claimed out of claimed plus taken back, shown from 3 payments', 't-mint')
    + tile('Handles paid', String(handles), 'DOVI accounts that claimed', 't-blue')
    + tile('Time to claim', dur(syncing ? null : d.avgClaimSeconds), 'Average from sent to claimed', 't-gold')
    + tile('Waiting now', String(waiting), 'Still held in escrow', 't-lilac')
    + tile('Accounts', String(accounts), 'DOVI accounts created', 't-mint')
    + tile('Stock trades', String(syncing ? 0 : num((d.stock || {}).trades)), 'Buys and sells booked from the chain', 't-blue')
    + tile('Stock volume', usd(syncing ? 0 : Math.round(num((d.stock || {}).volumeMicro) / 10000) * 10000), 'Notional of those trades, USDC', 't-gold')
    + tile('Stocks offered', String(syncing ? 0 : num(d.stocksOffered)), 'Tokenized stocks enabled on Base', 't-lilac')
    + tile('Stock claims', String(syncing ? 0 : num((d.stock || {}).claimsSent)), 'Shares sent to a handle or email', 't-mint')
    + '</div><p class="note">' + (syncing ? 'Counting Base mainnet payments from the escrow contract. Numbers appear when indexing catches up. ' : '') + (d.testnet ? 'This is the test network, so no real money moved. ' : '') + 'Payment counts come from the escrow contract events and refresh every minute. Updated ' + esc(fmtDateTime(d.generatedAt)) + (!syncing && d.since ? ', first payment ' + esc(fmtDateTime(d.since)) : '') + '.' + contractLink + '</p><a class="btn block mint" href="https://dovi.finance/">Pay anyone by handle with DOVI</a></div>';
  const netEl = document.getElementById('net');
  if (netEl) { netEl.lastChild.textContent = d.testnet ? 'Test network' : 'Base'; netEl.classList.toggle('test', !!d.testnet); }
}
main().catch(() => { view.innerHTML = '<p class="err">Something went wrong.</p>'; });
