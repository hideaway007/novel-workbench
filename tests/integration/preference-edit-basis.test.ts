import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { finalizeChapter } from '../../src/server/db/memory-repo.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createBook, createChapter, createUnit, createVolume } from '../../src/server/db/planning-repo.js';
import { extractPreferenceEdits, runPreferenceLearning } from '../../src/server/health/health.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { insertRevision, upsertWorkspace } from '../../src/server/writing/draft-job.js';

const chosen = '小满实在觉得很害怕。\n她愤怒地瞪了他一眼。\n她心里感到非常为难。';
const other = '窗外的风停了。\n脚步声在门外停住。\n门开了一条缝。';
const written = '小满把手缩进袖口。\n她将发票拍在他面前。\n她在签名处停了笔。';
let db: SqliteDb;
let dir: string;

function setup() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-preference-source-'));
  db = openDatabase(path.join(dir, 'workbench.sqlite'));
  runMigrations(db, dir);
  const { id: bookId } = createBook(db, { title: '码头试写' });
  const { id: volumeId } = createVolume(db, { bookId, title: '签收' }) as { id: string };
  const { id: unitId } = createUnit(db, { volumeId, title: '领物' }) as { id: string };
  const { id: chapterId } = createChapter(db, { unitId, title: '发票' }) as { id: string };
  db.prepare("UPDATE chapters SET status = 'in_review' WHERE id = ?").run(chapterId);
  const first = insertRevision(db, { chapterId, kind: 'draft', variant: 1, rawBody: chosen });
  const second = insertRevision(db, { chapterId, kind: 'draft', variant: 2, rawBody: other });
  const finish = (base: string, body: string) => {
    upsertWorkspace(db, chapterId, base, body);
    finalizeChapter(db, chapterId);
    return extractPreferenceEdits(db, chapterId, 1);
  };
  return { bookId, chapterId, unitId, first, second, finish };
}

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('从定稿来源提取偏好', () => {
  it('保留第一稿原文时忽略第二稿，定稿后另开工作区也不改变历史来源', async () => {
    const { first, second, finish, bookId, chapterId } = setup();
    expect(finish(first.id, chosen)).toEqual([]);
    upsertWorkspace(db, chapterId, second.id, other);
    const gateway = new LlmGateway({ db, secrets: createSecretsStore(dir) });
    const result = await runPreferenceLearning(db, gateway, bookId, chapterId, 1, 'no-call', new AbortController().signal);
    expect(result).toEqual({ skipped: true, count: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM llm_calls').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM preferences').get()).toEqual({ n: 0 });
  });

  it('作者改了三段时逐段比对真实选稿，忽略未选稿的事实提醒', () => {
    const { chapterId, first, second, finish } = setup();
    db.prepare(`INSERT INTO findings(id, chapter_id, revision_id, check_id, category, severity, message, para, created_at)
                VALUES ('x',?,?,'C07','事实','warning','未选稿问题',1,'2026-01-01')`).run(chapterId, second.id);
    expect(finish(first.id, written)).toEqual(chosen.split('\n').map((before, i) =>
      ({ seq: 1, before, after: written.split('\n')[i] })));
  });

  it('重查保存的快照及恢复副本可追溯到底稿，之后产生的其他修补稿不能取代它', () => {
    const { chapterId, first, second, finish } = setup();
    const restored = insertRevision(db, { chapterId, kind: 'author', rawBody: first.body, parentId: first.id });
    const rechecked = insertRevision(db, {
      chapterId, kind: 'author', parentId: restored.id, rawBody: written, meta: { checkSnapshot: true },
    });
    insertRevision(db, { chapterId, kind: 'autofix', parentId: second.id, rawBody: '未经同意的新版本。' });
    expect(finish(rechecked.id, written).map(x => x.before)).toEqual(chosen.split('\n'));
  });

  it('以实际写回的自动修补为基准，只取修补之后的作者修改', () => {
    const { chapterId, second, finish } = setup();
    const auto = insertRevision(db, { chapterId, kind: 'autofix', parentId: second.id, rawBody: written });
    expect(finish(auto.id, written.replace('她在签名处停了笔。', '笔从台面滚到地上。'))).toEqual([
      { seq: 1, before: '她在签名处停了笔。', after: '笔从台面滚到地上。' },
    ]);
  });

  it('来自另一稿的原段与已登记的事实纠错都不进入习惯样例', () => {
    const { chapterId, first, finish } = setup();
    db.prepare(`INSERT INTO findings(id, chapter_id, revision_id, check_id, category, severity, message, para, created_at)
                VALUES ('x',?,?,'C07','事实','warning','发生地点有误',2,'2026-01-01')`).run(chapterId, first.id);
    const mixed = written.replace('小满把手缩进袖口。', '窗外的风停了。');
    expect(finish(first.id, mixed)).toEqual([
      { seq: 1, before: '她心里感到非常为难。', after: '她在签名处停了笔。' },
    ]);
  });

  it('插段不引起后续错位，段首只加一个字也不算整句改写', () => {
    const { first, finish } = setup();
    const text = '外头又有人敲门。\n' + chosen.replace('她愤怒', '可她愤怒');
    expect(finish(first.id, text)).toEqual([]);
  });

  it('缺失底稿关系的历史拼接稿不回退到最后一个 AI 版本', () => {
    const { chapterId, finish } = setup();
    const mixed = insertRevision(db, { chapterId, kind: 'author', rawBody: chosen, meta: { fromVariants: true } });
    expect(finish(mixed.id, written)).toEqual([]);
  });

  it('不接受其他章节的底稿，即使父版本编号有效', () => {
    const { unitId, finish } = setup();
    const { id } = createChapter(db, { unitId, title: '另一本账' }) as { id: string };
    const foreign = insertRevision(db, { chapterId: id, kind: 'draft', rawBody: other });
    expect(finish(foreign.id, written)).toEqual([]);
  });
});
