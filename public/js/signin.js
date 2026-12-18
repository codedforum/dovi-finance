import { api } from './api.js?v=dbf246e27a';
import * as wallet from './wallet.js?v=dbf246e27a';
import { sheet, busy, errorText, logo, toast } from './ui.js?v=dbf246e27a';
import { esc } from './format.js?v=dbf246e27a';
import { icon } from './icons.js?v=dbf246e27a';
import { passkeySupported, signInWithPasskey, passkeyErrorText } from './passkey.js?v=dbf246e27a';

const LOGIN_WHY = {
  identity_taken: 'That X account is already linked to another DOVI account.',
  x_not_configured: 'Sign in with X is not switched on yet.',
  invite_required: 'DOVI is invite only right now. Enter an invite code and try again.',
  x_expired: 'That sign in took too long. Please try again.',
  x_bad_state: 'That sign in link is not valid. Please try again.',
  x_bad_callback: 'The X sign in did not complete.',
  x_token_failed: 'X did not accept the sign in.',
  x_profile_failed: 'Could not read your X profile.',
};

export function announceLoginError(code) {
  if (!code) return;
  toast({ title: 'Sign in did not finish', body: LOGIN_WHY[code] || 'Please try again.', tone: 'bad', icon: '!' });
}

export function consumeLoginError() {
  const params = new URLSearchParams(location.search);
  const code = params.get('login_error');
  if (!code) return;
  announceLoginError(code);
  params.delete('login_error');
  const q = params.toString();
  history.replaceState(null, '', location.pathname + (q ? '?' + q : '') + location.hash);
}

