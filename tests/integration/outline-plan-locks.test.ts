import os from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import {
  createBook, createVolume, createUnit, createChapter, getBookOutlineTree, updateChapterPlan, undoLastEdit,
} from '../../src/server/db/planning-repo.js';

describe('大纲章名与节拍保护', () => {
  let db: SqliteDb;
  let bookId: string;
  let id: string;
  const read = () => db.prepare('SELECT title,beat,status,published_at,target_chars FROM chapters WHERE id=?').get(id);
  const chapter = () => getBookOutlineTree(db, bookId).volumes[0]!.units[0]!.chapters[0]!;
  beforeEach(() => {
    db = openDatabase(':memory:');
    runMigrations(db, os.tmpdir());
    bookId = createBook(db, { title: '临时测试书' }).id;
    const volume = createVolume(db, { bookId, title: '开端' }) as { id: string };
    const unit = createUnit(db, { volumeId: volume.id, title: '上岸' }) as { id: string };
    id = (createChapter(db, { unitId: unit.id, title: '到港', beat: '停船' }) as { id: string }).id;
  });
  afterEach(() => { db.close(); });

  it.each(['finalized', 'facts_review', 'committed'])('阻止改写 %s 的章名、节拍和撤销旧计划', status => {
    updateChapterPlan(db, id, { title: '归港', beat: '系绳' });
    db.prepare('UPDATE chapters SET status=? WHERE id=?').run(status, id);
    const original = read();
    expect(chapter()).toMatchObject({ titleLocked: true, beatLocked: true });
    expect(() => updateChapterPlan(db, id, { title: '更名', targetChars: 1234 })).toThrow(/锁定/);
    expect(() => updateChapterPlan(db, id, { beat: '结冰' })).toThrow(/锁定/);
    expect(() => undoLastEdit(db, bookId)).toThrow(/锁定/);
    expect(read()).toEqual(original);
  });

  it('发布标记单独生效，不能撤销新增、误删已发布章', () => {
    db.prepare("UPDATE chapters SET published_at='2026-12-27' WHERE id=?").run(id);
    expect(chapter()).toMatchObject({ titleLocked: true, beatLocked: true });
    expect(() => updateChapterPlan(db, id, { title: '更名' })).toThrow(/发布/);
    expect(() => updateChapterPlan(db, id, { beat: '新要求' })).toThrow(/发布/);
    expect(() => undoLastEdit(db, bookId)).toThrow(/锁定/);
    expect(read()).toMatchObject({ title: '到港', beat: '停船', published_at: '2026-12-27' });
  });

  it.each(['planned', 'in_review'])('保留 %s 未绑定细纲章节的编辑及撤销', status => {
    db.prepare('UPDATE chapters SET status=? WHERE id=?').run(status, id);
    expect(chapter()).toMatchObject({ titleLocked: false, beatLocked: false });
    updateChapterPlan(db, id, { title: '夜航', beat: '迷路' });
    expect(read()).toMatchObject({ title: '夜航', beat: '迷路', status });
    expect(undoLastEdit(db, bookId).ok).toBe(true);
    expect(read()).toMatchObject({ title: '到港', beat: '停船', status });
  });

  it('细纲阶段锁定节拍，改名和撤销不回退章节状态', () => {
    db.prepare("UPDATE chapters SET status='outline_confirmed' WHERE id=?").run(id);
    expect(chapter()).toMatchObject({ titleLocked: false, beatLocked: true });
    expect(() => updateChapterPlan(db, id, { title: '归港', beat: '弃船' })).toThrow(/细纲/);
    updateChapterPlan(db, id, { title: '新港' });
    db.prepare("UPDATE chapters SET status='ready_to_write' WHERE id=?").run(id);
    undoLastEdit(db, bookId);
    expect(read()).toMatchObject({ title: '到港', beat: '停船', status: 'ready_to_write' });
  });
});
