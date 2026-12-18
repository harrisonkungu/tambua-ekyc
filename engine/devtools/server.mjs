// Tambua devtools: live OCR test, regression suite and service health.
// Node built-ins only. Development use: it has no authentication and the engine
// behind it has none either, so it is gated behind a compose profile and bound to
// loopback. Never deploy it.
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ENGINE = new URL(process.env.ENGINE_URL || 'http://engine:3002');
const API = process.env.API_URL || 'http://api:3001';
const CASES_DIR = path.resolve(process.env.CASES_DIR || '/app/cases');
const PORT = Number(process.env.PORT || 8099);
const here = path.dirname(fileURLToPath(import.meta.url));

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

// ---- cases -------------------------------------------------------------
async function walk(dir) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walk(p)));
    else if (e.name.endsWith('.json')) out.push(p);
  }
  return out;
}

async function loadCases() {
  const cases = [];
  for (const file of await walk(CASES_DIR)) {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(file, 'utf8'));
    } catch (e) {
      cases.push({ id: path.relative(CASES_DIR, file), error: `Invalid JSON: ${e.message}` });
      continue;
    }
    for (const c of Array.isArray(parsed) ? parsed : [parsed]) {
      cases.push({ ...c, _dir: path.dirname(file), _file: path.relative(CASES_DIR, file) });
    }
  }
  return cases;
}

const publicCase = ({ _dir, ...c }) => c;

function pick(obj, dotted) {
  return dotted.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function check(actual, expected) {
  const empty = actual === undefined || actual === null || actual === '';
  if (expected === null) return empty;
  if (typeof expected === 'string' && expected.startsWith('re:')) {
    return !empty && new RegExp(expected.slice(3)).test(String(actual));
  }
  return !empty && String(actual) === String(expected);
}

async function runCase(c) {
  const base = { id: c.id, description: c.description || '' };
  if (c.error) return { ...base, pass: false, error: c.error, checks: [] };
  const imagePath = path.resolve(c._dir, c.image || '');
  if (!imagePath.startsWith(CASES_DIR + path.sep)) {
    return { ...base, pass: false, error: 'image path escapes the cases folder', checks: [] };
  }
  let buf;
  try {
    buf = await readFile(imagePath);
  } catch {
    return { ...base, pass: false, error: `image not found: ${c.image}`, checks: [] };
  }
  const fd = new FormData();
  fd.append('file', new Blob([buf]), path.basename(imagePath));
  fd.append('document_type', c.document_type || 'auto');
  if (c.issuing_country) fd.append('issuing_country', c.issuing_country);
  const endpoint = c.endpoint || 'front';
  const t0 = Date.now();
  let body;
  try {
    const r = await fetch(`${ENGINE.origin}/extract/${endpoint}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(180000) });
    body = await r.json();
  } catch (e) {
    return { ...base, pass: false, error: `engine request failed: ${e.message}`, checks: [] };
  }
  const ms = Date.now() - t0;
  if (!body.success) return { ...base, pass: false, ms, error: body.message || body.error || 'engine error', checks: [] };
  const checks = Object.entries(c.expect || {}).map(([p, expected]) => {
    const actual = pick(body.result, p);
    return { path: p, expected, actual: actual ?? null, pass: check(actual, expected) };
  });
  return { ...base, pass: checks.every((k) => k.pass), ms, checks };
}

// ---- health ------------------------------------------------------------
async function ping(name, url) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return { name, url, ok: r.ok, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { name, url, ok: false, status: null, ms: Date.now() - t0, error: e.message };
  }
}

// ---- server ------------------------------------------------------------
async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (req.method === 'GET' && url.pathname === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        return res.end(await readFile(path.join(here, 'public', 'index.html')));
      }
      if (req.method === 'GET' && url.pathname === '/api/health') {
        return json(res, 200, await Promise.all([
          ping('engine', `${ENGINE.origin}/health`),
          ping('api', `${API}/health`),
        ]));
      }
      if (req.method === 'GET' && url.pathname === '/api/cases') {
        return json(res, 200, (await loadCases()).map(publicCase));
      }
      if (req.method === 'POST' && url.pathname === '/api/cases/run') {
        const { ids } = JSON.parse((await readBody(req)) || '{}');
        const all = await loadCases();
        const selected = Array.isArray(ids) && ids.length ? all.filter((c) => ids.includes(c.id)) : all;
        const results = [];
        for (const c of selected) results.push(await runCase(c)); // sequential: the engine is CPU-bound
        return json(res, 200, results);
      }
      if (req.method === 'POST' && /^\/extract\/(front|ocr|back)$/.test(url.pathname)) {
        const upstream = http.request(
          { host: ENGINE.hostname, port: ENGINE.port, path: url.pathname, method: 'POST', headers: req.headers },
          (up) => {
            res.writeHead(up.statusCode || 502, up.headers);
            up.pipe(res);
          },
        );
        upstream.on('error', (e) => json(res, 502, { success: false, error: `Engine unreachable: ${e.message}` }));
        return req.pipe(upstream);
      }
      res.writeHead(404).end('Not found');
    } catch (e) {
      json(res, 500, { success: false, error: String(e.message || e) });
    }
  })
  .listen(PORT, '0.0.0.0', () => console.log(`devtools on :${PORT} (engine ${ENGINE.origin}, cases ${CASES_DIR})`));
