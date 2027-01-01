'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { look, findPlace, UpstreamError, DEMO } = require('./lib/sky');
const { Stats } = require('./lib/stats');

const PORT = Number(process.env.PORT) || 3000;
// Set to 1 only when behind Cloudflare, so limits apply per visitor.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Off unless asked for. Counts events, never who or where.
const stats = process.env.STATS === '1' && !DEMO
  ? new Stats(process.env.STATS_DIR || path.join(__dirname, 'stats'), process.env.TZ || 'UTC')
  : null;
const PER_MINUTE = Number(process.env.REQUESTS_PER_MINUTE) || 20;

const round2 = (n) => Math.round(n * 100) / 100;
const hasDefault = Boolean(process.env.DEFAULT_LAT && process.env.DEFAULT_LON);
const config = {
  demo: DEMO,
  tally: Boolean(stats),
  home: hasDefault
    ? { name: process.env.DEFAULT_NAME || 'Home', lat: round2(Number(process.env.DEFAULT_LAT)), lon: round2(Number(process.env.DEFAULT_LON)) }
    : null,
};

// Every file served is read once at start-up; nothing else is reachable.
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const files = new Map();
for (const f of fs.readdirSync(path.join(__dirname, 'public'))) {
  files.set(`/${f}`, { type: MIME[path.extname(f)], body: fs.readFileSync(path.join(__dirname, 'public', f)) });
}
// Stamp the styles and script with a fingerprint of their contents, so a
// browser holding an old copy fetches the new one as soon as it changes.
const page = files.get('/index.html');
let html = page.body.toString('utf8');
for (const f of ['/style.css', '/app.js']) {
  const v = crypto.createHash('sha256').update(files.get(f).body).digest('hex').slice(0, 8);
  html = html.replace(`"${f}"`, `"${f}?v=${v}"`);
}
page.body = Buffer.from(html);
files.set('/', page);

const SECURITY = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'",
  'permissions-policy': 'geolocation=(self)',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
};

// Anything arriving through a proxy came from outside.
const viaProxy = (req) => Boolean(req.headers['cf-connecting-ip'] || req.headers['cf-ray'] || req.headers['x-forwarded-for']);
// Behind Cloudflare, the owner testing at home isn't a visit. Nor is a bot
// that says it's one, or a browser loading the page just in case.
const countable = (req) => stats && (!TRUST_PROXY || viaProxy(req))
  && !/bot|crawl|spider|preview|monitor|curl|wget/i.test(req.headers['user-agent'] || 'bot')
  && !/prefetch/.test(req.headers['sec-purpose'] || '');

const visits = new Map();
setInterval(() => visits.clear(), 60000).unref();
function tooMany(req) {
  const ip = (TRUST_PROXY && req.headers['cf-connecting-ip']) || req.socket.remoteAddress;
  const n = (visits.get(ip) || 0) + 1;
  visits.set(ip, n);
  return n > PER_MINUTE;
}

function send(res, status, body) {
  res.writeHead(status, { ...SECURITY, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 1000) { reject(new SyntaxError('too big')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(raw) || {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = req.url.split('?')[0];
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (url === '/healthz') return send(res, 200, { ok: true });
      if (url === '/api/config') return send(res, 200, config);
      if (url === '/stats' && stats && !viaProxy(req)) {
        res.writeHead(200, { ...SECURITY, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(req.method === 'HEAD' ? undefined : stats.html());
      }
      const file = files.get(url);
      if (!file) return send(res, 404, { error: 'Not found.' });
      if (url === '/' && req.method === 'GET' && countable(req)) stats.page();
      res.writeHead(200, { ...SECURITY, 'content-type': file.type, 'cache-control': 'no-cache' });
      return res.end(req.method === 'HEAD' ? undefined : file.body);
    }
    // Locations arrive in the body, not the address, so they stay out of
    // access logs here and at any proxy in front.
    if (req.method === 'POST' && (url === '/api/sky' || url === '/api/place')) {
      if (tooMany(req)) return send(res, 429, { error: 'That’s a lot of looking up. Give it a minute.' });
      const body = await readBody(req);
      if (url === '/api/place') {
        const q = String(body.q || '').trim().slice(0, 80);
        if (q.length < 2) return send(res, 400, { error: 'Type a town or postcode.' });
        const place = await findPlace(q);
        return place ? send(res, 200, place) : send(res, 404, { error: `Couldn’t find “${q}”. Try a nearby town.` });
      }
      const { lat, lon } = body;
      if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
        return send(res, 400, { error: 'That location doesn’t look right.' });
      }
      const answer = await look(round2(lat), round2(lon));
      if (countable(req)) {
        // The page refreshes itself; only the first look is a check.
        if (body.first === true) stats.sky();
        stats.alicante(answer.planes);
      }
      return send(res, 200, answer);
    }
    return send(res, 405, { error: 'Not allowed.' });
  } catch (err) {
    if (res.headersSent) return res.end();
    if (err instanceof SyntaxError) return send(res, 400, { error: 'Bad request.' });
    console.error(err instanceof UpstreamError ? `upstream: ${err.message}` : err);
    return send(res, err instanceof UpstreamError ? 502 : 500, { error: 'The lookup service isn’t answering. Try again shortly.' });
  }
});

server.listen(PORT, () => console.log(`In Plane Sight on port ${PORT}${DEMO ? ' (sample data)' : ''}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { if (stats) stats.save(); server.close(() => process.exit(0)); server.closeAllConnections(); });
