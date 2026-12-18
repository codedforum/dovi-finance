import { api, until, ApiError } from './api.js?v=dbf246e27a';
import { esc, timeAgo } from './format.js?v=dbf246e27a';
import * as wallet from './wallet.js?v=dbf246e27a';
import { sheet, busy, copy, errorText, toast } from './ui.js?v=dbf246e27a';
import { openSwap, swapOptions } from './swap.js?v=dbf246e27a';
import { linesHtml, stepsHtml, stepper, sendAndConfirm, okSheet, failFoot } from './flow.js?v=dbf246e27a';

let NET = 'Base';
let TESTNET = false;
// One holdings block listens at a time, so a fill made elsewhere redraws it instead of going unseen.
let tokLive = null;
const netReady = api('/api/public/cdp-config').then((c) => { TESTNET = !!(c && c.testnet); NET = TESTNET ? 'Base Sepolia' : 'Base'; }).catch(() => {});
const friendly = (e) => /estimate gas|execution reverted|useroperation reverted/i.test(String(e && e.message)) ? new Error('The network could not prepare this payment. Check that you have enough of the token for the amount, then try again.') : e;
// A stock trade fails for its own reasons and the generic line sends people looking at the wrong
// balance, so the two that actually happen are named: an empty wallet, and a wallet still waking up.
function tradeFriendly(e, what) {
  const m = String((e && e.message) || '');
  if (/STF|insufficient|exceeds balance|transfer amount exceeds/i.test(m)) return new Error('This needs more ' + what + ' than the wallet holds. Top up, or trade a smaller amount.');
  if (/wallet is not connected|sign in again|not switched on/i.test(m)) return new Error('Your wallet is not connected yet. Wait a moment and press Try again.');
  return friendly(e);
}
const STATUS = { funded: 'Waiting', claimed: 'Claimed', returned: 'Returned', expired: 'Expired', pending: 'Pending' };

/* People type amounts by hand, often on a phone keyboard. Tidy the harmless forms before the
   server sees them: a leading decimal point, a trailing point, or one comma used as a decimal. */
function cleanAmount(raw) {
  let s = String(raw == null ? '' : raw).trim().replace(/\s+/g, '');
  if (/^[.,]\d+$/.test(s)) s = '0' + s.replace(',', '.');
  else if (/^\d+,\d+$/.test(s) && !s.includes('.')) {
    const parts = s.split(',');
    if (parts[0] === '0' || parts[1].length !== 3) s = parts[0] + '.' + parts[1];
  }
  if (/^\d+\.$/.test(s)) s = s.slice(0, -1);
  return s;
}
function amountProblem(s, t) {
  if (!s) return 'Enter an amount.';
  if (/,/.test(s)) return 'Use a dot for the decimal, like 0.01.';
  const d = Number.isInteger(t.decimals) ? t.decimals : 18;
  const re = d > 0 ? new RegExp('^\\d+(\\.\\d{1,' + d + '})?$') : /^\d+$/;
  if (!re.test(s)) {
    if (/^\d+\.\d+$/.test(s) && s.split('.')[1].length > d) return 'Use up to ' + d + ' decimal places.';
    return 'Enter a valid amount.';
  }
  const n = Number(s);
  if (!(n > 0)) return 'Enter an amount greater than 0.';
  if (t.min != null && n < Number(t.min)) return 'The minimum is ' + t.min + ' ' + t.symbol + '.';
  if (t.max != null && n > Number(t.max)) return 'The limit per payment is ' + t.max + ' ' + t.symbol + '.';
  return '';
}
let liveTimer = null;
/* The sheet must not call a trade done because the wallet accepted it: a user operation can be
   submitted and never execute. The chain, read back through the server, is the only witness, so a
   trade waits for its own fill row before it is called bought or sold. */
async function waitFill(symbol, beforeId, direction) {
  return until(async () => {
    await api('/api/stocks/positions/sync', { method: 'POST', body: { symbol, direction } }).catch(() => {});
    const o = await api('/api/stocks/orders?limit=5');
    const hit = (o.orders || []).find((x) => Number(x.id) > Number(beforeId));
    if (!hit) throw new ApiError(409, 'not_settled', 'Still settling on Base.');
    return hit;
  }, { tries: 30, delay: 4000 });
}
async function lastOrderId() {
  try { const o = await api('/api/stocks/orders?limit=1'); return (o.orders && o.orders[0] && o.orders[0].id) || 0; } catch { return 0; }
}
const SETTLING = 'It was sent, but it has not settled on Base yet. It may still settle, so check your trades before trying again.';
/* An approval and the swap that needs it cannot ride one wallet request: the wallet prices each
   call on its own, so the swap is simulated before the approval exists and the whole thing is
   refused with a generic error. Send the approval, wait for it on chain, then send the swap. */
function approveSpender(tx, fallbackTo = '') {
  const d = String((tx && tx.data) || '');
  if (/^0x095ea7b3[0-9a-fA-F]{64}/.test(d)) return '0x' + d.slice(34, 74);
  return fallbackTo || (tx && tx.to) || '';
}

async function waitAllowance(symbol, direction, spender, min, step) {
  // The approval is a wallet operation plus a block, so it can take a while: say so, with seconds.
  const started = Date.now();
  const paint = () => {
    if (!step) return;
    const sec = Math.round((Date.now() - started) / 1000);
    step('send', 'active', 'Waiting for the approval to land' + (sec >= 5 ? ', ' + sec + 's' : ''));
  };
  paint();
  const iv = setInterval(paint, 1000);
  try {
    await until(async () => {
      const r = await api('/api/stocks/flash/allowance?symbol=' + encodeURIComponent(symbol) + '&direction=' + encodeURIComponent(direction) + '&spender=' + encodeURIComponent(spender));
      if (!r || !r.ok || BigInt(r.allowance) < BigInt(min)) throw new ApiError(409, 'approval_pending', 'The approval has not landed yet.');
      return true;
    }, { tries: 30, delay: 2000 });
  } finally { clearInterval(iv); }
}
let liveSeq = 0;
const liveCache = new Map();

async function tokenInfo() { try { const o = await api('/api/tokens'); return o && o.enabled ? o : null; } catch { return null; } }

/* the home card: balance, send, and open payments in extra tokens */
/* the token picker on the main Send screen: choosing a test token opens the token send sheet */
export async function mountSendPicker(root, session) {
  const [info] = await Promise.all([tokenInfo(), netReady]); if (!info || !root.isConnected) return;
  const form = root.querySelector('#sf'); if (!form) return;
  form.insertAdjacentHTML('afterbegin', tokenSelect(info.tokens, 'USDC', 'tkp'));
  const sel = form.querySelector('#tkp');
  sel.addEventListener('change', () => { if (sel.value !== 'USDC') { const v = sel.value; sel.value = 'USDC'; openTokenSend(session, info.tokens, v, null); } });
}

