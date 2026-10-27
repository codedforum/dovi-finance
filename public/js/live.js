import { api } from './api.js?v=dev';
import { esc, usd, fmtDateTime } from './format.js?v=dev';
import { $ } from './ui.js?v=dev';

const view = $('#view');
function dur(sec) { if (sec == null) return 'Not enough data yet'; if (sec < 90) return sec + ' seconds'; if (sec < 5400) return Math.round(sec / 60) + ' minutes'; return Math.round(sec / 360) / 10 + ' hours'; }
function tile(label, value, source, cls) { return '<div class="stat ' + cls + '"><small>' + esc(label) + '</small><b>' + esc(value) + '</b><span>' + esc(source) + '</span></div>'; }

async function main() {
  let d;
  try { d = await api('/api/public/stats'); } catch { view.innerHTML = '<div class="card paycard"><div class="pay-gone"><h2>Numbers are not available right now</h2><p>Please try again in a minute.</p></div></div>'; return; }
  const p = d.payments;
  view.innerHTML = '<div class="card paycard"><div class="proof-top"><span class="chip ' + (d.testnet ? 'test' : 'live') + '">' + esc(d.network) + (d.testnet ? ', test network' : '') + '</span><span class="proof-st done">Live</span></div><small class="proof-k">DOVI so far</small><h1 class="live-h">Real counts, with the source under each one</h1>'
    + '<div class="stats" style="grid-template-columns:1fr 1fr">'
    + tile('Payments sent', String(p.sent), 'Rows in the claims table', 't-mint')
    + tile('Total sent', usd(d.payments.totalMicro), 'Sum of those payments, USDC', 't-blue')
    + tile('Claimed', String(p.claimed), 'Payments a recipient claimed', 't-gold')
    + tile('Taken back', String(p.returned), 'Returned to the sender, no fee', 't-lilac')
    + tile('Claim rate', d.claimRatePct == null ? 'Too few yet' : d.claimRatePct + '%', 'Claimed out of claimed plus taken back, shown from 3 payments', 't-mint')
    + tile('Handles paid', String(d.handlesPaid), 'Different people who claimed', 't-blue')
    + tile('Time to claim', dur(d.avgClaimSeconds), 'Average from sent to claimed', 't-gold')
    + tile('Waiting now', String(p.waiting), 'Not claimed yet', 't-lilac')
    + tile('Accounts', String(d.accounts), 'DOVI accounts created', 't-mint')
    + tile('On the waitlist', String(d.waitlist), 'People who joined with X', 't-blue')
    + '</div><p class="note">' + (d.testnet ? 'This is the test network, so no real money moved. ' : '') + 'Counts come straight from the DOVI server and refresh every minute. Updated ' + esc(fmtDateTime(d.generatedAt)) + (d.since ? ', first payment ' + esc(fmtDateTime(d.since)) : '') + '. Each payment can be checked on the block explorer from its receipt link.</p><a class="btn block mint" href="https://dovi.finance/">Pay anyone by handle with DOVI</a></div>';
}
main().catch(() => { view.innerHTML = '<p class="err">Something went wrong.</p>'; });
