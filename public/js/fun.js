'use strict';
/* The /fun page: a tiny trip for a dollar, a coin with opinions, and a what-if machine.
   No tracking, no storage. */

(function () {
  function calm() { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); }

  /* ---------- the coin ---------- */
  (function () {
    var coin = document.getElementById('coin');
    var line = document.getElementById('line');
    var flipsEl = document.getElementById('flips');
    if (!coin || !line || !flipsEl) return;

    var lines = [
      'Oh hi. I am a dollar. I have a passport.',
      'I pack light: one USDC and one link.',
      'Seven days in escrow. Plenty of time for a nap.',
      'No seed phrase. I checked twice.',
      'Somewhere, a handle is about to become a wallet.',
      'Fee is on screen before you approve. I do not do surprises.',
      'A dollar with a destination. Very cosmopolitan.',
      'Careful, I am full of adventures.',
      'You cannot spell settlement without settling.',
      'Tap me again. I am not judging. Much.',
      'I am not lost. I am in transit.',
      'One login. Then I am theirs.'
    ];
    var last = -1;
    var flips = 0;

    function say(text) {
      line.textContent = text;
      line.classList.remove('in');
      void line.offsetWidth;
      line.classList.add('in');
    }

    function burst(x, y) {
      if (calm()) return;
      var colors = ['#24e47d', '#ffd75c', '#245cff', '#ff765e', '#cab8ff', '#fffaef'];
      for (var i = 0; i < 13; i++) {
        var bit = document.createElement('span');
        bit.className = 'spark' + (i % 4 === 0 ? ' square' : '');
        var angle = (Math.PI * 2 * i) / 13;
        var dist = 55 + (i % 4) * 20;
        bit.style.background = colors[i % colors.length];
        bit.style.left = (x - 5) + 'px';
        bit.style.top = (y - 5) + 'px';
        bit.style.setProperty('--dx', Math.cos(angle) * dist + 'px');
        bit.style.setProperty('--dy', Math.sin(angle) * dist + 'px');
        bit.style.setProperty('--rot', ((i % 2 ? -1 : 1) * (90 + i * 21)) + 'deg');
        document.body.appendChild(bit);
        setTimeout(function (el) { return function () { if (el.parentNode) el.parentNode.removeChild(el); }; }(bit), 900);
      }
    }

    coin.addEventListener('click', function (ev) {
      flips++;
      var i = Math.floor(Math.random() * lines.length);
      if (i === last) i = (i + 1) % lines.length;
      last = i;
      if (flips === 7) say('Okay, okay! Seven flips. Now send a real one below.');
      else say(lines[i]);
      flipsEl.textContent = flips + (flips === 1 ? ' flip' : ' flips') + '. Still zero dollars moved.';

      coin.classList.remove('is-flipping');
      void coin.offsetWidth;
      coin.classList.add('is-flipping');
      var r = coin.getBoundingClientRect();
      burst(r.left + r.width / 2, r.top + r.height * 0.46);
    });

    coin.addEventListener('animationend', function (ev) {
      if (ev.animationName === 'flip') coin.classList.remove('is-flipping');
    });
  })();

  /* ---------- dollar's big day out ---------- */
  (function () {
    var trip = document.getElementById('trip-list');
    var replay = document.getElementById('replay');
    var status = document.getElementById('trip-status');
    if (!trip) return;
    var stops = [].slice.call(trip.querySelectorAll('.stop'));
    var timers = [];
    var played = false;

    function clear() { timers.forEach(clearTimeout); timers = []; }

    function paint(i) {
      stops.forEach(function (stop, k) { stop.classList.toggle('is-live', k === i); });
      if (status) status.textContent = i < 0 ? 'buckle up' : 'stop ' + (i + 1) + ' of ' + stops.length;
    }

    function play() {
      clear();
      stops.forEach(function (s) { s.classList.remove('is-live'); });
      if (calm() || !stops.length) {
        stops.forEach(function (s) { s.classList.add('is-live'); });
        if (status) status.textContent = 'all three stops';
        return;
      }
      paint(0);
      timers.push(setTimeout(function () { paint(1); }, 1500));
      timers.push(setTimeout(function () { paint(2); }, 3100));
    }

    if (replay) replay.addEventListener('click', play);

    if ('IntersectionObserver' in window) {
      var io = new IntersectionObserver(function (entries) {
        if (!entries.some(function (e) { return e.isIntersecting; }) || played) return;
        played = true;
        io.disconnect();
        play();
      }, { threshold: 0.28 });
      io.observe(trip);
    } else {
      play();
    }
  })();

  /* ---------- one question open at a time ---------- */
  (function () {
    var list = document.getElementById('whatifs');
    if (!list) return;
    var items = [].slice.call(list.querySelectorAll('details.whatif'));
    items.forEach(function (d) {
      d.addEventListener('toggle', function () {
        if (!d.open) return;
        items.forEach(function (other) { if (other !== d && other.open) other.open = false; });
      });
    });
  })();
})();
