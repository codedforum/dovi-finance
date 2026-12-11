import { api } from './api.js?v=22c82d45fc';
import { usd, esc } from './format.js?v=22c82d45fc';
import { icon, iconTile } from './icons.js?v=22c82d45fc';
import { openAddMoney } from './addmoney.js?v=22c82d45fc';
import { nairaOptions, openNairaSell } from './naira.js?v=22c82d45fc';
import { toast } from './ui.js?v=22c82d45fc';

function statUsd(v) {
  try {
    if (typeof v === 'bigint') return usd(v);
    if (v == null || v === '') return '$0.00';
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) return '$0.00';
      return usd(BigInt(Math.trunc(v)));
    }
    const s = String(v).trim();
    if (!/^-?\d+$/.test(s)) return '$0.00';
    return usd(BigInt(s));
  } catch {
    return '$0.00';
  }
}

function nairaAmt(v) {
  try {
    const n = typeof v === 'bigint' ? Number(v) : Number(v);
    const safe = Number.isFinite(n) ? Math.round(n) : 0;
    return '₦' + safe.toLocaleString('en-NG');
  } catch {
    return '₦0';
  }
}

export async function renderMoney(root, session, { go }) {
  root.innerHTML = [
    '<div class="hub stagger">',
    '<div class="hub-head"><div><span class="kick">Money</span><h1>Move it, hold it, cash it out.</h1><p>Dollars on Base, naira in your bank, one balance to watch.</p></div></div>',
    '<section class="ratecard" id="rate" aria-label="Naira rate"><span class="itile t-ink">' + icon('bounce', 20) + '</span><div class="grow"><small>Naira right now</small><b id="rv">Checking</b></div><span class="chip live" id="rchip"><span class="pulse-dot"></span>Live</span></section>',
    '<section class="illus"><img src="/brand/naira-cashout.webp" alt="" width="1200" height="800" loading="lazy" decoding="async"><div class="cap"><b>Dollars in, naira out.</b><small>Rate shown before you confirm. Most banks land the same hour.</small></div></section>',
    '<div class="destgrid">',
    '<button class="dest" data-a="add" type="button">' + iconTile('plus') + '<b>Receive</b><small>From naira or crypto.</small><span class="meta"><span class="chip soon">Instant</span></span></button>',
    '<button class="dest" data-a="withdraw" type="button">' + iconTile('wallet', 'gold') + '<b>Withdraw</b><small>Send to any Base wallet you control.</small></button>',
    '<button class="dest" data-a="cashout" type="button">' + iconTile('bank', 'lilac') + '<b>Cash out to naira</b><small>253 Nigerian banks, to your own account.</small><span class="meta"><span class="chip">1% fee</span><span class="chip soon" id="ngst" hidden>Test mode</span></span></button>',
    '<button class="dest" data-a="cards" type="button">' + iconTile('wallet', 'blue') + '<b>Cards</b><small>Dollar cards that spend from your card balance.</small><span class="meta"><span class="chip soon">New</span></span></button>',
    '<button class="dest" data-a="pots" type="button">' + iconTile('shield', 'blue') + '<b>Pots</b><small>Set money aside without losing the balance.</small></button>',
    '<button class="dest" data-a="statements" type="button">' + iconTile('doc', 'ink') + '<b>Statements</b><small>Download a record for any month.</small></button>',
    '<button class="dest" data-a="activity" type="button">' + iconTile('clock') + '<b>Activity</b><small>Every send, claim, return and cashout.</small></button>',
    '</div>',
    '<div class="split">',
    '<div><h2 class="sec">This month</h2><div class="statrow" id="mstats"><div class="st"><small>In</small><b id="sin">$0.00</b></div><div class="st"><small>Out</small><b id="sout">$0.00</b></div><div class="st"><small>Naira</small><b id="sngn">₦0</b></div></div>',
    '<h2 class="sec">Cashout, step by step</h2><div class="listcard"><button class="hrow" data-a="cashout" type="button">' + iconTile('bank', 'lilac') + '<span class="grow"><b>Pick a bank, get it next</b><small>Name check before you confirm, no typing an account number twice.</small></span><span class="end">' + icon('up', 16) + '</span></button><div class="hrow">' + iconTile('shield', 'blue') + '<span class="grow"><b>Rate locked for 15 minutes</b><small>You see naira before your dollars move.</small></span></div><div class="hrow">' + iconTile('clock', 'gold') + '<span class="grow"><b>Lands in minutes</b><small>Most banks settle the same hour. Failures refund to this balance.</small></span></div></div></div>',
    '<div class="side"><h2 class="sec">Balance</h2><div class="hero-card hero-card--pro" style="padding:18px"><div class="hc-aurora" aria-hidden="true"></div><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Your dollars</span><div class="bal" id="mb" style="font-size:38px;margin:10px 0 4px"><span class="bal-cur">$</span><span class="bal-w">0</span><span class="bal-f">.00</span></div><p class="sub" id="mn" style="margin:0">USDC on Base</p><button class="btn mint block" data-a="add" type="button" style="margin-top:14px;position:relative;z-index:1">Receive & add money</button></div>' + '<h2 class="sec">Tip</h2><div class="card" style="padding:14px"><b style="font-size:14px">Send by handle</b><p class="hint" style="margin:4px 0 10px">The fastest way to pay someone. They do not need a wallet, only a login.</p><button class="btn ghost block" data-a="send" type="button">Send dollars</button></div></div>',
    '</div>',
    '</div>'
  ].join('');

  root.addEventListener('click', async (ev) => {
    const a = ev.target.closest('[data-a]'); if (!a) return;
    const k = a.dataset.a;
    if (k === 'send') return go('send');
    if (k === 'activity') return go('activity');
    if (k === 'withdraw') return go('withdraw');
    if (k === 'pots') return go('pots');
    if (k === 'cards') return go('cards');
    if (k === 'statements') return go('statements');
    if (k === 'add') return openAddMoney(session, { onDone: () => load() });
    if (k === 'cashout') {
      const o = await nairaOptions();
      if (!o) return toast({ title: 'Cashout is resting', body: 'The naira rail is not configured on this network yet.', tone: 'warn', icon: '!' });
      return openNairaSell(session, o, { onDone: () => load() });
    }
  });

  let fx = null;
  async function load() {
    if (!session.address) return;
    try {
      const b = await api('/api/wallet/balance?address=' + encodeURIComponent(session.address));
      session.balanceMicro = b.micro;
      const el = root.querySelector('#mb');
      if (el) {
        const n = Number(b.micro || 0) / 1e6;
        const s = (Number.isFinite(n) ? Math.max(0, n) : 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        const [w, f = '00'] = s.split('.');
        el.innerHTML = '<span class="bal-cur">$</span><span class="bal-w">' + w + '</span><span class="bal-f">.' + f + '</span>';
      }
    }
    catch { /* the balance is refreshed on the next visit */ }
    try {
      const a = await api('/api/activity?limit=100'); const rows = a.activity || [];
      const month = new Date().getUTCMonth(); const year = new Date().getUTCFullYear();
      let inc = 0; let out = 0;
      for (const x of rows) { const d = new Date(x.createdAt); if (d.getUTCMonth() !== month || d.getUTCFullYear() !== year) continue; if (['claim_received', 'receive', 'topup'].includes(x.kind)) inc += Number(x.amountMicro) || 0; else if (['send', 'claim_sent', 'withdraw', 'cashout'].includes(x.kind)) out += Number(x.amountMicro) || 0; }
      const si = root.querySelector('#sin'); const so = root.querySelector('#sout'); const sn = root.querySelector('#sngn');
      if (si) si.textContent = statUsd(inc);
      if (so) so.textContent = statUsd(out);
      if (sn) {
        const rate = fx && fx.available ? Number(fx.rate) : NaN;
        const micro = session ? session.balanceMicro : null;
        const base = typeof micro === 'bigint' ? Number(micro) : Number(micro);
        sn.textContent = Number.isFinite(rate) && Number.isFinite(base) ? nairaAmt((base / 1e6) * rate) : nairaAmt(0);
      }
    } catch { /* the summary is optional */ }
  }
  function paintRate(r) {
    const el = root.querySelector('#rv');
    const chip = root.querySelector('#rchip');
    const rate = r && r.available ? Number(r.rate) : NaN;
    const ok = Number.isFinite(rate);
    // Say where the rate came from: the street (P2P) and the CBN window are about 130 naira
    // apart, and a number with no basis invites the wrong question.
    const basis = r && r.basis === 'parallel' ? 'P2P' : (r && r.basis === 'official' ? 'official' : '');
    if (el) el.textContent = ok ? ('₦' + rate.toLocaleString('en-NG') + ' per $1' + (basis ? ' (' + basis + ')' : '')) : 'Rate unavailable';
    if (!chip) return;
    if (ok) { chip.className = 'chip live'; chip.innerHTML = '<span class="pulse-dot"></span>Live'; return; }
    chip.className = 'chip soon';
    chip.textContent = 'Offline';
  }
  api('/api/public/fx').then((r) => { fx = r; paintRate(r); load(); }).catch(() => { paintRate(null); });
  nairaOptions().then((o) => {
    const st = root.querySelector('#ngst');
    if (!st) return;
    if (!o) { st.textContent = 'Unavailable'; st.hidden = false; return; }
    if (o.simulated) { st.textContent = 'Test mode'; st.hidden = false; }
  }).catch(() => {});
  load();
  return Promise.resolve();
}

export function moneyTeaser() {
  return '<span class="chip live"><span class="pulse-dot"></span>' + esc('Naira ready') + '</span>';
}
