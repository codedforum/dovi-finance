'use strict';
import { api } from './api.js?v=dbf246e27a';
import { esc, timeAgo } from './format.js?v=dbf246e27a';
import { busy, copy, errorText, toast, $, $$ } from './ui.js?v=dbf246e27a';
import { signInSheet, consumeLoginError } from './signin.js?v=dbf246e27a';

const panel = $('#panel');
let tab = 'keys';

const money = (micro, currency = 'USD') => {
  const v = Number(micro) || 0;
  if (currency === 'NGN') return '₦' + (v / 100).toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return '$' + (v / 1e6).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

function shell(inner) { panel.innerHTML = inner; }

function signIn() {
  shell('<div class="dev-card"><h2>Sign in first</h2><p class="hint">The console is tied to your DOVI account.</p><button class="btn mint" id="devsi" type="button">Sign in</button></div>');
  $('#devsi').addEventListener('click', async () => {
    const ok = await signInSheet({ next: '/developers' });
    if (!ok) return;
    if (tab === 'webhooks') return webhooks();
    if (tab === 'logs') return logs();
    if (tab === 'books') return books();
    return keys();
  });
}

/* keys */
async function keys() {
  shell('<div class="dev-card"><h2>API keys</h2><p class="hint">Loading keys.</p></div>');
  let r;
  try { r = await api('/api/v1/keys'); } catch (e) { if (e.status === 401) return signIn(); return shell('<div class="dev-card"><p class="err">' + esc(errorText(e)) + '</p></div>'); }
  const scopes = r.scopes || ['read', 'write'];
  shell('<div class="dev-card">'
    + '<h2>API keys</h2>'
    + '<p class="hint">A key is shown once. Send it as <span class="mono">Authorization: Bearer</span>. Up to ' + (r.max || 10) + ' live keys.</p>'
    + '<div id="klist"></div>'
    + '<form class="dev-form" id="kform" novalidate>'
    + '<div class="two"><div><label class="field" for="kn">Name</label><input class="input" id="kn" maxlength="40" placeholder="Production server" required></div>'
    + '<div><label class="field" for="km">Mode</label><select class="input" id="km"><option value="test">Test</option><option value="live">Live</option></select></div></div>'
    + '<div><label class="field">Scopes</label><div style="display:flex;flex-wrap:wrap;gap:12px">' + scopes.map((s) => '<label style="display:flex;gap:6px;align-items:center;font-size:14px"><input type="checkbox" name="scope" value="' + esc(s) + '"' + (s === 'read' ? ' checked' : '') + '>' + esc(s) + '</label>').join('') + '</div></div>'
    + '<div id="kmsg" class="err" role="alert" hidden></div>'
    + '<button class="btn mint" type="submit">Create key</button>'
    + '</form>'
    + '<div id="ksecret"></div>'
    + '</div>'
    + '<div class="dev-card"><h2>Calling the API</h2><pre class="code">curl -s ' + esc(location.origin) + '/api/v1/ledger/balance-sheet \\\n  -H "Authorization: Bearer dovi_sk_live_..."</pre></div>');

  renderKeys(r.keys || []);

  $('#kform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#kmsg'); msg.hidden = true;
    const name = $('#kn').value.trim();
    const picked = $$('input[name=scope]:checked').map((x) => x.value);
    if (name.length < 2) { msg.textContent = 'Give the key a name.'; msg.hidden = false; return; }
    if (!picked.length) { msg.textContent = 'Pick at least one scope.'; msg.hidden = false; return; }
    const btn = e.submitter || $('#kform button[type=submit]');
    await busy(btn, async () => {
      try {
        const out = await api('/api/v1/keys', { method: 'POST', body: { name, scopes: picked, mode: $('#km').value } });
        $('#ksecret').innerHTML = '<div class="secret" id="secretbox"><b>Copy this key now.</b><br>' + esc(out.key.key) + '<div style="margin-top:8px"><button class="btn sm ghost" type="button" id="kcopy">Copy</button></div></div>';
        $('#kcopy').addEventListener('click', () => copy(out.key.key).then(() => toast({ title: 'Key copied', ms: 1800 })).catch(() => {}));
        await refreshKeys();
      } catch (err) { msg.textContent = errorText(err); msg.hidden = false; }
    });
  });
}

