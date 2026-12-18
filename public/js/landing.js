// Nobody who is already signed in should be asked to look at a landing page again. The page is a
// static file with no way to know, so it asks the session endpoint once and hands them to the app.
// Stays put when the visitor asked to: ?stay=1, or a hash that belongs to a section here.
(async () => {
  const here = new URL(location.href);
  if (here.searchParams.get('stay') === '1' || here.searchParams.get('landing') === '1' || here.hash) return;
  try {
    // The public identity endpoint, not /api/me: an anonymous visitor is an ordinary case here,
    // and a 401 in the console for every visitor is noise, not information.
    const r = await fetch('/api/auth/me', { credentials: 'include', headers: { accept: 'application/json' } });
    if (!r.ok) return;
    const me = await r.json();
    if (!me || !me.identity) return;
    // replace, not assign: the signed-in person came here by habit, so Back should leave DOVI
    // rather than bounce off this page a second time.
    location.replace('/app');
  } catch {
    // No answer is not a reason to strand anyone here: the page works on its own.
  }
})();
