'use strict';
/* NEAR Intents 1Click client. Public quotes work without a key; a key only improves fees. */
const DEFAULT_BASE = 'https://1click.chaindefuser.com';
const CHAIN_ALIAS = {
  base: 'base', solana: 'sol', near: 'near', ethereum: 'eth', arbitrum: 'arb',
  optimism: 'op', polygon: 'pol', avalanche: 'avax', bnb: 'bsc', gnosis: 'gnosis',
  sui: 'sui', aptos: 'aptos', stellar: 'stellar', tron: 'tron', ton: 'ton', robinhood: 'hood',
};

function makeOneClick(env = process.env, f = fetch) {
  const base = String(env.ONECLICK_BASE_URL || DEFAULT_BASE).replace(/\/$/, '');
  const key = env.ONECLICK_API_KEY || env.NEAR_INTENTS_API_KEY || '';
  const cache = { at: 0, tokens: null };

  async function call(method, path, body) {
    const headers = { 'content-type': 'application/json', 'user-agent': 'dovi/1.0' };
    if (key) headers.authorization = 'Bearer ' + key;
    const r = await f(base + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(12000) : undefined,
    });
    let j = null;
    try { j = await r.json(); } catch { j = null; }
    if (!r.ok) {
      const e = new Error((j && (j.message || j.error)) || 'The intents rail is not available right now.');
      e.status = r.status;
      throw e;
    }
    return j;
  }

  async function tokens() {
    const t = Date.now();
    if (cache.tokens && t - cache.at < 24 * 60 * 60 * 1000) return cache.tokens;
    const j = await call('GET', '/v0/tokens');
    const list = Array.isArray(j) ? j : (j && j.tokens) || [];
    if (list.length) { cache.tokens = list; cache.at = t; }
    return list;
  }

  function findAsset(chain, symbol = 'USDC') {
    const alias = CHAIN_ALIAS[chain] || chain;
    const list = cache.tokens || [];
    const hit = list.find((x) => String(x.blockchain || '').toLowerCase() === alias
      && String(x.symbol || '').toUpperCase() === symbol.toUpperCase());
    return hit ? hit.assetId : null;
  }

  return {
    tokens,
    findAsset,
    quote: (body) => call('POST', '/v0/quote', body),
    submit: (txHash, depositAddress) => call('POST', '/v0/deposit/submit', { txHash, depositAddress }),
    status: (depositAddress) => call('GET', '/v0/status?depositAddress=' + encodeURIComponent(depositAddress)),
  };
}

module.exports = { makeOneClick, CHAIN_ALIAS, DEFAULT_BASE };
