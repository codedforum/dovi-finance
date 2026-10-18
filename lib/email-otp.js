"use strict";
// DOVI email one-time-code login. CDP built-in email OTP is off under custom
// auth, so DOVI verifies the email itself, then mints the session (identity
// email:<address>) that issues the CDP wallet. In-memory code store (single
// pm2 process, testnet). Delivery reuses the box's local sendmail MTA (the same
// DKIM-signed path smmgrowth uses); a Resend API key overrides it if set. In
// non-production the code is also returned so the flow never blocks.
const crypto = require("crypto");
const https = require("https");
const fs = require("fs");
const { spawn } = require("child_process");

const CODES = new Map(); // email -> { code, exp, attempts, lastSent }
const TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SENDMAIL_BIN = ["/usr/sbin/sendmail", "/usr/lib/sendmail"].find((p) => { try { return fs.existsSync(p); } catch (e) { return false; } });
const FROM = process.env.EMAIL_FROM || "DOVI <noreply@dovi.finance>";
const ENVELOPE_FROM = (FROM.match(/<([^>]+)>/) || [null, FROM])[1]; // for SPF alignment

function normalize(email) { return String(email || "").trim().toLowerCase(); }
function gc() { const now = Date.now(); for (const [k, v] of CODES) if (v.exp < now) CODES.delete(k); }

function sendViaResend(email, code) {
  const key = process.env.RESEND_API_KEY;
  const payload = JSON.stringify({
    from: FROM, to: [email], subject: "Your DOVI code: " + code,
    text: bodyText(code),
  });
  return new Promise((resolve, reject) => {
    const req = https.request("https://api.resend.com/emails", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + key, "content-length": Buffer.byteLength(payload) },
    }, (r) => { let d = ""; r.on("data", (c) => (d += c)); r.on("end", () => (r.statusCode < 300 ? resolve(true) : reject(new Error("resend " + r.statusCode)))); });
    req.on("error", reject); req.write(payload); req.end();
  });
}

function sendViaSendmail(email, code) {
  return new Promise((resolve, reject) => {
    if (!SENDMAIL_BIN) return reject(new Error("no local MTA"));
    const msg = [
      "From: " + FROM,
      "To: " + email,
      "Subject: Your DOVI code: " + code,
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=utf-8",
      "", bodyText(code),
    ].join("\r\n");
    const sm = spawn(SENDMAIL_BIN, ["-t", "-i", "-f", ENVELOPE_FROM], { stdio: ["pipe", "ignore", "pipe"] });
    let err = "";
    sm.stderr.on("data", (c) => (err += c));
    sm.on("error", reject);
    sm.on("close", (c) => (c === 0 ? resolve(true) : reject(new Error("sendmail exit " + c + " " + err))));
    sm.stdin.write(msg); sm.stdin.end();
  });
}
function bodyText(code) {
  return "Your DOVI sign-in code is " + code + ".\n\nIt expires in 10 minutes. If you did not request it, you can ignore this email.";
}

async function start(emailRaw) {
  const email = normalize(emailRaw);
  if (!EMAIL_RE.test(email)) throw new Error("enter a valid email");
  gc();
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, "0");
  CODES.set(email, { code, exp: Date.now() + TTL_MS, attempts: 0, lastSent: Date.now() });
  let sent = false;
  try {
    if (process.env.RESEND_API_KEY) { await sendViaResend(email, code); sent = true; }
    else if (SENDMAIL_BIN) { await sendViaSendmail(email, code); sent = true; }
  } catch (e) { /* fall through: preview returns the code, production surfaces the error */ }
  const preview = (process.env.DOVI_ENV || "preview") !== "production";
  if (!sent && !preview) throw new Error("email delivery failed, try again");
  // Real email is the path; the on-screen code is only a fallback if a send fails.
  return { sent, devCode: (!sent && preview) ? code : undefined };
}

function verify(emailRaw, codeRaw) {
  const email = normalize(emailRaw);
  const code = String(codeRaw || "").trim();
  const rec = CODES.get(email);
  if (!rec) throw new Error("request a code first");
  if (Date.now() > rec.exp) { CODES.delete(email); throw new Error("code expired, request a new one"); }
  if (rec.attempts >= MAX_ATTEMPTS) { CODES.delete(email); throw new Error("too many attempts, request a new code"); }
  rec.attempts++;
  if (code !== rec.code) throw new Error("incorrect code");
  CODES.delete(email);
  return { identity: "email:" + email, email };
}

module.exports = { start, verify };
