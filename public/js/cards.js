import { api } from './api.js?v=dbf246e27a';
import { esc } from './format.js?v=dbf246e27a';
import { icon, iconTile } from './icons.js?v=dbf246e27a';
import { busy, copy, errorText, sheet, toast } from './ui.js?v=dbf246e27a';
import { backBar } from './flow.js?v=dbf246e27a';
import { confetti } from './fx.js?v=dbf246e27a';

const STATUS_LABEL = { active: 'Active', blocked: 'Frozen', deactivated: 'Used', fraud: 'Flagged' };

const CHIP_SVG = '<svg class="cchip" viewBox="0 0 42 32" fill="none" aria-hidden="true"><rect x="1" y="1" width="40" height="30" rx="6" fill="rgba(255,229,155,.22)" stroke="rgba(255,229,155,.6)" stroke-width="1.4"/><path d="M14 1v30M28 1v30M1 11h13M28 11h13M1 21h13M28 21h13" stroke="rgba(255,229,155,.45)" stroke-width="1.2"/></svg>';
const WAVE_SVG = '<svg class="cwave" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8.5 8.5a5 5 0 0 1 0 7M12 6a8.5 8.5 0 0 1 0 12M15.5 3.5a12 12 0 0 1 0 17" stroke="rgba(243,241,233,.65)" stroke-width="1.8" stroke-linecap="round"/></svg>';

function art(card) {
  const name = card && card.name ? card.name : 'Your DOVI card';
  const last4 = card && card.last4 ? card.last4 : null;
  const exp = card && card.expMonth && card.expYear ? card.expMonth + '/' + card.expYear : '••/••';
  const status = card && card.status ? card.status : null;
  return '<div class="cardart cardart--pro' + (status && status !== 'active' ? ' off' : '') + '">'
    + '<div class="csheen" aria-hidden="true"></div>'
    + '<div class="ctop"><span class="cbrand">DOVI</span>' + (status ? '<span class="cstat ' + esc(status) + '">' + esc(STATUS_LABEL[status] || status) + '</span>' : '<span class="cstat">Virtual</span>') + '</div>'
    + '<div class="cmid">' + CHIP_SVG + WAVE_SVG + '</div>'
    + '<div class="cnum">' + (last4 ? '•••• •••• •••• ' + esc(last4) : '•••• •••• •••• ••••') + '</div>'
    + '<div class="cfoot"><span><small>Card</small><b>' + esc(name) + '</b></span><span><small>Expires</small><b>' + esc(exp) + '</b></span><span class="cnet" aria-hidden="true">VISA</span></div>'
    + '</div>';
}

function cardRow(c) {
  const st = STATUS_LABEL[c.status] || c.status;
  const kind = c.type === 'disposable' ? 'Single use' : 'Reusable';
  return '<div class="card cardline" data-card="' + esc(c.id) + '">'
    + '<div class="cl-top"><span class="grow"><b>' + esc(c.name) + '</b><small>' + esc(kind) + ', ' + esc(c.currency || 'USD') + '</small></span>'
    + '<span class="chip ' + (c.status === 'active' ? 'live' : 'soon') + '">' + esc(st) + '</span></div>'
    + '<div class="cl-acts">'
    + '<button class="btn sm ghost" type="button" data-reveal="' + esc(c.id) + '">Details</button>'
    + (c.status === 'blocked'
      ? '<button class="btn sm ghost" type="button" data-unfreeze="' + esc(c.id) + '">Unfreeze</button>'
      : '<button class="btn sm ghost" type="button" data-freeze="' + esc(c.id) + '">Freeze</button>')
    + '<button class="btn sm ghost danger" type="button" data-del="' + esc(c.id) + '">Delete</button>'
    + '</div></div>';
}