function renderKeys(list) {
  const box = $('#klist');
  if (!box) return;
  if (!list.length) { box.innerHTML = '<p class="hint">No keys yet.</p>'; return; }
  box.innerHTML = list.map((k) => '<div class="keyrow"><div class="grow"><b>' + esc(k.name) + '</b><div class="mono" style="color:#666">' + esc(k.prefix) + '</div><div class="pill' + (k.mode === 'live' ? '' : ' warn') + '">' + esc(k.mode) + '</div> <span class="pill">' + esc((k.scopes || []).join(', ')) + '</span></div><div style="text-align:right"><div class="hint" style="margin:0">' + k.requests + ' calls</div><div class="hint" style="margin:0">' + (k.lastUsedAt ? 'used ' + esc(timeAgo(k.lastUsedAt)) : 'never used') + '</div></div><button class="btn sm ghost" type="button" data-revoke="' + k.id + '">Revoke</button></div>').join('');
  $$('button[data-revoke]', box).forEach((b) => b.addEventListener('click', async () => {
    await busy(b, async () => {
      try { await api('/api/v1/keys/' + b.dataset.revoke + '/revoke', { method: 'POST' }); toast({ title: 'Key revoked', ms: 2000 }); await refreshKeys(); }
      catch (e) { toast({ title: 'Could not revoke', body: errorText(e), tone: 'bad', icon: '!' }); }
    });
  }));
}

async function refreshKeys() {
  const r = await api('/api/v1/keys');
  renderKeys(r.keys || []);
}

/* webhooks */
async function webhooks() {
  shell('<div class="dev-card"><h2>Webhooks</h2><p class="hint">Loading endpoints.</p></div>');
  let r; let d;
  try {
    r = await api('/api/v1/webhooks');
    d = await api('/api/v1/webhooks/deliveries?limit=12');
  } catch (e) { if (e.status === 401) return signIn(); return shell('<div class="dev-card"><p class="err">' + esc(errorText(e)) + '</p></div>'); }
  const eps = r.endpoints || [];
  shell('<div class="dev-card">'
    + '<h2>Webhooks</h2>'
    + '<p class="hint">Signed with HMAC-SHA256 in <span class="mono">X-Dovi-Signature</span> as <span class="mono">t=&lt;unix&gt;,v1=&lt;hmac&gt;</span>. Failed deliveries retry with backoff.</p>'
    + '<div id="wlist"></div>'
    + '<form class="dev-form" id="wform" novalidate>'
    + '<div><label class="field" for="wu">Endpoint URL</label><input class="input" id="wu" placeholder="https://example.com/dovi" required></div>'
    + '<div><label class="field" for="we">Events</label><input class="input" id="we" placeholder="invoice.paid, payout.paid or * to receive everything"></div>'
    + '<div id="wmsg" class="err" role="alert" hidden></div>'
    + '<button class="btn mint" type="submit">Add endpoint</button>'
    + '</form>'
    + '</div>'
    + '<div class="dev-card"><h2>Recent deliveries</h2><div id="wd"></div></div>');

  renderEndpoints(eps);
  renderDeliveries(d.deliveries || []);

  $('#wform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#wmsg'); msg.hidden = true;
    const url = $('#wu').value.trim();
    const events = $('#we').value.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);
    const btn = e.submitter || $('#wform button[type=submit]');
    await busy(btn, async () => {
      try {
        const out = await api('/api/v1/webhooks', { method: 'POST', body: { url, events: events.length ? events : ['*'] } });
        toast({ title: 'Endpoint added', body: 'Copy the secret now: ' + out.endpoint.secret.slice(0, 12) + '...', ms: 8000 });
        tab = 'webhooks'; await webhooks();
      } catch (err) { msg.textContent = errorText(err); msg.hidden = false; }
    });
  });
}

