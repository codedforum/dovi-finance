'use strict';

const views = [...document.querySelectorAll('[data-view]')];
const navLinks = [...document.querySelectorAll('[data-nav]')];
const toast = document.querySelector('#toast');
let toastTimer;

function showToast(message) {
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}

function route() {
  const requested = location.hash.slice(1) || 'home';
  const routeName = views.some((view) => view.dataset.view === requested) ? requested : 'home';
  views.forEach((view) => view.classList.toggle('active', view.dataset.view === routeName));
  navLinks.forEach((link) => link.classList.toggle('active', link.dataset.nav === routeName));
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

window.addEventListener('hashchange', route);
document.querySelectorAll('[data-go]').forEach((button) => {
  button.addEventListener('click', () => { location.hash = button.dataset.go; });
});

document.querySelectorAll('[data-action]').forEach((button) => {
  button.addEventListener('click', () => {
    const a = button.dataset.action;
    if (a === 'withdraw') { location.hash = 'send'; }          // withdraw = send out
    else if (a === 'add' || a === 'request') { openReceive(); } // dedicated Receive screen
    else showToast('Coming soon');
  });
});
document.querySelectorAll('[data-preview]').forEach((button) => {
  button.addEventListener('click', () => showToast('This flow is queued for the wallet integration sprint.'));
});

const accountModal = document.querySelector('#accountModal');

let doviWallet = null;
let _balHidden = false, _lastBal = null;
const NGN_RATE = 1600; // indicative only; the dollar figure is the real balance
function fmtUSD(n) { return '$' + Number(n || 0).toFixed(2); }
function setBalanceDisplay(b) {
  _lastBal = b;
  const el = document.querySelector('#balanceValue');
  const ngn = document.querySelector('.balance-meta span');
  if (el) el.textContent = _balHidden ? '\u2022\u2022\u2022\u2022' : fmtUSD(b.total);
  if (ngn) ngn.textContent = _balHidden ? '\u2248 \u20a6\u2022\u2022\u2022' : '\u2248 \u20a6' + (b.total * NGN_RATE).toLocaleString(undefined, { maximumFractionDigits: 2 });
  const bals = document.querySelectorAll('#walletCards .wallet-card .wc-bal');
  if (bals.length === 3 && b.chains) {
    const evmBal = (b.chains.base || 0) + (b.chains.arc || 0) + (b.chains.robinhood || 0);
    const vals = [evmBal, b.chains.solana || 0, b.chains.sui || 0];
    bals.forEach((sp, i) => { sp.textContent = fmtUSD(vals[i]); });
  }
}
async function refreshBalance() {
  try { const m = await import('/js/dovi-cdp.js'); const b = await m.balances(); if (b) setBalanceDisplay(b); } catch (e) {}
}
function shortAddr(a) { return a ? a.slice(0, 6) + '\u2026' + a.slice(-4) : '\u2014'; }
function renderWallet(w) {
  if (!w || !w.evm) return;
  doviWallet = w;
  const login = document.querySelector('#accountLogin'); if (login) login.hidden = true;
  const authed = document.querySelector('#accountAuthed'); if (authed) authed.hidden = false;
  const cards = document.querySelector('#walletCards');
  if (cards) {
    cards.innerHTML = [['Base, Robinhood, Arc', w.evm], ['Solana', w.solana], ['Sui', w.sui]]
      .map(([k, v]) => '<div class="wallet-card"><span class="wc-net">' + k + '<small class="wc-bal">\u2014</small></span><span class="wc-right"><code class="wc-addr" data-copy="' + (v || '') + '">' + shortAddr(v) + '</code><button type="button" class="wc-copy" data-copy="' + (v || '') + '" aria-label="Copy address">\u29C9</button></span></div>').join('');
    cards.querySelectorAll('[data-copy]').forEach((c) => c.addEventListener('click', () => { try { navigator.clipboard.writeText(c.dataset.copy); showToast('Address copied'); } catch (e) {} }));
  }
  fetch('/api/auth/me', { credentials: 'include' }).then((r) => r.json()).then((d) => {
    const id = d && d.identity, el = document.querySelector('#authedId');
    if (el) el.textContent = !id ? 'Guest wallet' : id.indexOf('email:') === 0 ? id.slice(6) : id.indexOf('google:') === 0 ? 'Signed in with Google' : 'Guest wallet';
  }).catch(() => {});
  refreshBalance();
}
function authMsg(text, kind) { const el = document.querySelector('#authMsg'); if (!el) return; el.textContent = text || ''; el.hidden = !text; el.className = 'auth-msg' + (kind ? ' ' + kind : ''); }
let _authWired = false;
function wireAuth(m) {
  const emailForm = document.querySelector('#emailForm');
  const codeStep = document.querySelector('#codeStep');
  let pendingEmail = null;
  if (emailForm) emailForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = document.querySelector('#emailInput').value.trim();
    if (!email) return;
    const btn = document.querySelector('#emailStartBtn'); btn.disabled = true; authMsg('Sending code\u2026');
    try {
      const r = await m.emailStart(email);
      pendingEmail = email; emailForm.hidden = true; codeStep.hidden = false;
      if (r && r.devCode) authMsg('Preview code ' + r.devCode + '. Email delivery is not configured yet.', 'dev');
      else authMsg('We sent a code to ' + email + '.');
      document.querySelector('#codeInput').focus();
    } catch (err) { authMsg(err.message || 'Could not send a code', 'err'); }
    finally { btn.disabled = false; }
  });
  const verifyBtn = document.querySelector('#codeVerifyBtn');
  if (verifyBtn) verifyBtn.addEventListener('click', async () => {
    const code = document.querySelector('#codeInput').value.trim();
    if (!code || !pendingEmail) return;
    verifyBtn.disabled = true; authMsg('Verifying\u2026');
    try { renderWallet(await m.emailVerify(pendingEmail, code)); authMsg(''); }
    catch (err) { authMsg(err.message || 'That code did not match', 'err'); }
    finally { verifyBtn.disabled = false; }
  });
  const codeBack = document.querySelector('#codeBack');
  if (codeBack) codeBack.addEventListener('click', () => { codeStep.hidden = true; emailForm.hidden = false; authMsg(''); });
  const guest = document.querySelector('#guestLogin');
  if (guest) guest.addEventListener('click', async () => { authMsg('Opening\u2026'); try { renderWallet(await m.loginCustom()); authMsg(''); } catch (err) { authMsg(err.message || 'Could not open a wallet', 'err'); } });
}
async function openAccount() {
  accountModal.hidden = false;
  document.body.style.overflow = 'hidden';
  try {
    const m = await import('/js/dovi-cdp.js');
    if (!_authWired) { wireAuth(m); _authWired = true; }
    const w = await m.currentAddrs();
    if (w && w.evm) { renderWallet(w); return; }
    document.querySelector('#accountLogin').hidden = false;
    document.querySelector('#accountAuthed').hidden = true;
    const or = document.querySelector('#authOr');
    const ok = await m.initGoogle(document.querySelector('#gsiButton'), (ww, err) => { if (err) return authMsg(err.message || 'Google sign-in failed', 'err'); renderWallet(ww); });
    if (or) or.hidden = !ok;
  } catch (e) {}
}
document.querySelector('#signOutBtn')?.addEventListener('click', async () => {
  try { const m = await import('/js/dovi-cdp.js'); await m.signOut(); } catch (e) {}
  doviWallet = null;
  const authed = document.querySelector('#accountAuthed'); if (authed) authed.hidden = true;
  const login = document.querySelector('#accountLogin'); if (login) login.hidden = false;
  const cs = document.querySelector('#codeStep'); if (cs) cs.hidden = true;
  const ef = document.querySelector('#emailForm'); if (ef) ef.hidden = false;
  const ei = document.querySelector('#emailInput'); if (ei) ei.value = '';
  authMsg('');
  showToast('Signed out');
  setBalanceDisplay({ total: 0, chains: {} });
});
document.querySelector('#balanceToggle')?.addEventListener('click', () => {
  _balHidden = !_balHidden;
  if (_lastBal) setBalanceDisplay(_lastBal);
  else { const el = document.querySelector('#balanceValue'); if (el) el.textContent = _balHidden ? '\u2022\u2022\u2022\u2022' : '$0.00'; }
});
refreshBalance();