export async function renderCards(root, session, { go }) {
  const nav = { back: 'money', backLabel: 'Money' };
  root.innerHTML = backBar('Cards', 'Dollar cards that spend from your card balance.', 'cards', nav) + '<div class="skeleton" style="height:260px"></div>';

  let data;
  try { data = await api('/api/v1/cards'); }
  catch (e) { root.innerHTML = backBar('Cards', '', '', nav) + '<p class="err">' + esc(errorText(e)) + '</p>'; return; }
  paint();

  function paint(host) {
    const list = (host || root).querySelector('#clist');
    if (list) {
      if (!data.cards.length) { list.innerHTML = '<div class="empty"><div class="big" aria-hidden="true">💳</div><h3>No cards yet</h3><p>' + (data.available ? 'Make one and it is ready to use right away.' : 'Cards switch on with the card rail.') + '</p></div>'; return; }
      list.innerHTML = data.cards.map(cardRow).join('');
      return;
    }

    const fee = data.feeLabel ? data.feeLabel + ' to make one' : 'One fee per card';
    const ready = data.available;
    root.innerHTML = backBar('Cards', 'Dollar cards that spend from your card balance.', 'cards', nav)
      + art(data.cards.find((c) => c.status === 'active') || null)
      + (ready
        ? '<div class="strip"><span class="pulse-dot" aria-hidden="true"></span><span class="grow"><b>Card rail ready</b><small>' + esc(fee) + '. Spends from your USD card account, so its balance is the limit.</small></span></div>'
        : '<div class="strip warn"><span class="grow"><b>Cards are not live yet</b><small>They run on the card rail, which is not configured on this deployment. Everything below is ready for the moment it is.</small></span><button class="btn sm ghost" id="crecheck" type="button">Check again</button></div>')
      + (ready ? formHtml() : previewHtml())
      + '<h2 class="sec">Your cards</h2><div id="clist"></div>'
      + (ready ? '' : '<p class="hint" style="margin-top:14px">The preview card above is not a real card. Nothing can be spent yet.</p>');

    paint(root);
    wire();
  }

  function formHtml() {
    return '<form class="card" id="ncf" novalidate>'
      + '<label class="field" for="cn" style="margin-top:0">Card name</label>'
      + '<input class="input" id="cn" maxlength="40" placeholder="Ads and tools" autocomplete="off">'
      + '<div class="ctype" role="radiogroup" aria-label="Card type">'
      + '<button class="ct on" type="button" role="radio" aria-checked="true" data-type="virtual"><b>Reusable</b><small>Keeps working after a payment.</small></button>'
      + '<button class="ct" type="button" role="radio" aria-checked="false" data-type="disposable"><b>Single use</b><small>Deactivates after one payment.</small></button>'
      + '</div>'
      + '<div class="two"><div><label class="field" for="cf">First name</label><input class="input" id="cf" autocomplete="given-name"></div>'
      + '<div><label class="field" for="cln">Last name</label><input class="input" id="cln" autocomplete="family-name"></div></div>'
      + '<label class="field" for="ce">Email</label><input class="input" id="ce" type="email" inputmode="email" autocomplete="email">'
      + '<p class="hint" style="margin:8px 0 0">The provider checks the email and the name, so use the details you would use in a checkout.</p>'
      + '<p class="err" id="cm" role="alert" hidden></p>'
      + '<button class="btn block mint" id="cgo" type="submit" style="margin-top:12px">Make card</button></form>';
  }

  function previewHtml() {
    return '<div class="listcard"><div class="hrow">' + iconTile('wallet', 'blue') + '<span class="grow"><b>Spends from your dollar balance</b><small>No separate card limit. The account it draws on is the limit.</small></span></div>'
      + '<div class="hrow">' + iconTile('shield', 'lilac') + '<span class="grow"><b>Freeze in one tap</b><small>Frozen cards decline every charge and keep their history.</small></span></div>'
      + '<div class="hrow">' + iconTile('clock', 'gold') + '<span class="grow"><b>Single use when you want it</b><small>For a trial, a checkout, or a one-off subscription.</small></span></div></div>';
  }

  function wire() {
    const recheck = root.querySelector('#crecheck');
    if (recheck) recheck.addEventListener('click', () => busy(recheck, async () => {
      try { data = await api('/api/v1/cards'); paint(); }
      catch (e) { toast({ title: 'Still not ready', body: errorText(e), tone: 'warn', icon: '!' }); }
    }));

    const form = root.querySelector('#ncf');
    if (form) {
      let type = 'virtual';
      form.querySelectorAll('[data-type]').forEach((b) => b.addEventListener('click', () => {
        type = b.dataset.type;
        form.querySelectorAll('[data-type]').forEach((x) => { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', on ? 'true' : 'false'); });
      }));
      const msg = form.querySelector('#cm');
      const go = form.querySelector('#cgo');
      form.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        msg.hidden = true;
        const body = {
          type,
          name: form.querySelector('#cn').value,
          cardholder: { firstName: form.querySelector('#cf').value, lastName: form.querySelector('#cln').value, email: form.querySelector('#ce').value },
        };
        await busy(go, async () => {
          try {
            const made = await api('/api/v1/cards', { method: 'POST', body });
            confetti(44);
            toast({ title: 'Card ready', body: made.name + ' is on your list.', tone: 'good', icon: 'check' });
            data = await api('/api/v1/cards');
            paint();
          } catch (e) { if (e && e.code === 'pin_cancelled') return; msg.textContent = errorText(e); msg.hidden = false; }
        });
      });
    }

    const clist = root.querySelector('#clist');
    if (clist) clist.addEventListener('click', (ev) => {
      const rev = ev.target.closest('[data-reveal]'); if (rev) return reveal(rev.dataset.reveal);
      const frz = ev.target.closest('[data-freeze]'); if (frz) return toggle(frz, 'freeze');
      const unf = ev.target.closest('[data-unfreeze]'); if (unf) return toggle(unf, 'unfreeze');
      const del = ev.target.closest('[data-del]'); if (del) return remove(del);
    });
  }

  async function reveal(id) {
    const c = data.cards.find((x) => x.id === id);
    const s = sheet('<div class="rv"><div class="skeleton" style="height:180px"></div></div>', { label: 'Card details' });
    try {
      const d = await api('/api/v1/cards/' + encodeURIComponent(id) + '/reveal', { method: 'POST', body: {} });
      s.set('<div class="rv"><h2>' + esc(c ? c.name : 'Card') + '</h2>'
        + '<div class="cardart flat"><div class="ctop"><span class="cbrand">DOVI</span><span class="cstat">' + esc(d.status || 'active') + '</span></div>'
        + '<div class="cnum big">' + esc(String(d.number).replace(/(.{4})/g, '$1 ').trim()) + '</div>'
        + '<div class="cfoot"><span><small>Expires</small><b>' + esc((d.expMonth || '••') + '/' + (d.expYear || '••')) + '</b></span><span><small>CVV</small><b>' + esc(d.cvv || '•••') + '</b></span><span class="cnet">VISA</span></div></div>'
        + '<div class="rv-actions" style="margin-top:12px"><button class="btn mint" id="cpn" type="button">Copy number</button><button class="btn ghost" id="cpc" type="button">Copy CVV</button></div>'
        + '<p class="hint" style="margin-top:10px">Anyone with these can spend from your card balance. Copy them into the checkout, then close this.</p></div>');
      const pn = s.el.querySelector('#cpn');
      const pc = s.el.querySelector('#cpc');
      if (pn) pn.addEventListener('click', () => busy(pn, async () => { await copy(String(d.number)); toast({ title: 'Number copied', tone: 'good', icon: 'check' }); }));
      if (pc) pc.addEventListener('click', () => busy(pc, async () => { await copy(String(d.cvv || '')); toast({ title: 'CVV copied', tone: 'good', icon: 'check' }); }));
    } catch (e) {
      if (e && e.code === 'pin_cancelled') { s.close(); return; }
      s.set('<div class="rv"><h2>Card details</h2><p class="err">' + esc(errorText(e)) + '</p></div>');
    }
  }

  async function toggle(btn, action) {
    await busy(btn, async () => {
      try {
        await api('/api/v1/cards/' + encodeURIComponent(btn.dataset[action === 'freeze' ? 'freeze' : 'unfreeze']) + '/' + action, { method: 'POST', body: {} });
        data = await api('/api/v1/cards');
        paint();
        toast({ title: action === 'freeze' ? 'Card frozen' : 'Card unfrozen', tone: 'good', icon: 'check' });
      } catch (e) { toast({ title: 'Could not update', body: errorText(e), tone: 'warn', icon: '!' }); }
    });
  }

  async function remove(btn) {
    const id = btn.dataset.del;
    const c = data.cards.find((x) => x.id === id);
    const s = sheet('<div class="rv"><h2>Delete ' + esc(c ? c.name : 'this card') + '?</h2><p class="hint">It stops working right away. Its history stays on the rail.</p>'
      + '<div class="rv-actions" style="margin-top:12px"><button class="btn danger-solid" id="dok" type="button">Delete card</button><button class="btn ghost" id="dno" type="button">Keep it</button></div></div>', { label: 'Delete card' });
    const no = s.el.querySelector('#dno');
    if (no) no.addEventListener('click', () => s.close());
    const ok = s.el.querySelector('#dok');
    if (ok) ok.addEventListener('click', () => busy(ok, async () => {
      try {
        await api('/api/v1/cards/' + encodeURIComponent(id), { method: 'DELETE' });
        s.close();
        data = await api('/api/v1/cards');
        paint();
        toast({ title: 'Card deleted', tone: 'good', icon: 'check' });
      } catch (e) { toast({ title: 'Could not delete', body: errorText(e), tone: 'warn', icon: '!' }); }
    }));
  }
}
