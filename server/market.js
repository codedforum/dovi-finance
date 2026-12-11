'use strict';
/* Is the US equity market open, and which session is it.

   A tokenized stock can be transferred any hour, but its NAV feed only moves with the real
   market, so a buy at 3am is a buy against a price that has not been tested since the close.
   Proxim gates orders on exactly this and exposes the session on every quote, so the person
   knows what they are doing rather than finding out.

   The session is computed in New York time, never the server's zone, and the boundaries are the
   published US ones: pre 04:00 to 09:30, regular 09:30 to 16:00, post 16:00 to 20:00, overnight
   20:00 to 04:00. Weekends are closed except the Sunday overnight, which is where the week
   reopens. Exchange holidays are not in this calendar: a holiday reads as a weekday session with
   a stale NAV, which is why the price carries its own staleness flag. */

const SESSIONS = [
  { from: 0, to: 240, status: 'overnight' },
  { from: 240, to: 570, status: 'pre' },
  { from: 570, to: 960, status: 'regular' },
  { from: 960, to: 1200, status: 'after' },
  { from: 1200, to: 1440, status: 'overnight' },
];

// Wall clock in New York, without a timezone library.
function newYork(now) {
  const p = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour12: false, weekday: 'short',
    hour: '2-digit', minute: '2-digit',
  }).formatToParts(new Date(now));
  const pick = (t) => (p.find((x) => x.type === t) || {}).value;
  const hour = Number(pick('hour')) % 24;
  const minute = Number(pick('minute'));
  return { day: pick('weekday'), minutes: hour * 60 + minute };
}

function state(now) {
  const { day, minutes } = newYork(now);
  const weekend = day === 'Sat' || (day === 'Sun' && minutes < 1200);
  const session = SESSIONS.find((s) => minutes >= s.from && minutes < s.to);
  const status = weekend ? 'closed' : (session ? session.status : 'closed');
  // The next boundary, so a client can say how long the session lasts instead of "open" forever.
  const next = SESSIONS.map((s) => s.from).filter((m) => m > minutes).sort((a, b) => a - b)[0];
  return {
    marketStatus: status,
    // Reviewable: a token can move any hour, but an order against a closed book is gated unless
    // the deployment says otherwise (DOVI_STOCK_24H=1, the default because xStocks trade around
    // the clock and the NAV is Chainlink, not a broker quote).
    tradable: status !== 'closed',
    inSessionMinutes: next == null ? null : next - minutes,
    newYork: { day, minutes },
  };
}

function assertTradable(ctx, symbol) {
  const s = state(ctx.now ? ctx.now() : Date.now());
  const always = String(((ctx.cfg || {}).stocks || {}).allHours || '') === '1';
  if (!s.tradable && !always) {
    const e = new Error('The market is closed. ' + symbol + ' can be bought from 20:00 New York time on Sunday.');
    e.code = 'market_closed';
    e.status = 409;
    throw e;
  }
  return s;
}

module.exports = { state, assertTradable };