function closeAccount() {
  accountModal.hidden = true;
  document.body.style.overflow = '';
}

document.querySelector('#accountButton').addEventListener('click', openAccount);
document.querySelectorAll('[data-close-account]').forEach((button) => button.addEventListener('click', closeAccount));
document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closeAccount(); });

document.querySelector('#storyJoinButton')?.addEventListener('click', () => {
  openAccount();
});


function agentReply(prompt) {
  const response = document.querySelector('#chatResponse');
  response.hidden = false;
  response.innerHTML = `<strong>Intent prepared</strong><br>${prompt}<br><small>No action was executed. The DOVI agent asks for your exact confirmation before anything runs.</small>`;
}

function handleAgent(form, input) {
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const prompt = input.value.trim();
    if (!prompt) return;
    location.hash = 'agent';
    agentReply(prompt);
    input.value = '';
  });
}

handleAgent(document.querySelector('#quickAgentForm'), document.querySelector('#quickAgentInput'));
handleAgent(document.querySelector('#agentForm'), document.querySelector('#agentInput'));

document.querySelectorAll('[data-prompt]').forEach((button) => {
  button.addEventListener('click', () => agentReply(button.dataset.prompt));
});

document.querySelectorAll('.segmented button, .instrument-row button').forEach((button) => {
  button.addEventListener('click', () => {
    button.parentElement.querySelectorAll('button').forEach((item) => item.classList.remove('selected', 'active'));
    button.classList.add(button.parentElement.classList.contains('segmented') ? 'selected' : 'active');
  });
});