function renderEndpoints(list) {
  const box = $('#wlist');
  if (!box) return;
  if (!list.length) { box.innerHTML = '<p class="hint">No endpoints yet.</p>'; return; }
  box.innerHTML = list.map((e) => '<div class="keyrow"><div class="grow"><b class="mono" style="font-size:13px">' + esc(e.url) + '</b><div class="hint" style="margin:2px 0 0">' + esc((e.events || []).join(', ')) + '</div><div class="hint" style="margin:2px 0 0">' + (e.lastStatus ? 'last: ' + esc(e.lastStatus) : 'no calls yet') + (e.consecutiveFailures ? ' (' + e.consecutiveFailures + ' failures)' : '') + '</div></div><span class="pill' + (e.active ? '' : ' bad') + '">' + (e.active ? 'active' : 'off') + '</span><button class="btn sm ghost" type="button" data-test="' + e.id + '">Test</button><button class="btn sm ghost" type="button" data-secret="' + e.id + '">New secret</button><button class="btn sm ghost" type="button" data-toggle="' + e.id + '" data-on="' + (e.active ? '0' : '1') + '">' + (e.active ? 'Turn off' : 'Turn on') + '</button><button class="btn sm ghost" type="button" data-del="' + e.id + '">Delete</button></div>').join('');

  $$('button[data-test]', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    try { const out = await api('/api/v1/webhooks/' + b.dataset.test + '/test', { method: 'POST' }); toast({ title: out.delivery.status === 'delivered' ? 'Test delivered' : 'Test failed', body: 'Status ' + out.delivery.statusCode, tone: out.delivery.status === 'delivered' ? '' : 'bad', icon: out.delivery.status === 'delivered' ? '✓' : '!' }); tab = 'webhooks'; await webhooks(); }
    catch (e) { toast({ title: 'Could not test', body: errorText(e), tone: 'bad', icon: '!' }); }
  })));
  $$('button[data-secret]', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    try { const out = await api('/api/v1/webhooks/' + b.dataset.secret + '/secret', { method: 'POST' }); toast({ title: 'New secret', body: out.secret, ms: 9000 }); }
    catch (e) { toast({ title: 'Could not rotate', body: errorText(e), tone: 'bad', icon: '!' }); }
  })));
  $$('button[data-toggle]', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    try { await api('/api/v1/webhooks/' + b.dataset.toggle + '/active', { method: 'POST', body: { active: b.dataset.on === '1' } }); await webhooks(); }
    catch (e) { toast({ title: 'Could not switch', body: errorText(e), tone: 'bad', icon: '!' }); }
  })));
  $$('button[data-del]', box).forEach((b) => b.addEventListener('click', () => busy(b, async () => {
    try { await api('/api/v1/webhooks/' + b.dataset.del + '/delete', { method: 'POST' }); await webhooks(); }
    catch (e) { toast({ title: 'Could not delete', body: errorText(e), tone: 'bad', icon: '!' }); }
  })));
}

function renderDeliveries(list) {
  const box = $('#wd');
  if (!box) return;
  if (!list.length) { box.innerHTML = '<p class="hint">Nothing delivered yet.</p>'; return; }
  box.innerHTML = '<div class="dev-table-wrap"><table class="log"><thead><tr><th>When</th><th>Event</th><th>Status</th><th class="num">Tries</th></tr></thead><tbody>' + list.map((d) => '<tr><td>' + esc(timeAgo(d.createdAt)) + '</td><td>' + esc(d.event) + '</td><td>' + esc(d.status) + (d.responseCode ? ' (' + d.responseCode + ')' : '') + '</td><td class="num">' + d.attempts + '</td></tr>').join('') + '</tbody></table></div>';
}

