import { api } from './api.js?v=8be0a82316';
import { esc } from './format.js?v=8be0a82316';
import { copy, errorText, toast } from './ui.js?v=8be0a82316';
import { confetti } from './fx.js?v=8be0a82316';

const IC = {
  x: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18.9 2H22l-7.6 8.7L23 22h-6.9l-5.4-7-6.2 7H1.4l8.1-9.3L1 2h7.1l4.9 6.4L18.9 2Zm-1.2 18h1.9L6.4 3.9H4.4L17.7 20Z" fill="currentColor" stroke="none"/></svg>',
  share: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>',
};

const GIFT_ART = '<svg class="lk-art" viewBox="0 0 120 120" fill="none" aria-hidden="true">'
  + '<circle cx="60" cy="60" r="46" stroke="rgba(36,228,125,.24)" stroke-width="1.5" stroke-dasharray="4 6" class="lk-orbit"/>'
  + '<rect x="34" y="50" width="52" height="36" rx="10" fill="rgba(36,228,125,.14)" stroke="rgba(36,228,125,.48)" stroke-width="1.8"/>'
  + '<path d="M60 50v36M34 64h52" stroke="#5cf0a0" stroke-width="2"/>'
  + '<path d="M60 50c-10 0-16-4-16-10s6-8 10-4c3 3 6 10 6 14zm0 0c10 0 16-4 16-10s-6-8-10-4c-3 3-6 10-6 14z" stroke="#ffe59b" stroke-width="2" stroke-linecap="round"/>'
  + '<circle cx="94" cy="34" r="4" fill="#24e47d" class="lk-dot"/>'
  + '</svg>';

export async function renderInvite(root) {
  root.innerHTML = '<div class="skeleton" style="height:200px"></div><div class="skeleton" style="height:120px;margin-top:14px"></div>';
  let d;
  try { d = await api('/api/referral'); } catch (e) { root.innerHTML = '<p class="err">' + esc(errorText(e)) + '</p>'; return; }
  const tweet = 'I am on DOVI. Pay anyone in dollars with just their X handle or email, and they claim with one login. Join with my code ' + d.code + ': ' + d.link;
  root.innerHTML = '<div class="page"><h2 class="sec">Invite friends</h2>'
    + '<section class="hero-card hero-card--pro lk-hero--pro" aria-label="Your invite code">'
    + '<div class="hc-aurora" aria-hidden="true"></div>'
    + '<div class="lk-pro-top"><div class="lk-pro-copy"><span class="hc-title"><span class="pulse-dot" aria-hidden="true"></span>Your invite code</span><div class="bal" id="ic" style="font-size:clamp(32px,7vw,48px);margin:10px 0 4px">' + esc(d.code) + '</div><p>Tied to ' + esc(d.handle || 'your account') + '. Works with email, Google or X, and never changes.</p></div>' + GIFT_ART + '</div>'
    + '<div class="lk-url lk-url--pro"><span>' + esc(d.link) + '</span><button class="btn sm mint" id="cl" type="button">Copy link</button></div>'
    + '<div class="lk-acts lk-acts--pro">'
    + '<button class="btn sm ghost" id="cc" type="button">Copy code</button>'
    + '<button class="btn sm ghost" id="sh-nat" type="button">' + IC.share + ' Share</button>'
    + '<a class="btn sm ghost" id="sh" target="_blank" rel="noopener" href="https://x.com/intent/post?text=' + encodeURIComponent(tweet) + '">' + IC.x + ' Post on X</a>'
    + '</div>'
    + '</section>'
    + '<div class="inv-stats"><div class="stat t-mint"><small>Friends joined</small><b>' + esc(String(d.referrals || 0)) + '</b><span>' + (d.referrals === 1 ? 'person' : 'people') + ' with your code</span></div></div>'
    + '<div class="card inv-how"><b>How it works</b><p>Share your link or code anywhere. Friends who sign up with email, Google or X are counted for you automatically.</p></div>'
    + '</div>';
  root.querySelector('#cc').addEventListener('click', async () => { if (await copy(d.code)) { confetti(24); toast({ title: 'Code copied', ms: 2000 }); } });
  root.querySelector('#cl').addEventListener('click', async () => { if (await copy(d.link)) { confetti(24); toast({ title: 'Invite link copied', ms: 2000 }); } });
  root.querySelector('#sh-nat').addEventListener('click', async () => {
    if (navigator.share) { try { await navigator.share({ title: 'Join me on DOVI', text: tweet, url: d.link }); confetti(28); return; } catch { /* fallback */ } }
    if (await copy(d.link)) { confetti(24); toast({ title: 'Invite link copied', ms: 2000 }); }
  });
}
