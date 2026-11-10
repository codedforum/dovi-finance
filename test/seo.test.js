'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { makeCtx } = require('./helpers');
const { createApp } = require('../server/app');

function boot(env = {}) {
  const ctx = makeCtx({ env: { DOVI_ENV: 'test', DOVI_INDEXABLE: '1', ...env } });
  ctx.env = {};
  ctx.cfg.base.testnet = env.TESTNET === '1';
  ctx.cfg.indexable = env.DOVI_INDEXABLE === '1';
  const secret = 'test-secret';
  ctx.sessions = {
    mint: (id, jti) => {
      const p = Buffer.from(JSON.stringify({ id, jti: jti || null, iat: Date.now() })).toString('base64url');
      return p + '.' + crypto.createHmac('sha256', secret).update(p).digest('hex');
    },
    read: () => null,
    verify: () => null
  };
  ctx.cdpAuth = { mintFor: () => 'jwt', jwks: () => ({ keys: [] }) };
  const { handler } = createApp(ctx);
  const server = http.createServer(handler);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    const base = 'http://127.0.0.1:' + server.address().port;
    const call = (method, p, headers = {}) => fetch(base + p, { method, headers });
    const close = () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); };
    resolve({ ctx, base, call, close });
  }));
}

test('seo: robots.txt and sitemap.xml are served with correct headers and coverage', async () => {
  const s = await boot({ DOVI_INDEXABLE: '1', TESTNET: '0' });
  try {
    const rRobots = await s.call('GET', '/robots.txt');
    assert.equal(rRobots.status, 200);
    assert.match(rRobots.headers.get('content-type'), /text\/plain/);
    const txtRobots = await rRobots.text();
    assert.match(txtRobots, /Allow: \/\n/);
    assert.match(txtRobots, /Allow: \/app\n/);
    assert.match(txtRobots, /Allow: \/live\n/);
    assert.match(txtRobots, /Allow: \/judges\n/);
    assert.match(txtRobots, /Allow: \/proof\n/);
    assert.match(txtRobots, /Disallow: \/claim\/\n/);
    assert.match(txtRobots, /Disallow: \/notifications\n/);
    assert.match(txtRobots, /Sitemap: https:\/\/dovi\.finance\/sitemap\.xml/);

    const rMap = await s.call('GET', '/sitemap.xml');
    assert.equal(rMap.status, 200);
    assert.match(rMap.headers.get('content-type'), /application\/xml/);
    const txtMap = await rMap.text();
    for (const p of ['https://dovi.finance/', 'https://dovi.finance/app', 'https://dovi.finance/live', 'https://dovi.finance/judges', 'https://dovi.finance/help', 'https://dovi.finance/terms', 'https://dovi.finance/privacy', 'https://dovi.finance/proof', 'https://dovi.finance/announcement', 'https://dovi.finance/refunds', 'https://dovi.finance/cookies', 'https://dovi.finance/data-request']) {
      assert.ok(txtMap.includes('<loc>' + p + '</loc>'), 'sitemap includes ' + p);
    }
  } finally {
    await s.close();
  }
});

