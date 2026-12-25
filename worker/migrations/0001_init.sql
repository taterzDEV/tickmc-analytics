-- Same columns as the PHP SQLite table.
CREATE TABLE metrics (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server_id TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  players_online INTEGER NOT NULL,
  tps_1m REAL NOT NULL,
  tps_5m REAL NOT NULL,
  tps_15m REAL NOT NULL,
  mspt REAL NOT NULL,
  ram_used_mb REAL NOT NULL,
  ram_max_mb REAL NOT NULL,
  avg_ping REAL NOT NULL
);
CREATE INDEX idx_recorded_at ON metrics (recorded_at);
CREATE INDEX idx_server_recorded ON metrics (server_id, recorded_at);

-- Summaries so the dashboard does not scan all history on every refresh.
CREATE TABLE servers (server_id TEXT PRIMARY KEY, last_at TEXT NOT NULL, peak INTEGER NOT NULL);
CREATE TABLE gaps (server_id TEXT NOT NULL, from_at TEXT NOT NULL, to_at TEXT NOT NULL, PRIMARY KEY (server_id, from_at));
CREATE TABLE rollup (
  res INTEGER NOT NULL, server_id TEXT NOT NULL, bucket INTEGER NOT NULL,
  n INTEGER NOT NULL,
  players_sum REAL, players_min REAL, players_max REAL,
  tps_sum REAL, tps_min REAL, tps_max REAL, tps5_sum REAL, tps15_sum REAL,
  mspt_sum REAL, mspt_min REAL, mspt_max REAL,
  ram_sum REAL, ram_min REAL, ram_max REAL, rammax_sum REAL,
  ping_sum REAL, ping_min REAL, ping_max REAL,
  PRIMARY KEY (res, server_id, bucket)
);
CREATE INDEX idx_rollup_time ON rollup (res, bucket);

CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE login_failures (ip TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX idx_login_failures ON login_failures (ip, at);

-- Runs on every insert, so live ingest and history import both keep summaries correct.
CREATE TRIGGER metrics_after_insert AFTER INSERT ON metrics
BEGIN
  INSERT OR IGNORE INTO gaps (server_id, from_at, to_at)
  SELECT server_id, last_at, NEW.recorded_at FROM servers
  WHERE server_id = NEW.server_id AND unixepoch(NEW.recorded_at) - unixepoch(last_at) > 300;
  INSERT INTO servers (server_id, last_at, peak) VALUES (NEW.server_id, NEW.recorded_at, NEW.players_online)
  ON CONFLICT (server_id) DO UPDATE SET last_at = MAX(last_at, excluded.last_at), peak = MAX(peak, excluded.peak);
  INSERT INTO rollup (res,server_id,bucket,n,players_sum,players_min,players_max,tps_sum,tps_min,tps_max,tps5_sum,tps15_sum,mspt_sum,mspt_min,mspt_max,ram_sum,ram_min,ram_max,rammax_sum,ping_sum,ping_min,ping_max)
  VALUES (300, NEW.server_id, unixepoch(NEW.recorded_at) / 300 * 300, 1, NEW.players_online,NEW.players_online,NEW.players_online,NEW.tps_1m,NEW.tps_1m,NEW.tps_1m,NEW.tps_5m,NEW.tps_15m,NEW.mspt,NEW.mspt,NEW.mspt,NEW.ram_used_mb,NEW.ram_used_mb,NEW.ram_used_mb,NEW.ram_max_mb,NEW.avg_ping,NEW.avg_ping,NEW.avg_ping)
  ON CONFLICT (res,server_id,bucket) DO UPDATE SET n = n + 1,
    players_sum = players_sum + excluded.players_sum,
    players_min = MIN(players_min, excluded.players_min),
    players_max = MAX(players_max, excluded.players_max),
    tps_sum = tps_sum + excluded.tps_sum,
    tps_min = MIN(tps_min, excluded.tps_min),
    tps_max = MAX(tps_max, excluded.tps_max),
    tps5_sum = tps5_sum + excluded.tps5_sum,
    tps15_sum = tps15_sum + excluded.tps15_sum,
    mspt_sum = mspt_sum + excluded.mspt_sum,
    mspt_min = MIN(mspt_min, excluded.mspt_min),
    mspt_max = MAX(mspt_max, excluded.mspt_max),
    ram_sum = ram_sum + excluded.ram_sum,
    ram_min = MIN(ram_min, excluded.ram_min),
    ram_max = MAX(ram_max, excluded.ram_max),
    rammax_sum = rammax_sum + excluded.rammax_sum,
    ping_sum = ping_sum + excluded.ping_sum,
    ping_min = MIN(ping_min, excluded.ping_min),
    ping_max = MAX(ping_max, excluded.ping_max);
  INSERT INTO rollup (res,server_id,bucket,n,players_sum,players_min,players_max,tps_sum,tps_min,tps_max,tps5_sum,tps15_sum,mspt_sum,mspt_min,mspt_max,ram_sum,ram_min,ram_max,rammax_sum,ping_sum,ping_min,ping_max)
  VALUES (3600, NEW.server_id, unixepoch(NEW.recorded_at) / 3600 * 3600, 1, NEW.players_online,NEW.players_online,NEW.players_online,NEW.tps_1m,NEW.tps_1m,NEW.tps_1m,NEW.tps_5m,NEW.tps_15m,NEW.mspt,NEW.mspt,NEW.mspt,NEW.ram_used_mb,NEW.ram_used_mb,NEW.ram_used_mb,NEW.ram_max_mb,NEW.avg_ping,NEW.avg_ping,NEW.avg_ping)
  ON CONFLICT (res,server_id,bucket) DO UPDATE SET n = n + 1,
    players_sum = players_sum + excluded.players_sum,
    players_min = MIN(players_min, excluded.players_min),
    players_max = MAX(players_max, excluded.players_max),
    tps_sum = tps_sum + excluded.tps_sum,
    tps_min = MIN(tps_min, excluded.tps_min),
    tps_max = MAX(tps_max, excluded.tps_max),
    tps5_sum = tps5_sum + excluded.tps5_sum,
    tps15_sum = tps15_sum + excluded.tps15_sum,
    mspt_sum = mspt_sum + excluded.mspt_sum,
    mspt_min = MIN(mspt_min, excluded.mspt_min),
    mspt_max = MAX(mspt_max, excluded.mspt_max),
    ram_sum = ram_sum + excluded.ram_sum,
    ram_min = MIN(ram_min, excluded.ram_min),
    ram_max = MAX(ram_max, excluded.ram_max),
    rammax_sum = rammax_sum + excluded.rammax_sum,
    ping_sum = ping_sum + excluded.ping_sum,
    ping_min = MIN(ping_min, excluded.ping_min),
    ping_max = MAX(ping_max, excluded.ping_max);
END;