/* request log */
async function logs() {
  shell('<div class="dev-card"><h2>Request log</h2><p class="hint">Loading.</p></div>');
  let r;
  try { r = await api('/api/v1/logs'); } catch (e) { if (e.status === 401) return signIn(); return shell('<div class="dev-card"><p class="err">' + esc(errorText(e)) + '</p></div>'); }
  const rows = r.requests || [];
  shell('<div class="dev-card"><h2>Request log</h2><p class="hint">The last calls made with your keys, newest first.</p>'
    + (rows.length ? '<div class="dev-table-wrap"><table class="log"><thead><tr><th>When</th><th>Method</th><th>Path</th><th class="num">Status</th><th class="num">ms</th></tr></thead><tbody>' + rows.map((x) => '<tr><td>' + esc(timeAgo(x.at)) + '</td><td>' + esc(x.method) + '</td><td>' + esc(x.path) + '</td><td class="num">' + x.status + '</td><td class="num">' + x.ms + '</td></tr>').join('') + '</tbody></table></div>' : '<p class="hint">No calls yet.</p>')
    + '</div>');
}

/* books */
async function books() {
  shell('<div class="dev-card"><h2>Books</h2><p class="hint">Loading.</p></div>');
  let sheet; let pots; let accounts;
  try {
    sheet = (await api('/api/v1/ledger/balance-sheet')).sheet;
    pots = await api('/api/v1/ledger/pots');
    accounts = await api('/api/v1/ledger/accounts');
  } catch (e) { if (e.status === 401) return signIn(); return shell('<div class="dev-card"><p class="err">' + esc(errorText(e)) + '</p></div>'); }
  const t = sheet.totals || [];
  shell('<div class="dev-card"><h2>Books</h2><p class="hint">Double entry. Assets equal liabilities plus equity in every currency.</p>'
    + '<div class="dev-table-wrap"><table class="log"><thead><tr><th>Currency</th><th class="num">Assets</th><th class="num">Liabilities</th><th class="num">Equity</th></tr></thead><tbody>'
    + t.map((x) => '<tr><td>' + esc(x.currency) + '</td><td class="num">' + esc(money(x.assets, x.currency)) + '</td><td class="num">' + esc(money(x.liabilities, x.currency)) + '</td><td class="num">' + esc(money(x.equity, x.currency)) + '</td></tr>').join('')
    + '</tbody></table></div>'
    + '<p class="hint" style="margin-top:10px">' + (sheet.balanced ? 'Balanced' : 'Out of balance') + (accounts.trial && accounts.trial.balanced ? ', trial balance clean.' : ', trial balance has drift.') + '</p>'
    + '</div>'
    + '<div class="dev-card"><h2>Pots</h2><p class="hint">Named sub balances. Moving money between a pot and the wallet never changes the total.</p>'
    + '<div id="plist"></div>'
    + '<form class="dev-form" id="pform" novalidate><div class="two"><div><label class="field" for="pn">Name</label><input class="input" id="pn" maxlength="40" placeholder="Tax set aside"></div><div><label class="field" for="pt">Target (USD)</label><input class="input" id="pt" inputmode="decimal" placeholder="500"></div></div><div id="pmsg" class="err" role="alert" hidden></div><button class="btn mint" type="submit">Create pot</button></form>'
    + '</div>');

  const list = pots.pots || [];
  $('#plist').innerHTML = list.length ? list.map((p) => '<div class="keyrow"><div class="grow"><b>' + esc(p.name) + '</b><div class="hint" style="margin:2px 0 0">' + esc(money(p.balance, p.currency)) + (p.targetAmount ? ' of ' + esc(money(p.targetAmount, p.currency)) : '') + '</div></div><button class="btn sm ghost" type="button" data-in="' + esc(p.id) + '">Add</button><button class="btn sm ghost" type="button" data-out="' + esc(p.id) + '">Take out</button></div>').join('') : '<p class="hint">No pots yet.</p>';

  const move = async (id, direction) => {
    const raw = prompt(direction === 'in' ? 'How much to move into the pot, in dollars?' : 'How much to take out, in dollars?');
    if (!raw) return;
    try {
      await api('/api/v1/ledger/pots/' + id + '/move', { method: 'POST', body: { direction, amount: raw } });
      toast({ title: direction === 'in' ? 'Moved into the pot' : 'Moved out of the pot', ms: 2200 });
      await books();
    } catch (e) { toast({ title: 'Could not move', body: errorText(e), tone: 'bad', icon: '!' }); }
  };
  $$('button[data-in]').forEach((b) => b.addEventListener('click', () => move(b.dataset.in, 'in')));
  $$('button[data-out]').forEach((b) => b.addEventListener('click', () => move(b.dataset.out, 'out')));

  $('#pform').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('#pmsg'); msg.hidden = true;
    const name = $('#pn').value.trim();
    const target = $('#pt').value.trim();
    if (name.length < 2) { msg.textContent = 'Give the pot a name.'; msg.hidden = false; return; }
    const btn = e.submitter || $('#pform button[type=submit]');
    await busy(btn, async () => {
      try { await api('/api/v1/ledger/pots', { method: 'POST', body: { name, targetAmount: target || null } }); await books(); }
      catch (err) { msg.textContent = errorText(err); msg.hidden = false; }
    });
  });
}

