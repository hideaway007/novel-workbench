import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSearchPlan } from '../../src/shared/bigram.js';
import { createFixedClock } from '../../src/shared/ids.js';
import { createBackup, listBackups } from '../../src/server/db/backup.js';
import { deleteBook } from '../../src/server/db/books.js';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';

describe('数据库迁移、mini-book 导入清空与备份', () => {
  let tmpDir: string;
  let dbPath: string;
  let db: SqliteDb;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-db-test-'));
    dbPath = path.join(tmpDir, 'workbench.sqlite');
    db = openDatabase(dbPath);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('执行初始表、写作助手与作品管理迁移，并验证 questions.status 支持 stale', () => {
    const res = runMigrations(db, tmpDir);
    expect(res.applied).toEqual([1, 2, 3, 4]);
    expect(res.currentVersion).toBe(4);

    // 重复执行为幂等
    const res2 = runMigrations(db, tmpDir);
    expect(res2.applied).toEqual([]);

    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imported = importMiniBook(db, fixture);
    const ch1 = imported.chapterIds.get(1)!;
    db.prepare(
      `INSERT INTO questions (id, chapter_id, source, question, status, created_at)
       VALUES ('q-stale-1', ?, 'prepare', '测试过时问题', 'stale', '2026-12-22T00:00:00.000Z')`,
    ).run(ch1);

    const row = db.prepare(`SELECT status FROM questions WHERE id = 'q-stale-1'`).get() as { status: string };
    expect(row.status).toBe('stale');
  });

  it('完整导入 mini-book.json，双字全文索引搜两字词“玉佩”准确，删除整书后零残留并可重建', () => {
    runMigrations(db, tmpDir);
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imported = importMiniBook(db, fixture);

    expect((db.prepare(`SELECT COUNT(*) AS c FROM chapters`).get() as { c: number }).c).toBe(5);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM entities`).get() as { c: number }).c).toBe(6);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM ledger_events`).get() as { c: number }).c).toBe(21);

    // 双字检索“玉佩”
    const plan = buildSearchPlan('玉佩');
    expect(plan.mode).toBe('fts');
    if (plan.mode === 'fts') {
      const hitSeqs5 = (
        db
          .prepare(
            `SELECT DISTINCT c.seq FROM chunk_fts JOIN text_chunks c ON c.id = chunk_fts.rowid
             WHERE chunk_fts MATCH ? AND c.book_id = ? AND c.seq <= 5 ORDER BY c.seq ASC`,
          )
          .all(plan.match, imported.bookId) as Array<{ seq: number }>
      ).map((r) => r.seq);
      expect(hitSeqs5).toEqual([1, 2, 4, 5]);

      const hitSeqs3 = (
        db
          .prepare(
            `SELECT DISTINCT c.seq FROM chunk_fts JOIN text_chunks c ON c.id = chunk_fts.rowid
             WHERE chunk_fts MATCH ? AND c.book_id = ? AND c.seq <= 3 ORDER BY c.seq ASC`,
          )
          .all(plan.match, imported.bookId) as Array<{ seq: number }>
      ).map((r) => r.seq);
      expect(hitSeqs3).toEqual([1, 2]);
    }

    // 删除整书，断言所有业务表与 chunk_fts 均零残留
    deleteBook(db, imported.bookId);

    const tablesToCheck = [
      'books',
      'volumes',
      'units',
      'chapters',
      'chapter_revisions',
      'entities',
      'entity_aliases',
      'power_levels',
      'propositions',
      'threads',
      'plotlines',
      'ledger_events',
      'event_participants',
      'event_plotlines',
      'text_chunks',
      'chunk_fts',
    ];
    for (const table of tablesToCheck) {
      const cnt = (db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
      expect(cnt, `表 ${table} 应零残留`).toBe(0);
    }

    // 可以再次干净导入重建
    const reimported = importMiniBook(db, fixture);
    expect(reimported.bookId).not.toBe(imported.bookId);
    expect((db.prepare(`SELECT COUNT(*) AS c FROM chapters`).get() as { c: number }).c).toBe(5);
  });

  it('VACUUM INTO 备份可用，且超过 14 份自动清理最旧快照', () => {
    runMigrations(db, tmpDir);
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    importMiniBook(db, fixture);

    for (let i = 1; i <= 16; i++) {
      const day = String(i).padStart(2, '0');
      createBackup(db, tmpDir, 'manual', createFixedClock(`2026-12-${day}T08:00:00.000Z`));
    }

    const backups = listBackups(tmpDir);
    expect(backups).toHaveLength(14);
    expect(backups[0]?.name).toContain('20261216');
    expect(backups[backups.length - 1]?.name).toContain('20261203');
  });
});
