// Crossing dev server: serves the static app and the paid "update and verify" API.
//   node server.mjs            (PORT defaults to 8126)
// Verification reads each route's official pages server-side (browsers cannot, because of CORS).
// With ANTHROPIC_API_KEY set (and `npm install` run) Claude reads each page and reports whether it states
// the figure the app uses, a different one, or nothing. Without it, a plain text match runs instead.
// Payment is a PLACEHOLDER: /api/checkout issues a single-use token with no charge. Replace it with a real
// checkout (e.g. a Stripe Checkout Session and its webhook) before taking money.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { factsFor } from './js/facts.js';
import { COUNTRIES } from './js/data.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 8126);
const PRICE_USD = 9; // placeholder
const SECRET = randomBytes(32);
const MODEL = process.env.VERIFY_MODEL || 'claude-opus-5-5';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8', '.svg': 'image/svg+xml' };

// ───────── Placeholder payment: single-use tokens bound to one route
const issued = new Map(); // token -> route
function checkout(route) {
  const nonce = randomBytes(12).toString('hex');
  const token = `${nonce}.${createHmac('sha256', SECRET).update(nonce + route).digest('hex').slice(0, 32)}`;
  issued.set(token, route);
  return { token, amount: PRICE_USD, currency: 'USD', placeholder: true };
}
function redeem(token, route) {
  if (issued.get(token) !== route) return false;
  issued.delete(token);
  return true;
}