/* quick start */
function docs() {
  shell('<div class="dev-card"><h2>Quick start</h2><p class="hint">Create a key, then call the API from your server. Amounts are strings: USD micro units and naira kobo.</p>'
    + '<pre class="code">// 1. a locked naira rate\nconst quote = await fetch(ORIGIN + "/api/v1/rates/quote", {\n  method: "POST",\n  headers: { "content-type": "application/json", authorization: "Bearer " + KEY },\n  body: JSON.stringify({ side: "sell", amount: "250" })\n}).then(r =&gt; r.json());\n\n// 2. pay 3 people from one USDC transfer\nconst run = await fetch(ORIGIN + "/api/v1/payouts/runs", {\n  method: "POST",\n  headers: { "content-type": "application/json", authorization: "Bearer " + KEY, "idempotency-key": "payroll-nov-1" },\n  body: JSON.stringify({ title: "Payroll", items: [\n    { bankCode: "058", accountNumber: "0123456789", amountNgn: "50000" },\n    { bankCode: "011", accountNumber: "9876543210", amountNgn: "30000" }\n  ] })\n}).then(r =&gt; r.json());\n\n// run.tx is the USDC transfer to sign. Then confirm it:\nawait fetch(ORIGIN + "/api/v1/payouts/runs/" + run.run.id + "/confirm", {\n  method: "POST",\n  headers: { "content-type": "application/json", authorization: "Bearer " + KEY },\n  body: JSON.stringify({ txHash })\n});</pre>'
    + '<h3>Verify a webhook</h3>'
    + '<pre class="code">const [t, v1] = header.split(",").map(x =&gt; x.split("=")[1]);\nconst expected = crypto.createHmac("sha256", SECRET).update("t=" + t + "." + rawBody).digest("hex");\nif (expected !== v1) return res.status(400).end();</pre>'
    + '<h3>Endpoints</h3>'
    + '<div class="dev-table-wrap"><table class="log"><tbody>'
    + [['GET', '/api/v1/rates', 'live USD/NGN rate'], ['POST', '/api/v1/rates/quote', 'lock a rate for 15 minutes'], ['POST', '/api/v1/accounts/dynamic-session', 'a bank account that expires'], ['GET', '/api/v1/invoices', 'invoices you issued'], ['POST', '/api/v1/invoices/public/:code/pay-session', 'a bank transfer session for a payer'], ['POST', '/api/v1/payouts/resolve-account', 'check a bank account name'], ['POST', '/api/v1/payouts/runs', 'pay many bank accounts'], ['GET', '/api/v1/ledger/balance-sheet', 'assets, liabilities and equity'], ['POST', '/api/v1/ledger/pots', 'a named sub balance'], ['GET', '/api/v1/webhooks/deliveries', 'what was sent and what failed']].map(([m, p, d]) => '<tr><td>' + m + '</td><td>' + esc(p) + '</td><td style="font-family:inherit">' + esc(d) + '</td></tr>').join('')
    + '</tbody></table></div></div>');
}

const RENDER = { keys, webhooks, logs, books, docs };
async function show(next) {
  tab = next;
  $$('.tabs button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === next)));
  try { await RENDER[next](); } catch (e) { shell('<div class="dev-card"><p class="err">' + esc(errorText(e)) + '</p></div>'); }
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
consumeLoginError();
show('keys');
