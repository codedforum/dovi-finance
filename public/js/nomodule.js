/* Opera Mini and other data-saving browsers run this and nothing else: they have no ES modules, so
   every module script on the page is ignored and the app never starts. Without this the page is an
   empty skeleton forever, which reads as DOVI being broken. Modern browsers skip a nomodule script
   entirely, so nothing changes for them. */
(function () {
  function say() {
    var v = document.getElementById('view') || document.querySelector('main') || document.body;
    if (!v) return;
    v.innerHTML = '<div class="page" style="padding:24px;max-width:520px"><h1 style="font-family:var(--serif);font-size:26px;line-height:1.15;margin:0 0 10px">Open DOVI in a full browser</h1>'
      + '<p class="hint">This browser cannot run the DOVI app. Opera Mini and other data-saving browsers run a limited kind of JavaScript, and DOVI needs a modern one to keep your money safe.</p>'
      + '<p class="hint">Open <b>dovi.finance</b> in Chrome, Safari, Firefox or Edge.</p>'
      + '<p style="margin-top:16px"><a class="btn" href="/help">Help and safety guide</a></p>'
      + '<p class="hint" style="margin-top:14px"><a href="/terms">Terms</a> and <a href="/privacy">Privacy</a></p></div>';
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', say); else say();
})();
