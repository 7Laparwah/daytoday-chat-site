const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

function loadEnvFile() {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim();
      const v = line.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
      if (k && !(k in process.env)) process.env[k] = v;
    }
  } catch (e) {}
}

loadEnvFile();

const PORT = parseInt(process.env.PORT || '8090', 10) || 8090;
const GEMINI_API_KEY = (process.env.GEMINI_API_KEY || '').trim();

const ALLOWED_STATIC = new Set(['/index.html', '/styles.css', '/app.js', '/config.js']);
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function sendJson(res, status, obj) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, x-goog-api-key'
  });
  res.end(JSON.stringify(obj));
}

function httpsRequestJson(method, urlStr, bodyStr, extraHeaders = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = https.request(
      {
        hostname: parsed.hostname,
        port: parsed.port || 443,
        path: parsed.pathname + parsed.search,
        method,
        timeout: 45000,
        headers: {
          ...extraHeaders,
          ...(bodyStr ? {
            'Content-Type': 'application/json; charset=utf-8',
            'Content-Length': Buffer.byteLength(bodyStr)
          } : {})
        }
      },
      (resp) => {
        const chunks = [];
        resp.on('data', (c) => chunks.push(c));
        resp.on('end', () => resolve({ status: resp.statusCode || 500, body: Buffer.concat(chunks).toString('utf8') }));
      }
    );
    req.on('timeout', () => req.destroy(new Error('Upstream Gemini request timeout')));
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

async function handleGeminiModels(res) {
  if (!GEMINI_API_KEY) return sendJson(res, 400, { error: { message: 'GEMINI_API_KEY not configured' } });
  const isAq = GEMINI_API_KEY.startsWith('AQ.');
  const url = isAq
    ? 'https://generativelanguage.googleapis.com/v1beta/models'
    : `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(GEMINI_API_KEY)}`;
  const headers = isAq ? { 'x-goog-api-key': GEMINI_API_KEY } : {};
  try {
    const out = await httpsRequestJson('GET', url, null, headers);
    if (out.status >= 200 && out.status < 300) {
      res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(out.body);
      return;
    }
  } catch (e) {}
  return sendJson(res, 200, {
    models: [
      { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/gemini-flash-latest', supportedGenerationMethods: ['generateContent'] }
    ]
  });
}

async function handleGeminiGenerate(req, res) {
  if (!GEMINI_API_KEY) return sendJson(res, 400, { error: { message: 'GEMINI_API_KEY not configured' } });
  const chunks = [];
  let totalSize = 0;
  req.on('data', (chunk) => {
    totalSize += chunk.length;
    if (totalSize > 12 * 1024 * 1024) { req.destroy(); return; }
    chunks.push(chunk);
  });
  req.on('end', async () => {
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      const reqModel = String(parsed.model || 'gemini-3.5-flash-lite').replace(/^models\//, '') || 'gemini-3.5-flash-lite';
      const innerBody = JSON.stringify(parsed.body || parsed);
      const isAq = GEMINI_API_KEY.startsWith('AQ.');
      const headers = isAq ? { 'x-goog-api-key': GEMINI_API_KEY } : {};
      const modelCandidates = Array.from(new Set([
        reqModel,
        'gemini-3.5-flash-lite',
        'gemini-3.5-flash',
        'gemini-flash-latest'
      ]));

      let out = null;
      for (const m of modelCandidates) {
        const url = isAq
          ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`
          : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
        out = await httpsRequestJson('POST', url, innerBody, headers);
        if (out.status >= 200 && out.status < 300) break;
      }

      if ((!out || out.status < 200 || out.status >= 300) && isAq && out && (out.status === 401 || out.status === 403)) {
        const vertexUrl = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(reqModel)}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
        const vOut = await httpsRequestJson('POST', vertexUrl, innerBody, { 'x-goog-api-key': GEMINI_API_KEY });
        if (vOut.status >= 200 && vOut.status < 300) out = vOut;
      }

      res.writeHead(out.status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(out.body);
    } catch (err) {
      sendJson(res, 500, { error: { message: err && err.message ? err.message : 'Gemini proxy failed' } });
    }
  });
}

function serveStatic(reqPath, res) {
  let cleanPath = reqPath.split('?')[0];
  if (cleanPath === '/' || cleanPath === '') cleanPath = '/index.html';
  if (!ALLOWED_STATIC.has(cleanPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
    return;
  }
  const filePath = path.join(__dirname, cleanPath.slice(1));
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, x-goog-api-key' });
    res.end();
    return;
  }
  if (urlPath === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
    if (req.method === 'HEAD') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
      res.end();
      return;
    }
    return sendJson(res, 200, { status: 'ok', geminiConfigured: Boolean(GEMINI_API_KEY), uptimeSec: Math.floor(process.uptime()) });
  }
  if (urlPath === '/api/gemini/models' && req.method === 'GET') return handleGeminiModels(res);
  if (urlPath === '/api/gemini/generate' && req.method === 'POST') return handleGeminiGenerate(req, res);
  return serveStatic(urlPath, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`DayToDay Chat Site running on port ${PORT}`);
});
