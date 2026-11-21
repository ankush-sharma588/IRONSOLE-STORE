'use strict';

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function getAdminEmails(env = process.env) {
  // ADMIN_EMAILS accepts comma-, semicolon-, or newline-separated addresses.
  // ADMIN_EMAIL remains a backwards-compatible single-address fallback.
  const configured = String(env.ADMIN_EMAILS || env.ADMIN_EMAIL || '');
  return new Set(configured.split(/[,;\n]+/).map(normalizeEmail).filter(Boolean));
}

module.exports = { normalizeEmail, getAdminEmails };