export async function mountTokens(root, session, opts = {}) {
  const slot = root.querySelector('#tok'); if (!slot) return;
  const [info] = await Promise.all([opts.preloadedInfo ? Promise.resolve(opts.preloadedInfo) : tokenInfo(), netReady]);
  /* A blank tab reads as a broken page. If there is nothing to list, say why. */
  if (!info) { slot.innerHTML = '<div class="card"><p class="note" style="margin:6px 2px">Stocks are not available here right now. Nothing of yours is hidden, there is just nothing to show.</p></div>'; return; }
  if (!root.isConnected) return;
  // A malformed or unauthorised answer must not blank the card, so the shape is enforced here
  // rather than trusted from the wire.
  let mine = { sent: [], incoming: [] };
  try {
    const raw = await api('/api/tokens/mine');
    if (raw && typeof raw === 'object') {
      mine = { sent: Array.isArray(raw.sent) ? raw.sent : [], incoming: Array.isArray(raw.incoming) ? raw.incoming : [] };
    }
  } catch { /* the card still shows the balance */ }
  const sw = await swapOptions();
  const allTest = info.tokens.every((x) => x.test);
  const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const priceOf = (x) => (Number(x.priceUsd) > 0 ? money(x.priceUsd) : '');
  const num = (v) => Number(String(v == null ? '' : v).replace(/,/g, ''));
  const units = (x) => num((info.balances && info.balances[x.symbol] && info.balances[x.symbol].text) || '0');
  const valueOf = (x) => {
    const n = units(x), p = Number(x.priceUsd);
    return (Number.isFinite(n) && n > 0 && Number.isFinite(p) && p > 0) ? n * p : 0;
  };
  const total = info.tokens.reduce((sum, x) => sum + valueOf(x), 0);
  const held = info.tokens.filter((x) => units(x) > 0).length;
  const sendable = info.tokens.map((x) => Object.assign({}, x, {
    balanceText: (info.balances && info.balances[x.symbol] && info.balances[x.symbol].text) || '0',
  }));
  // Holdings first, biggest value down, then the rest in config order: the assets someone
  // actually owns should not be buried under thirteen they do not.
  const ordered = info.tokens.slice().sort((a, b) => {
    const d = valueOf(b) - valueOf(a);
    return d !== 0 ? d : String(a.symbol).localeCompare(String(b.symbol));
  });
  // Only what is actually held is shown by default. The rest stay one tap away, because the
  // send sheet has to be able to offer a stock the person does not own yet.
  const heldOrdered = ordered.filter((x) => units(x) > 0);
  let costUsdSum = 0;
  let trackedValUsd = 0;
  let hasCost = false;
  if (opts && opts.positions) {
    for (const x of heldOrdered) {
      const pos = opts.positions[String(x.symbol || '').toUpperCase()];
      if (pos && pos.costMicro != null && Number(pos.costMicro) > 0) {
        costUsdSum += Number(pos.costMicro) / 1e6;
        trackedValUsd += valueOf(x);
        hasCost = true;
      }
    }
  }
  const totalCostMicro = hasCost ? Math.round(costUsdSum * 1e6) : null;
  const totalPnlMicro = hasCost && trackedValUsd > 0 ? Math.round((trackedValUsd - costUsdSum) * 1e6) : null;
  if (opts && typeof opts.onSummary === 'function') {
    try { opts.onSummary({ totalUsd: total, heldCount: held, totalCostMicro, totalPnlMicro, tokens: info.tokens, sendable, heldOrdered }); } catch { /* ignore */ }
  }
  const pendingRow = (v, who) => {
    const from = who.startsWith('From');
    let act = '';
    if (from && v.status === 'funded') act = '<button class="btn sm" data-tk="claim" data-id="' + esc(v.claimId) + '" type="button">Claim</button>';
    if (!from && v.status === 'expired') act = '<button class="btn sm" data-tk="back" data-id="' + esc(v.claimId) + '" type="button">Take back</button>';
    /* The message travels with the payment in history too: a gift's note is the whole point of it,
       and dropping it once the row is old loses it. Kept outside the flex row so the row keeps
       its shape. */
    return '<div class="r r-pend"><span>' + esc(who) + '</span><b class="amt">' + esc(v.amountText) + '</b><span class="status ' + (v.status === 'claimed' ? 'done' : 'draft') + '">' + esc(STATUS[v.status] || v.status) + '</span>' + act + '</div>'
      + (v.note ? '<p class="note" style="margin:-2px 0 10px 2px">&ldquo;' + esc(v.note) + '&rdquo;</p>' : '');
  };
  const pending = mine.incoming.map((v) => pendingRow(v, 'From ' + (v.from || 'someone'))).concat(mine.sent.slice(0, 4).map((v) => pendingRow(v, 'To ' + v.to))).join('');
  const swSym = sw && Array.isArray(sw.symbols) ? sw.symbols.find((x) => String(x).toUpperCase() !== 'USDC') : null;
  const headline = opts.headline || (allTest ? 'Test tokens' : 'Stocks');

  function rowHtml(x) {
    const b = info.balances && info.balances[x.symbol];
    const price = priceOf(x);
    const v = valueOf(x);
    const mono = esc(String(x.symbol).replace(/c$/, '').slice(0, 3));
    const mark = x.logo
      ? '<span class="tk-mono tk-mono--img"><img class="tk-logo" src="' + esc(x.logo) + '" alt="" width="20" height="20" loading="lazy" decoding="async"></span>'
      : '<span class="tk-mono' + (x.test ? ' is-test' : '') + '" aria-hidden="true">' + mono + '</span>';
    const pos = opts && opts.positions ? opts.positions[String(x.symbol || '').toUpperCase()] : null;
    let pnlPill = '';
    if (pos && pos.costMicro != null && Number(pos.costMicro) > 0 && pos.qty && Number(pos.qty) > 0 && Number(x.priceUsd) > 0) {
      const trackedShares = Number(pos.qty) / (10 ** Number(pos.decimals || x.decimals || 8));
      const avgBuyPrice = trackedShares > 0 ? (Number(pos.costMicro) / 1e6) / trackedShares : 0;
      const pct = avgBuyPrice > 0 ? ((Number(x.priceUsd) - avgBuyPrice) / avgBuyPrice) * 100 : NaN;
      if (Number.isFinite(pct)) {
        const cls = pct > 0.01 ? 'up' : pct < -0.01 ? 'down' : 'flat';
        const sign = pct > 0 ? '+' : '';
        pnlPill = '<span class="stk-chg ' + cls + '" style="margin-top:2px">' + sign + pct.toFixed(2) + '%</span>';
      }
    }
    return '<button class="tk-row" type="button" data-send="' + esc(x.symbol) + '">'
      + mark
      + '<span class="tk-id"><b>' + esc(x.symbol) + '</b><small>' + esc(x.name) + (price ? ', ' + esc(price) : '') + '</small></span>'
      + '<span class="tk-bal"><b>' + esc(b ? b.text : '0') + '</b>' + (v > 0 ? '<span class="tk-usd">' + esc(money(v)) + '</span>' : '') + pnlPill + '</span></button>';
  }

  function paint() {
    const sub = allTest
      ? 'Test assets on ' + NET
      : heldOrdered.length ? heldOrdered.length + ' held, on ' + NET : 'Nothing held yet, on ' + NET;
    // An empty wallet still gets the card. Withdrawing it when nothing is held hid the only
    // "Buy with USDC" button on the screen, so a brand-new account had no way in at all.
    const empty = !heldOrdered.length && !pending
      ? '<div class="card tk-empty"><b>' + (allTest ? 'No test tokens yet' : 'No stocks yet') + '</b>'
        + '<p>' + (allTest ? 'Send one to try the flow.' : 'Buy a fraction of a share with USDC. It lands in this wallet, priced on chain.') + '</p></div>'
      : '';
    slot.innerHTML = '<div class="tk-dash">'
      + '<div class="tk-dhead"><div class="tk-dhead__t"><h2 class="sec">' + esc(headline) + '</h2><p class="tk-sub">' + esc(sub) + '</p></div>'
      + (total > 0 ? '<div class="tk-total"><small>Total</small><b>' + esc(money(total)) + '</b></div>' : '') + '</div>'
      + (heldOrdered.length ? '<div class="card tk-list">' + heldOrdered.map(rowHtml).join('') + '</div>' : '')
      + empty
      + (pending ? '<div class="card tk-pending"><div class="rows">' + pending + '</div></div>' : '')
      + '<div class="tk-actions"><button class="btn mint" id="tks" type="button"' + (heldOrdered.length ? '' : ' hidden') + '>Send ' + (allTest ? 'a token' : 'a stock') + '</button>'
      // With nothing held, buying is the one thing this screen can do, so it carries the weight
      // rather than sitting beside a Send button that has been hidden.
      + (!allTest ? '<button class="btn ' + (heldOrdered.length ? 'ghost' : 'mint') + '" id="tkbuy" type="button">Buy with USDC</button>' : '')
      + (heldOrdered.length ? '<button class="btn ghost" id="tksell" type="button">Sell</button>' : '')
      + (swSym && heldOrdered.length ? '<button class="btn ghost" id="tkw" type="button">Swap ' + esc(swSym) + '</button>' : '') + '</div></div>';
    const refresh = () => (opts && typeof opts.onRefresh === 'function' ? opts.onRefresh() : mountTokens(root, session, Object.assign({}, opts, { preloadedInfo: null })));
    const sendb = slot.querySelector('#tks');
    if (sendb) sendb.addEventListener('click', () => openTokenSend(session, sendable, (heldOrdered[0] || ordered[0]).symbol, refresh));
    const buyb = slot.querySelector('#tkbuy');
    if (buyb) buyb.addEventListener('click', () => openStockBuy(session, sendable, refresh));
    const sb = slot.querySelector('#tksell');
    if (sb) sb.addEventListener('click', () => openStockSell(session, heldOrdered.map((x) => Object.assign({}, x, { units: (info.balances && info.balances[x.symbol] && info.balances[x.symbol].units) || '0' })), refresh));
    const swb = slot.querySelector('#tkw');
    if (swb) swb.addEventListener('click', () => openSwap(session, sw, () => setTimeout(refresh, 800)));
  }

  paint();
  if (tokLive) document.removeEventListener('dovi:notification', tokLive);
  const refreshLive = () => (opts && typeof opts.onRefresh === 'function' ? opts.onRefresh() : mountTokens(root, session, Object.assign({}, opts, { preloadedInfo: null })));
  let again = null;
  tokLive = (ev) => {
    const k = ev.detail && ev.detail.type;
    if (k !== 'stock_bought' && k !== 'stock_sold') return;
    clearTimeout(again);
    again = setTimeout(() => { if (root.isConnected && root.querySelector('#tok')) refreshLive(); }, 500);
  };
  document.addEventListener('dovi:notification', tokLive);
  slot.onclick = (ev) => {
    const tk = ev.target.closest('[data-tk]');
    if (tk) {
      if (tk.dataset.tk === 'claim') openTokenClaim(tk.dataset.id, session, refreshLive);
      else takeBack(tk.dataset.id, refreshLive);
      return;
    }
    const pick = ev.target.closest('[data-send]');
    if (pick) {
      if (opts && typeof opts.onRowClick === 'function') return opts.onRowClick(pick.dataset.send);
      openTokenSend(session, sendable, pick.dataset.send, refreshLive);
    }
  };
}

