'use strict';

const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..');
const publicDir = path.join(projectRoot, 'public');
const outputDir = path.join(projectRoot, 'dist');
const envFile = path.join(projectRoot, '.env');

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;

    const key = match[1];
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    } else {
      value = value.replace(/\s+#.*$/, '').trim();
    }

    // Real process environment variables take precedence over the local .env file.
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function getApiBaseUrl() {
  const configured = String(process.env.API_BASE_URL || '').trim();
  if (!configured) {
    throw new Error(
      'API_BASE_URL is missing. Set it in Vercel → Project Settings → Environment Variables, ' +
      'or copy .env.example to .env and set it before running the local build.'
    );
  }

  let parsed;
  try {
    parsed = new URL(configured);
  } catch {
    throw new Error('API_BASE_URL must be a valid absolute URL, such as https://your-api.onrender.com');
  }

  const isLocalhost = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(isLocalhost && parsed.protocol === 'http:')) {
    throw new Error('API_BASE_URL must use HTTPS (HTTP is allowed only for localhost development).');
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error('API_BASE_URL must be an origin only: no credentials, path, query string or fragment.');
  }

  return parsed.origin;
}

function writeRuntimeApiConfig(apiBaseUrl) {
  const configPath = path.join(outputDir, 'js', 'api-config.js');
  fs.mkdirSync(path.dirname(configPath), { recursive: true });

  const source = `/* Generated at build time from API_BASE_URL. This URL is public; never put secrets here. */\n` +
    `window.SHEO_API_BASE = ${JSON.stringify(apiBaseUrl)};\n` +
    `window.sheoApiUrl = function (path) {\n` +
    `  const base = String(window.SHEO_API_BASE || '').replace(/\\/+$/, '');\n` +
    `  const endpoint = String(path || '');\n` +
    `  return \`${'${base}'}/api${'${endpoint.startsWith("/") ? endpoint : `/${endpoint}`}'}\`;\n` +
    `};\n`;

  fs.writeFileSync(configPath, source, 'utf8');
}

function main() {
  if (!fs.existsSync(publicDir) || !fs.statSync(publicDir).isDirectory()) {
    throw new Error('The public/ directory is missing. Run this script from the IronSole project root.');
  }

  loadEnvFile(envFile);
  const apiBaseUrl = getApiBaseUrl();

  fs.rmSync(outputDir, { recursive: true, force: true });
  fs.cpSync(publicDir, outputDir, { recursive: true });
  writeRuntimeApiConfig(apiBaseUrl);

  console.log(`IronSole storefront built to dist/ (API_BASE_URL=${apiBaseUrl})`);
}

try {
  main();
} catch (error) {
  console.error(`Build failed: ${error.message}`);
  process.exitCode = 1;
}
