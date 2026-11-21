/*
 * Local static-preview fallback. Vercel builds generate dist/js/api-config.js
 * from the API_BASE_URL environment variable. This URL is public configuration,
 * not a credential; never put API keys or other secrets in browser JavaScript.
 */
window.SHEO_API_BASE = window.SHEO_API_BASE || 'https://ironsole-store-api-shs9.onrender.com';
window.sheoApiUrl = function (path) {
  const base = String(window.SHEO_API_BASE || '').replace(/\/+$/, '');
  const endpoint = String(path || '');
  return `${base}/api${endpoint.startsWith('/') ? endpoint : `/${endpoint}`}`;
};
