const express = require('express');
const crypto = require('crypto');
const { randomInt } = require('crypto');
const OtpChallenge = require('../models/OtpChallenge');
const { createToken, authenticate, requireCustomer } = require('../middleware/requireAdmin');

const router = express.Router();
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_RESEND_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function hashOtp(email, otp) {
  const secret = String(process.env.OTP_HASH_SECRET || process.env.JWT_SECRET || '');
  if (secret.length < 32) throw new Error('Set OTP_HASH_SECRET or a JWT_SECRET with at least 32 characters');
  return crypto.createHmac('sha256', secret).update(`${email}:${otp}`).digest('hex');
}

function safeEqualHex(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function sendBrevoOtp({ email, otp }) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  const senderEmail = String(process.env.BREVO_SENDER_EMAIL || '').trim();
  const senderName = String(process.env.BREVO_SENDER_NAME || 'IronSole').trim();
  if (!apiKey || !senderEmail || !EMAIL_RE.test(senderEmail)) {
    throw Object.assign(new Error('Email OTP is not configured yet. Add BREVO_API_KEY and a verified BREVO_SENDER_EMAIL to Render.'), { status: 503 });
  }

  const htmlContent = `<!doctype html><html><body style="margin:0;background:#f5f6f8;font-family:Arial,sans-serif;color:#17212b;padding:28px"><div style="max-width:480px;margin:auto;background:#fff;border:1px solid #e6e9ed;border-radius:16px;padding:30px"><p style="letter-spacing:4px;font-weight:800;color:#b66a32">IronSole</p><h2 style="margin:24px 0 8px">Your sign-in code</h2><p>Use this one-time code to sign in to your IronSole account.</p><div style="font-size:34px;letter-spacing:9px;font-weight:800;padding:18px 12px;text-align:center;background:#f4f5f6;border-radius:10px">${otp}</div><p style="color:#56616e">This code expires in 10 minutes. Do not share it with anyone, including IronSole staff.</p><p style="font-size:12px;color:#7b8794">If you did not request this code, you can ignore this email.</p></div></body></html>`;
  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'accept': 'application/json', 'api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({
      sender: { name: senderName, email: senderEmail },
      to: [{ email }],
      subject: 'Your IronSole sign-in code',
      htmlContent,
      textContent: `Your IronSole sign-in code is ${otp}. It expires in 10 minutes. Do not share this code with anyone.`,
      tags: ['IronSole', 'login-otp']
    })
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const reason = String(body.message || body.code || 'Email provider rejected the message').slice(0, 240);
    throw Object.assign(new Error(`Could not send OTP email: ${reason}`), { status: 502 });
  }
}

router.post('/send-otp', async (req, res, next) => {
  const email = normalizeEmail(req.body?.email);
  if (!EMAIL_RE.test(email) || email.length > 180) {
    return res.status(400).json({ success: false, message: 'Enter a valid email address.' });
  }
  try {
    const existing = await OtpChallenge.findOne({ email });
    const now = new Date();
    if (existing && now.getTime() - existing.lastSentAt.getTime() < OTP_RESEND_MS) {
      const wait = Math.ceil((OTP_RESEND_MS - (now.getTime() - existing.lastSentAt.getTime())) / 1000);
      return res.status(429).json({ success: false, message: `Please wait ${wait} seconds before requesting another code.` });
    }

    const otp = String(randomInt(100000, 1000000));
    const challenge = await OtpChallenge.findOneAndUpdate(
      { email },
      { $set: { codeHash: hashOtp(email, otp), attempts: 0, lastSentAt: now, expiresAt: new Date(now.getTime() + OTP_TTL_MS) } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    try {
      await sendBrevoOtp({ email, otp });
    } catch (error) {
      await OtpChallenge.deleteOne({ _id: challenge._id }).catch(() => {});
      throw error;
    }
    return res.json({ success: true, message: 'A sign-in code has been sent if this address is eligible. Check your inbox and spam folder.', expiresIn: 600, resendAfter: 60 });
  } catch (error) { return next(error); }
});

router.post('/verify-otp', async (req, res, next) => {
  const email = normalizeEmail(req.body?.email);
  const otp = String(req.body?.otp || '').trim();
  if (!EMAIL_RE.test(email) || email.length > 180 || !/^\d{6}$/.test(otp)) {
    return res.status(400).json({ success: false, message: 'Enter the email address and six-digit code.' });
  }
  try {
    const challenge = await OtpChallenge.findOne({ email });
    if (!challenge || challenge.expiresAt <= new Date()) {
      if (challenge) await OtpChallenge.deleteOne({ _id: challenge._id });
      return res.status(400).json({ success: false, message: 'That code has expired. Request a new one.' });
    }
    if (challenge.attempts >= OTP_MAX_ATTEMPTS) {
      await OtpChallenge.deleteOne({ _id: challenge._id });
      return res.status(429).json({ success: false, message: 'Too many incorrect attempts. Request a new code.' });
    }
    const incomingHash = hashOtp(email, otp);
    if (!safeEqualHex(challenge.codeHash, incomingHash)) {
      const updatedChallenge = await OtpChallenge.findOneAndUpdate(
        { _id: challenge._id, codeHash: challenge.codeHash, expiresAt: { $gt: new Date() }, attempts: { $lt: OTP_MAX_ATTEMPTS } },
        { $inc: { attempts: 1 } },
        { new: true }
      );
      const remaining = Math.max(0, OTP_MAX_ATTEMPTS - Number(updatedChallenge?.attempts || OTP_MAX_ATTEMPTS));
      if (!updatedChallenge || remaining === 0) await OtpChallenge.deleteOne({ _id: challenge._id });
      return res.status(400).json({ success: false, message: `Incorrect code. ${remaining} attempts remaining.` });
    }

    const consumed = await OtpChallenge.findOneAndDelete({
      _id: challenge._id,
      codeHash: challenge.codeHash,
      expiresAt: { $gt: new Date() },
      attempts: { $lt: OTP_MAX_ATTEMPTS }
    });
    if (!consumed) return res.status(409).json({ success: false, message: 'This code was already used. Request a new code.' });
    const adminEmail = normalizeEmail(process.env.ADMIN_EMAIL);
    const role = adminEmail && email === adminEmail ? 'admin' : 'customer';
    const now = Math.floor(Date.now() / 1000);
    const expiresIn = role === 'admin' ? 12 * 60 * 60 : 30 * 24 * 60 * 60;
    const token = createToken({ sub: email, email, role, iat: now, exp: now + expiresIn });
    return res.json({ success: true, token, expiresIn, email, role });
  } catch (error) { return next(error); }
});

router.get('/me', authenticate, (req, res) => {
  res.json({ success: true, email: req.user.sub, role: req.user.role });
});

module.exports = router;