export function signInSheet({ title = 'Sign in to DOVI', lead = 'No wallet to install and no seed phrase. We will make a dollar account for you.', next = '/app' } = {}) {
  /* The options come from the wallet SDK, so on a slow or offline network the tap used to do nothing
     at all: no sheet, no spinner, no message. Open the sheet first, fill it in when the answer
     arrives, and say what happened if it never does. */
  return new Promise((resolve) => {
    let done = false;
    const s = sheet('<h2>' + esc(title) + '</h2><p class="hint">' + esc(lead) + '</p><div class="signin-opts" id="so"></div><div id="msg" class="err" role="alert" hidden></div><p class="hint consent">By continuing you agree to the <a href="/terms" target="_blank" rel="noopener">Terms</a> and <a href="/privacy" target="_blank" rel="noopener">Privacy</a>. Coinbase creates and protects your wallet. DOVI only uses the cookies it needs.</p>', { label: title, onClose: () => { if (!done) resolve(false); } });
    const so = s.el.querySelector('#so'); const msg = s.el.querySelector('#msg');
    const fail = (e) => { msg.hidden = false; msg.textContent = errorText(e); };
    const readStoredInvite = () => {
      try {
        const v = (sessionStorage.getItem('dovi.invite') || localStorage.getItem('dovi.invite') || '').trim().toUpperCase();
        return /^[2-9A-HJKMNP-Z]{8}$/.test(v) ? v : '';
      } catch { return ''; }
    };
    const clearStoredInvite = () => {
      try { sessionStorage.removeItem('dovi.invite'); } catch { /* storage blocked */ }
      try { localStorage.removeItem('dovi.invite'); } catch { /* storage blocked */ }
    };
    const storedInv = readStoredInvite();
    if (storedInv) { try { sessionStorage.setItem('dovi.invite', storedInv); } catch { /* storage blocked */ } }
    const ok = () => { done = true; clearStoredInvite(); s.close(); resolve(true); };
    const mount = (opts) => {
      so.innerHTML = '';
      const inviteBox = '<div class="invbox"><label class="field" for="inv" style="margin-top:0">' + (opts.inviteOnly ? 'Invite code' : 'Invite code (optional)') + '</label><input class="input" id="inv" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="8" placeholder="K7M2QX9P" value="' + esc(storedInv) + '" style="text-transform:uppercase;letter-spacing:.12em"></div>';
      if (opts.inviteOnly) so.insertAdjacentHTML('beforeend', inviteBox + '<p class="hint" style="margin:-4px 0 12px">DOVI is invite only right now. A friend can share a code from the Invite friends screen.</p>');
      else if (storedInv) so.insertAdjacentHTML('beforeend', '<p class="hint" style="margin:0 0 10px">Invited with code <b>' + esc(storedInv) + '</b>.</p>');
      const invite = () => {
        const el = so.querySelector('#inv');
        const v = el ? el.value.trim().toUpperCase() : readStoredInvite();
        try { if (v) sessionStorage.setItem('dovi.invite', v); else sessionStorage.removeItem('dovi.invite'); } catch { /* storage blocked */ }
        return v;
      };
      if (opts.x) so.insertAdjacentHTML('beforeend', '<a class="btn block" id="xbtn" href="/api/auth/x/start?return=' + encodeURIComponent(next) + '">' + logo('xmark') + ' Continue with X</a>');
      const xb = so.querySelector('#xbtn'); if (xb) xb.addEventListener('click', () => { const v = invite(); xb.href = '/api/auth/x/start?return=' + encodeURIComponent(next) + (v ? '&invite=' + encodeURIComponent(v) : ''); });
      so.insertAdjacentHTML('beforeend', '<div id="g"></div>');
      if (opts.google) wallet.googleButton(so.querySelector('#g'), (e) => (e ? fail(e) : ok())).catch(fail);
      if (passkeySupported()) {
        so.insertAdjacentHTML('beforeend', '<button class="btn block" id="pkb" type="button" style="margin-top:10px">' + icon('key', 16) + ' Use a passkey</button>');
        const pkb = so.querySelector('#pkb');
        pkb.addEventListener('click', async () => {
          try {
            await busy(pkb, async () => { await signInWithPasskey(); try { await wallet.start(); } catch { /* the app shows a connecting banner */ } });
            ok();
          } catch (e) { msg.textContent = passkeyErrorText(e); msg.hidden = false; }
        });
      }
      so.insertAdjacentHTML('beforeend', '<div class="divider">or use your email</div>');
      const mountEmail = () => {
        const old = so.querySelector('#ef') || so.querySelector('#cf');
        if (old) old.remove();
        so.insertAdjacentHTML('beforeend', '<form id="ef" novalidate><label class="field" for="em">Email</label><input class="input" id="em" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required><button class="btn block mint" type="submit" style="margin-top:12px">Send me a code</button></form>');
        const ef = so.querySelector('#ef');
        const emailInput = ef.querySelector('#em');
        const focusEmail = () => { if (emailInput.isConnected) emailInput.focus(); };
        focusEmail();
        setTimeout(focusEmail, 50);
        ef.addEventListener('submit', async (ev) => {
          ev.preventDefault(); msg.hidden = true;
          const email = emailInput.value.trim();
          if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(new Error('Enter a valid email address.'));
          try {
            await busy(ef.querySelector('button'), () => api('/api/auth/email/start', { method: 'POST', body: { email } }));
            showCode(email);
          } catch (e) { fail(e); }
        });
      };
      const showCode = (email) => {
        const prev = so.querySelector('#ef') || so.querySelector('#cf');
        prev.outerHTML = '<form id="cf" novalidate><p class="hint">We sent a 6 digit code to <b>' + esc(email) + '</b>.</p><label class="field" for="cd">Code</label><input class="input" id="cd" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456"><div class="codeacts"><button class="linkbtn" id="pc" type="button">Paste code</button><button class="linkbtn" id="rs" type="button">Resend code</button><button class="linkbtn" id="ch" type="button">Use a different email</button></div><button class="btn block mint" type="submit" style="margin-top:12px">Sign in</button></form>';
        const cf = so.querySelector('#cf');
        const codeInput = cf.querySelector('#cd');
        codeInput.focus();
        cf.querySelector('#pc').addEventListener('click', async () => { try { const t = await navigator.clipboard.readText(); const m = /\d{6}/.exec(t || ''); if (m) { codeInput.value = m[0]; codeInput.focus(); msg.hidden = true; } else { msg.textContent = 'Copy the 6 digit code from the email first, then tap Paste code.'; msg.hidden = false; } } catch { msg.textContent = 'Your browser blocked pasting. Press and hold in the code box and choose Paste.'; msg.hidden = false; } });
        cf.querySelector('#rs').addEventListener('click', async () => {
          msg.hidden = true;
          try { await busy(cf.querySelector('#rs'), () => api('/api/auth/email/start', { method: 'POST', body: { email } })); toast({ title: 'New code sent', body: 'Check ' + email + '.', ms: 4000 }); }
          catch (e) { fail(e); }
        });
        cf.querySelector('#ch').addEventListener('click', () => { msg.hidden = true; mountEmail(); });
        cf.addEventListener('submit', async (e2) => {
          e2.preventDefault(); msg.hidden = true;
          const code = codeInput.value.trim();
          if (!/^\d{6}$/.test(code)) return fail(new Error('Enter the 6 digit code from the email.'));
          try {
            await busy(cf.querySelector('button[type=submit]'), async () => { await api('/api/auth/email/verify', { method: 'POST', body: { email, code, invite: invite() || undefined } }); try { await wallet.start(); } catch { /* the app shows a connecting banner */ } });
            ok();
          } catch (e3) { fail(e3); }
        });
      };
      mountEmail();
    };
    /* A retry, because the common failure here is a flaky connection, not a broken app, and a
       dead sheet would make the whole product unreachable. */
    const load = () => {
      so.innerHTML = '<div class="hrow" aria-hidden="true"><span class="skeleton" style="display:block;width:100%;height:46px;border-radius:14px"></span></div><div class="hrow" aria-hidden="true"><span class="skeleton" style="display:block;width:100%;height:46px;border-radius:14px"></span></div>';
      msg.hidden = true;
      wallet.authOptions().then(mount).catch(() => {
        so.innerHTML = '';
        msg.hidden = false;
        msg.innerHTML = 'Could not reach the wallet service. Check your connection and try again. <button class="linkbtn" id="sretry" type="button">Retry</button>';
        msg.querySelector('#sretry').addEventListener('click', load);
      });
    };
    load();
  });
}
