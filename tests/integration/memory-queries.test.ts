import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { insertManualLedgerEvent } from '../../src/server/db/memory-repo.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import {
  queryEntities,
  queryPropositions,
  queryResources,
  queryStatesAuthor,
  queryStatesWriter,
  queryThreads,
  queryWhoKnows,
} from '../../src/server/memory/queries.js';
import { searchChunksFts } from '../../src/server/retrieval/fts.js';

interface MiniBookExpectedQuery {
  id: string;
  ask: string;
  query: 'state' | 'state_writer' | 'who_knows' | 'thread' | 'fts';
  subject?: string;
  called?: string;
  attribute?: string;
  slot?: string;
  proposition?: string;
  thread?: string;
  text?: string;
  as_of: number;
  expect: unknown;
}

describe('标准查询：mini-book.json 全部 15 条验证（来自 queries.sql）', () => {
  let tmpDir: string;
  let db: SqliteDb;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-q-'));
    db = openDatabase(path.join(tmpDir, 'workbench.sqlite'));
    runMigrations(db, tmpDir);
  });

  afterEach(() => {
    db.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('Q1～Q15 全部与标准答案一致', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json')) as ReturnType<
      typeof loadMiniBookFixture
    > & { expected_queries: MiniBookExpectedQuery[] };
    const imp = importMiniBook(db, fixture);
    const entIdByCode = imp.entityIds;
    const entNameById = new Map(
      queryEntities(db, imp.bookId, 5).map((e) => [e.id, e.name]),
    );

    expect(fixture.expected_queries).toHaveLength(15);

    for (const q of fixture.expected_queries) {
      if (q.query === 'state') {
        const rows = queryStatesAuthor(db, imp.bookId, q.as_of, entIdByCode.get(q.subject!)!);
        const hit = rows.find(
          (r) => r.attribute === q.attribute && r.slot === (q.slot ?? ''),
        );
        const val = hit ? hit.value_text ?? (hit.object_key ? entNameById.get(hit.object_key) : null) : null;
        expect(val, `${q.id}: ${q.ask}`).toBe(q.expect);
      } else if (q.query === 'state_writer') {
        const rows = queryStatesWriter(db, imp.bookId, q.as_of);
        const targetId = entIdByCode.get(q.subject!)!;
        const hit = rows.find(
          (r) =>
            r.subject_key === targetId &&
            (r.subject_mask ?? '') === (q.called ?? '') &&
            r.attribute === q.attribute &&
            r.slot === (q.slot ?? ''),
        );
        const val = hit ? hit.value_text : null;
        expect(val, `${q.id}: ${q.ask}`).toBe(q.expect);
      } else if (q.query === 'who_knows') {
        const propId = imp.propositionIds.get(q.proposition!)!;
        const entries = queryWhoKnows(db, imp.bookId, propId, q.as_of).filter((e) => e.stance === 'knows');
        const entCodeById = new Map(queryEntities(db, imp.bookId, 5).map((e) => [e.id, e.code]));
        const got = entries
          .map((e) => (e.holder_kind === 'reader' ? 'READER' : entCodeById.get(e.subject_key ?? '') ?? ''))
          .sort();
        const exp = [...(q.expect as string[])].sort();
        expect(got, `${q.id}: ${q.ask}`).toEqual(exp);
      } else if (q.query === 'thread') {
        const th = queryThreads(db, imp.bookId, q.as_of).find((t) => t.code === q.thread);
        expect(th?.state, `${q.id}: ${q.ask}`).toBe(q.expect);
      } else if (q.query === 'fts') {
        const hits = searchChunksFts(db, imp.bookId, q.text!, q.as_of);
        const seqs = Array.from(new Set(hits.map((h) => h.seq))).sort((a, b) => a - b);
        expect(seqs, `${q.id}: ${q.ask}`).toEqual(q.expect);
      }
    }
  });

  it('梦、谎言、回忆（past）与未来计划（future）均不改变当前状态', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imp = importMiniBook(db, fixture);

    // 追加一条回忆（past）说林凡重伤、一条谎言（lie）说林凡炼气一层、一条未来（future）说林凡到达元婴
    const base = {
      evidence: { para: 1, quote: '林凡' },
      authorNote: '',
      readerKnowsTruth: true,
      surfaceNames: [],
      storyTimeText: '',
      storyDay: null,
      plotlines: [],
    };
    insertManualLedgerEvent(
      db,
      imp.bookId,
      {
        seq: 5,
        authorOnly: false,
        acknowledgedWarnings: [],
        event: {
          ...base,
          kind: 'state',
          subject: 'E1',
          attribute: 'realm',
          slot: '',
          op: 'set',
          value: '炼气一层',
          valueNum: null,
          object: null,
          expiresText: '',
          truthStatus: 'lie',
          timeMode: 'present',
          summary: '有人说林凡跌到炼气一层',
        },
      },
      'author',
    );
    insertManualLedgerEvent(
      db,
      imp.bookId,
      {
        seq: 5,
        authorOnly: false,
        acknowledgedWarnings: [],
        event: {
          ...base,
          kind: 'state',
          subject: 'E1',
          attribute: 'injury',
          slot: '右腿',
          op: 'set',
          value: '骨折',
          valueNum: null,
          object: null,
          expiresText: '',
          truthStatus: 'fact',
          timeMode: 'past',
          summary: '回忆五年前右腿骨折',
        },
      },
      'author',
    );
    insertManualLedgerEvent(
      db,
      imp.bookId,
      {
        seq: 5,
        authorOnly: false,
        acknowledgedWarnings: [],
        event: {
          ...base,
          kind: 'state',
          subject: 'E1',
          attribute: 'realm',
          slot: '',
          op: 'set',
          value: '筑基中期',
          valueNum: null,
          object: null,
          expiresText: '',
          truthStatus: 'fact',
          timeMode: 'future',
          summary: '计划以后突破筑基中期',
        },
      },
      'author',
    );

    const states = queryStatesAuthor(db, imp.bookId, 5, imp.entityIds.get('E1')!);
    expect(states.find((s) => s.attribute === 'realm')?.value_text).toBe('筑基初期');
    expect(states.find((s) => s.attribute === 'injury' && s.slot === '右腿')).toBeUndefined();
    // 梦境中沈岳死亡不算
    const shenStates = queryStatesAuthor(db, imp.bookId, 5, imp.entityIds.get('E2')!);
    expect(shenStates.find((s) => s.attribute === 'alive')?.value_text).toBe('alive');
    // 确认命题查询正常
    expect(queryPropositions(db, imp.bookId, 5).length).toBe(3);
  });

  it('资源数量按最近 set + 后续 delta 计算；无 set 时标“起始数量未知”', () => {
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imp = importMiniBook(db, fixture);
    const base = {
      evidence: { para: 1, quote: '林凡' },
      authorNote: '',
      readerKnowsTruth: true,
      surfaceNames: [],
      truthStatus: 'fact' as const,
      timeMode: 'present' as const,
      storyTimeText: '',
      storyDay: null,
      plotlines: [],
    };

    // 灵石：set 100 -> delta -30 -> delta +50 => 120 (unknownInitial=false)
    insertManualLedgerEvent(db, imp.bookId, {
      seq: 1, authorOnly: false, acknowledgedWarnings: [],
      event: { ...base, kind: 'resource', subject: 'E1', resource: '灵石', op: 'set', amount: 100, summary: '灵石设为100' },
    }, 'author');
    insertManualLedgerEvent(db, imp.bookId, {
      seq: 2, authorOnly: false, acknowledgedWarnings: [],
      event: { ...base, kind: 'resource', subject: 'E1', resource: '灵石', op: 'delta', amount: -30, summary: '灵石减30' },
    }, 'author');
    insertManualLedgerEvent(db, imp.bookId, {
      seq: 3, authorOnly: false, acknowledgedWarnings: [],
      event: { ...base, kind: 'resource', subject: 'E1', resource: '灵石', op: 'delta', amount: 50, summary: '灵石加50' },
    }, 'author');

    // 丹药：无 set，只有 delta +2 => 2 (unknownInitial=true)
    insertManualLedgerEvent(db, imp.bookId, {
      seq: 4, authorOnly: false, acknowledgedWarnings: [],
      event: { ...base, kind: 'resource', subject: 'E1', resource: '丹药', op: 'delta', amount: 2, summary: '获得2枚丹药' },
    }, 'author');

    const res = queryResources(db, imp.bookId, 5, 'author');
    const stone = res.find((r) => r.resource === '灵石');
    const pill = res.find((r) => r.resource === '丹药');
    expect(stone?.amount).toBe(120);
    expect(stone?.unknownInitial).toBe(false);
    expect(pill?.amount).toBe(2);
    expect(pill?.unknownInitial).toBe(true);
  });
});
