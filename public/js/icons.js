const P = {
  home: 'M3 10.5 12 3l9 7.5M5.5 9v11h13V9',
  send: 'M4 12 20 4l-4 16-4.5-6.5L4 12Z',
  money: 'M3 7h18v10H3zM7 12h.01M17 12h.01M12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5Z',
  business: 'M3 8h18v11H3zM9 8V6a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2v2M3 13h18',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM4 21a8 8 0 0 1 16 0',
  plus: 'M12 5v14M5 12h14',
  up: 'M7 17 17 7M9 7h8v8',
  down: 'M17 7 7 17M15 17H7V9',
  back: 'M19 12H5m6-6-6 6 6 6',
  swap: 'M4 8h13l-3-3M20 16H7l3 3',
  qr: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 14h2v2h-2zM14 18h2v2h-2zM18 18h2v2h-2z',
  link: 'M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7ZM2 20a7 7 0 0 1 14 0M17 8a3 3 0 0 1 0 6M19 20a6 6 0 0 0-3-5.2',
  spark: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3Z',
  key: 'M15 7a4 4 0 1 0-3.5 4L9 13.5 7 11.5 5.5 13 8 15.5 6.5 17 8 18.5 12 14.5',
  bank: 'M3 10 12 4l9 6M5 10v8h14v-8M9 18v-5h6v5',
  shield: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z',
  bell: 'M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6M10 20a2 2 0 0 0 4 0',
  chart: 'M4 20V6M4 20h16M8 16v-5M12 16V8M16 16v-3',
  doc: 'M7 3h7l5 5v13H7zM14 3v5h5',
  wallet: 'M3 7h16a2 2 0 0 1 2 2v9H5a2 2 0 0 1-2-2V7Zm0 0V6a2 2 0 0 1 2-2h11M17 13h.01',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 7v5l3.5 2',
  check: 'm5 13 4.5 4.5L19 7',
  star: 'm12 3 2.7 5.8 6.3.8-4.6 4.4 1.2 6.2-5.6-3-5.6 3 1.2-6.2L3 9.6l6.3-.8L12 3Z',
  bounce: 'M4 12c3-6 5-6 8 0s5 6 8 0',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z',
  copy: 'M9 9h10v12H9zM5 15V3h10',
  filter: 'M3 5h18l-7 8v6l-4 2v-8L3 5Z',
  refresh: 'M20 12a8 8 0 1 1-2.3-5.6M20 4v4h-4'
};

export function icon(name, size = 22, cls = '') {
  const d = P[name] || P.spark;
  return '<svg class="ic' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" width="' + size + '" height="' + size + '" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="' + d + '"/></svg>';
}

export function iconTile(name, tone = 'mint') {
  return '<span class="itile t-' + tone + '" aria-hidden="true">' + icon(name, 20) + '</span>';
}
