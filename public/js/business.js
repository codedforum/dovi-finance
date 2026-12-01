import { icon, iconTile } from './icons.js?v=a94284768e';
import { esc } from './format.js?v=a94284768e';
import { loadWorkspace } from './workspace.js?v=a94284768e';

export async function renderBusiness(root, session, { go }) {
  let ws = null;
  try { ws = await loadWorkspace(); } catch { /* workspace is optional */ }
  const name = (ws && ws.name) || 'Your business';
  const plan = (ws && ws.kind === 'business') || session.user && session.user.workspace === 'business' ? 'Business workspace' : 'Personal workspace';
  root.innerHTML = [
    '<div class="hub stagger">',
    '<div class="hub-head"><div><span class="kick">Business</span><h1>Pay a team, bill a client.</h1><p>One USDC balance funds payroll runs, invoices and one-off batches.</p></div><button class="btn sm ghost" data-a="workspace" type="button">' + esc(name) + '</button></div>',
    '<section class="illus"><img src="/brand/art-withdraw.webp" alt="" width="1200" height="800" loading="lazy" decoding="async"><div class="cap"><b>One balance runs the business.</b><small>Payroll, invoices and books settle from the same dollars.</small></div></section>',
    '<div class="destgrid">',
    '<button class="dest wide ink" data-a="payroll" type="button">' + iconTile('users') + '<span class="grow"><b>Payroll</b><small>One transfer funds up to 100 bank transfers. Each person settles or refunds on their own.</small><span class="meta" style="margin-top:8px"><span class="chip">Bulk</span><span class="chip">Naira</span></span></span><span class="end">' + icon('up', 18) + '</span></button>',
    '<button class="dest" data-a="invoices" type="button">' + iconTile('doc', 'gold') + '<b>Invoices</b><small>Send, get paid in dollars, download the PDF.</small></button>',
    '<button class="dest" data-a="batch" type="button">' + iconTile('send', 'lilac') + '<b>Pay many people</b><small>A list of handles or emails, one confirmation.</small></button>',
    '<button class="dest" data-a="links" type="button">' + iconTile('link', 'blue') + '<b>Payment links</b><small>Your pay-me link and reusable ones.</small></button>',
    '<button class="dest" data-a="autopay" type="button">' + iconTile('spark', 'gold') + '<b>Pay from X</b><small>A tweet becomes a payment, you approve the preview.</small></button>',
    '<button class="dest" data-a="pots" type="button">' + iconTile('shield') + '<b>Pots</b><small>Ring-fence tax or float without a second account.</small></button>',
    '<button class="dest" data-a="keys" type="button">' + iconTile('key', 'ink') + '<b>Developer console</b><small>Keys, webhooks, books, API quick start.</small></button>',
    '</div>',
    '<div class="split">',
    '<div><h2 class="sec">How a payroll run works</h2><div class="listcard"><div class="hrow"><span class="itile t-gold">1</span><span class="grow"><b>Upload the list</b><small>Name, bank, account number, amount. We check every name.</small></span></div><div class="hrow"><span class="itile t-lilac">2</span><span class="grow"><b>Approve once</b><small>One USDC transfer covers the whole run plus the fee.</small></span></div><div class="hrow"><span class="itile t-blue">3</span><span class="grow"><b>Settle or refund</b><small>Each person lands on their own. Failures come back to your balance.</small></span></div></div>',
    '<h2 class="sec">Books without a spreadsheet</h2><div class="listcard"><button class="hrow" data-a="keys" type="button">' + iconTile('chart', 'blue') + '<span class="grow"><b>Trial balance and P and L</b><small>Every payout and invoice posts itself.</small></span><span class="end">' + icon('up', 16) + '</span></button><div class="hrow">' + iconTile('shield', 'gold') + '<span class="grow"><b>Webhook outbox</b><small>Retries, attempt history, replay, auto off after 10 failures.</small></span></div><div class="hrow">' + iconTile('key') + '<span class="grow"><b>Developer keys</b><small>Scoped keys with a per key rate limit and call log.</small></span></div></div></div>',
    '<div class="side"><h2 class="sec">Workspace</h2><div class="card" style="padding:16px"><b style="display:block;font-family:var(--serif);font-size:22px;letter-spacing:-.02em">' + esc(name) + '</b><p class="hint" style="margin:2px 0 12px">' + esc(plan) + '</p><button class="btn ghost block" data-a="workspace" type="button">Switch workspace</button></div><h2 class="sec">Naira test mode</h2><div class="card" style="padding:14px"><p class="hint" style="margin:0">Payroll, invoices and books run on Base. Naira bank payouts run in test mode until the live rail key is enabled.</p></div></div>',
    '</div>',
    '</div>'
  ].join('');

  root.addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-a]'); if (!a) return;
    const k = a.dataset.a;
    if (k === 'workspace') return go('account');
    return go(k);
  });
}