// DOVI Send: review in a styled modal, then CDP sign + broadcast with motion.
const sendModal = document.querySelector('#sendModal');
const smShow = (state) => { if (sendModal) sendModal.querySelectorAll('.sm-state').forEach((s) => { s.hidden = s.dataset.state !== state; }); };
const closeSendModal = () => { if (sendModal) { sendModal.hidden = true; document.body.style.overflow = ''; } };
const smShort = (x) => (x && x.length > 16 ? x.slice(0, 10) + '…' + x.slice(-6) : x);
let _pendingSend = null;
const sendChainEl = document.querySelector('#sendChain');
async function refreshAsset() {
  if (!sendChainEl) return;
  try {
    const m = await import('/js/dovi-cdp.js');
    const meta = m.CHAINS[sendChainEl.value] || { symbol: 'USDC', kind: 'evm' };
    const asset = document.querySelector('#sendAsset'); if (asset) asset.textContent = meta.symbol;
    const to = document.querySelector('#sendTo');
    if (to) to.placeholder = meta.kind === 'sui' ? 'Sui 0x… address' : meta.kind === 'solana' ? 'Solana address' : '0x… address';
  } catch (e) {}
}
if (sendChainEl) { sendChainEl.addEventListener('change', refreshAsset); refreshAsset(); }
const sendBtn = document.querySelector('#sendBtn');
if (sendBtn) sendBtn.addEventListener('click', async () => {
  const to = (document.querySelector('#sendTo').value || '').trim();
  const amount = (document.querySelector('#sendAmount').value || '').trim();
  const chain = sendChainEl ? sendChainEl.value : 'base';
  const res = document.querySelector('#sendResult'); if (res) res.textContent = '';
  if (!to || !(Number(amount) > 0)) { if (res) res.textContent = 'Enter a recipient and an amount.'; return; }
  let meta = { symbol: 'USDC', label: chain };
  try { const m = await import('/js/dovi-cdp.js'); meta = m.CHAINS[chain] || meta; } catch (e) {}
  _pendingSend = { chain, to, amount };
  document.querySelector('#smAmount').textContent = amount;
  document.querySelector('#smSymbol').textContent = meta.symbol;
  document.querySelector('#smChain').textContent = meta.label || chain;
  document.querySelector('#smTo').textContent = smShort(to);
  smShow('review');
  sendModal.hidden = false; document.body.style.overflow = 'hidden';
});
const smConfirm = document.querySelector('#smConfirm');
if (smConfirm) smConfirm.addEventListener('click', async () => {
  if (!_pendingSend) return;
  smShow('sending');
  try {
    const m = await import('/js/dovi-cdp.js');
    const r = await m.sendUsdc(_pendingSend);
    const label = (m.CHAINS[_pendingSend.chain] || {}).label || _pendingSend.chain;
    document.querySelector('#smSuccessMsg').textContent = _pendingSend.amount + ' ' + (r.symbol || 'USDC') + ' sent on ' + label + '.';
    const ex = document.querySelector('#smExplorer');
    if (r.explorer) { ex.href = r.explorer; ex.hidden = false; } else { ex.hidden = true; }
    smShow('success');
  } catch (e) {
    document.querySelector('#smErrMsg').textContent = (e && (e.message || e)) || 'Something went wrong.';
    smShow('error');
  }
});
if (sendModal) sendModal.querySelectorAll('[data-send-cancel],[data-send-done]').forEach((b) => b.addEventListener('click', closeSendModal));
const smRetry = sendModal && sendModal.querySelector('[data-send-retry]');
if (smRetry) smRetry.addEventListener('click', () => smShow('review'));

