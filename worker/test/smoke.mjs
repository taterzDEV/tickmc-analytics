// Usage: API_URL=... API_KEY=... PASSWORD=... node test/smoke.mjs
const { API_URL, API_KEY, PASSWORD } = process.env;
if (!API_URL || !API_KEY || !PASSWORD) throw new Error('Set API_URL, API_KEY and PASSWORD first.');
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`); if (!ok) failed++; };
const call = (query, init) => fetch(`${API_URL}/index.php?${query}`, init);
const sample = { server_id: 'smoke-test', players_online: 3, tps_1m: 19.9, tps_5m: 20, tps_15m: 20, mspt: 12.5, ram_used_mb: 1024, ram_max_mb: 4096, avg_ping: 45 };
const post = (body, key) => call('api=ingest', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': key }, body });

const health = await (await call('api=health')).json();
check('health: database, API key and password configured', health.database && health.api_key_configured && health.password_configured);
check('ingest with wrong key is 401', (await post(JSON.stringify(sample), 'x'.repeat(64))).status === 401);
check('ingest GET is 405', (await call('api=ingest')).status === 405);
check('ingest bad JSON is 400', (await post('{', API_KEY)).status === 400);
check('ingest negative TPS is 422', (await post(JSON.stringify({ ...sample, tps_1m: -1 }), API_KEY)).status === 422);
check('ingest valid sample is 201', (await post(JSON.stringify(sample), API_KEY)).status === 201);
for (const api of ['live', 'stats', 'export']) check(`${api} without login is 401`, (await call(`api=${api}`)).status === 401);

const login = await call('api=login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
const { token } = await login.json();
check('login works', login.status === 200 && !!token);
const auth = { headers: { Authorization: `Bearer ${token}` } };
const live = await (await call('api=live&server=smoke-test', auth)).json();
check('live returns the sample', live.server === 'smoke-test' && live.last?.players_online === 3 && live.peak_all === 3);
for (const range of ['1h', '24h', '7d', '30d', 'all']) {
  const s = await (await call(`api=stats&range=${range}&server=smoke-test`, auth)).json();
  check(`stats ${range}`, s.samples >= 1 && s.summary?.players.max === 3 && s.series.length >= 1);
}
const csv = await (await call('api=export&range=1h&server=smoke-test', auth)).text();
check('CSV export', csv.startsWith('id,server_id,recorded_at_utc') && csv.includes('smoke-test'));
await call('api=logout', { method: 'POST', ...auth });
check('token is rejected after logout', (await call('api=live', auth)).status === 401);
console.log(failed ? `${failed} check(s) failed` : 'All checks passed');
process.exit(failed ? 1 : 0);