// ───────── Page fetching (cached for an hour, size-capped)
const pageCache = new Map();
const MAX_BYTES = 4 * 1024 * 1024;
async function getPage(url) {
  const hit = pageCache.get(url);
  if (hit && Date.now() - hit.at < 36e5) return hit.page;
  let page;
  try {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000),
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; CrossingVerifier/1.0)', accept: 'text/html,application/pdf;q=0.9,*/*;q=0.5', 'accept-language': 'en,*;q=0.5' } });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('page too large');
    const pdf = (r.headers.get('content-type') || '').includes('pdf') || buf.subarray(0, 5).toString() === '%PDF-';
    page = pdf ? { ok: true, pdf: true, data: buf.toString('base64'), text: '' } : { ok: true, pdf: false, text: htmlToText(buf.toString('utf8')) };
    if (!page.pdf && page.text.length < 200) throw new Error('page has almost no readable text (likely built by scripts)');
  } catch (e) {
    page = { ok: false, error: e.name === 'TimeoutError' ? 'timed out' : e.message };
  }
  pageCache.set(url, { at: Date.now(), page });
  return page;
}
const htmlToText = h => h.replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, ' ').replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
  .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&euro;/g, '€').replace(/&amp;/g, '&').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n))
  .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim().slice(0, 300000);

// ───────── Text-match mode: does the page contain the figure we use?
function variants(f) {
  // Only figures with their unit attached count: a bare "60" somewhere on a page proves nothing.
  const n = f.value, out = new Set();
  if (f.unit === 'EUR/month') for (const s of new Set([String(n), n.toLocaleString('en-US'), n.toLocaleString('de-DE'), n.toLocaleString('fr-FR').replace(/[  ]/g, ' ')]))
    for (const x of [`€${s}`, `€ ${s}`, `${s} €`, `${s}€`, `${s} eur`, `eur ${s}`, `${s} euro`]) out.add(x);
  if (f.unit === 'days') {
    out.add(`${n} days`); out.add(`${n} días`); out.add(`${n} jours`); out.add(`${n} giorni`); out.add(`${n} dias`);
    const words = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
    if (n % 30 === 0 || n === 365 || n === 185) { const m = n === 365 ? 12 : Math.round(n / 30); out.add(`${m} months`); if (words[m]) out.add(`${words[m]} months`); }
    if (n === 365) out.add('one year');
    if (n % 7 === 0 && n <= 84) { const w = n / 7; out.add(`${w} weeks`); if (words[w]) out.add(`${words[w]} weeks`); }
  }
  return [...out].filter(s => s.length >= 2);
}
function textMatch(fact, page) {
  const low = page.text.toLowerCase();
  for (const v of variants(fact)) {
    const re = new RegExp(`(^|[^0-9.,])${v.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^0-9]|$)`);
    const m = re.exec(low);
    if (m) { const i = Math.max(0, m.index - 110); return { status: 'appears', found: '', quote: page.text.slice(i, m.index + v.length + 110).replace(/\s+/g, ' ').trim() }; }
  }
  return { status: 'not_stated', found: '', quote: '' };
}

// ───────── Claude mode: one request per source page, covering every fact that cites it
let client = null;
async function claude() {
  if (client || !process.env.ANTHROPIC_API_KEY) return client;
  try { const { default: Anthropic } = await import('@anthropic-ai/sdk'); client = new Anthropic(); }
  catch { console.warn('ANTHROPIC_API_KEY is set but @anthropic-ai/sdk is not installed — run `npm install`. Using text match.'); }
  return client;
}
const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['results'],
  properties: { results: { type: 'array', items: {
    type: 'object', additionalProperties: false, required: ['key', 'status', 'value_found', 'quote'],
    properties: {
      key: { type: 'string' },
      status: { type: 'string', enum: ['confirmed', 'different', 'not_stated'] },
      value_found: { type: 'string', description: 'The figure the page states, converted to the requested unit, digits only; empty when not stated.' },
      quote: { type: 'string', description: 'Short verbatim excerpt (under 40 words) that states the figure; empty when not stated.' },
    } } } },
};
const SYSTEM = `You check a relocation planner's figures against one official government page.
For each fact you get the figure the planner uses and what to look for. Decide only from the page provided:
- "confirmed": the page states this figure (or the same amount in another unit, e.g. 6 months = 180 days, €34,200 a year ≈ €2,850 a month).
- "different": the page states a different current figure for the same requirement. Put that figure in value_found, converted to the requested unit.
- "not_stated": the page does not state it. Do not use outside knowledge.
Return one result per fact key.`;

async function askClaude(cl, url, page, facts) {
  const list = facts.map(f => ({ key: f.key, look_for: f.ask, planner_uses: `${f.value} ${f.unit}` }));
  const doc = page.pdf ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: page.data } }
    : { type: 'text', text: `<page url="${url}">\n${page.text}\n</page>` };
  const res = await cl.beta.messages.create({
    model: MODEL, max_tokens: 4000, system: SYSTEM,
    betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content: [doc, { type: 'text', text: `Facts to check:\n${JSON.stringify(list, null, 1)}` }] }],
  });
  if (res.stop_reason === 'refusal') throw new Error('the model declined this page');
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('');
  return JSON.parse(text).results;
}

// ───────── Verify one route
const RANK = { different: 3, confirmed: 2, appears: 1, not_stated: 0 };
async function verify(country, pathway) {
  const facts = factsFor(country, pathway), cl = await claude();
  const urls = [...new Set(facts.flatMap(f => f.sources))];
  const pages = Object.fromEntries(await Promise.all(urls.map(async u => [u, await getPage(u)])));
  const perUrl = {}; // url -> key -> result
  let degraded = false;
  await Promise.all(urls.map(async u => {
    const page = pages[u]; if (!page.ok) return;
    const fs = facts.filter(f => f.sources.includes(u));
    try {
      if (cl) perUrl[u] = Object.fromEntries((await askClaude(cl, u, page, fs)).map(r => [r.key, { status: r.status, found: r.value_found, quote: r.quote }]));
      else if (!page.pdf) perUrl[u] = Object.fromEntries(fs.map(f => [f.key, textMatch(f, page)]));
    } catch (e) {
      // The model call failed (not the page): fall back to text match so a paid check still returns something.
      console.warn('verify', u, e?.status ?? '', e?.message);
      degraded = true;
      if (!page.pdf) perUrl[u] = Object.fromEntries(fs.map(f => [f.key, textMatch(f, page)]));
      else pages[u] = { ok: false, error: 'checker unavailable for this PDF' };
    }
  }));
  const results = facts.map(f => {
    const tried = f.sources.map(u => ({ url: u, ok: pages[u].ok, error: pages[u].error, r: perUrl[u]?.[f.key] }));
    const best = tried.filter(t => t.r).sort((a, b) => RANK[b.r.status] - RANK[a.r.status])[0];
    // A "different" only wins when no other official page confirms our figure.
    const conf = tried.find(t => t.r?.status === 'confirmed');
    const pick = conf && best?.r.status === 'different' ? conf : best;
    const status = !pick ? 'unreachable' : { confirmed: 'confirmed', appears: 'appears', different: 'changed', not_stated: 'unconfirmed' }[pick.r.status];
    const found = Number(String(pick?.r.found || '').replace(/[^0-9.]/g, '')) || null;
    return { key: f.key, label: f.label, value: f.value, unit: f.unit, status, found: status === 'changed' ? found : null,
      quote: pick?.r.quote || '', url: pick?.url || f.sources[0], checked: tried.map(t => ({ url: t.url, ok: t.ok, error: t.error || '' })) };
  });
  return { route: `${country}.${pathway}`, at: new Date().toISOString(), method: cl && !degraded ? `claude:${MODEL}` : 'text-match', results };
}

// ───────── HTTP
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
async function body(req) { let s = ''; for await (const ch of req) { s += ch; if (s.length > 1e4) throw new Error('too large'); } return JSON.parse(s || '{}'); }
const validRoute = (c, p) => COUNTRIES[c]?.paths?.[p];

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/status') return json(res, 200, { verify: true, price: PRICE_USD, placeholderPayment: true, method: (await claude()) ? `claude:${MODEL}` : 'text-match' });
    if (url.pathname === '/api/checkout' && req.method === 'POST') {
      const { country, pathway } = await body(req);
      if (!validRoute(country, pathway)) return json(res, 400, { error: 'unknown route' });
      return json(res, 200, checkout(`${country}.${pathway}`));
    }
    if (url.pathname === '/api/verify' && req.method === 'POST') {
      const { country, pathway, token } = await body(req);
      if (!validRoute(country, pathway)) return json(res, 400, { error: 'unknown route' });
      if (!redeem(token, `${country}.${pathway}`)) return json(res, 402, { error: 'payment required' });
      return json(res, 200, await verify(country, pathway));
    }
    if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'not found' });
    // Static files, confined to the app folder.
    const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep) || /node_modules|server\.mjs|package/.test(rel)) return json(res, 404, { error: 'not found' });
    const data = await readFile(file);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'EISDIR') return json(res, 404, { error: 'not found' });
    console.error(e);
    json(res, 500, { error: 'server error' });
  }
}).listen(PORT, () => console.log(`Crossing on http://localhost:${PORT} · verify: ${process.env.ANTHROPIC_API_KEY ? 'Claude' : 'text match'} · payment: placeholder`));
