import { api } from './api.js?v=22c82d45fc';
import { esc, usd, validAmount } from './format.js?v=22c82d45fc';
import { busy, copy, errorText, toast, sheet } from './ui.js?v=22c82d45fc';
import { confetti } from './fx.js?v=22c82d45fc';
import { avatarHtml, wireAvatars } from './people.js?v=22c82d45fc';

const TROPHY_ART = '<svg class="lk-art" viewBox="0 0 120 120" fill="none" aria-hidden="true">'
  + '<circle cx="60" cy="60" r="46" stroke="rgba(36,228,125,.24)" stroke-width="1.5" stroke-dasharray="4 6" class="lk-orbit"/>'
  + '<path d="M40 34h40v18c0 11-9 20-20 20s-20-9-20-20V34Z" fill="rgba(36,228,125,.14)" stroke="#5cf0a0" stroke-width="2"/>'
  + '<path d="M40 40h-8c0 10 4 16 10 16M80 40h8c0 10-4 16-10 16M60 72v12M47 84h26" stroke="#ffe59b" stroke-width="2" stroke-linecap="round"/>'
  + '<circle cx="94" cy="34" r="4" fill="#24e47d" class="lk-dot"/>'
  + '</svg>';

const DURATIONS = [
  [0.5, '30 min'],
  [1, '1 hour'],
  [6, '6 hours'],
  [12, '12 hours'],
  [24, '24 hours'],
  [72, '3 days'],
  [168, '7 days'],
];

const X_CMD = '@DoviFinance in 24 hrs select 5 winners that rt and comment on this post';

function left(ms) {
  if (ms <= 0) return 'Ending now';
  const m = Math.round(ms / 60000);
  if (m < 60) return m + ' min left';
  const h = Math.round(m / 6) / 10;
  return h < 48 ? h + ' h left' : Math.round(h / 24) + ' days left';
}

function rowHtml(g) {
  const reqs = [g.reqs.rt && 'Retweet', g.reqs.comment && 'Reply', g.reqs.quote && 'Quote', g.reqs.follow && 'Follow'].filter(Boolean);
  const st = g.status === 'open' ? left(g.endsAt - Date.now()) : g.status === 'drawn' ? (g.result.winners.length + ' of ' + g.result.eligible + ' eligible won') : g.status;
  const statusLabel = g.status === 'open' ? 'Live' : g.status === 'drawn' ? 'Drawn' : g.status === 'cancelled' ? 'Cancelled' : 'Failed';
  const winnersHtml = g.status === 'drawn' && g.result && g.result.winners && g.result.winners.length
    ? '<div class="gw-winners">' + g.result.winners.map((w) => {
      const h = '@' + (w.handle || w.id);
      return '<span class="gw-win-chip">' + avatarHtml(null, h, 'xs') + esc(h) + '</span>';
    }).join('') + '</div>'
    : '';
  return '<article class="gw-row" data-id="' + esc(String(g.id)) + '">'
    + '<div class="gw-row-top"><div><b>' + esc(String(g.winners)) + (g.winners === 1 ? ' winner' : ' winners') + (g.prizeMicro ? ', ' + esc(usd(g.prizeMicro)) + ' each' : '') + '</b><div class="note" style="margin:2px 0 0">' + esc(st) + '</div></div>'
    + '<span class="gw-pill ' + esc(g.status) + '">' + esc(statusLabel) + '</span></div>'
    + '<div class="gw-pills">' + reqs.map((r) => '<span class="gw-pill">' + esc(r) + '</span>').join('') + '</div>'
    + winnersHtml
    + '<div class="gw-acts">'
    + '<button class="btn sm ghost" data-cp type="button">Copy record</button>'
    + '<a class="btn sm ghost" href="' + esc(g.url) + '" target="_blank" rel="noopener">Open record</a>'
    + (g.status === 'drawn' && g.prizeMicro ? '<button class="btn sm mint" data-pay type="button">Pay winners</button>' : '')
    + (g.status === 'open' ? '<button class="btn sm ghost" data-cx type="button">Cancel</button>' : '')
    + '</div></article>';
}

