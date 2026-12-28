import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/server/db/connection.js';
import {
  commitChapterFactsTx,
  finalizeChapter,
  insertManualLedgerEvent,
  mergeCommittedEntities,
  reopenChapter,
  restoreMissingDigests,
  saveChapterWorkspace,
  stageExtractionResults,
  transitionChapter,
} from '../../src/server/db/memory-repo.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { registerMemoryExtractionJobs } from '../../src/server/memory/extract-job.js';
import {
  queryEntities,
  queryStatesAuthor,
} from '../../src/server/memory/queries.js';
import { validateExtractedBatch } from '../../src/server/memory/validate.js';
import { buildValidationCatalog } from '../../src/server/db/memory-repo.js';

describe('提取、入库原子事务、重开影响、身份揭开与撤销、合并与驳回', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function setupMini() {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-commit-'));
    dirs.push(tmpDir);
    const db = openDatabase(path.join(tmpDir, 'workbench.sqlite'));
    runMigrations(db, tmpDir);
    const fixture = loadMiniBookFixture(path.resolve('fixtures/mini-book.json'));
    const imp = importMiniBook(db, fixture);
    const secrets = createSecretsStore(tmpDir);
    const mock = new MockLlmController();
    upsertProvider(db, secrets, { id: 'm', label: 'M', type: 'openai-compatible', baseURL: 'http://127.0.0.1:1/v1', apiKey: 'test-k' });
    updateModelsSettings(db, {
      applyToAllCore: {
        providerId: 'm', model: 'm1', contextWindow: 32000, maxOutputTokens: 2000,
        temperature: null, structuredMode: 'prompt', priceInputPerM: null, priceOutputPerM: null,
      },
    });
    const gateway = new LlmGateway({ db, secrets, modelResolver: () => mock.createModel('m', 'm1') });
    const jobs = new JobExecutor({ db });
    registerMemoryExtractionJobs(jobs, gateway, () => db);
    return { tmpDir, db, imp, mock, jobs, gateway };
  }

  it('未声明的知情命题不拖垮整章，保留引文供核对并继续暂存有效事件', () => {
    const { db, imp } = setupMini();
    const chapterId = imp.chapterIds.get(4)!;
    const reopened = reopenChapter(db, chapterId);
    const body = '林凡抄下前两位数字。\n林凡将纸片交给沈岳。';
    saveChapterWorkspace(db, chapterId, body, reopened.version);
    const fin = finalizeChapter(db, chapterId);
    const common = {
      authorNote: '', readerKnowsTruth: true, surfaceNames: [], truthStatus: 'fact' as const,
      timeMode: 'present' as const, storyTimeText: '', storyDay: null, plotlines: [],
    };
    const validation = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [
        { ...common, evidence: { para: 1, quote: '林凡抄下前两位数字。' }, summary: '林凡记下了数字',
          kind: 'knowledge', holderKind: 'character', holder: 'E1', proposition: 'new:刻度盘前两位数字', stance: 'knows', learnedBy: 'witnessed' },
        { ...common, evidence: { para: 2, quote: '林凡将纸片交给沈岳。' }, summary: '林凡将纸片交给沈岳。',
          kind: 'event', participants: ['E1','E2'], witnesses: [], location: null },
      ],
    }, buildValidationCatalog(db, imp.bookId, 3, body));
    const staged = stageExtractionResults(db, {
      bookId: imp.bookId, chapterId, revisionId: fin.revisionId, seq: 4, validation, expectedButAbsent: [],
    });
    expect(staged.needsReview).toBe(true);
    expect(staged.stagedEventIds).toHaveLength(1);
    const result = db.prepare('SELECT extraction_report_json AS raw FROM chapters WHERE id = ?').get(chapterId) as {raw:string};
    expect(JSON.parse(result.raw).dropped).toMatchObject([{rule:'V02', quote:'林凡抄下前两位数字。'}]);
    expect(db.prepare("SELECT kind FROM ledger_events WHERE chapter_id = ? AND status = 'pending'").all(chapterId)).toEqual([{kind:'event'}]);
    db.close();
  });

  it('重开第 4 章去掉“痊愈”后重新入库，第 5 章林凡左臂恢复为“骨裂”，且作者手动变化保留', () => {
    const { db, imp } = setupMini();
    const ch4 = imp.chapterIds.get(4)!;

    // 先在第 4 章手动添加一条 author 变化
    const manual = insertManualLedgerEvent(db, imp.bookId, {
      seq: 4, authorOnly: false, acknowledgedWarnings: [],
      event: {
        kind: 'event',
        evidence: { para: 1, quote: '林凡梦见沈岳' },
        summary: '手动标记：林凡做了噩梦',
        authorNote: '', readerKnowsTruth: true, surfaceNames: [],
        truthStatus: 'fact', timeMode: 'present', storyTimeText: '', storyDay: null, plotlines: [],
        participants: ['E1'], witnesses: [], location: null,
      },
    }, 'author');

    // 重开第 4 章，删掉痊愈段落，定稿
    const reopened = reopenChapter(db, ch4);
    const newBody = '林凡梦见沈岳倒在血泊里，手里攥着那枚玉佩。\n他惊醒时天还没亮。';
    saveChapterWorkspace(db, ch4, newBody, reopened.version);
    const fin = finalizeChapter(db, ch4);

    // 模拟只提取出梦境（无痊愈）
    const cat = buildValidationCatalog(db, imp.bookId, 3, newBody);
    const val = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{
        kind: 'state', subject: 'E2', attribute: 'alive', slot: '', op: 'set', value: 'dead', valueNum: null, object: null, expiresText: '',
        evidence: { para: 1, quote: '林凡梦见沈岳倒在血泊里' }, summary: '林凡梦见沈岳死亡', authorNote: '', readerKnowsTruth: true,
        surfaceNames: [], truthStatus: 'dream', timeMode: 'unreal', storyTimeText: '', storyDay: null, plotlines: [],
      }],
    }, cat);
    stageExtractionResults(db, {
      bookId: imp.bookId, chapterId: ch4, revisionId: fin.revisionId, seq: 4, validation: val, expectedButAbsent: [],
    });
    transitionChapter(db, ch4, ['finalized'], 'facts_review');

    const pendingIds = (db.prepare(`SELECT id FROM ledger_events WHERE chapter_id = ? AND status = 'pending'`).all(ch4) as Array<{ id: string }>).map((r) => r.id);
    const result = commitChapterFactsTx(db, {
      chapterId: ch4,
      body: {
        entities: [],
        decisions: pendingIds.map((id) => ({ eventId: id, action: 'confirm', edited: null, acknowledgedWarnings: [] })),
        confirmRemainingMedium: true,
      },
    });

    // 断言第 5 章时林凡左臂伤势恢复为“骨裂”！
    const ch5States = queryStatesAuthor(db, imp.bookId, 5, imp.entityIds.get('E1')!);
    expect(ch5States.find((s) => s.attribute === 'injury' && s.slot === '左臂')?.value_text).toBe('骨裂');
    // 影响报告记录了被移除的痊愈变化
    expect(result.impactReport.some((i) => i.changeType === 'removed' && i.summary.includes('痊愈'))).toBe(true);
    // 手动变化依然保留为 confirmed！
    const manualStatus = db.prepare(`SELECT status FROM ledger_events WHERE id = ?`).get(manual.id) as { status: string };
    expect(manualStatus.status).toBe('confirmed');
    db.close();
  });

  it('揭开隐藏身份后再重开删掉揭秘段落，revealed_seq 自动恢复为 NULL', () => {
    const { db, imp } = setupMini();
    const now = '2026-12-22T00:00:00.000Z';
    db.prepare(
      `INSERT INTO chapters (id, book_id, unit_id, seq, title, status, created_at, updated_at)
       VALUES ('ch6', ?, ?, 6, '真相', 'in_review', ?, ?)`,
    ).run(imp.bookId, imp.unitId, now, now);
    db.prepare(
      `INSERT INTO chapter_revisions (id, chapter_id, rev_no, kind, variant, body, char_count, body_sha256, created_at)
       VALUES ('rev6-0', 'ch6', 1, 'draft', 1, '他摘下了黑袍。', 7, 'abc', ?)`,
    ).run(now);
    db.prepare(
      `INSERT INTO chapter_workspaces (chapter_id, base_revision_id, body, version, updated_at)
       VALUES ('ch6', 'rev6-0', '黑袍人摘下兜帽，正是沈岳。', 1, ?)`,
    ).run(now);

    const fin1 = finalizeChapter(db, 'ch6');
    const cat1 = buildValidationCatalog(db, imp.bookId, 5, '黑袍人摘下兜帽，正是沈岳。');
    const val1 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{
        kind: 'knowledge', holderKind: 'reader', holder: null, proposition: 'P1', stance: 'knows', learnedBy: 'witnessed',
        evidence: { para: 1, quote: '黑袍人摘下兜帽，正是沈岳。' }, summary: '读者得知沈岳就是黑袍人', authorNote: '', readerKnowsTruth: true,
        surfaceNames: [], truthStatus: 'fact', timeMode: 'present', storyTimeText: '', storyDay: null, plotlines: [],
      }],
    }, cat1);
    stageExtractionResults(db, {
      bookId: imp.bookId, chapterId: 'ch6', revisionId: fin1.revisionId, seq: 6, validation: val1, expectedButAbsent: [],
    });
    transitionChapter(db, 'ch6', ['finalized'], 'facts_review');
    const p1 = (db.prepare(`SELECT id FROM ledger_events WHERE chapter_id = 'ch6' AND status = 'pending'`).get() as { id: string }).id;
    commitChapterFactsTx(db, {
      chapterId: 'ch6',
      body: { entities: [], decisions: [{ eventId: p1, action: 'confirm', edited: null, acknowledgedWarnings: [] }], confirmRemainingMedium: true },
    });

    const revealedAfter = db.prepare(`SELECT revealed_seq FROM entity_aliases WHERE alias = '黑袍人'`).get() as { revealed_seq: number | null };
    expect(revealedAfter.revealed_seq).toBe(6);

    // 重开第 6 章并删掉揭秘
    const ro = reopenChapter(db, 'ch6');
    saveChapterWorkspace(db, 'ch6', '林凡在院子里站了许久。', ro.version);
    finalizeChapter(db, 'ch6');
    transitionChapter(db, 'ch6', ['finalized'], 'facts_review');
    commitChapterFactsTx(db, {
      chapterId: 'ch6',
      body: { entities: [], decisions: [], confirmRemainingMedium: true },
    });

    const revealedReset = db.prepare(`SELECT revealed_seq FROM entity_aliases WHERE alias = '黑袍人'`).get() as { revealed_seq: number | null };
    expect(revealedReset.revealed_seq).toBeNull();
    db.close();
  });

  it('驳回新实体无残留；已入库实体保密/公开合并正常；入库事务 10 个写入点失败均完整回滚', () => {
    const { db, imp } = setupMini();
    const now = '2026-12-22T00:00:00.000Z';
    db.prepare(
      `INSERT INTO chapters (id, book_id, unit_id, seq, title, status, created_at, updated_at)
       VALUES ('ch6', ?, ?, 6, '新客', 'finalized', ?, ?)`,
    ).run(imp.bookId, imp.unitId, now, now);
    db.prepare(
      `INSERT INTO chapter_revisions (id, chapter_id, rev_no, kind, variant, body, char_count, body_sha256, created_at)
       VALUES ('rev6', 'ch6', 1, 'final', 1, '周衡推门而入。', 7, 'abc', ?)`,
    ).run(now);
    db.prepare(`UPDATE chapters SET final_revision_id = 'rev6' WHERE id = 'ch6'`).run();

    const cat = buildValidationCatalog(db, imp.bookId, 5, '周衡推门而入。');
    const val = validateExtractedBatch({
      newEntities: [{ name: '周衡', type: 'character', aliases: [], brief: '师叔', likelyRecurring: true, maybeSameAs: null, evidence: { para: 1, quote: '周衡推门而入。' } }],
      newPropositions: [], newThreads: [],
      events: [
        {
          kind: 'event', participants: ['new:周衡'], witnesses: [], location: null,
          evidence: { para: 1, quote: '周衡推门而入。' }, summary: '周衡推门而入', authorNote: '', readerKnowsTruth: true,
          surfaceNames: [], truthStatus: 'fact', timeMode: 'present', storyTimeText: '', storyDay: null, plotlines: [],
        },
        {
          kind: 'state', subject: 'new:周衡', attribute: 'location', slot: '', op: 'set', value: '门外', valueNum: null, object: null, expiresText: '',
          evidence: { para: 1, quote: '周衡推门而入。' }, summary: '周衡在门外', authorNote: '', readerKnowsTruth: true,
          surfaceNames: [], truthStatus: 'fact', timeMode: 'present', storyTimeText: '', storyDay: null, plotlines: [],
        },
      ],
    }, cat);
    const stageInfo = stageExtractionResults(db, {
      bookId: imp.bookId, chapterId: 'ch6', revisionId: 'rev6', seq: 6, validation: val, expectedButAbsent: [],
    });
    transitionChapter(db, 'ch6', ['finalized'], 'facts_review');
    const newEntId = stageInfo.stagedEntityIds[0]!;

    // 先验证 1..10 每个写入点故障注入都完全回滚
    const dumpDb = () => ({
      ch: db.prepare(`SELECT status FROM chapters WHERE id = 'ch6'`).get(),
      events: db.prepare(`SELECT id, status FROM ledger_events WHERE chapter_id = 'ch6' ORDER BY id`).all(),
      ents: db.prepare(`SELECT id, is_provisional FROM entities ORDER BY id`).all(),
      chunks: db.prepare(`SELECT COUNT(*) AS c FROM text_chunks`).get(),
    });
    const before = dumpDb();

    for (let step = 1; step <= 10; step++) {
      expect(() =>
        commitChapterFactsTx(db, {
          chapterId: 'ch6',
          body: {
            entities: [{ entityId: newEntId, action: 'reject', mergeInto: null, aliasIsSecret: false, name: null }],
            decisions: [],
            confirmRemainingMedium: true,
          },
          faultInjectAtStep: step,
        }),
      ).toThrow(/模拟故障注入/);
      expect(dumpDb(), `第 ${step} 步失败后数据库应完全回滚`).toEqual(before);
    }

    // 正式驳回新实体
    commitChapterFactsTx(db, {
      chapterId: 'ch6',
      body: {
        entities: [{ entityId: newEntId, action: 'reject', mergeInto: null, aliasIsSecret: false, name: null }],
        decisions: [],
        confirmRemainingMedium: true,
      },
    });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM entities WHERE name = '周衡'`).get()).toEqual({ c: 0 });
    // 以被驳回实体为主语的 state 变化被级联清理，仅作参与者的 event 仅移除该参与者（6.8 第 4 条）
    expect(db.prepare(`SELECT COUNT(*) AS c FROM ledger_events WHERE chapter_id = 'ch6' AND kind = 'state'`).get()).toEqual({ c: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM event_participants WHERE event_id IN (SELECT id FROM ledger_events WHERE chapter_id = 'ch6')`).get()).toEqual({ c: 0 });
    expect(db.prepare(`SELECT COUNT(*) AS c FROM ledger_events WHERE chapter_id = 'ch6' AND kind = 'event' AND status = 'confirmed'`).get()).toEqual({ c: 1 });

    // 测试已入库实体合并（保密模式）
    const e3 = imp.entityIds.get('E3')!; // 苏青
    const e1 = imp.entityIds.get('E1')!; // 林凡
    const merged = mergeCommittedEntities(db, e3, e1, true);
    expect(merged.finalTargetId).toBe(e1);
    expect(merged.secretPropositionId).toBeTruthy();
    expect(queryEntities(db, imp.bookId, 5).some((e) => e.id === e3)).toBe(false);
    db.close();
  });

  it('提取和查漏声明同一新人物时共用一张确认卡', () => {
    const {db,imp}=setupMini();
    const body='街角站着一位姓周的船工。';
    const entity={name:'周四妹',type:'character' as const,brief:'姓周的船工',aliases:[],likelyRecurring:false,
      maybeSameAs:null, evidence:{para:1,quote:'姓周的船工'}};
    const result=validateExtractedBatch({newEntities:[entity,{...entity,brief:'在街角的船工',aliases:['周师傅']}],
      newPropositions:[],newThreads:[],events:[]},buildValidationCatalog(db,imp.bookId,3,body));
    expect(result.newEntities).toHaveLength(1);
    expect(result.newEntities[0]?.aliases).toEqual(['周师傅']);
    db.close();
  });

  it('extract_facts 的摘要随作者确认入库，旧库仅补回与定稿匹配的已生成摘要', async () => {
    const { db, imp, mock, jobs } = setupMini();
    const now = '2026-12-22T00:00:00.000Z';
    db.prepare(
      `INSERT INTO chapters (id, book_id, unit_id, seq, title, status, created_at, updated_at)
       VALUES ('ch6', ?, ?, 6, '续', 'finalized', ?, ?)`,
    ).run(imp.bookId, imp.unitId, now, now);
    db.prepare(
      `INSERT INTO chapter_revisions (id, chapter_id, rev_no, kind, variant, body, char_count, body_sha256, created_at)
       VALUES ('rev6', 'ch6', 1, 'final', 1, '林凡突破到筑基中期。', 10, 'xyz', ?)`,
    ).run(now);
    db.prepare(`UPDATE chapters SET final_revision_id = 'rev6' WHERE id = 'ch6'`).run();

    mock.enqueue('extract_facts', {
      json: {
        newEntities: [], newPropositions: [], newThreads: [],
        events: [{
          kind: 'state', subject: 'E1', attribute: 'realm', slot: '', op: 'set', value: '筑基中期', valueNum: null, object: null, expiresText: '',
          evidence: { para: 1, quote: '林凡突破到筑基中期。' }, summary: '林凡突破筑基中期', authorNote: '', readerKnowsTruth: true,
          surfaceNames: [], truthStatus: 'fact', timeMode: 'present', storyTimeText: '', storyDay: null, plotlines: [],
        }],
      },
    });
    mock.enqueue('complete_facts', {
      json: { missingEvents: { newEntities: [], newPropositions: [], newThreads: [], events: [] }, expectedButAbsent: [{ expected: '交出药瓶', why: '正文未写' }] },
    });
    mock.enqueue('digest', {
      json: {
        summary: '林凡顺利突破至筑基中期。', keyEvents: ['突破'], presentEntities: ['E1'], storyTimeText: '',
        storyDayStart: null, storyDayEnd: null, hookType: 'reveal', payoffs: ['breakthrough'],
        conflictType: 'internal', openingType: 'action', endingType: 'image', pace: 'medium', dominantEmotion: '坚定', trope: '',
      },
    });

    const job = jobs.enqueue({ bookId: imp.bookId, chapterId: 'ch6', type: 'extract_facts' });
    const done = await jobs.waitForJob(job.id);
    expect(done.status).toBe('succeeded');
    const ch = db.prepare(`SELECT status, extraction_report_json FROM chapters WHERE id = 'ch6'`).get() as {
      status: string;
      extraction_report_json: string;
    };
    expect(ch.status).toBe('facts_review');
    expect(ch.extraction_report_json).toContain('交出药瓶');
    const pending = db.prepare("SELECT id FROM ledger_events WHERE chapter_id='ch6' AND status='pending'").all() as {id:string}[];
    commitChapterFactsTx(db,{chapterId:'ch6',body:{
      entities:[], decisions:pending.map(e=>({eventId:e.id,action:'confirm',edited:null,acknowledgedWarnings:[]})),
      confirmRemainingMedium:true,
    }});
    const saved = db.prepare("SELECT revision_id, json_extract(digest_json,'$.summary') AS text FROM chapter_digests WHERE chapter_id='ch6'");
    expect(saved.get()).toEqual({revision_id:'rev6',text:'林凡顺利突破至筑基中期。'});
    expect(restoreMissingDigests(db)).toBe(0);
    db.prepare("DELETE FROM chapter_digests WHERE chapter_id='ch6'").run();
    db.prepare("UPDATE chapters SET author_digest='手写摘要' WHERE id='ch6'").run();
    expect(restoreMissingDigests(db)).toBe(1);
    expect(saved.get()).toEqual({revision_id:'rev6',text:'林凡顺利突破至筑基中期。'});
    expect(db.prepare("SELECT author_digest FROM chapters WHERE id='ch6'").get()).toEqual({author_digest:'手写摘要'});
    db.prepare("DELETE FROM chapter_digests WHERE chapter_id='ch6'").run();
    db.prepare("UPDATE job_steps SET input_hash='other-revision' WHERE job_id=? AND step_key='digest'").run(job.id);
    expect(restoreMissingDigests(db)).toBe(0);
    db.close();
  });
});