export function tokenSelect(list, current, id = 'tks2') {
  return '<label class="field" for="' + id + '" style="margin-top:0">Token</label><select class="input" id="' + id + '"><option value="USDC"' + (current === 'USDC' ? ' selected' : '') + '>USDC' + (TESTNET ? ' (test dollars)' : '') + '</option>' + list.map((x) => '<option value="' + esc(x.symbol) + '"' + (x.symbol === current ? ' selected' : '') + '>' + esc(x.symbol) + ' (' + esc(x.name) + (Number(x.priceUsd) > 0 ? ', $' + Number(x.priceUsd).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '') + (x.test ? ', test' : '') + ')</option>').join('') + '</select>';
}

export function openTokenSend(session, tokenList, symbol, onDone, opts = {}) {
  /* A gift is the same escrow with a different intent: the recipient claims it with one login and
     the sender can take it back once the expiry passes. Only the words and the note differ. */
  const gift = !!opts.gift;
  const list = Array.isArray(tokenList) ? tokenList : [tokenList];
  let t = list.find((x) => x.symbol === symbol) || list[0];
  const s = sheet('', { label: gift ? 'Gift a stock' : 'Send a token', name: 'token-send' });
  function form(err = '') {
    const note = t.test
      ? '<b>Test token.</b> ' + esc(t.name) + ' here is a test token on ' + NET + '. It has no real value.'
      : '<b>' + esc(t.name) + '</b> is a real tokenized stock on ' + NET + '. The recipient claims it into their own wallet.';
    s.set('<div class="rv"><h2>' + (gift ? 'Gift' : 'Send') + '</h2>' + tokenSelect(list, t.symbol) + '<p class="hint" role="note">' + note + (gift ? ' If they do not claim it within 7 days, you can take it back.' : '') + '</p>' +
      '<label class="field" for="tkw">To</label><input class="input" id="tkw" autocomplete="off" placeholder="@handle or email">' +
      '<label class="field" for="tka">Amount in ' + esc(t.symbol) + '</label>' +
      '<div class="tk-amtrow"><input class="input" id="tka" inputmode="decimal" autocomplete="off" placeholder="' + esc(t.min) + '">' +
      (Number(String(t.balanceText || '').replace(/,/g, '')) > 0 ? '<button class="btn sm" id="tkmax" type="button">Max</button>' : '') + '</div>' +
      '<p class="hint" id="tkusd" aria-live="polite"></p>' +
      (gift ? '<label class="field" for="tknote">Message (optional)</label><input class="input" id="tknote" maxlength="140" autocomplete="off" placeholder="Happy birthday">' : '') +
      '<p class="hint">From ' + esc(t.min) + ' to ' + esc(t.max) + ' ' + esc(t.symbol) + ' per payment. No fee.</p>' + '<p class="err" id="tkerr" role="alert"' + (err ? '' : ' hidden') + '>' + esc(err || '') + '</p>' +
      '<button class="btn block mint" id="tkg" type="button">Review</button></div>');
    s.el.querySelector('#tkg').addEventListener('click', (e) => review(e.currentTarget));
    // A live dollar figure, so the sender sees what they are about to part with before Review.
    const amtEl = s.el.querySelector('#tka');
    const usdEl = s.el.querySelector('#tkusd');
    const paintUsd = () => {
      const n = Number(String(amtEl.value || '').trim());
      const p = Number(t.priceUsd);
      if (!usdEl) return;
      if (!(n > 0) || !(p > 0)) { usdEl.textContent = Number(p) > 0 ? '$' + Number(p).toLocaleString('en-US', { maximumFractionDigits: 2 }) + ' per ' + t.symbol : ''; return; }
      usdEl.textContent = '≈ $' + (n * p).toLocaleString('en-US', { maximumFractionDigits: 2 });
    };
    amtEl.addEventListener('input', () => { const e = s.el.querySelector('#tkerr'); if (e) e.hidden = true; paintUsd(); });
    const maxEl = s.el.querySelector('#tkmax');
    if (maxEl) maxEl.addEventListener('click', () => {
      const bal = String(t.balanceText || '0').replace(/,/g, '');
      if (!(Number(bal) > 0)) return;
      amtEl.value = Number(bal) > Number(t.max) ? String(t.max) : bal;
      const e = s.el.querySelector('#tkerr'); if (e) e.hidden = true;
      paintUsd();
    });
    paintUsd();
    s.el.querySelector('#tks2').addEventListener('change', (e) => { if (e.target.value === 'USDC') { s.close(); location.hash = '#send'; return; } t = list.find((x) => x.symbol === e.target.value) || t; form(); });
  }
  async function review(btn) {
    const to = s.el.querySelector('#tkw').value.trim();
    const amount = cleanAmount(s.el.querySelector('#tka').value);
    s.el.querySelector('#tka').value = amount;
    const problem = amountProblem(amount, t);
    if (problem) {
      const e = s.el.querySelector('#tkerr'); if (e) { e.textContent = problem; e.hidden = false; }
      s.el.querySelector('#tka').focus(); return;
    }
    try {
      const d = await busy(btn, () => api('/api/tokens/draft', { method: 'POST', body: { to, amount, symbol: t.symbol, address: session.address, idempotencyKey: crypto.randomUUID(), gift: gift || undefined, note: gift ? (s.el.querySelector('#tknote') || {}).value || undefined : undefined } }));
      s.set('<div class="rv"><h2>' + (gift ? 'Review gift' : 'Review') + '</h2>' + linesHtml([{ label: 'To', value: d.to }, { label: 'Amount', value: d.amountText }, { label: 'Fee', value: 'None' }].concat(gift && d.note ? [{ label: 'Message', value: d.note }] : [])) + '<p class="note">They have 7 days to claim it. If they do not, you can take it back.</p>' +
        '<div class="rv-foot" id="rf"><button class="btn block mint" id="go" type="button">Send ' + esc(d.amountText) + '</button><button class="btn block ghost" id="cx" type="button" style="margin-top:8px">Cancel</button></div></div>');
      s.el.querySelector('#cx').addEventListener('click', s.close);
      s.el.querySelector('#go').addEventListener('click', () => run(d));
    } catch (e) {
      const el = s.el.querySelector('#tkerr'); if (el) { el.textContent = errorText(e); el.hidden = false; }
    }
  }
  async function run(d) {
    s.set('<div class="rv"><h2>Sending</h2>' + stepsHtml([['send', 'Approving and sending'], ['confirm', 'Confirming on', true], ['done', 'Sent']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send';
    try {
      const v = await sendAndConfirm({ txs: d.txs, confirm: () => api('/api/tokens/' + d.claimId + '/funded', { method: 'POST', body: {} }), onStep: (i, st, x) => { last = i; step(i, st, x); } });
      s.lock(false);
      okSheet(s, { title: gift ? 'Gift sent' : 'Sent', body: esc(v.amountText) + ' is waiting for ' + esc(v.to) + '.', extra: '<button class="btn block" id="cp" type="button">Copy claim link</button>', doneLabel: 'Done' });
      const cp = s.el.querySelector('#cp'); if (cp) cp.addEventListener('click', () => copy(v.link));
      if (onDone) onDone();
    } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, friendly(e), last === 'send' ? () => run(d) : null, s.close); }
  }
  form();
}

export async function openTokenClaim(id, session, onDone) {
  const s = sheet('<div class="rv"><div class="skeleton" style="height:200px"></div></div>', { label: 'Claim payment' });
  let c;
  try { c = await api('/api/tokens/claim/' + encodeURIComponent(id)); } catch (e) { s.set('<div class="rv"><h2>Payment not found</h2><p>' + esc(errorText(e)) + '</p></div>'); return; }
  if (c.status !== 'funded') { s.set('<div class="rv"><h2>' + esc(STATUS[c.status] || c.status) + '</h2><p>' + esc(c.amountText) + ' from ' + esc(c.from) + ' is not available to claim.</p></div>'); return; }
  const val = Number(c.priceUsd) > 0 && Number(String(c.amountText).split(' ')[0]) > 0
    ? '≈ $' + (Number(String(c.amountText).split(' ')[0]) * Number(c.priceUsd)).toLocaleString('en-US', { maximumFractionDigits: 2 })
    : '';
  s.set('<div class="rv"><p class="hint">' + esc(c.from) + (c.gift ? ' gifted you' : ' sent you') + '</p><h2>' + esc(c.amountText) + '</h2>'
    + (val ? '<p class="tk-big">' + esc(val) + (c.priceStale ? ' <small>(price may be stale)</small>' : '') + '</p>' : '')
    + (c.note ? '<div class="giftnote" role="note"><span class="giftnote-star" aria-hidden="true">✦</span><div class="giftnote-body"><span class="giftnote-label">A note from ' + esc(c.from) + '</span><p class="giftnote-text">&ldquo;' + esc(c.note) + '&rdquo;</p></div></div>' : '')
    + '<p class="hint" role="note">' + (c.test ? '<b>Test token</b> on ' + NET + '.' : '<b>' + esc(c.symbol) + '</b> is a tokenized stock on ' + NET + '. It lands in your wallet when you claim.') + '</p>'
    + '<div class="rv-foot" id="rf"><button class="btn block mint" id="cl" type="button">Claim</button></div></div>');
  s.el.querySelector('#cl').addEventListener('click', async () => {
    s.set('<div class="rv"><h2>Claiming</h2>' + stepsHtml([['send', 'Claiming on the network'], ['confirm', 'Confirming on', true], ['done', 'In your account']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send';
    try {
      const p = await api('/api/tokens/' + encodeURIComponent(id) + '/prepare-claim', { method: 'POST', body: { address: session.address } });
      let v;
      try {
        v = await sendAndConfirm({ txs: [p.tx], confirm: (txHash) => api('/api/tokens/' + encodeURIComponent(id) + '/claimed', { method: 'POST', body: { txHash: txHash || undefined } }), onStep: (i, st, x) => { last = i; step(i, st, x); } });
      } catch (sendErr) {
        const msgStr = String((sendErr && sendErr.message) || sendErr || '');
        if (/insufficient balance|useroperation|precheck failed|paymaster|sponsor|failed to send user operation/i.test(msgStr)) {
          step('send', 'active', 'Covering network fee for you...');
          v = await api('/api/tokens/' + encodeURIComponent(id) + '/relay-claim', { method: 'POST', body: { address: session.address } });
          step('send', 'done'); step('confirm', 'done'); step('done', 'done');
        } else {
          throw sendErr;
        }
      }
      s.lock(false); okSheet(s, { title: 'Claimed', body: esc(v.amountText) + ' is in your account.' + (c.note ? ' The message with it: \u201c' + esc(c.note) + '\u201d' : '') });
      if (onDone) onDone();
    } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, friendly(e), null, s.close); }
  });
}

export async function openStockBuy(session, tokenList, onDone, initialUsd = '') {
  const list = (Array.isArray(tokenList) ? tokenList : [tokenList]).filter((x) => x && !x.test);
  if (!list.length) return;
  let t = list.find((x) => x.symbol === list[0].symbol) || list[0];
  const s = sheet('', { label: 'Buy a stock', name: 'stock-buy' });
  const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });

  function form(err = '', prevUsd = '') {
    s.set('<div class="rv"><h2>Buy a stock</h2>'
      + '<p class="hint" role="note">Pay USDC on ' + esc(NET) + '. The route, the pool and the price are read on chain, and you sign the swap yourself.</p>'
      + '<label class="field" for="bks" style="margin-top:0">Stock</label><select class="input" id="bks">'
      + list.map((x) => '<option value="' + esc(x.symbol) + '"' + (x.symbol === t.symbol ? ' selected' : '') + '>' + esc(x.symbol) + ' (' + esc(x.name) + (Number(x.priceUsd) > 0 ? ', ' + money(x.priceUsd) : '') + ')</option>').join('')
      + '</select>'
      + '<label class="field" for="bka">USDC to spend</label><input class="input" id="bka" inputmode="decimal" autocomplete="off" placeholder="5" value="' + esc(prevUsd) + '" aria-describedby="bklive">'
      + '<div class="tk-quick">' + [1, 5, 10, 25].map((a) => '<button class="btn sm ghost" type="button" data-a="' + a + '">$' + a + '</button>').join('') + '</div>'
      + '<p class="live-line" id="bklive" role="status" aria-live="polite"></p>'
      + (err ? '<p class="err" role="alert">' + esc(err) + '</p>' : '')
      + '<button class="btn block mint" id="bkq" type="button">Review and buy</button></div>');
    s.el.querySelector('#bks').addEventListener('change', (e) => { t = list.find((x) => x.symbol === e.target.value) || t; form('', s.el.querySelector('#bka').value); });
    const inp = s.el.querySelector('#bka');
    const kick = () => {
      const usd = Number(String(inp.value || '').trim());
      const line = s.el.querySelector('#bklive');
      clearTimeout(liveTimer);
      liveSeq += 1; // anything already in flight is about older input and must not paint
      if (!(usd > 0)) { line.textContent = ''; line.dataset.tone = ''; return; }
      line.textContent = 'Checking the price…'; line.dataset.tone = '';
      // Typing is a burst of keystrokes; quote the pause, not every character.
      liveTimer = setTimeout(() => liveQuote(line, usd), 350);
    };
    inp.addEventListener('input', kick);
    s.el.querySelectorAll('.tk-quick [data-a]').forEach((b) => b.addEventListener('click', () => { inp.value = b.dataset.a; kick(); }));
    s.el.querySelector('#bkq').addEventListener('click', (e) => quote(e.currentTarget));
    if (prevUsd && Number(prevUsd) > 0) kick();
  }

  /* The estimate that follows the amount. It never blocks the field and never claims more than the
     quote says: a thin route is named as thin, with the number that makes it thin. */
  async function liveQuote(line, usd) {
    const seq = ++liveSeq;
    const key = t.symbol + ':' + usd;
    let q = liveCache.get(key);
    if (q && Date.now() - q.at < 8000) q = q.q;
    else {
      q = null;
      try { q = await api('/api/stocks/swap/quote?symbol=' + encodeURIComponent(t.symbol) + '&usd=' + encodeURIComponent(usd)); } catch { q = null; }
      liveCache.set(key, { at: Date.now(), q });
    }
    if (seq !== liveSeq || !line.isConnected) return; // a later keystroke already won
    if (!q || !q.ok) { line.textContent = 'No route right now. Try a smaller amount.'; line.dataset.tone = 'bad'; return; }
    const out = Number(q.amountOutText);
    const parts = ['≈ ' + out.toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + q.symbol];
    if (q.impactPct != null) parts.push('impact ' + q.impactPct + '%');
    if (!q.usable) { parts.push('too thin for this size'); line.dataset.tone = 'bad'; } else line.dataset.tone = '';
    line.textContent = parts.join(', ');
  }

  async function quote(btn) {
    const usd = Number(String(s.el.querySelector('#bka').value || '').trim());
    if (!(usd > 0)) return form('Enter how much USDC to spend.');
    let q = null;
    try { q = await busy(btn, () => api('/api/stocks/swap/quote?symbol=' + encodeURIComponent(t.symbol) + '&usd=' + encodeURIComponent(usd))); }
    catch (e) { return form(errorText(e)); }
    if (!q || !q.ok) return form('No route right now (' + String((q && q.error) || 'no answer') + ').');
    const out = Number(q.amountOutText);
    const rows = linesHtml([
      { label: 'You pay', value: money(q.inUsd) + ' USDC' },
      { label: 'You get', value: out.toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + q.symbol },
      { label: 'Route', value: q.hopsCount === 1 ? 'One pool' : q.hopsCount + ' pools' },
      { label: 'Price impact', value: q.impactPct == null ? 'unknown' : q.impactPct + '%' },
    ]);
    // The floor is a promise about the worst fill, so it is read at the token's own decimals and
    // only claimed when the quote actually carried one.
    const floor = q.minOut ? Number(q.minOut) / 10 ** Number(q.decimals || 8) : null;
    const note = q.usable
      ? (floor ? '<p class="note">The swap will not fill below ' + floor.toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + esc(q.symbol) + '.</p>' : '<p class="note">You will get at least ' + out.toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + esc(q.symbol) + ' or the swap reverts.</p>')
      : '<p class="note">Not enough on-chain liquidity right now: the best route would cost ' + Math.abs(q.impactPct || 100) + ' percent. Try a smaller amount later.</p>';
    s.set('<div class="rv"><h2>' + esc(q.symbol) + '</h2>' + rows + note
      + '<div id="fl"></div>'
      + '<div class="rv-foot" id="rf"><button class="btn block mint" id="bkgo" type="button"' + (q.usable ? '' : ' disabled') + '>Buy ' + esc(q.symbol) + '</button>'
      + '<button class="btn block ghost" id="bkback" type="button" style="margin-top:8px">Back</button></div></div>');
    s.el.querySelector('#bkback').addEventListener('click', () => form());
    const go = s.el.querySelector('#bkgo');
    if (q.usable) go.addEventListener('click', (e) => buy(e.currentTarget, usd, q));
    offerFlash(usd, q);
  }

  /* The aggregated market venue, offered only when it is actually better: our route is thin, or
     it is well away from the market price. It fills through many pools, so it is a different
     promise from the one our own router makes and is labelled as such. */
  async function offerFlash(usd, ours) {
    const slot = s.el.querySelector('#fl');
    if (!slot) return;
    let f = null;
    try { f = await api('/api/stocks/flash/quote?symbol=' + encodeURIComponent(t.symbol) + '&usd=' + encodeURIComponent(usd)); } catch { return; }
    if (!f || !f.ok || !f.usable) return;
    const mine = ours && ours.usable ? Number(ours.impactPct) : null;
    const theirs = Number(f.impactPct);
    // Only when it is actually the better deal, or when ours cannot fill at all. A worse price
    // under a good one is noise, not a choice.
    if (mine != null && Number.isFinite(mine) && theirs <= mine + 0.2) return;
    if (!s.el.querySelector('#fl')) return;
    slot.innerHTML = '<div class="flash-box"><div class="flash-h"><b>Market price</b><span class="chip">Aggregated</span></div>'
      + '<p class="flash-p">You get <b>' + Number(f.amountOutText).toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + esc(t.symbol) + '</b> for ' + money(usd) + ' USDC'
      + (f.impactPct == null ? '' : ', impact ' + f.impactPct + '%') + '.</p>'
      + '<button class="btn block" id="flgo" type="button">Buy ' + esc(t.symbol) + ' at market</button>'
      + '<p class="note">Filled by the market venue across many pools, not only DOVI\'s own.</p></div>';
    slot.querySelector('#flgo').addEventListener('click', (e) => buyFlash(e.currentTarget, usd, f));
  }

  async function buyFlash(btn, usd, f) {
    const amountInMicro = String(Math.round(usd * 1e6));
    s.set('<div class="rv"><h2>Buying ' + esc(t.symbol) + '</h2>' + stepsHtml([['send', 'Approving and ordering'], ['confirm', 'Waiting for the market', true], ['done', 'Bought']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send';
    try {
      if (f.approveTx) {
        step('send', 'active', 'Approve in your wallet. Network fees are covered.');
        await wallet.sendCalls([{ to: f.approveTx.to, data: f.approveTx.data }]);
        await waitAllowance(t.symbol, 'buy', approveSpender(f.approveTx), amountInMicro, step);
      }
      last = 'send';
      step('send', 'active', 'Sign the order in your wallet');
      const userSignature = await wallet.signTypedData(f.orderTypedData);
      let permitSignature = null;
      if (f.permitTypedData) permitSignature = await wallet.signTypedData(f.permitTypedData);
      step('send', 'done'); last = 'confirm'; step('confirm', 'active', 'Sending it to the market');
      const r = await api('/api/stocks/flash/order', { method: 'POST', body: {
        symbol: t.symbol, direction: 'buy', amountInMicro, quoteId: f.quoteId,
        orderTypedData: f.orderTypedData, userSignature,
        permitTypedData: f.permitTypedData, permitSignature, maxSlippage: f.recommendedSlippage,
      } });
      if (!r || !r.ok) throw new Error((r && r.message) || 'The order was not accepted.');
      step('confirm', 'done'); step('done', 'done');
      s.lock(false);
      okSheet(s, {
        title: 'Order placed',
        body: 'About ' + esc(f.amountOutText) + ' ' + esc(t.symbol) + ' is on its way. It appears in your holdings once it settles.',
        extra: linesHtml([
          { label: 'Asset', value: t.symbol },
          { label: 'Spent', value: money(usd) + ' USDC' },
          { label: 'Estimated', value: '~' + f.amountOutText + ' ' + t.symbol },
          { label: 'Venue', value: 'Market aggregated' },
        ]),
      });
      if (onDone) onDone();
    } catch (e) {
      s.lock(false);
      // The reason goes in the step itself, so it cannot be lost if the footer is gone.
      const why = errorText(tradeFriendly(e, 'USDC'));
      step(last, 'fail', why);
      failFoot(s.el, new Error(why), () => { const g = s.el.querySelector('#flgo'); if (g) buyFlash(g, usd, f); }, s.close);
    }
  }

  async function buy(btn, usd, q, attempt = 1) {
    let built = null; let sent = false;
    try { built = await busy(btn, () => api('/api/stocks/swap/build', { method: 'POST', body: { symbol: t.symbol, usd, minOut: q.minOut } })); }
    catch (e) { if (e && e.code === 'pin_cancelled') return; return form(errorText(e), String(usd)); }
    // The server names the refusal when it can (thin pool, no price, no route); show that, not a code.
    if (!built || !built.ok) return form((built && built.message) || 'The trade could not be prepared. Try again in a moment.', String(usd));
    s.set('<div class="rv"><h2>Buying</h2>' + stepsHtml([['send', 'Approving and swapping'], ['confirm', 'Confirming on', true], ['done', 'Bought']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send';
    try {
      const txs = built.txs.slice();
      if (txs.length > 1) {
        const appr = txs.shift();
        step('send', 'active', 'Approve in your wallet. Network fees are covered.');
        await wallet.sendCalls([{ to: appr.to, data: appr.data }]);
        await waitAllowance(t.symbol, 'buy', approveSpender(appr, built.router || (txs[0] && txs[0].to)), q.amountIn || String(Math.round(usd * 1e6)), step);
      }
      const before = await lastOrderId();
      await sendAndConfirm({ txs, confirm: async () => { sent = true; const f = await waitFill(t.symbol, before, 'buy'); return { amountText: f.qty }; }, onStep: (i, st, x) => { last = i; step(i, st, x); } });
      s.lock(false);
      okSheet(s, {
        title: 'Bought',
        body: 'About ' + esc(q.amountOutText) + ' ' + esc(q.symbol) + ' is in your wallet.',
        extra: linesHtml([
          { label: 'Asset', value: q.symbol },
          { label: 'Spent', value: money(usd) + ' USDC' },
          { label: 'Received', value: '~' + q.amountOutText + ' ' + q.symbol },
          { label: 'Network', value: NET },
        ]),
      });
      if (onDone) onDone();
    } catch (e) {
      s.lock(false);
      // Once the swap is away it may still land, so it is never re-signed from here.
      const why = sent ? SETTLING : errorText(tradeFriendly(e, 'USDC'));
      step(last, 'fail', why);
      failFoot(s.el, new Error(why), sent ? null : () => buy(null, usd, q, attempt + 1), s.close);
    }
  }
  void session;
  form('', initialUsd ? String(initialUsd) : '');
}

/** Selling a held stock back to USDC. Sized in the token's own units, because a holder thinks in
    shares rather than in what they are worth today, with the held balance one tap away. */
export async function openStockSell(session, holdings, onDone) {
  const list = (Array.isArray(holdings) ? holdings : [holdings]).filter((x) => x && Number(x.units) > 0);
  if (!list.length) return;
  let t = list[0];
  const s = sheet('', { label: 'Sell a stock', name: 'stock-sell' });
  const money = (n) => '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
  const held = (x) => Number(x.units) / 10 ** Number(x.decimals);

  const unitsToDec = (uStr, dec) => {
    const d = Number(dec);
    const v = BigInt(String(uStr || '0'));
    const base = 10n ** BigInt(d);
    const w = v / base;
    const f = String(v % base).padStart(d, '0').replace(/0+$/, '');
    return f ? w + '.' + f : String(w);
  };
  const decToUnits = (text, dec) => {
    const clean = String(text || '').trim().replace(/,/g, '');
    if (!/^\d+(?:\.\d+)?$/.test(clean)) return '0';
    const d = Number(dec);
    const [w, f = ''] = clean.split('.');
    const frac = (f + '0'.repeat(d)).slice(0, d);
    return (BigInt(w || '0') * (10n ** BigInt(d)) + BigInt(frac || '0')).toString();
  };

  function form(err = '', prevText = '') {
    s.set('<div class="rv"><h2>Sell a stock</h2>'
      + '<p class="hint" role="note">You get USDC on ' + esc(NET) + '. The route, the pool and the price are read on chain, and you sign the swap yourself.</p>'
      + (list.length > 1 ? '<label class="field" for="sls" style="margin-top:0">Stock</label><select class="input" id="sls">'
        + list.map((x) => '<option value="' + esc(x.symbol) + '"' + (x.symbol === t.symbol ? ' selected' : '') + '>' + esc(x.symbol) + ' (' + held(x).toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' held)</option>').join('')
        + '</select>' : '<p class="note">You hold ' + held(t).toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + esc(t.symbol) + '.</p>')
      + '<label class="field" for="sla">' + esc(t.symbol) + ' to sell</label><input class="input" id="sla" inputmode="decimal" autocomplete="off" placeholder="0" value="' + esc(prevText) + '" aria-describedby="sllive">'
      + '<div class="tk-quick">' + [25, 50, 100].map((p) => '<button class="btn sm ghost" type="button" data-p="' + p + '">' + (p === 100 ? 'All' : p + '%') + '</button>').join('') + '</div>'
      + '<p class="live-line" id="sllive" role="status" aria-live="polite"></p>'
      + (err ? '<p class="err" role="alert">' + esc(err) + '</p>' : '')
      + '<button class="btn block mint" id="slq" type="button">Review and sell</button></div>');
    const sel = s.el.querySelector('#sls');
    if (sel) sel.addEventListener('change', (e) => { t = list.find((x) => x.symbol === e.target.value) || t; form(); });
    s.el.querySelectorAll('.tk-quick [data-p]').forEach((b) => b.addEventListener('click', () => {
      const p = BigInt(Number(b.dataset.p));
      const u = (BigInt(String(t.units || '0')) * p) / 100n;
      const inp = s.el.querySelector('#sla');
      inp.value = unitsToDec(u, t.decimals);
    }));
    s.el.querySelector('#slq').addEventListener('click', (e) => quote(e.currentTarget));
    const inp = s.el.querySelector('#sla');
    const kick = () => {
      const text = String(inp.value || '').trim();
      const line = s.el.querySelector('#sllive');
      clearTimeout(liveTimer);
      sellSeq += 1; // a late answer for older input must not paint over a cleared field
      if (!(Number(text) > 0)) { line.textContent = ''; line.dataset.tone = ''; return; }
      line.textContent = 'Checking the price…'; line.dataset.tone = '';
      liveTimer = setTimeout(() => liveSell(line, text), 350);
    };
    inp.addEventListener('input', kick);
    // The percentage buttons write the field directly, so they ask for the estimate themselves.
    s.el.querySelectorAll('.tk-quick [data-p]').forEach((btn) => btn.addEventListener('click', kick));
  }

  let sellSeq = 0;
  async function liveSell(line, text) {
    const seq = ++sellSeq;
    const units = decToUnits(text, t.decimals);
    if (units === '0') { line.textContent = ''; return; }
    let q = null;
    try { q = await api('/api/stocks/sell/quote?symbol=' + encodeURIComponent(t.symbol) + '&units=' + encodeURIComponent(units)); } catch { q = null; }
    if (seq !== sellSeq || !line.isConnected) return;
    if (!q || !q.ok) { line.textContent = q && q.error === 'over_held' ? 'That is more ' + t.symbol + ' than you hold.' : 'No route right now. Try a smaller amount.'; line.dataset.tone = 'bad'; return; }
    const parts = ['≈ ' + money(q.outUsd) + ' USDC'];
    if (q.impactPct != null) parts.push('impact ' + q.impactPct + '%');
    if (!q.usable) { parts.push('too thin for this size'); line.dataset.tone = 'bad'; } else line.dataset.tone = '';
    line.textContent = parts.join(', ');
  }

  async function quote(btn) {
    const text = String(s.el.querySelector('#sla').value || '').trim();
    if (!text) return form('Enter how much ' + t.symbol + ' to sell.');
    const units = decToUnits(text, t.decimals);
    if (units === '0') return form('Enter a valid amount of ' + t.symbol + ' to sell.', text);
    let q = null;
    try { q = await busy(btn, () => api('/api/stocks/sell/quote?symbol=' + encodeURIComponent(t.symbol) + '&units=' + encodeURIComponent(units))); }
    catch (e) { return form(errorText(e)); }
    if (!q || !q.ok) return form(q && q.error === 'over_held' ? 'You do not hold that much ' + t.symbol + '.' : 'No route right now (' + String((q && q.error) || 'no answer') + ').');
    const rows = linesHtml([
      { label: 'You sell', value: Number(text).toLocaleString('en-US', { maximumFractionDigits: 8 }) + ' ' + q.symbol },
      { label: 'You get', value: money(q.outUsd) + ' USDC' },
      { label: 'Route', value: q.hopsCount === 1 ? 'One pool' : q.hopsCount + ' pools' },
      { label: 'Price impact', value: q.impactPct == null ? 'unknown' : q.impactPct + '%' },
    ]);
    const note = q.usable
      ? (q.minOut ? '<p class="note">The swap will not fill below ' + money(Number(q.minOut) / 1e6) + ' USDC.</p>' : '<p class="note">You get ' + money(q.outUsd) + ' USDC or the swap reverts.</p>')
      : '<p class="note">Not enough on-chain liquidity right now: the best route would cost ' + Math.abs(q.impactPct || 100) + ' percent. Try a smaller amount later.</p>';
    s.set('<div class="rv"><h2>Sell ' + esc(q.symbol) + '</h2>' + rows + note
      + '<div id="fl"></div>'
      + '<div class="rv-foot" id="rf"><button class="btn block mint" id="slgo" type="button"' + (q.usable ? '' : ' disabled') + '>Sell for USDC</button>'
      + '<button class="btn block ghost" id="slback" type="button" style="margin-top:8px">Back</button></div></div>');
    s.el.querySelector('#slback').addEventListener('click', () => form());
    const go = s.el.querySelector('#slgo');
    if (q.usable) go.addEventListener('click', (e) => sell(e.currentTarget, units, q));
    offerFlashSell(units, q);
  }

  /* The same second venue on the way out. A sale that the wallet cannot land is worse than a worse
     price, so the market is offered whenever it is close to ours. */
  async function offerFlashSell(units, ours) {
    const slot = s.el.querySelector('#fl');
    if (!slot) return;
    let f = null;
    try { f = await api('/api/stocks/flash/quote?symbol=' + encodeURIComponent(t.symbol) + '&units=' + encodeURIComponent(units)); } catch { return; }
    if (!f || !f.ok || !f.usable) return;
    const mine = ours && ours.usable ? Number(ours.impactPct) : null;
    const theirs = Number(f.impactPct);
    if (ours && ours.usable && Number(f.outUsd) <= Number(ours.outUsd)) return;
    if (mine != null && Number.isFinite(mine) && theirs <= mine + 0.2) return;
    if (!s.el.querySelector('#fl')) return;
    const sellQty = (Number(units) / Math.pow(10, t.decimals || 8)).toLocaleString('en-US', { maximumFractionDigits: 8 });
    slot.innerHTML = '<div class="flash-box"><div class="flash-h"><b>Market price</b><span class="chip">Aggregated</span></div>'
      + '<p class="flash-p">You get <b>' + money(f.outUsd) + ' USDC</b> for ' + sellQty + ' ' + esc(t.symbol)
      + (f.impactPct == null ? '' : ', impact ' + f.impactPct + '%') + '.</p>'
      + '<button class="btn block" id="flgs" type="button">Sell at market</button>'
      + '<p class="note">Filled by the market venue across many pools, not only DOVI\'s own.</p></div>';
    slot.querySelector('#flgs').addEventListener('click', (e) => sellFlash(e.currentTarget, units, f));
  }

  async function sellFlash(btn, units, f) {
    s.set('<div class="rv"><h2>Selling ' + esc(t.symbol) + '</h2>' + stepsHtml([['send', 'Approving and ordering'], ['confirm', 'Waiting for the market', true], ['done', 'Sold']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send';
    try {
      if (f.approveTx) {
        step('send', 'active', 'Approve in your wallet. Network fees are covered.');
        await wallet.sendCalls([{ to: f.approveTx.to, data: f.approveTx.data }]);
        await waitAllowance(t.symbol, 'sell', approveSpender(f.approveTx), units, step);
      }
      step('send', 'active', 'Sign the order in your wallet');
      const userSignature = await wallet.signTypedData(f.orderTypedData);
      let permitSignature = null;
      if (f.permitTypedData) permitSignature = await wallet.signTypedData(f.permitTypedData);
      step('send', 'done'); last = 'confirm'; step('confirm', 'active', 'Sending it to the market');
      const r = await api('/api/stocks/flash/order', { method: 'POST', body: {
        symbol: t.symbol, direction: 'sell', amountInMicro: units, quoteId: f.quoteId,
        orderTypedData: f.orderTypedData, userSignature,
        permitTypedData: f.permitTypedData, permitSignature, maxSlippage: f.recommendedSlippage,
      } });
      if (!r || !r.ok) throw new Error((r && r.message) || 'The order was not accepted.');
      step('confirm', 'done'); step('done', 'done');
      s.lock(false);
      const soldQty = unitsToDec(units, t.decimals);
      okSheet(s, {
        title: 'Order placed',
        body: 'Your ' + esc(t.symbol) + ' sale is on its way. The USDC appears once it settles.',
        extra: linesHtml([
          { label: 'Asset', value: t.symbol },
          { label: 'Sold', value: soldQty + ' ' + t.symbol },
          { label: 'Estimated', value: '~' + money(f.outUsd) + ' USDC' },
          { label: 'Venue', value: 'Market aggregated' },
        ]),
      });
      if (onDone) onDone();
    } catch (e) {
      s.lock(false);
      const why = errorText(tradeFriendly(e, t.symbol));
      step(last, 'fail', why);
      failFoot(s.el, new Error(why), () => { const g = s.el.querySelector('#flgs'); if (g) sellFlash(g, units, f); }, s.close);
    }
  }

  async function sell(btn, units, q, attempt = 1) {
    let built = null;
    try { built = await busy(btn, () => api('/api/stocks/sell/build', { method: 'POST', body: { symbol: t.symbol, units, minOut: q.minOut } })); }
    catch (e) { if (e && e.code === 'pin_cancelled') return; return form(errorText(e), unitsToDec(units, t.decimals)); }
    // The server names the refusal when it can (thin pool, no price, no route); show that, not a code.
    if (!built || !built.ok) return form((built && built.message) || 'The trade could not be prepared. Try again in a moment.', unitsToDec(units, t.decimals));
    s.set('<div class="rv"><h2>Selling</h2>' + stepsHtml([['send', 'Approving and swapping'], ['confirm', 'Confirming on', true], ['done', 'Sold']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>');
    const step = stepper(s.el); s.lock(true); let last = 'send'; let sent = false;
    try {
      const txs = built.txs.slice();
      if (txs.length > 1) {
        const appr = txs.shift();
        step('send', 'active', 'Approve in your wallet. Network fees are covered.');
        await wallet.sendCalls([{ to: appr.to, data: appr.data }]);
        await waitAllowance(t.symbol, 'sell', approveSpender(appr, built.router || (txs[0] && txs[0].to)), units, step);
      }
      const before = await lastOrderId();
      await sendAndConfirm({ txs, confirm: async () => { sent = true; const f = await waitFill(t.symbol, before, 'sell'); return { amountText: f.qty }; }, onStep: (i, st, x) => { last = i; step(i, st, x); } });
      s.lock(false);
      const soldQty = unitsToDec(units, t.decimals);
      okSheet(s, {
        title: 'Sold',
        body: 'About ' + money(q.outUsd) + ' USDC is in your wallet.',
        extra: linesHtml([
          { label: 'Asset', value: t.symbol },
          { label: 'Sold', value: soldQty + ' ' + t.symbol },
          { label: 'Received', value: '~' + money(q.outUsd) + ' USDC' },
          { label: 'Network', value: NET },
        ]),
      });
      if (onDone) onDone();
    } catch (e) {
      s.lock(false);
      const why = sent ? SETTLING : errorText(tradeFriendly(e, t.symbol));
      step(last, 'fail', why);
      failFoot(s.el, new Error(why), sent ? null : () => sell(null, units, q, attempt + 1), s.close);
    }
  }
  void session;
  form();
}

async function takeBack(id, onDone) {
  const s = sheet('<div class="rv"><h2>Taking it back</h2>' + stepsHtml([['send', 'Returning to you'], ['confirm', 'Confirming on', true], ['done', 'Returned']], NET) + '<div class="rv-foot" id="rf">Keep this window open.</div></div>', { label: 'Take back' });
  const step = stepper(s.el); s.lock(true); let last = 'send';
  try {
    const p = await api('/api/tokens/' + encodeURIComponent(id) + '/prepare-reclaim', { method: 'POST', body: {} });
    const v = await sendAndConfirm({ txs: [p.tx], confirm: () => api('/api/tokens/' + encodeURIComponent(id) + '/reclaimed', { method: 'POST', body: {} }), onStep: (i, st, x) => { last = i; step(i, st, x); } });
    s.lock(false); okSheet(s, { title: 'Returned', body: esc(v.amountText) + ' is back in your account.' });
    if (onDone) onDone();
  } catch (e) { s.lock(false); step(last, 'fail', ''); failFoot(s.el, friendly(e), null, s.close); }
}

void timeAgo; void toast;