route();

// DOVI Launch: form -> preview (d0e address) -> confirm modal -> CDP launch on Base.
function lval(sel) { const e = document.querySelector(sel); return e ? e.value.trim() : ''; }
const launchModal = document.querySelector('#launchModal');
const lmShow = (st) => { if (launchModal) launchModal.querySelectorAll('.sm-state').forEach((s) => { s.hidden = s.dataset.lstate !== st; }); };
const closeLaunch = () => { if (launchModal) { launchModal.hidden = true; document.body.style.overflow = ''; } };
let _pendingLaunch = null;
document.querySelectorAll('.lmode').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('.lmode').forEach((b) => b.classList.remove('selected'));
  btn.classList.add('selected');
  const w = document.querySelector('#lchPairedAmtWrap'); if (w) w.hidden = btn.dataset.lmode !== 'two';
}));
const lchPaired = document.querySelector('#lchPaired');
if (lchPaired) lchPaired.addEventListener('change', () => {
  document.querySelectorAll('.lchPairSym').forEach((e) => { e.textContent = lchPaired.value === 'USDC' ? 'USDC' : 'ETH'; });
});
const lchBtn = document.querySelector('#lchBtn');
if (lchBtn) lchBtn.addEventListener('click', async () => {
  const res = document.querySelector('#lchResult'); if (res) res.textContent = '';
  const name = lval('#lchName'), symbol = lval('#lchSymbol'), supply = lval('#lchSupply');
  const fdvEl = document.querySelector('.fdvb.selected'); const fdv = fdvEl ? fdvEl.dataset.fdv : '2000';
  if (!name || !symbol || !(Number(supply) > 0)) { if (res) res.textContent = 'Fill name, symbol and supply.'; return; }
  const mode = (document.querySelector('.lmode.selected') || {}).dataset ? document.querySelector('.lmode.selected').dataset.lmode : 'single';
  const form = {
    name, symbol, supply, fdv, mode,
    paired: lchPaired ? lchPaired.value : 'ETH',
    pairedAmount: lval('#lchPairedAmt') || '0',
    devBuyAmount: lval('#lchDevBuy') || '0',
    protectionWindow: (Number(lval('#lchWindow')) || 60) * 60,
  };
  if (res) res.textContent = 'Preparing…';
  try {
    const m = await import('/js/dovi-cdp.js');
    const w = await m.currentAddrs();
    if (!w || !w.evm) { if (res) res.textContent = 'Open your account and sign in first.'; return; }
    form.founder = w.evm; form.reserveTo = w.evm;
    const preview = await m.previewLaunch(form);
    if (preview.error) throw new Error(preview.error);
    _pendingLaunch = form;
    document.querySelector('#lmName').textContent = name;
    document.querySelector('#lmSymbol').textContent = symbol;
    document.querySelector('#lmSupply').textContent = Number(supply).toLocaleString();
    document.querySelector('#lmMode').textContent = mode === 'two' ? 'With liquidity' : 'Single-sided';
    document.querySelector('#lmAddr').textContent = preview.tokenAddr.slice(0, 10) + '…' + preview.tokenAddr.slice(-6);
    lmShow('review'); launchModal.hidden = false; document.body.style.overflow = 'hidden';
    if (res) res.textContent = '';
  } catch (e) { if (res) res.textContent = 'Error: ' + (e.message || e); }
});
const lmConfirm = document.querySelector('#lmConfirm');
if (lmConfirm) lmConfirm.addEventListener('click', async () => {
  if (!_pendingLaunch) return;
  lmShow('deploying');
  try {
    const m = await import('/js/dovi-cdp.js');
    const r = await m.launchToken(_pendingLaunch);
    document.querySelector('#lmSuccessMsg').textContent = _pendingLaunch.symbol + ' is live at ' + r.tokenAddr.slice(0, 10) + '…' + r.tokenAddr.slice(-6) + '.';
    const ex = document.querySelector('#lmExplorer'); if (r.explorer) { ex.href = r.explorer; ex.hidden = false; }
    lmShow('success');
  } catch (e) { document.querySelector('#lmErrMsg').textContent = (e && (e.message || e)) || 'Launch failed.'; lmShow('error'); }
});
if (launchModal) launchModal.querySelectorAll('[data-launch-cancel],[data-launch-done]').forEach((b) => b.addEventListener('click', closeLaunch));
const lmRetry = launchModal && launchModal.querySelector('[data-launch-retry]');
if (lmRetry) lmRetry.addEventListener('click', () => lmShow('review'));
route();

