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
    if (schema !== 0 && schema !== 1 && schema !== 2 && schema !== 3) {
      this.close();
      throw Error('Incompatible Rook schema');
    }
    this.db.exec(`PRAGMA busy_timeout=1000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS actions(id TEXT PRIMARY KEY, run TEXT NOT NULL, entry TEXT);
      CREATE TABLE IF NOT EXISTS leases(project TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inspections(action TEXT PRIMARY KEY, note TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS recovery_blocks(session TEXT NOT NULL, leaf TEXT NOT NULL, PRIMARY KEY(session,leaf));
      PRAGMA user_version=3; COMMIT;`);
  }
  blockRecovery(session: string, leaf: string | null) {
    this.db.prepare('INSERT OR IGNORE INTO recovery_blocks VALUES(?,?)').run(session, leaf ?? '');
  }
  recoveryBlocked(session: string, branch: readonly { id: string; type: string }[]) {
    const anchors = new Set(
      this.db
        .prepare('SELECT leaf FROM recovery_blocks WHERE session=?')
        .all(session)
        .map((row) => String(row.leaf)),
    );
    if (!anchors.size) return false;
    // Keep old anchors: switching back behind a repaired boundary must restore the block.
    for (let i = branch.length - 1; i >= 0; i--) {
      const entry = branch[i]!;
      if (anchors.has(entry.id)) return true;
      if (entry.type === 'compaction') return false;
    }
    return anchors.has('');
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
    const write = this.db.prepare('UPDATE actions SET entry=? WHERE id=? AND entry IS NULL').run(entry, id);
    if (!write.changes && this.db.prepare('SELECT entry FROM actions WHERE id=?').get(id)?.entry !== entry)
      throw Error('Unknown or conflicting receipt');
  }
  inspect(run: string, action: string, note: string) {
    if (!note.trim() || note.length > 1024) throw Error('Provide an inspection note');
    const result = this.db
      .prepare(
        `INSERT INTO inspections(action,note)
      SELECT id,? FROM actions WHERE run=? AND id=? AND entry IS NULL`,
      )
      .run(note, run, action);
    if (!result.changes) throw Error('Unknown or already confirmed execution');
  }
  recent() {
    return this.db
      .prepare('SELECT id FROM runs ORDER BY rowid DESC LIMIT 20')
      .all()
      .map((row) => String(row.id));
  }
  workers(run: string) {
    return this.db
      .prepare(
        "SELECT id, entry IS NOT NULL AS confirmed, id IN (SELECT action FROM inspections) AS inspected FROM actions WHERE run=? AND id LIKE '%:worker:%' ORDER BY rowid",
      )
      .all(run)
      .map((row) => ({
        id: String(row.id),
        confirmed: Boolean(row.confirmed),
        inspected: Boolean(row.inspected),
      }));
  }
  pending(run: string) {
    return this.db
      .prepare(
        'SELECT id FROM actions WHERE run=? AND entry IS NULL AND id NOT IN (SELECT action FROM inspections)',
      )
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
  // Renewal is not acquisition. A suspended process must not resurrect its lease
  // even when a successor has already finished and released the project.
  renew(project: string, owner: string, now: number, ttl: number) {
    return (
      this.db
        .prepare('UPDATE leases SET expires=? WHERE project=? AND owner=? AND expires>?')
        .run(now + ttl, project, owner, now).changes === 1
    );
  }
  release(project: string, owner: string) {
    this.db.prepare('DELETE FROM leases WHERE project=? AND owner=?').run(project, owner);
  }
  close() {
    this.db.close();
  }
}
