// InfDupe Analytics API: same ?api= routes and JSON shapes as the PHP app.
const SERVER_RE = /^[A-Za-z0-9._-]{1,64}$/;
const RANGES = { '1h': [3600, 60], '24h': [86400, 300], '7d': [604800, 1800], '30d': [2592000, 7200], all: [null, null] };
const IDLE = 3600, MAX_AGE = 43200, EXPORT_PAGE = 2000;
const FIELDS = 'id, server_id, recorded_at, players_online, tps_1m, tps_5m, tps_15m, mspt, ram_used_mb, ram_max_mb, avg_ping';

const enc = new TextEncoder();
const nowSec = () => Math.floor(Date.now() / 1000);
const sqlTime = (s) => new Date(s * 1000).toISOString().slice(0, 19).replace('T', ' ');
const parseTime = (t) => Date.parse(t.replace(' ', 'T') + 'Z') / 1000;
const isoNoMs = (s) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const round = (v, d) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);
const sha256 = (s) => crypto.subtle.digest('SHA-256', enc.encode(s));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const same = async (a, b) => crypto.subtle.timingSafeEqual(await sha256(a), await sha256(b));

class HttpError extends Error {
  constructor(status, body) { super(body.error); this.status = status; this.body = body; }
}
const fail = (status, error, extra = {}) => { throw new HttpError(status, { error, ...extra }); };
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8' },
});

const keyOk = (env) => !!env.API_KEY && env.API_KEY.length >= 32 && !env.API_KEY.startsWith('CHANGE_ME');
const hashOk = (env) => /^pbkdf2\$\d+\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/.test(env.DASHBOARD_PASSWORD_HASH || '');

async function verifyPassword(password, stored) {
  const [, iterations, salt, expected] = stored.split('$');
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', iterations: Number(iterations),
    salt: Uint8Array.from(atob(salt), (c) => c.charCodeAt(0)),
  }, key, 256);
  return same(btoa(String.fromCharCode(...new Uint8Array(bits))), expected);
}

const bearer = (request) => (request.headers.get('Authorization') || '').replace(/^Bearer /, '');

async function requireAuth(request, env) {
  const token = bearer(request);
  if (!token) fail(401, 'unauthorized');
  const id = hex(await sha256(token));
  const now = nowSec();
  const s = await env.DB.prepare('SELECT created_at, expires_at FROM sessions WHERE token_hash = ?').bind(id).first();
  if (!s || s.expires_at < now) fail(401, 'unauthorized');
  const next = Math.min(now + IDLE, s.created_at + MAX_AGE);
  if (next - s.expires_at > 300) {
    await env.DB.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').bind(next, id).run();
  }
}

async function login(request, env) {
  if (request.method !== 'POST') fail(405, 'method_not_allowed');
  if (!hashOk(env)) fail(503, 'server_misconfigured');
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  const now = nowSec();
  const { c } = await env.DB.prepare('SELECT COUNT(*) AS c FROM login_failures WHERE ip = ? AND at > ?').bind(ip, now - 900).first();
  if (c >= 10) fail(429, 'too_many_attempts');
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === 'string' ? body.password : '';
  if (password.length > 1024 || !(await verifyPassword(password, env.DASHBOARD_PASSWORD_HASH))) {
    await env.DB.prepare('INSERT INTO login_failures (ip, at) VALUES (?, ?)').bind(ip, now).run();
    await new Promise((r) => setTimeout(r, 1000));
    fail(401, 'invalid_password');
  }
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM login_failures WHERE at < ? OR ip = ?').bind(now - 900, ip),
    env.DB.prepare('INSERT INTO sessions VALUES (?, ?, ?)').bind(hex(await sha256(token)), now, now + IDLE),
  ]);
  return json({ token });
}

async function logout(request, env) {
  if (request.method !== 'POST') fail(405, 'method_not_allowed');
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(hex(await sha256(bearer(request)))).run();
  return json({ ok: true });
}

