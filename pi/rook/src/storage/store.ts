import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import type { Run } from '../kernel/run.ts';

export class Store {
  private db: DatabaseSync;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, 'rook.sqlite');
    this.db = new DatabaseSync(file);
    chmodSync(file, 0o600);
    const schema = this.db.prepare('PRAGMA user_version').get()?.user_version;
    if (schema !== 0 && schema !== 1) {
      this.close();
      throw Error('Incompatible Rook schema');
    }
    this.db.exec(`PRAGMA busy_timeout=1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, run TEXT NOT NULL, entry TEXT);
      CREATE TABLE IF NOT EXISTS leases(project TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
      PRAGMA user_version=1; COMMIT;`);
  }
  get(id: string): Run | undefined {
    const row = this.db.prepare('SELECT body FROM runs WHERE id=?').get(id);
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  save(r: Run, intent?: string) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result =
        r.version === 0
          ? this.db.prepare('INSERT INTO runs VALUES(?,?,?)').run(r.id, 0, JSON.stringify(r))
          : this.db
              .prepare('UPDATE runs SET rev=?,body=? WHERE id=? AND rev=?')
              .run(r.version, JSON.stringify(r), r.id, r.version - 1);
      if (result.changes !== 1) throw Error('Stale Rook state; reopen before continuing');
      if (intent) this.db.prepare('INSERT INTO actions(id,run) VALUES(?,?)').run(intent, r.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  confirm(id: string, entry: string) {
    this.db.prepare('UPDATE actions SET entry=? WHERE id=? AND entry IS NULL').run(entry, id);
  }
  pending(run: string) {
    return this.db
      .prepare('SELECT id FROM actions WHERE run=? AND entry IS NULL')
      .all(run)
      .map((r) => String(r.id));
  }
  lease(project: string, owner: string, now: number, ttl: number) {
    return (
      this.db
        .prepare(
          `INSERT INTO leases VALUES(?,?,?) ON CONFLICT(project) DO UPDATE SET
      owner=excluded.owner, expires=excluded.expires WHERE leases.expires<=? OR leases.owner=excluded.owner`,
        )
        .run(project, owner, now + ttl, now).changes === 1
    );
  }
  release(project: string, owner: string) {
    this.db.prepare('DELETE FROM leases WHERE project=? AND owner=?').run(project, owner);
  }
  close() {
    this.db.close();
  }
}
