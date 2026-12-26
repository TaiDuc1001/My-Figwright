import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const dbPath =
  process.env.MY_FIGWRIGHT_DB ??
  join(process.env.LOCALAPPDATA || homedir(), 'My Figwright', 'history.sqlite');
export class History {
  db?: DatabaseSync;
  constructor(path = dbPath) {
    try {
      if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
      const db = new DatabaseSync(path);
      db.exec(`PRAGMA busy_timeout=1500;PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS calls(id INTEGER PRIMARY KEY,ts INTEGER,tool TEXT,ms REAL,ok INTEGER,request_bytes INTEGER,response_bytes INTEGER,ops INTEGER,skipped INTEGER,adjustments INTEGER,cache_hit INTEGER,upstream_calls INTEGER,category TEXT);
 CREATE INDEX IF NOT EXISTS ix_ts ON calls(ts)`);
      this.db = db;
    } catch (e) {
      console.error('Design history offline', e);
    }
  }
  write(row: {
    name: string;
    ms: number;
    ok: boolean;
    req: number;
    res: number;
    ops: number;
    skipped: number;
    adjustments: number;
    hit: boolean;
    rpc: number;
    category: string;
  }) {
    try {
      this.db
        ?.prepare('INSERT INTO calls VALUES(NULL,?,?,?,?,?,?,?,?,?,?,?,?)')
        .run(
          Date.now(),
          row.name,
          Math.round(row.ms),
          +row.ok,
          row.req,
          row.res,
          row.ops,
          row.skipped,
          row.adjustments,
          +row.hit,
          row.rpc,
          row.category,
        );
    } catch (e) {
      console.error('History insert failed', e);
    }
  }
  stats(hours = 24) {
    const since = Date.now() - hours * 3600000;
    if (!this.db) throw Error('History unavailable');
    return {
      hours,
      tools: this.db
        .prepare(
          `SELECT tool,count(*) calls,sum(1-ok) errors,round(avg(ms)) avg_ms,max(ms) max_ms,sum(ms) total_ms,sum(request_bytes) request_bytes,sum(response_bytes) response_bytes,sum(ops) ops,sum(skipped) skipped_fields,sum(adjustments) adjustments,sum(cache_hit) cache_hits,sum(upstream_calls) upstream_calls FROM calls WHERE ts>=? GROUP BY tool ORDER BY total_ms DESC`,
        )
        .all(since),
      failures: this.db
        .prepare(
          'SELECT ts,tool,category FROM calls WHERE ts>=? AND ok=0 ORDER BY id DESC LIMIT 20',
        )
        .all(since),
    };
  }
}