// FDV selector
document.querySelectorAll('.fdvb').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('.fdvb').forEach((x) => x.classList.remove('selected'));
  b.classList.add('selected');
}));

// DOVI Trade: discovery + buy/sell via DoviSwap on Base.
const tradeModal = document.querySelector('#tradeModal');
const tmShow = (st) => { if (tradeModal) tradeModal.querySelectorAll('.sm-state').forEach((s) => { s.hidden = s.dataset.tstate !== st; }); };
const closeTrade = () => { if (tradeModal) { tradeModal.hidden = true; document.body.style.overflow = ''; } };
let _trdSide = 'buy', _pendingTrade = null;
function updateTrdUnit() {
  const u = document.querySelector('#trdUnit'); if (!u) return;
  const sel = document.querySelector('#trdToken'); const sym = (sel && sel.selectedOptions[0]) ? sel.selectedOptions[0].textContent.split(' ')[0] : 'TOKEN';
  u.textContent = _trdSide === 'buy' ? 'ETH' : sym;
}
function setTrdSide(s) {
  _trdSide = s;
  const bt = document.querySelector('#trdBuyTab'), st = document.querySelector('#trdSellTab');
  if (bt) bt.classList.toggle('selected', s === 'buy'); if (st) st.classList.toggle('selected', s === 'sell');
  updateTrdUnit();
}
function trdRow(t) {
  var a = t.token;
  var links = [
    ['Uniswap', 'https://app.uniswap.org/explore/tokens/base/' + a],
    ['DexScreener', 'https://dexscreener.com/base/' + a],
    ['GeckoTerminal', 'https://www.geckoterminal.com/base/tokens/' + a],
    ['Basescan', 'https://basescan.org/token/' + a],
  ].map(function (l) { return '<a href="' + l[1] + '" target="_blank" rel="noopener">' + l[0] + '</a>'; }).join('');
  return '<div class="trd-item"><button class="trd-head" data-pick="' + a + '"><span class="trd-id"><b>' + (t.symbol || '?') + '</b><small>' + (t.name || '') + '</small></span><em>Trade on DOVI</em></button><div class="trd-routes"><span>Also on</span>' + links + '</div></div>';
}
document.querySelector('#trdList')?.addEventListener('click', (e) => {
  const b = e.target.closest('[data-pick]'); if (!b) return;
  const sel = document.querySelector('#trdToken'); if (sel) { sel.value = b.getAttribute('data-pick'); updateTrdUnit(); }
  const amt = document.querySelector('#trdAmount'); if (amt) { amt.focus(); amt.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
});
async function loadTradeTokens() {
  try {
    const m = await import('/js/dovi-cdp.js');
    const tokens = await m.launchedTokens();
    const sel = document.querySelector('#trdToken'); const list = document.querySelector('#trdList');
    if (sel) sel.innerHTML = tokens.length ? tokens.map((t) => '<option value="' + t.token + '">' + (t.symbol || '?') + ' — ' + (t.name || '') + '</option>').join('') : '<option value="">No launches yet</option>';
    if (list) list.innerHTML = tokens.length ? tokens.map((t) => trdRow(t)).join('') : '<p class="empty">No tokens launched yet. Be the first from the Launch tab.</p>';
    updateTrdUnit();
  } catch (e) {}
}
document.querySelector('#trdBuyTab')?.addEventListener('click', () => setTrdSide('buy'));
document.querySelector('#trdSellTab')?.addEventListener('click', () => setTrdSide('sell'));
document.querySelector('#trdToken')?.addEventListener('change', updateTrdUnit);
window.addEventListener('hashchange', () => { if (location.hash === '#trade') loadTradeTokens(); });
if (location.hash === '#trade') loadTradeTokens();
document.querySelectorAll('[data-nav="trade"], [data-go="trade"]').forEach((el) => el.addEventListener('click', () => setTimeout(loadTradeTokens, 60)));
const trdBtn = document.querySelector('#trdBtn');
if (trdBtn) trdBtn.addEventListener('click', () => {
  const token = document.querySelector('#trdToken').value; const amount = lval('#trdAmount');
  const res = document.querySelector('#trdResult'); if (res) res.textContent = '';
  if (!token) { if (res) res.textContent = 'No token selected.'; return; }
  if (!(Number(amount) > 0)) { if (res) res.textContent = 'Enter an amount.'; return; }
  _pendingTrade = { token, side: _trdSide, amount };
  document.querySelector('#tmSide').textContent = _trdSide === 'buy' ? 'Buy' : 'Sell';
  document.querySelector('#tmAmount').textContent = amount + ' ' + document.querySelector('#trdUnit').textContent;
  const opt = document.querySelector('#trdToken').selectedOptions[0];
  document.querySelector('#tmToken').textContent = opt ? opt.textContent : token;
  tmShow('review'); tradeModal.hidden = false; document.body.style.overflow = 'hidden';
});
const tmConfirm = document.querySelector('#tmConfirm');
if (tmConfirm) tmConfirm.addEventListener('click', async () => {
  if (!_pendingTrade) return; tmShow('pending');
  try {
    const m = await import('/js/dovi-cdp.js');
    const r = await m.tradeToken(_pendingTrade);
    document.querySelector('#tmMsg').textContent = (_pendingTrade.side === 'buy' ? 'Bought' : 'Sold') + ' successfully.';
    const ex = document.querySelector('#tmExplorer'); if (r.explorer) { ex.href = r.explorer; ex.hidden = false; }
    tmShow('success');
  } catch (e) { document.querySelector('#tmErr').textContent = (e && (e.message || e)) || 'Trade failed.'; tmShow('error'); }
});
if (tradeModal) tradeModal.querySelectorAll('[data-trade-cancel],[data-trade-done]').forEach((b) => b.addEventListener('click', closeTrade));
const tmRetry = tradeModal && tradeModal.querySelector('[data-trade-retry]');
if (tmRetry) tmRetry.addEventListener('click', () => tmShow('review'));


// DOVI Receive: premium QR + address per chain (Add money / Request route here).
const receiveModal = document.querySelector('#receiveModal');
const RCV = { base: { label: 'Base', key: 'evm' }, solana: { label: 'Solana', key: 'solana' }, sui: { label: 'Sui', key: 'sui' } };
let _rcvChain = 'base';
function rcvAddress() { const w = doviWallet; if (!w) return null; const k = RCV[_rcvChain].key; return k === 'evm' ? w.evm : k === 'solana' ? w.solana : w.sui; }
function rcvRender() {
  const body = document.querySelector('#rcvBody'), signin = document.querySelector('#rcvSignin');
  const addr = rcvAddress();
  if (!addr) { if (body) body.hidden = true; if (signin) signin.hidden = false; return; }
  if (signin) signin.hidden = true; if (body) body.hidden = false;
  const label = RCV[_rcvChain].label;
  document.querySelector('#rcvNetLabel').textContent = 'USDC on ' + label;
  document.querySelector('#rcvWarn').textContent = 'Only send USDC on ' + label + '. Other assets or networks may be lost.';
  const a = document.querySelector('#rcvAddr'); a.textContent = addr; a.dataset.copy = addr;
  const onr = document.querySelector('#rcvOnramp'); if (onr) onr.hidden = (_rcvChain === 'sui');
  const box = document.querySelector('#rcvQr');
  try {
    const QR = window.qrcode; const qr = QR(0, 'M'); qr.addData(addr); qr.make();
    box.innerHTML = qr.createImgTag(6, 0);
  } catch (e) { box.textContent = 'QR unavailable'; }
}
async function openReceive() {
  if (!receiveModal) return;
  receiveModal.hidden = false; document.body.style.overflow = 'hidden';
  rcvRender();
  rcvLoadBuys();
  if (!doviWallet) { try { const m = await import('/js/dovi-cdp.js'); const w = await m.currentAddrs(); if (w && w.evm) { renderWallet(w); rcvRender(); } } catch (e) {} }
}
function closeReceive() { if (receiveModal) { receiveModal.hidden = true; document.body.style.overflow = ''; } }
document.querySelectorAll('[data-rchain]').forEach((b) => b.addEventListener('click', () => {
  document.querySelectorAll('[data-rchain]').forEach((x) => x.classList.remove('selected'));
  b.classList.add('selected'); _rcvChain = b.dataset.rchain; rcvRender();
}));
function rcvCopy() { const a = document.querySelector('#rcvAddr'); if (!a || !a.dataset.copy) return; try { navigator.clipboard.writeText(a.dataset.copy); const btn = document.querySelector('#rcvCopy'); btn.classList.add('copied'); const s = btn.querySelector('span'); const o = s.textContent; s.textContent = '✓'; showToast('Address copied'); setTimeout(() => { btn.classList.remove('copied'); s.textContent = o; }, 1500); } catch (e) {} }
document.querySelector('#rcvCopy')?.addEventListener('click', rcvCopy);
document.querySelector('#rcvAddr')?.addEventListener('click', rcvCopy);
document.querySelector('#rcvShare')?.addEventListener('click', async () => {
  const a = document.querySelector('#rcvAddr'); const addr = a && a.dataset.copy; if (!addr) return;
  try { if (navigator.share) { await navigator.share({ title: 'My DOVI address', text: addr }); } else { navigator.clipboard.writeText(addr); showToast('Address copied'); } } catch (e) {}
});
document.querySelector('#rcvSigninBtn')?.addEventListener('click', () => { closeReceive(); openAccount(); });
receiveModal?.querySelectorAll('[data-receive-cancel]').forEach((b) => b.addEventListener('click', closeReceive));
let _buysLoaded = false;
async function rcvLoadBuys() {
  const box = document.querySelector('#rcvBuyList'); if (!box) return;
  if (_buysLoaded && box.children.length) return;
  try {
    const m = await import('/js/dovi-cdp.js');
    const provs = await m.onrampProviders();
    const onr = document.querySelector('#rcvOnramp');
    if (!provs.length) { if (onr && _rcvChain !== 'sui') onr.hidden = true; return; }
    box.innerHTML = provs.map((p) => '<button class="rcv-buy" type="button" data-prov="' + p.id + '"><span class="rcv-buy-ic">' + p.icon + '</span><span class="rcv-buy-tx"><b>' + p.title + '</b><small>' + p.sub + '</small></span><span class="rcv-buy-ar">&#8594;</span></button>').join('');
    box.querySelectorAll('[data-prov]').forEach((btn) => btn.addEventListener('click', () => rcvBuy(btn.dataset.prov, btn)));
    _buysLoaded = true;
  } catch (e) {}
}
async function rcvBuy(provider, btn) {
  const chain = (_rcvChain === 'solana') ? 'solana' : 'base';
  const address = (chain === 'solana') ? (doviWallet && doviWallet.solana) : (doviWallet && doviWallet.evm);
  if (!address) { closeReceive(); openAccount(); return; }
  btn.disabled = true; btn.classList.add('loading');
  try { const m = await import('/js/dovi-cdp.js'); const url = await m.onrampUrl({ provider, chain, address }); window.open(url, '_blank', 'noopener'); showToast('Opening secure checkout'); }
  catch (e) { showToast('Could not open checkout, try again'); }
  finally { btn.disabled = false; btn.classList.remove('loading'); }
}
document.querySelector('#rcvBuy')?.addEventListener('click', async () => {
  const btn = document.querySelector('#rcvBuy');
  const chain = (_rcvChain === 'solana') ? 'solana' : 'base';
  const address = (chain === 'solana') ? (doviWallet && doviWallet.solana) : (doviWallet && doviWallet.evm);
  if (!address) { closeReceive(); openAccount(); return; }
  const old = btn.innerHTML; btn.disabled = true; btn.innerHTML = '<span class="rcv-buy-ic">\u2026</span><span class="rcv-buy-tx"><b>Opening secure checkout</b><small>One moment</small></span>';
  try { const m = await import('/js/dovi-cdp.js'); const url = await m.onrampUrl({ chain, address }); window.open(url, '_blank', 'noopener'); }
  catch (e) { showToast('Could not open checkout, try again'); }
  finally { btn.disabled = false; btn.innerHTML = old; }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeReceive(); });

// DOVI Launch network selector (Base live; Robinhood opens once its contracts deploy).
let _lchNet = 'base';
document.querySelectorAll('.netb').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.soon) { showToast('Robinhood launches open soon'); return; }
  document.querySelectorAll('.netb').forEach((x) => x.classList.remove('selected'));
  b.classList.add('selected'); _lchNet = b.dataset.net;
}));
