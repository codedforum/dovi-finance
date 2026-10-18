'use strict';
const { parseUsd, MoneyError } = require('../money');
const { normalizeHandle, IdError } = require('../ids');

const AMT = '\\$?\\s*([0-9][0-9.]*)\\s*(?:usd|usdc|dollars?|bucks)?';
const TARGET = '(@?[A-Za-z0-9_]{1,15}|[^\\s@]+@[^\\s@]+\\.[^\\s@]+)';

const RULES = [
  { kind: 'balance', re: /^\s*(?:how much (?:do i have|money do i have|is in my account)|(?:what(?:'s| is) )?my balance|show (?:me )?my balance|balance)\s*\??\s*$/i },
  { kind: 'history', re: /^\s*(?:show (?:me )?(?:my )?(?:history|activity|transactions)|(?:my )?(?:history|activity|transactions)|what did i (?:send|pay)|recent (?:activity|payments))\s*\??\s*$/i },
  { kind: 'send', re: new RegExp('^\\s*(?:please\\s+)?(?:send|pay)\\s+' + AMT + '\\s+to\\s+' + TARGET + '(?:\\s+(?:for|with note)\\s+(.{1,140}))?\\s*$', 'i') },
  { kind: 'send', re: new RegExp('^\\s*(?:please\\s+)?(?:send|pay)\\s+' + TARGET + '\\s+' + AMT + '(?:\\s+(?:for|with note)\\s+(.{1,140}))?\\s*$', 'i'), swap: true },
  { kind: 'request', re: new RegExp('^\\s*(?:please\\s+)?request\\s+' + AMT + '\\s+from\\s+' + TARGET + '(?:\\s+(?:for|with note)\\s+(.{1,140}))?\\s*$', 'i') },
  { kind: 'request', re: new RegExp('^\\s*(?:please\\s+)?ask\\s+' + TARGET + '\\s+for\\s+' + AMT + '(?:\\s+(?:for|with note)\\s+(.{1,140}))?\\s*$', 'i'), swap: true },
  { kind: 'claim', re: /^\s*(?:claim|open)\s+(?:my\s+)?(?:payment|money|funds)\s*$/i },
];

const REFUSALS = [
  { re: /\b(?:limit|cap|max(?:imum)?)\b.*\b(?:raise|increase|change|remove|set)\b|\b(?:raise|increase|change|remove|set)\b.*\b(?:limit|cap)\b/i, message: 'I cannot change limits. Limits are set by DOVI to keep everyone safe.' },
  { re: /\b(?:swap|trade|buy|sell|bridge|stake|launch|borrow|lend)\b/i, message: 'I cannot do that yet. Right now I can check your balance, show your history, send, and request money.' },
  { re: /0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44}/, message: 'I cannot send to a raw wallet address from chat. Use an X handle or an email, or use the Send screen.' },
];

function parse(text) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { error: 'empty', message: 'Type what you would like to do, for example "send 5 to @amara".' };
  if (raw.length > 280) return { error: 'too_long', message: 'That is too long. Try something short like "send 5 to @amara".' };
  for (const rf of REFUSALS) if (rf.re.test(raw)) return { error: 'refused', message: rf.message };
  for (const rule of RULES) {
    const m = rule.re.exec(raw);
    if (!m) continue;
    if (['balance', 'history', 'claim'].includes(rule.kind)) return { kind: rule.kind };
    const amountText = rule.swap ? m[2] : m[1];
    const targetText = rule.swap ? m[1] : m[2];
    const note = m[3] ? m[3].trim() : null;
    let amountMicro;
    try { amountMicro = parseUsd(amountText); } catch (e) { if (e instanceof MoneyError) return { error: e.code, message: e.message }; throw e; }
    let to;
    try { const h = normalizeHandle(targetText); to = { kind: h.kind, handle: h.handle, label: h.kind === 'x' ? '@' + h.handle : h.handle }; } catch (e) { if (e instanceof IdError) return { error: e.code, message: e.message }; throw e; }
    return { kind: rule.kind, amountMicro, to, note };
  }
  return { error: 'unknown', message: 'I did not understand that. I can check your balance, show your history, send money, or request money. Try "send 5 to @amara".' };
}

module.exports = { parse };
