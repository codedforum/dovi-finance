export class ApiError extends Error {
  constructor(status, code, message, details) { super(message); this.name = 'ApiError'; this.status = status; this.code = code; this.details = details || null; }
}

const SPEND = new Set([
  '/api/send/prepare', '/api/claims/draft', '/api/tokens/draft', '/api/batches/draft',
  '/api/withdraw/prepare', '/api/swap/prepare', '/api/naira/sell/prepare', '/api/intents/withdraw',
  '/api/v1/payouts/batch', '/api/v1/payouts/runs', '/api/autopay/prepare',
  '/api/v1/keys', '/api/agent-keys', '/api/bills/prepare',
  '/api/stocks/swap/build', '/api/stocks/sell/build',
  '/api/v1/cards', '/api/v1/treasury/auto-sweep/trigger',
]);

function spendPath(path) {
  const p = String(path || '').split('?')[0];
  if (SPEND.has(p)) return true;
  return /^\/api\/agent\/[^/]+\/approve$/.test(p) || /^\/api\/v1\/cards\/[^/]+\/reveal$/.test(p);
}

const CACHE_TTL_MS = 10000;
const CACHEABLE_GET = /^\/api\/(?:public\/fx|tokens(?:\/info)?|stocks\/(?:positions|sparks)|paylinks|v1\/(?:ledger\/pots|cards)|withdraw\/options|intents\/options|me|referral)(?:\?|$)/;
const getCache = new Map();

export function clearApiCache() { getCache.clear(); }

export async function api(path, { method = 'GET', body } = {}) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' && CACHEABLE_GET.test(path)) {
    const hit = getCache.get(path);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      return typeof structuredClone === 'function' ? structuredClone(hit.data) : JSON.parse(JSON.stringify(hit.data));
    }
  } else if (m !== 'GET') {
    getCache.clear();
  }
  let payload = body;
  if (m === 'POST' && spendPath(path) && !(payload && payload.stepUp)) {
    const { ensureSpend } = await import('./lock.js?v=22c82d45fc');
    const stepUp = await ensureSpend();
    payload = { ...(payload || {}), stepUp };
  }
  const send = async (b) => {
    let r;
    try {
      r = await fetch(path, { method: m, credentials: 'include', headers: b ? { 'content-type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
    } catch {
      throw new ApiError(0, 'offline', 'You seem to be offline. Check your connection and try again.');
    }
    let j = null;
    try { j = await r.json(); } catch { /* not json */ }
    return { r, j };
  };
  let { r, j } = await send(payload);
  // Universal fallback: if any POST ever asks for a transaction PIN, open the PIN / biometric modal and retry once.
  if (!r.ok && r.status === 403 && j && j.error === 'pin_required' && m === 'POST' && !(payload && payload.stepUp)) {
    const { ensureSpend } = await import('./lock.js?v=22c82d45fc');
    const stepUp = await ensureSpend();
    payload = { ...(payload || {}), stepUp };
    ({ r, j } = await send(payload));
  }
  if (!r.ok) throw new ApiError(r.status, j && j.error, (j && j.message) || 'Something went wrong. Please try again.', j && j.details);
  if (m === 'GET' && CACHEABLE_GET.test(path) && j && typeof j === 'object') {
    getCache.set(path, { at: Date.now(), data: j });
    if (getCache.size > 40) getCache.delete(getCache.keys().next().value);
  }
  return j;
}

export function idem() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export async function until(fn, { tries = 30, delay = 2000, retryOn = [409] } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) {
      last = e;
      if (!(e instanceof ApiError) || !retryOn.includes(e.status)) throw e;
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw last;
}