test('seo: public pages serve unique titles under 60 chars, descriptions under 160 chars, canonicals and og tags', async () => {
  const s = await boot({ DOVI_INDEXABLE: '1', TESTNET: '0' });
  const pages = [
    { path: '/', titleExpected: 'DOVI finance: Send USDC to an X handle or email' },
    { path: '/app', titleExpected: 'DOVI App: Send and Claim USDC on Base' },
    { path: '/live', titleExpected: 'Live Network Numbers: DOVI on Base' },
    { path: '/help', titleExpected: 'Help and Safety Guide: How DOVI Works' },
    { path: '/proof', titleExpected: 'Payment Proof and Verification: DOVI' },
    { path: '/judges', titleExpected: 'DOVI for Judges: Overview and Live Demo' },
    { path: '/terms', titleExpected: 'DOVI Terms of Service' },
    { path: '/privacy', titleExpected: 'DOVI Privacy Policy' },
    { path: '/refunds', titleExpected: 'DOVI Refund Policy' },
    { path: '/cookies', titleExpected: 'DOVI Cookie Policy' },
    { path: '/data-request', titleExpected: 'Delete or Export Your Data: DOVI' },
    { path: '/announcement', titleExpected: 'DOVI is live on the Base test network' },
  ];

  const titles = new Set();
  const descs = new Set();

  try {
    for (const item of pages) {
      const res = await s.call('GET', item.path);
      assert.equal(res.status, 200, 'Page ' + item.path + ' returned 200');
      const html = await res.text();

      assert.doesNotMatch(html, /corvoedge/, 'No corvoedge reference on ' + item.path);

      const mTitle = /<title>([^<]+)<\/title>/.exec(html);
      assert.ok(mTitle, 'Title exists on ' + item.path);
      const title = mTitle[1].trim();
      assert.ok(title.length <= 60, 'Title under 60 chars on ' + item.path + ' (' + title.length + ' chars): ' + title);
      assert.equal(title, item.titleExpected, 'Title matches expected on ' + item.path);
      assert.ok(!titles.has(title), 'Title is unique: ' + title);
      titles.add(title);

      const mDesc = /<meta name="description" content="([^"]+)"/.exec(html);
      assert.ok(mDesc, 'Meta description exists on ' + item.path);
      const desc = mDesc[1].trim();
      assert.ok(desc.length <= 160, 'Meta description under 160 chars on ' + item.path + ' (' + desc.length + ' chars): ' + desc);
      assert.ok(!descs.has(desc), 'Meta description is unique on ' + item.path);
      descs.add(desc);

      const mCan = /<link rel="canonical" href="([^"]+)"/.exec(html);
      assert.ok(mCan, 'Canonical tag exists on ' + item.path);
      assert.match(mCan[1], /^https:\/\/dovi\.finance/, 'Canonical on dovi.finance on ' + item.path);

      assert.match(html, /<meta property="og:url"/, 'OG url on ' + item.path);
      assert.match(html, /<meta property="og:title"/, 'OG title on ' + item.path);
      assert.match(html, /<meta property="og:description"/, 'OG description on ' + item.path);
      assert.match(html, /<meta property="og:image"/, 'OG image on ' + item.path);
      assert.match(html, /<meta name="twitter:card"/, 'Twitter card on ' + item.path);

      assert.doesNotMatch(html, /[—–·]/, 'No forbidden punctuation on ' + item.path);
    }
  } finally {
    await s.close();
  }
});

test('seo: homepage includes valid JSON-LD graph with Organization, WebSite, SoftwareApplication, FinancialProduct, and FAQPage', async () => {
  const s = await boot({ DOVI_INDEXABLE: '1', TESTNET: '0' });
  try {
    const res = await s.call('GET', '/');
    assert.equal(res.status, 200);
    const html = await res.text();
    const mJson = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
    assert.ok(mJson, 'JSON-LD tag found');
    const parsed = JSON.parse(mJson[1]);
    assert.equal(parsed['@context'], 'https://schema.org');
    assert.ok(Array.isArray(parsed['@graph']));
    const types = parsed['@graph'].map((x) => x['@type']);
    assert.ok(types.includes('Organization'), 'Includes Organization');
    assert.ok(types.includes('WebSite'), 'Includes WebSite');
    assert.ok(types.includes('SoftwareApplication'), 'Includes SoftwareApplication');
    assert.ok(types.includes('FinancialProduct'), 'Includes FinancialProduct');
    assert.ok(types.includes('FAQPage'), 'Includes FAQPage');

    const faq = parsed['@graph'].find((x) => x['@type'] === 'FAQPage');
    assert.ok(faq.mainEntity.length >= 5, 'FAQ has at least 5 questions');
  } finally {
    await s.close();
  }
});

test('seo: private pages have noindex', async () => {
  const s = await boot({ DOVI_INDEXABLE: '1', TESTNET: '0' });
  try {
    const rNotif = await s.call('GET', '/notifications');
    assert.equal(rNotif.status, 200);
    const htmlNotif = await rNotif.text();
    assert.match(htmlNotif, /<meta name="robots" content="noindex">/);
  } finally {
    await s.close();
  }
});
