import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChapterContract } from '../../src/shared/contracts.js';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import {
  queryEntities,
  queryPropositions,
  querySecretContext,
  queryStatesWriter,
  queryThreads,
} from '../../src/server/memory/queries.js';
import {
  assertNoSecretLeak,
  renderMemorySnapshot,
  toWriterContract,
} from '../../src/server/memory/visibility.js';

describe('双视图防泄密、隐藏身份与兜底拦截', () => {
  let tmpDir: string;
  let db: SqliteDb;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-vis-'));
    db = openDatabase(path.join(tmpDir, 'workbench.sqlite'));
    runMigrations(db, tmpDir);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('第 6 章写作视图不含 leak_test 任何禁词，作者视图包含真相', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json')) as ReturnType<
      typeof loadMiniBookFixture
    > & { leak_test: { as_of: number; forbidden_in_writer_view: string[] } };
    const imp = importMiniBook(db, fixture);

    const writer = renderMemorySnapshot({
      db,
      bookId: imp.bookId,
      asOf: fixture.leak_test.as_of,
      view: 'writer',
    });
    const author = renderMemorySnapshot({
      db,
      bookId: imp.bookId,
      asOf: fixture.leak_test.as_of,
      view: 'author',
    });

    for (const forbidden of fixture.leak_test.forbidden_in_writer_view) {
      expect(writer.text, `写作视图不得出现禁词「${forbidden}」`).not.toContain(forbidden);
    }
    expect(author.text).toContain('内奸');
    expect(author.text).toContain('谎言');
    // 知情边界必须明确写出苏青不知道
    expect(writer.text).toContain('苏青不知道：玉佩出现在沈岳书房');
  });

  it('第 2 章写作视图中抢玉佩者仅显示“黑袍人”，不附沈岳及其编号', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imp = importMiniBook(db, fixture);

    const writer2 = renderMemorySnapshot({
      db,
      bookId: imp.bookId,
      asOf: 2,
      view: 'writer',
    });
    const holderItem = writer2.items.find((i) => i.text.includes('夺走玉佩'));
    expect(holderItem).toBeDefined();
    expect(holderItem!.text).toContain('黑袍人');
    expect(holderItem!.text).not.toContain('沈岳');
    expect(holderItem!.text).not.toContain('E2');

    // 黑袍人的行踪归入“身份未知：黑袍人”，不盖掉沈岳书房
    const st2 = queryStatesWriter(db, imp.bookId, 2);
    const shenPub = st2.find((s) => s.subject_key === imp.entityIds.get('E2') && !s.subject_mask && s.attribute === 'location');
    const maskLoc = st2.find((s) => s.subject_mask === '黑袍人' && s.attribute === 'location');
    expect(shenPub?.value_text).toBe('沈岳书房');
    expect(maskLoc?.value_text).toBe('回廊');
  });

  it('toWriterContract 剥离 authorNotes/entities/E* 编号，隐藏马甲出场不附真身人物卡', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imp = importMiniBook(db, fixture);

    const contract: ChapterContract = {
      title: '夜行',
      summary: '林凡遇袭',
      change: '丢了玉佩',
      price: '左臂受伤',
      scenes: [
        {
          idx: 1,
          pov: { entity: 'E1', as: '' },
          location: '回廊',
          characters: [
            { entity: 'E1', as: '' },
            { entity: 'E2', as: '黑袍人' },
          ],
          goal: '保护玉佩',
          conflict: '黑袍人袭击',
          turn: '玉佩被夺',
          directives: ['不解释对方身份'],
          targetChars: 1200,
        },
      ],
      hook: { type: 'crisis', text: '黑袍人跃上屋脊' },
      payoffs: ['none'],
      threads: [{ thread: 'F1', action: 'mislead', how: '刻字显得模糊' }],
      entities: ['E1', 'E2', 'E4'],
      newEntities: [],
      expectedChanges: [{ kind: 'event', subject: 'E2', thread: null, description: '沈岳抢走玉佩' }],
      reveals: [],
      forbidden: ['不要写黑袍人开口叫徒弟'],
      authorNotes: '沈岳就是黑袍人，他是宗门内奸',
    };

    const { writerContract, visibleEntityIds } = toWriterContract(contract, {
      entities: queryEntities(db, imp.bookId, 5),
      threads: queryThreads(db, imp.bookId, 5),
      propositions: queryPropositions(db, imp.bookId, 5),
      unrevealedAliases: querySecretContext(db, imp.bookId, 5, []).unrevealedAliases,
    });

    const json = JSON.stringify(writerContract);
    expect(json).not.toContain('沈岳');
    expect(json).not.toContain('E2');
    expect(json).not.toContain('authorNotes');
    expect(json).not.toContain('mislead');
    expect(writerContract.threads[0]?.action).toBe('advance');
    expect(visibleEntityIds).toContain(imp.entityIds.get('E1'));
    expect(visibleEntityIds).not.toContain(imp.entityIds.get('E2'));
  });

  it('assertNoSecretLeak 兜底拦截 ≥8 字秘密原句与同条目隐藏身份+真名同现', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imp = importMiniBook(db, fixture);

    expect(() =>
      assertNoSecretLeak({
        db,
        bookId: imp.bookId,
        asOf: 5,
        reveals: [],
        items: [
          {
            sourceType: 'event',
            sourceId: 'bad-1',
            seq: 2,
            para: 1,
            quote: '',
            groupKey: 'x',
            label: '状态',
            text: '沈岳就是那夜的黑袍人',
          },
        ],
      }),
    ).toThrow(/防泄密拦截/);

    expect(() =>
      assertNoSecretLeak({
        db,
        bookId: imp.bookId,
        asOf: 5,
        reveals: [],
        items: [
          {
            sourceType: 'event',
            sourceId: 'bad-2',
            seq: 2,
            para: 1,
            quote: '',
            groupKey: 'x',
            label: '状态',
            text: '沈岳（黑袍人）去了回廊',
          },
        ],
      }),
    ).toThrow(/防泄密拦截/);

    // 原文片段不查第 ② 项（两人同场正常）
    expect(() =>
      assertNoSecretLeak({
        db,
        bookId: imp.bookId,
        asOf: 5,
        reveals: [],
        items: [
          {
            sourceType: 'chunk',
            sourceId: 'c1',
            seq: 2,
            para: 1,
            quote: '',
            groupKey: 'x',
            label: '原文',
            text: '沈岳与黑袍人先后走进院子',
          },
        ],
      }),
    ).not.toThrow();
  });
});