export async function renderGiveaways(root, session, { go }) {
  root.innerHTML = '<div class="skeleton" style="height:200px"></div><div class="skeleton" style="height:220px;margin-top:14px"></div>';
  let d;
  try { d = await api('/api/giveaways'); } catch (e) { root.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; return; }

  const draw = () => {
    const openN = d.giveaways.filter((g) => g.status === 'open').length;
    const drawnN = d.giveaways.filter((g) => g.status === 'drawn').length;
    root.innerHTML = '<div class="page">'
      + '<section class="hero-card hero-card--pro gw-hero" aria-label="Giveaways">'
      + '<div class="hc-aurora" aria-hidden="true"></div>'
      + '<div class="lk-pro-top"><div class="lk-pro-copy">'
      + '<span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Provably fair X giveaways</span>'
      + '<div class="snd-hero-bal" style="margin:6px 0 4px">Pick & pay winners</div>'
      + '<p class="snd-hero-sub">Random draw anyone can verify, then pay all winners in USDC in one tap.</p>'
      + '</div>' + TROPHY_ART + '</div>'
      + '<div class="hc-pills" style="margin-top:12px">'
      + '<span class="hc-pill"><span class="hc-pk">Active</span><b class="hc-pv">' + esc(String(openN)) + '</b></span>'
      + '<span class="hc-pill"><span class="hc-pk">Drawn</span><b class="hc-pv">' + esc(String(drawnN)) + '</b></span>'
      + '<span class="hc-pill"><span class="hc-pk">Max winners</span><b class="hc-pv">' + esc(String(d.maxWinners || 10)) + '</b></span>'
      + '</div>'
      + '<div class="gw-cmd"><code>' + esc(X_CMD) + '</code><button class="btn sm mint" id="gw-copy-cmd" type="button">Copy tag</button></div>'
      + '</section>'
      + (d.enabled ? '' : '<div class="warn" style="margin-bottom:14px">Giveaways are being switched on. You can preview this screen, but starting one is paused.</div>')
      + (d.hasX === false ? '<div class="card" style="margin-bottom:14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><div><b>Connect your X account</b><p class="note" style="margin:2px 0 0">Required so DOVI can verify the post belongs to you.</p></div><a class="btn sm mint" href="/api/auth/x/start?return=/app%23giveaways">Connect X</a></div>' : '')
      + '<form class="card lk-form gw-card" id="gf" novalidate>'
      + '<h3 class="mini" style="margin-top:0">Start a giveaway</h3>'
      + '<label class="field" for="gt">Link to your X post</label>'
      + '<input class="input" id="gt" inputmode="url" autocomplete="off" placeholder="https://x.com/you/status/1234567890">'
      + '<div class="two"><div><label class="field" for="gw">Winners</label><select class="input" id="gw">'
      + Array.from({ length: d.maxWinners || 10 }, (_, i) => '<option value="' + (i + 1) + '"' + (i === 4 ? ' selected' : '') + '>' + (i + 1) + (i === 0 ? ' winner' : ' winners') + '</option>').join('')
      + '</select></div><div><label class="field" for="gh">Draw time</label><select class="input" id="gh">'
      + DURATIONS.map((h) => '<option value="' + h[0] + '"' + (h[0] === 24 ? ' selected' : '') + '>' + esc(h[1]) + '</option>').join('')
      + '</select></div></div>'
      + '<label class="field">Entry rules</label>'
      + '<div class="gchecks">'
      + '<label class="swrow"><span>Retweet / Repost</span><input type="checkbox" role="switch" id="grt" checked></label>'
      + '<label class="swrow"><span>Reply / Comment</span><input type="checkbox" role="switch" id="gc" checked></label>'
      + '<label class="swrow"><span>Quote post</span><input type="checkbox" role="switch" id="gq"></label>'
      + '<label class="swrow"><span>Follow @DoviFinance</span><input type="checkbox" role="switch" id="gfl"></label>'
      + '</div>'
      + '<p class="hint" style="margin-top:6px">Likes cannot be checked on X, so at least one of Retweet, Reply or Quote is required.</p>'
      + '<label class="field" for="gp">USDC prize per winner (optional)</label>'
      + '<div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="gp" inputmode="decimal" autocomplete="off" placeholder="Optional, e.g. 5"></div>'
      + '<div class="amount-chips" style="margin-top:8px">' + ['1', '2', '5', '10', '25'].map((v) => '<button type="button" class="chip" data-gp="' + v + '">$' + v + '</button>').join('') + '</div>'
      + '<div class="gw-pool" id="gw-pool" hidden><span>Total prize pool</span><b id="gw-pool-v">$0.00 USDC</b></div>'
      + '<div id="gm" class="err" role="alert" hidden></div>'
      + '<button class="btn block mint lg" type="submit" style="margin-top:14px"' + (d.enabled && d.hasX !== false ? '' : ' disabled') + '>Start giveaway</button>'
      + '</form>'
      + '<h3 class="mini">Your giveaways (' + d.giveaways.length + ')</h3>'
      + '<div id="gw-list">' + (d.giveaways.length ? d.giveaways.map(rowHtml).join('') : '<div class="empty"><h3>No giveaways yet</h3><p>Start one above or tag @DoviFinance under your X post.</p></div>') + '</div>'
      + '</div>';

    wireAvatars(root);
    const gm = root.querySelector('#gm');
    const gwSel = root.querySelector('#gw');
    const gpEl = root.querySelector('#gp');
    const poolBox = root.querySelector('#gw-pool');
    const poolVal = root.querySelector('#gw-pool-v');

    function updatePool() {
      const p = Number(gpEl.value.trim());
      const w = Number(gwSel.value);
      if (Number.isFinite(p) && p > 0 && w > 0) {
        poolBox.hidden = false;
        poolVal.textContent = '$' + (p * w).toFixed(2) + ' USDC (' + w + ' x $' + p.toFixed(2) + ')';
      } else {
        poolBox.hidden = true;
      }
    }
    gpEl.addEventListener('input', updatePool);
    gwSel.addEventListener('change', updatePool);
    root.querySelectorAll('[data-gp]').forEach((b) => b.addEventListener('click', () => { gpEl.value = b.dataset.gp; updatePool(); }));
    root.querySelector('#gw-copy-cmd').addEventListener('click', async () => { if (await copy(X_CMD)) toast({ title: 'X command copied', ms: 2000 }); });

    root.querySelector('#gf').addEventListener('submit', async (ev) => {
      ev.preventDefault(); gm.hidden = true;
      const prize = gpEl.value.trim();
      if (prize && !validAmount(prize)) { gm.hidden = false; gm.textContent = 'Enter a prize like 5 or 5.50, or leave it empty.'; return; }
      try {
        const r = await busy(root.querySelector('#gf button[type=submit]'), () => api('/api/giveaways', {
          method: 'POST',
          body: {
            tweet: root.querySelector('#gt').value.trim(),
            winners: Number(gwSel.value),
            hours: Number(root.querySelector('#gh').value),
            rt: root.querySelector('#grt').checked,
            comment: root.querySelector('#gc').checked,
            quote: root.querySelector('#gq').checked,
            follow: root.querySelector('#gfl').checked,
            prize: prize || undefined,
          },
        }));
        d.giveaways.unshift(r.giveaway);
        confetti(32);
        draw();
        toast({ title: 'Giveaway started', body: 'Winners will be picked automatically when the timer ends.', ms: 4000 });
      } catch (e) { gm.hidden = false; gm.textContent = errorText(e); }
    });

    root.querySelectorAll('.gw-row').forEach((el) => {
      const gid = el.dataset.id; const g = d.giveaways.find((x) => String(x.id) === gid);
      el.querySelector('[data-cp]').addEventListener('click', async () => { if (await copy(g.url)) toast({ title: 'Draw record link copied', ms: 2000 }); });
      const cx = el.querySelector('[data-cx]');
      if (cx) cx.addEventListener('click', () => {
        const s = sheet('<h2>Cancel this giveaway?</h2><p class="note">No winners will be picked and no money will move.</p><div class="ann-acts"><button class="btn danger" type="button" data-yes>Cancel giveaway</button><button class="btn ghost" type="button" data-no>Keep running</button></div>', { label: 'Confirm cancel giveaway' });
        s.el.querySelector('[data-no]').addEventListener('click', () => s.close());
        s.el.querySelector('[data-yes]').addEventListener('click', async (ev) => {
          ev.currentTarget.disabled = true;
          try {
            const r = await api('/api/giveaways/' + gid + '/cancel', { method: 'POST', body: {} });
            Object.assign(g, r.giveaway); s.close(); draw(); toast({ title: 'Giveaway cancelled', icon: '✓' });
          } catch (e) { ev.currentTarget.disabled = false; toast({ title: 'Could not cancel', body: errorText(e), tone: 'bad', icon: '!' }); }
        });
      });
      const pay = el.querySelector('[data-pay]');
      if (pay) pay.addEventListener('click', async () => {
        try {
          const r = await busy(pay, () => api('/api/giveaways/' + gid + '/pay'));
          sessionStorage.setItem('dovi.batchlines', r.lines.join('\n'));
          sessionStorage.setItem('dovi.batchtitle', 'Giveaway #' + gid + ' winners');
          go('batch');
        } catch (e) { toast({ title: 'Could not prepare the payout', body: errorText(e), tone: 'bad', icon: '!' }); }
      });
    });
  };
  draw();
}
