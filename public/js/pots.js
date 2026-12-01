import { api } from './api.js?v=a94284768e';
import { esc, usd, validAmount } from './format.js?v=a94284768e';
import { busy, errorText, toast, sheet } from './ui.js?v=a94284768e';
import { backBar } from './flow.js?v=a94284768e';

const naira = (kobo) => '₦' + (Number(kobo || 0) / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function potRow(p) {
  const progress = p.progress == null ? '' : '<div class="meter"><div class="mh"><span>' + esc(usd(p.balance)) + ' of ' + esc(usd(p.targetAmount)) + '</span><span>' + Number(p.progress) + '%</span></div><div class="bar"><i style="width:' + Math.max(2, Math.min(100, Number(p.progress))) + '%"></i></div></div>';
  return '<div class="card pot" data-pot="' + esc(p.id) + '"><div class="rows" style="margin-bottom:6px"><div class="r"><span>' + esc(p.name) + '</span><b>' + esc(p.currency === 'NGN' ? naira(p.balance) : usd(p.balance)) + '</b></div></div>'
    + (p.purpose ? '<p class="note" style="margin:0 0 8px">' + esc(p.purpose) + '</p>' : '')
    + progress
    + '<div class="rv-actions" style="margin-top:10px"><button class="btn sm mint" type="button" data-in="' + esc(p.id) + '">Put money in</button><button class="btn sm ghost" type="button" data-out="' + esc(p.id) + '">Take out</button><button class="btn sm ghost" type="button" data-edit="' + esc(p.id) + '">Rename</button></div></div>';
}

export async function renderPots(root, session) {
  const nav = { back: 'money', backLabel: 'Money' };
  root.innerHTML = backBar('Pots', 'Set money aside without moving it out of your account.', 'pots', nav) + '<div class="skeleton" style="height:220px"></div>';

  let data;
  try { data = await api('/api/v1/ledger/pots'); }
  catch (e) { root.innerHTML = backBar('Pots', '', '', nav) + '<p class="err">' + esc(errorText(e)) + '</p>'; return; }

  root.innerHTML = backBar('Pots', 'Set money aside without moving it out of your account.', 'pots', nav)
    + '<div class="hero-card"><div class="lbl"><span>Held in pots</span></div><div class="bal">' + esc(usd(data.total)) + '</div><p class="note" style="margin:8px 0 0">This is part of your balance, just labelled. Moving money in or out never changes the total.</p></div>'
    + '<form class="card" id="nf" novalidate><label class="field" for="nn" style="margin-top:0">New pot</label><input class="input" id="nn" maxlength="40" placeholder="Tax set aside" autocomplete="off">'
    + '<div class="two"><div><label class="field" for="nt">Target, optional</label><input class="input" id="nt" inputmode="decimal" placeholder="500"></div>'
    + '<div><label class="field" for="np">Why, optional</label><input class="input" id="np" maxlength="120" placeholder="VAT and company tax"></div></div>'
    + '<p class="err" id="nmsg" role="alert" hidden></p><button class="btn block mint" id="ngo" type="submit" style="margin-top:10px">Create pot</button></form>'
    + '<h2 class="sec">Your pots</h2><div id="pots"></div>';

  const nf = root.querySelector('#nf');
  const nmsg = root.querySelector('#nmsg');

  function paint(list) {
    const box = root.querySelector('#pots');
    if (!list.length) { box.innerHTML = '<div class="empty"><div class="big" aria-hidden="true">🫙</div><h3>No pots yet</h3><p>A pot is a label on money you already hold.</p></div>'; return; }
    box.innerHTML = list.map(potRow).join('');
    box.querySelectorAll('[data-in]').forEach((b) => b.addEventListener('click', () => move(b.dataset.in, 'in')));
    box.querySelectorAll('[data-out]').forEach((b) => b.addEventListener('click', () => move(b.dataset.out, 'out')));
    box.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => rename(b.dataset.edit, list.find((p) => p.id === b.dataset.edit))));
  }

  async function refresh() {
    const d = await api('/api/v1/ledger/pots');
    data = d;
    root.querySelector('.hero-card .bal').textContent = usd(d.total);
    paint(d.pots);
  }

  function move(id, direction) {
    const s = sheet('<h2>' + (direction === 'in' ? 'Put money in' : 'Take money out') + '</h2><p class="hint">' + (direction === 'in' ? 'Moves dollars from your wallet into this pot.' : 'Moves dollars from this pot back to your wallet.') + '</p>'
      + '<label class="field" for="ma">Amount in dollars</label><div class="amount-wrap"><span class="cur" aria-hidden="true">$</span><input class="input" id="ma" inputmode="decimal" placeholder="0.00" autocomplete="off"></div>'
      + '<p class="err" id="mm" role="alert" hidden></p><button class="btn block mint" id="mg" type="button" style="margin-top:12px">Confirm</button>', { label: 'Move money' });
    s.el.querySelector('#mg').addEventListener('click', () => busy(s.el.querySelector('#mg'), async () => {
      const amount = s.el.querySelector('#ma').value.trim();
      if (!validAmount(amount)) { const m = s.el.querySelector('#mm'); m.hidden = false; m.textContent = 'Enter an amount like 5 or 5.50.'; return; }
      try {
        await api('/api/v1/ledger/pots/' + id + '/move', { method: 'POST', body: { direction, amount } });
        s.close(); toast({ title: direction === 'in' ? 'Moved into the pot' : 'Moved back to your wallet', ms: 2200 }); refresh();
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
        nf.reset(); toast({ title: 'Pot created', ms: 2000 }); refresh();
      } catch (e) { nmsg.hidden = false; nmsg.textContent = errorText(e); }
    });
  });

  paint(data.pots);
}