async function ingest(request, env) {
  if (request.method !== 'POST') fail(405, 'method_not_allowed');
  if (!keyOk(env)) fail(503, 'server_misconfigured');
  const key = request.headers.get('X-API-Key') || '';
  if (!key || !(await same(key, env.API_KEY))) fail(401, 'unauthorized');
  if (Number(request.headers.get('Content-Length') || 0) > 16384) fail(413, 'body_too_large');
  const raw = await request.text();
  if (!raw.trim()) fail(400, 'empty_body');
  if (enc.encode(raw).length > 16384) fail(413, 'body_too_large');
  let data;
  try { data = JSON.parse(raw); } catch { fail(400, 'invalid_json'); }
  if (!data || typeof data !== 'object') fail(400, 'invalid_json');
  const serverId = typeof data.server_id === 'string' ? data.server_id.trim() : '';
  if (!SERVER_RE.test(serverId)) fail(422, 'invalid_server_id');

  const numeric = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v));
  const players = Number(data.players_online);
  if (!numeric(data.players_online) || !Number.isInteger(players) || players < 0 || players > 1000000) {
    fail(422, 'invalid_players_online');
  }
  const num = (field, max) => {
    if (!numeric(data[field])) fail(422, 'invalid_field', { field });
    const n = Number(data[field]);
    if (n < 0 || n > max) fail(422, 'out_of_range', { field });
    return n;
  };
  const values = [num('tps_1m', 1000), num('tps_5m', 1000), num('tps_15m', 1000), num('mspt', 600000),
    num('ram_used_mb', 1048576), num('ram_max_mb', 1048576), num('avg_ping', 100000)];

  await env.DB.prepare(`INSERT INTO metrics (server_id, recorded_at, players_online, tps_1m, tps_5m, tps_15m,
      mspt, ram_used_mb, ram_max_mb, avg_ping) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(serverId, sqlTime(nowSec()), players, ...values).run();
  return json({ ok: true }, 201);
}

const serverParam = (url) => {
  const s = url.searchParams.get('server') || '';
  return SERVER_RE.test(s) ? s : '';
};

async function live(url, env) {
  const all = async (sql, ...p) => (await env.DB.prepare(sql).bind(...p).all()).results;
  const servers = (await all('SELECT server_id FROM servers ORDER BY last_at DESC')).map((r) => r.server_id);
  let server = serverParam(url);
  if (!servers.includes(server)) server = servers[0] || '';
  if (!server) return json({ servers: [] });

  const now = nowSec();
  const week = now - 604800;
  const today = now - (now % 86400);
  const [last] = await all('SELECT * FROM metrics WHERE server_id = ? ORDER BY recorded_at DESC, id DESC LIMIT 1', server);
  const [{ p: peakToday }] = await all('SELECT MAX(players_max) AS p FROM rollup WHERE res = 3600 AND server_id = ? AND bucket >= ?', server, today);
  const [{ peak }] = await all('SELECT peak FROM servers WHERE server_id = ?', server);
  const hours = await all(`SELECT (bucket / 3600) % 24 AS h, ROUND(SUM(players_sum) / SUM(n), 2) AS p
    FROM rollup WHERE res = 3600 AND server_id = ? AND bucket >= ? GROUP BY h`, server, week - (week % 3600));
  const gaps = await all('SELECT from_at, to_at FROM gaps WHERE server_id = ? AND from_at >= ? ORDER BY from_at', server, sqlTime(week));
  const [first] = await all('SELECT recorded_at FROM metrics WHERE server_id = ? AND recorded_at >= ? ORDER BY recorded_at LIMIT 1', server, sqlTime(week));

  const outages = [];
  let down24 = 0;
  const add = (from, to, ongoing) => {
    outages.push({ from: isoNoMs(from).replace('Z', '+00:00'), minutes: Math.round((to - from) / 60), ongoing });
    down24 += Math.max(0, to - Math.max(from, now - 86400));
  };
  for (const g of gaps) add(parseTime(g.from_at), parseTime(g.to_at), false);
  const lastAt = parseTime(last.recorded_at);
  if (now - lastAt > 300) add(lastAt, now, true);
  const firstAt = first ? parseTime(first.recorded_at) : lastAt;
  const span = now - Math.max(now - 86400, Math.min(firstAt, lastAt));

  return json({
    servers, server, age: Math.max(0, now - lastAt), last,
    peak_today: peakToday || 0, peak_all: peak,
    uptime_24h: span > 0 ? round(Math.max(0, 1 - down24 / span) * 100, 1) : 100,
    hours_utc: hours, outages: outages.reverse().slice(0, 8),
  });
}

async function stats(url, env) {
  let range = url.searchParams.get('range') || '1h';
  if (!Object.hasOwn(RANGES, range)) range = '1h';
  let [seconds, bucket] = RANGES[range];
  const server = serverParam(url);
  const byServer = server ? ' AND server_id = ?' : '';
  const sp = server ? [server] : [];
  const since = seconds === null ? 0 : nowSec() - seconds;

  if (bucket === null) {
    const edge = (fn) => env.DB.prepare(`SELECT ${fn}(recorded_at) AS t FROM metrics WHERE 1${byServer}`).bind(...sp);
    const [lo, hi] = await env.DB.batch([edge('MIN'), edge('MAX')]);
    const span = lo.results[0].t ? parseTime(hi.results[0].t) - parseTime(lo.results[0].t) : 0;
    bucket = Math.max(60, Math.ceil(span / 480));
  }
  // Short buckets read raw rows; longer ones read the 5-minute or hourly summaries.
  const res = bucket >= 3600 ? 3600 : bucket >= 300 ? 300 : 0;
  if (res) bucket = Math.ceil(bucket / res) * res;

  const metrics = { players: 'players_online', tps: 'tps_1m', mspt: 'mspt', ram: 'ram_used_mb', ping: 'avg_ping' };
  const cols = Object.entries(metrics).map(([k, raw]) => res
    ? `SUM(${k}_sum) AS ${k}_sum, MIN(${k}_min) AS ${k}_min, MAX(${k}_max) AS ${k}_max`
    : `SUM(${raw}) AS ${k}_sum, MIN(${raw}) AS ${k}_min, MAX(${raw}) AS ${k}_max`);
  cols.push(...(res ? ['tps5', 'tps15', 'rammax'].map((k) => `SUM(${k}_sum) AS ${k}_sum`)
    : ['SUM(tps_5m) AS tps5_sum', 'SUM(tps_15m) AS tps15_sum', 'SUM(ram_max_mb) AS rammax_sum']));
  const sql = res
    ? `SELECT bucket / CAST(? AS INTEGER) AS b, SUM(n) AS n, ${cols.join(', ')} FROM rollup
       WHERE res = ${res} AND bucket >= ?${byServer} GROUP BY b ORDER BY b`
    : `SELECT unixepoch(recorded_at) / CAST(? AS INTEGER) AS b, COUNT(*) AS n, ${cols.join(', ')} FROM metrics
       WHERE recorded_at >= ?${byServer} GROUP BY b ORDER BY b`;
  const from = res ? since - (since % res) : seconds === null ? '' : sqlTime(since);
  const rows = (await env.DB.prepare(sql).bind(bucket, from, ...sp).all()).results;

  const samples = rows.reduce((t, r) => t + r.n, 0);
  const summary = {};
  for (const k of Object.keys(metrics)) {
    summary[k] = samples ? {
      avg: round(rows.reduce((t, r) => t + r[`${k}_sum`], 0) / samples, 2),
      min: round(rows.reduce((m, r) => Math.min(m, r[`${k}_min`]), Infinity), 2),
      max: round(rows.reduce((m, r) => Math.max(m, r[`${k}_max`]), -Infinity), 2),
    } : { avg: null, min: null, max: null };
  }
  const series = rows.map((r) => ({
    t: isoNoMs(r.b * bucket),
    players: round(r.players_sum / r.n, 2),
    tps_1m: round(r.tps_sum / r.n, 3), tps_5m: round(r.tps5_sum / r.n, 3), tps_15m: round(r.tps15_sum / r.n, 3),
    mspt: round(r.mspt_sum / r.n, 3),
    ram_used_mb: round(r.ram_sum / r.n, 2), ram_max_mb: round(r.rammax_sum / r.n, 2),
    avg_ping: round(r.ping_sum / r.n, 2),
  }));
  return json({ range, bucket_seconds: bucket, samples, series, summary });
}

// Returns CSV in pages. X-Next-Cursor is set while more rows remain.
async function exportCsv(url, env) {
  const seconds = RANGES[url.searchParams.get('range')]?.[0] ?? null;
  const where = [], p = [];
  if (seconds !== null) { where.push('recorded_at >= ?'); p.push(sqlTime(nowSec() - seconds)); }
  const server = serverParam(url);
  if (server) { where.push('server_id = ?'); p.push(server); }
  const cursor = url.searchParams.get('cursor');
  if (cursor) {
    const [t, id] = cursor.split('|');
    where.push('(recorded_at, id) > (?, ?)'); p.push(t, Number(id));
  }
  const { results } = await env.DB.prepare(`SELECT ${FIELDS} FROM metrics
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY recorded_at, id LIMIT ${EXPORT_PAGE}`).bind(...p).all();
  const cell = (v) => (/[",\s]/.test(String(v)) ? `"${String(v).replaceAll('"', '""')}"` : String(v));
  const names = FIELDS.split(', ');
  let out = cursor ? '' : names.map((n) => (n === 'recorded_at' ? 'recorded_at_utc' : n)).join(',') + '\n';
  for (const row of results) out += names.map((n) => cell(row[n])).join(',') + '\n';
  const headers = { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="infdupe-metrics.csv"' };
  if (results.length === EXPORT_PAGE) {
    const l = results.at(-1);
    headers['X-Next-Cursor'] = `${l.recorded_at}|${l.id}`;
  }
  return new Response(out, { headers });
}

async function health(env) {
  let database = true;
  try { await env.DB.prepare('SELECT 1 FROM metrics LIMIT 1').all(); } catch { database = false; }
  return json({ database, api_key_configured: keyOk(env), password_configured: hashOk(env) });
}

async function route(request, env) {
  const url = new URL(request.url);
  const api = url.searchParams.get('api');
  if (api === 'ingest') return ingest(request, env);
  if (api === 'health') return health(env);
  if (api === 'login') return login(request, env);
  if (api === 'logout') return logout(request, env);
  if (['live', 'stats', 'export'].includes(api)) {
    await requireAuth(request, env);
    return api === 'live' ? live(url, env) : api === 'stats' ? stats(url, env) : exportCsv(url, env);
  }
  return json({ error: 'not_found' }, 404);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim());
    let response;
    if (request.method === 'OPTIONS') {
      response = new Response(null, { status: 204 });
    } else {
      try {
        response = await route(request, env);
      } catch (e) {
        if (e instanceof HttpError) response = json(e.body, e.status);
        else { console.error('InfDupe Analytics error:', e); response = json({ error: 'server_error' }, 500); }
      }
    }
    const h = response.headers;
    h.set('Cache-Control', 'no-store, max-age=0');
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'no-referrer');
    h.set('Vary', 'Origin');
    if (origin && allowed.includes(origin)) {
      h.set('Access-Control-Allow-Origin', origin);
      h.set('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      h.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      h.set('Access-Control-Expose-Headers', 'X-Next-Cursor');
      h.set('Access-Control-Max-Age', '86400');
    }
    return response;
  },
};
