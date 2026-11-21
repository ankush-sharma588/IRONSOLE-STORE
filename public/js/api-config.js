/*
 * Vercel hosts the static storefront; Render hosts the private Node API.
 * After creating the Render service, replace the hostname below with your
 * real Render URL. Example: https://sheo-store-api.onrender.com
 * Do not put API secrets in this file: it is public browser code.
 */
window.SHEO_API_BASE = window.SHEO_API_BASE || 'https://YOUR_RENDER_SERVICE.onrender.com';
window.sheoApiUrl = function (path) {
  const base = String(window.SHEO_API_BASE || '').replace(/\/$/, '');
  return `${base}/api${path.startsWith('/') ? path : `/${path}`}`;
};
