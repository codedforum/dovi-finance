import { api } from './api.js?v=22c82d45fc';
import { esc, usd, validAmount } from './format.js?v=22c82d45fc';
import { busy, errorText, toast, sheet } from './ui.js?v=22c82d45fc';
import { backBar } from './flow.js?v=22c82d45fc';
import { confetti } from './fx.js?v=22c82d45fc';

const naira = (kobo) => '₦' + (Number(kobo || 0) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const POT_ART = '<svg class="lk-art" viewBox="0 0 120 120" fill="none" aria-hidden="true">'
  + '<circle cx="60" cy="60" r="46" stroke="rgba(36,228,125,.24)" stroke-width="1.5" stroke-dasharray="4 6" class="lk-orbit"/>'
  + '<rect x="34" y="42" width="52" height="44" rx="14" fill="rgba(36,228,125,.14)" stroke="rgba(36,228,125,.48)" stroke-width="1.8"/>'
  + '<path d="M44 42v-4a16 16 0 0 1 32 0v4" stroke="#5cf0a0" stroke-width="2" stroke-linecap="round"/>'
  + '<circle cx="60" cy="64" r="9" fill="#24e47d" opacity=".9"/>'
  + '<path d="M60 59v10M56 64h8" stroke="#07130f" stroke-width="2" stroke-linecap="round"/>'
  + '<circle cx="94" cy="30" r="4" fill="#ffe59b" class="lk-dot"/>'
  + '</svg>';

function splitBal(micro) {
  const n = Number(micro || 0) / 1e6;
  const s = (Number.isFinite(n) ? Math.max(0, n) : 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const [w, f = '00'] = s.split('.');
  return '<span class="bal-cur">$</span><span class="bal-w">' + w + '</span><span class="bal-f">.' + f + '</span>';
}

function potRow(p) {
  const pct = p.progress == null ? null : Math.max(0, Math.min(100, Number(p.progress)));
  const progress = pct == null ? '' : '<div class="meter"><div class="mh"><span>' + esc(usd(p.balance)) + ' of ' + esc(usd(p.targetAmount)) + '</span><b>' + pct + '%</b></div><div class="bar"><i style="width:' + Math.max(2, pct) + '%"></i></div></div>';
  return '<div class="card pot pot--pro" data-pot="' + esc(p.id) + '">'
    + '<div class="pot-top"><div><b>' + esc(p.name) + '</b>' + (p.purpose ? '<small>' + esc(p.purpose) + '</small>' : '') + '</div><b class="pot-val">' + esc(p.currency === 'NGN' ? naira(p.balance) : usd(p.balance)) + '</b></div>'
    + progress
    + '<div class="rv-actions" style="margin-top:12px"><button class="btn sm mint" type="button" data-in="' + esc(p.id) + '">Put money in</button><button class="btn sm ghost" type="button" data-out="' + esc(p.id) + '">Take out</button><button class="btn sm ghost" type="button" data-edit="' + esc(p.id) + '">Rename</button></div></div>';
}

export async function renderPots(root, session) {
  const nav = { back: 'money', backLabel: 'Money' };
  root.innerHTML = backBar('Pots', 'Set money aside without moving it out of your account.', 'pots', nav) + '<div class="skeleton" style="height:220px"></div>';

  let data;
  try { data = await api('/api/v1/ledger/pots'); }
  catch (e) { root.innerHTML = backBar('Pots', '', '', nav) + '<p class="err">' + esc(errorText(e)) + '</p>'; return; }

  const presets = [['Tax reserve', 'VAT and company tax'], ['Emergency fund', 'Rainy day buffer'], ['Rent', 'Monthly housing'], ['Travel', 'Flights and stays']];

  root.innerHTML = backBar('Pots', 'Set money aside without moving it out of your account.', 'pots', nav)
    + '<section class="hero-card hero-card--pro" aria-label="Held in pots">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="lk-pro-top"><div class="lk-pro-copy"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Held in pots</span><div class="bal" id="pot-total">' + splitBal(data.total) + '</div><p id="pot-sub">' + (data.pots.length ? data.pots.length + (data.pots.length === 1 ? ' active pot.' : ' active pots.') : 'Part of your balance, neatly labelled.') + ' Moving money in or out never changes your total.</p></div>' + POT_ART + '</div>'
    + '</section>'
    + '<form class="card" id="nf" novalidate style="margin-top:14px">'
    + '<div class="lk-presets" aria-label="Quick pot ideas">' + presets.map(([n, p]) => '<button type="button" class="chip" data-pn="' + esc(n) + '" data-pp="' + esc(p) + '">' + esc(n) + '</button>').join('') + '</div>'
    + '<label class="field" for="nn" style="margin-top:10px">New pot name</label><input class="input" id="nn" maxlength="40" placeholder="Tax set aside" autocomplete="off">'
    + '<div class="lk-grid2"><div><label class="field" for="nt">Target in USD (optional)</label><input class="input" id="nt" inputmode="decimal" placeholder="500"></div>'
    + '<div><label class="field" for="np">Why (optional)</label><input class="input" id="np" maxlength="120" placeholder="VAT and company tax"></div></div>'
    + '<p class="err" id="nmsg" role="alert" hidden></p><button class="btn block mint" id="ngo" type="submit" style="margin-top:12px">Create pot</button></form>'
    + '<h2 class="sec">Your pots</h2><div id="pots" class="pot-grid-list"></div>';

  const nf = root.querySelector('#nf');
  const nmsg = root.querySelector('#nmsg');

  nf.querySelectorAll('[data-pn]').forEach((b) => b.addEventListener('click', () => {
    nf.querySelector('#nn').value = b.dataset.pn;
    nf.querySelector('#np').value = b.dataset.pp;
    nf.querySelector('#nt').focus();
  }));

  function paint(list) {
    const box = root.querySelector('#pots');
    if (!list.length) { box.innerHTML = '<div class="empty"><div class="big" aria-hidden="true">🫙</div><h3>No pots yet</h3><p>Pick a template above or name your own pot to ring-fence dollars for goals.</p></div>'; return; }
    box.innerHTML = list.map(potRow).join('');
    box.querySelectorAll('[data-in]').forEach((b) => b.addEventListener('click', () => move(b.dataset.in, 'in')));
    box.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', () => move(b.dataset.out, 'out')));
    box.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => rename(b.dataset.edit, list.find((p) => p.id === b.dataset.edit))));
  }

  async function refresh() {
    const d = await api('/api/v1/ledger/pots');
    data = d;
    const t = root.querySelector('#pot-total');
    if (t) t.innerHTML = splitBal(d.total);
    const sub = root.querySelector('#pot-sub');
    if (sub) sub.textContent = (d.pots.length ? d.pots.length + (d.pots.length === 1 ? ' active pot.' : ' active pots.') : 'Part of your balance, neatly labelled.') + ' Moving money in or out never changes your total.';
    paint(d.pots);
  }

  function move(id, direction) {
    const s = sheet('<h2>' + (direction === 'in' ? 'Put money in' : 'Take money out') + '</h2><p class="hint">' + (direction === 'in' ? 'Moves dollars from your wallet into this pot.' : 'Moves dollars from this pot back to your wallet.') + '</p>'
      + '<div class="amount-chips">' + ['5', '10', '25', '50', '100'].map((v) => '<button type="button" class="chip pc" data-v="' + v + '">$' + v + '</button>').join('') + '</div>'
      + '<label class="field" for="ma">Amount in dollars</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="ma" inputmode="decimal" placeholder="0.00" autocomplete="off"></div>'
      + '<p class="err" id="mm" role="alert" hidden></p><button class="btn block mint" id="mg" type="button" style="margin-top:12px">Confirm</button>', { label: 'Move money' });
    s.el.querySelectorAll('.pc').forEach((b) => b.addEventListener('click', () => { s.el.querySelector('#ma').value = b.dataset.v; }));
    s.el.querySelector('#mg').addEventListener('click', () => busy(s.el.querySelector('#mg'), async () => {
      const amount = s.el.querySelector('#ma').value.trim();
      if (!validAmount(amount)) { const m = s.el.querySelector('#mm'); m.hidden = false; m.textContent = 'Enter an amount like 5 or 5.50.'; return; }
      try {
        await api('/api/v1/ledger/pots/' + id + '/move', { method: 'POST', body: { direction, amount } });
        s.close();
        if (direction === 'in') confetti(36);
        toast({ title: direction === 'in' ? 'Moved into the pot' : 'Moved back to your wallet', ms: 2200 });
        refresh();
      } catch (e) { const m = s.el.querySelector('#mm'); m.hidden = false; m.textContent = errorText(e); }
    }));
  }

  function rename(id, pot) {
    const s = sheet('<h2>Rename pot</h2><label class="field" for="rn">Name</label><input class="input" id="rn" maxlength="40" value="' + esc(pot ? pot.name : '') + '">'
      + '<label class="field" for="rp">Why, optional</label><input class="input" id="rp" maxlength="120" value="' + esc(pot && pot.purpose ? pot.purpose : '') + '">'
      + '<p class="err" id="rm" role="alert" hidden></p>'
      + '<button class="btn block mint" id="rg" type="button" style="margin-top:12px">Save</button>'
      + (pot && pot.balance === 0 ? '<button class="btn block ghost" id="rc" type="button" style="margin-top:8px">Close this pot</button>' : '<p class="note">Empty the pot before closing it.</p>'), { label: 'Rename pot' });
    s.el.querySelector('#rg').addEventListener('click', () => busy(s.el.querySelector('#rg'), async () => {
      try {
        await api('/api/v1/ledger/pots/' + id + '/rename', { method: 'POST', body: { name: s.el.querySelector('#rn').value, purpose: s.el.querySelector('#rp').value } });
        s.close(); refresh();
      } catch (e) { const m = s.el.querySelector('#rm'); m.hidden = false; m.textContent = errorText(e); }
    }));
    const rc = s.el.querySelector('#rc');
    if (rc) rc.addEventListener('click', () => busy(rc, async () => {
      try { await api('/api/v1/ledger/pots/' + id + '/close', { method: 'POST' }); s.close(); refresh(); }
      catch (e) { toast({ title: 'Could not close', body: errorText(e), tone: 'bad', icon: '!' }); }
    }));
  }

  nf.addEventListener('submit', (ev) => {
    ev.preventDefault(); nmsg.hidden = true;
    const name = nf.querySelector('#nn').value.trim();
    const target = nf.querySelector('#nt').value.trim();
    if (name.length < 2) { nmsg.hidden = false; nmsg.textContent = 'Give the pot a name.'; return; }
    if (target && !validAmount(target)) { nmsg.hidden = false; nmsg.textContent = 'The target must be an amount like 500.'; return; }
    busy(nf.querySelector('#ngo'), async () => {
      try {
        await api('/api/v1/ledger/pots', { method: 'POST', body: { name, targetAmount: target || null, purpose: nf.querySelector('#np').value.trim() || null } });
        nf.reset();
        confetti(40);
        toast({ title: 'Pot created', ms: 2200 });
        refresh();
      } catch (e) { nmsg.hidden = false; nmsg.textContent = errorText(e); }
    });
  });

  paint(data.pots);
  void session;
}
