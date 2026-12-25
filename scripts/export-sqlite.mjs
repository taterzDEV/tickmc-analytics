// Turns the old PHP database into D1 import files. Read-only on the source.
// Usage: node scripts/export-sqlite.mjs path/to/infdupe-analytics.db [days]
import { DatabaseSync } from 'node:sqlite';
import { writeFileSync, mkdirSync } from 'node:fs';
const [, , file, days] = process.argv;
if (!file) throw new Error('Give the path to the old .db file.');
const db = new DatabaseSync(file, { readOnly: true });
const cols = ['server_id', 'recorded_at', 'players_online', 'tps_1m', 'tps_5m', 'tps_15m', 'mspt', 'ram_used_mb', 'ram_max_mb', 'avg_ping'];
const since = days ? new Date(Date.now() - days * 86400000).toISOString().slice(0, 19).replace('T', ' ') : '';
const rows = db.prepare(`SELECT ${cols.join(',')} FROM metrics WHERE recorded_at >= ? ORDER BY recorded_at, id`).all(since);
const q = (v) => (typeof v === 'string' ? `'${v.replaceAll("'", "''")}'` : String(v));
mkdirSync('import', { recursive: true });
const PER_FILE = 10000;
for (let i = 0; i < rows.length; i += PER_FILE) {
  const sql = rows.slice(i, i + PER_FILE)
    .map((r) => `INSERT INTO metrics (${cols}) VALUES (${cols.map((c) => q(r[c]))});`).join('\n');
  const name = `import/part-${String(i / PER_FILE + 1).padStart(4, '0')}.sql`;
  writeFileSync(name, sql + '\n');
  console.log(name);
}
console.log(`${rows.length} rows exported`);
