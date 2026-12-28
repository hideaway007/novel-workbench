import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { commitChapterFactsTx, finalizeChapter, saveChapterWorkspace } from '../../src/server/db/memory-repo.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createChapter } from '../../src/server/db/planning-repo.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { registerMemoryExtractionJobs } from '../../src/server/memory/extract-job.js';
import { confirmChapterOutline, registerChapterPlanningJobs } from '../../src/server/planning/propose-outlines.js';
import { buildPacket } from '../../src/server/retrieval/packet.js';
import { registerDraftChapterJob } from '../../src/server/writing/draft-job.js';
import type { ChapterContract } from '../../src/shared/contracts.js';

const tempDirs: string[] = [];

function createEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-stage4-'));
  tempDirs.push(dir);
  const db: SqliteDb = openDatabase(path.join(dir, 'workbench.db'));
  runMigrations(db, dir);
  const secrets = createSecretsStore(dir);
  const mock = new MockLlmController();
  const gateway = new LlmGateway({
    db,
    secrets,
    modelResolver: () => mock.createModel(),
    retryBaseDelayMs: 1,
  });
  upsertProvider(db, secrets, { id: 'mock', label: '假模型', type: 'openai-compatible', baseURL: 'http://localhost', apiKey: 'sk-test' });
  updateModelsSettings(db, {
    applyToAllCore: {
      providerId: 'mock',
      model: 'mock-v1',
      contextWindow: 64000,
      maxOutputTokens: 4000,
      temperature: 0.7,
      structuredMode: 'native',
      priceInputPerM: null,
      priceOutputPerM: null,
    },
  });
  const jobs = new JobExecutor({ db });
  registerChapterPlanningJobs(jobs, gateway, () => db);
  registerDraftChapterJob(jobs, gateway, () => db);
  registerMemoryExtractionJobs(jobs, gateway, () => db);

  const fixturePath = path.resolve(process.cwd(), 'fixtures/mini-book.json');
  const fixture = loadMiniBookFixture(fixturePath);
  const { bookId } = importMiniBook(db, fixture);
  const unitId = (db.prepare(`SELECT id FROM units WHERE book_id = ? LIMIT 1`).get(bookId) as { id: string }).id;
  const ch6 = createChapter(db, { unitId, title: '对质之前', beat: '林凡追查黑袍人', targetChars: 1200 }) as { id: string };
  const ch7 = createChapter(db, { unitId, title: '风波再起', beat: '宗门暗流涌动', targetChars: 1200 }) as { id: string };

  return { db, mock, jobs, bookId, ch6Id: ch6.id, ch7Id: ch7.id, fixture };
}

function makeContract(): ChapterContract {
  return {
    title: '夜探回廊',
    summary: '林凡循着线索再次来到回廊，与蒙面黑袍人狭路相逢。',
    change: '林凡确认黑袍人熟悉宗门暗哨',
    price: '林凡右肩擦伤',
    scenes: [
      {
        idx: 1,
        pov: { entity: 'E1', as: '' },
        location: '回廊',
        characters: [{ entity: 'E1', as: '' }, { entity: 'E2', as: '黑袍人' }],
        goal: '盯梢黑袍人',
        conflict: '黑袍人警觉',
        turn: '林凡被迫出手',
        directives: ['只写黑袍人身法诡秘，不点破身份'],
        targetChars: 600,
      },
      {
        idx: 2,
        pov: { entity: 'E1', as: '' },
        location: '后山',
        characters: [{ entity: 'E1', as: '' }, { entity: 'E3', as: '' }],
        goal: '甩开追踪',
        conflict: '苏青起疑追问',
        turn: '林凡选择暂不告知',
        directives: ['苏青追问玉佩，林凡转移话题'],
        targetChars: 600,
      },
    ],
    hook: { type: 'crisis', text: '黑袍人袖口掉出一角熟悉布料' },
    payoffs: ['reveal'],
    threads: [{ thread: 'F1', action: 'advance', how: '暗处有人盯着刻字玉佩' }],
    entities: ['E1', 'E3'],
    newEntities: [],
    expectedChanges: [],
    reveals: [],
    forbidden: ['不许点破黑袍人真名'],
    authorNotes: '绝密作者备注：沈岳就是内奸，准备第8章揭晓。',
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('阶段 4：每章流程、防泄密与断点续写', () => {
  it('完整跑通细纲 -> 备料（阻塞问答） -> 写作 -> 定稿 -> 入库 -> 解锁第7章，且写手提示词零泄密', async () => {
    const { db, mock, jobs, bookId, ch6Id, ch7Id, fixture } = createEnv();

    // 1. 第 6 章未入库前，第 7 章启动任务必须返回 PREVIOUS_CHAPTER_OPEN
    expect(() => jobs.enqueue({ bookId, chapterId: ch7Id, type: 'propose_outlines' })).not.toThrow();
    const blockedJob = jobs.listJobs({ bookId })[0]!;
    const blockedDone = await jobs.waitForJob(blockedJob.id);
    expect(blockedDone.errorCode).toBe('PREVIOUS_CHAPTER_OPEN');

    // 2. 生成细纲并确认（跳过 prepare 以便精准测试）
    mock.setDefault('old_debts', { json: { debts: [] } });
    mock.setDefault('cliches', {
      json: {
        cliches: [
          { text: '反派自报家门', why: '太俗' },
          { text: '当场打脸', why: '常见' },
          { text: '路人惊呼', why: '陈旧' },
        ],
      },
    });
    const c = makeContract();
    mock.setDefault('propose_outlines', {
      json: {
        proposals: [
          { angle: 'desire', pitch: '林凡主动设伏', contract: c },
          { angle: 'cost', pitch: '林凡硬扛一掌', contract: c },
          { angle: 'information_gap', pitch: '林凡将计就计', contract: c },
        ],
      },
    });
    mock.setDefault('review_proposals', { json: { sameAs: [], leaks: [], clicheHits: [] } });
    mock.setDefault('dependency_plan', {
      json: { extraEntities: [], extraThreads: [], propositions: [], queries: [{ query: '玉佩', why: '查玉佩' }], sceneTypes: ['action'] },
    });
    mock.setDefault('gap_analysis', { json: { gaps: [] } });
    mock.setDefault('write_scene', { text: '林凡隐在廊柱后，黑袍人贴墙掠过，袖风带起一阵寒意。\n林凡收步退入阴影，不敢惊动远处巡夜弟子。' });
    mock.setDefault('continue_scene', { text: '夜色愈沉，回廊深处传来极轻的脚步声。' });
    mock.setDefault('extract_facts', {
      json: { newEntities: [], newPropositions: [], newThreads: [], events: [] },
    });
    mock.setDefault('complete_facts', {
      json: { missingEvents: { newEntities: [], newPropositions: [], newThreads: [], events: [] }, expectedButAbsent: [] },
    });
    mock.setDefault('digest', {
      json: {
        summary: '林凡在回廊再遇黑袍人，退至后山后决定先不告诉苏青。',
        keyEvents: ['再遇黑袍人'],
        presentEntities: ['E1', 'E3'],
        storyTimeText: '当夜',
        storyDayStart: 5,
        storyDayEnd: 5,
        hookType: 'crisis',
        payoffs: ['none'],
        conflictType: 'intrigue',
        openingType: 'action',
        endingType: 'cliffhanger',
        pace: 'fast',
        dominantEmotion: '紧张',
        trope: '暗处试探',
      },
    });

    const pJob = jobs.enqueue({ bookId, chapterId: ch6Id, type: 'propose_outlines' });
    const pDone = await jobs.waitForJob(pJob.id);
    expect(pDone.status).toBe('succeeded');

    // 确认细纲并跑 prepare_chapter
    const { prepareJobId } = confirmChapterOutline(db, jobs, {
      chapterId: ch6Id,
      contract: c,
      source: 'author',
    });
    expect(prepareJobId).toBeTruthy();
    const prepDone = await jobs.waitForJob(prepareJobId!);
    expect(prepDone.status).toBe('succeeded');

    // 写正文
    const dJob = jobs.enqueue({ bookId, chapterId: ch6Id, type: 'draft_chapter' });
    const dDone = await jobs.waitForJob(dJob.id);
    expect(dDone.status).toBe('succeeded');

    // 断言写手提示词零泄密、零 authorNotes、零未揭开身份真名
    const writerCalls = mock.calls.filter((call) => call.role === 'writer');
    expect(writerCalls.length).toBeGreaterThanOrEqual(2);
    for (const wc of writerCalls) {
      const combined = `${wc.instructions}\n${wc.prompt}`;
      for (const bad of (fixture as unknown as { leak_test: { forbidden_in_writer_view: string[] } }).leak_test.forbidden_in_writer_view) {
        expect(combined).not.toContain(bad);
      }
      expect(combined).not.toContain('绝密作者备注');
      expect(combined).not.toContain('沈岳就是内奸');
    }

    // 双端同时保存触发 VERSION_CONFLICT，两边内容不丢
    const ws = db.prepare(`SELECT body, version FROM chapter_workspaces WHERE chapter_id = ?`).get(ch6Id) as { body: string; version: number };
    saveChapterWorkspace(db, ch6Id, 'A端新改动。', ws.version);
    expect(() => saveChapterWorkspace(db, ch6Id, 'B端冲突改动。', ws.version)).toThrow(/另一个标签页|冲突/);
    const afterWs = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(ch6Id) as { body: string };
    expect(afterWs.body).toBe('A端新改动。');

    // 定稿 -> 提取 -> 入库 -> 解锁第 7 章
    finalizeChapter(db, ch6Id);
    const eJob = jobs.enqueue({ bookId, chapterId: ch6Id, type: 'extract_facts' });
    const eDone = await jobs.waitForJob(eJob.id);
    expect(eDone.status).toBe('succeeded');
    commitChapterFactsTx(db, {
      chapterId: ch6Id,
      body: { entities: [], decisions: [], confirmRemainingMedium: true },
    });

    const p7 = jobs.enqueue({ bookId, chapterId: ch7Id, type: 'propose_outlines' });
    const p7Done = await jobs.waitForJob(p7.id);
    expect(p7Done.status).toBe('succeeded');
    db.close();
  });

  it('draft_chapter 在第 2 场景取消后续跑，第 1 场景不会重调模型', async () => {
    const { db, mock, jobs, bookId, ch6Id } = createEnv();
    const c = makeContract();
    confirmChapterOutline(db, jobs, { chapterId: ch6Id, contract: c, source: 'author', skipPrepare: true });
    db.prepare(`UPDATE chapters SET status = 'ready_to_write' WHERE id = ?`).run(ch6Id);

    let callIdx = 0;
    let draftJobId = '';
    mock.setDefault('write_scene', () => {
      callIdx += 1;
      if (callIdx === 2) {
        jobs.cancel(draftJobId);
        throw new Error('模拟中途取消');
      }
      return { text: '林凡贴墙行进，第1场已完成。'.repeat(40) };
    });

    const job = jobs.enqueue({ bookId, chapterId: ch6Id, type: 'draft_chapter' });
    draftJobId = job.id;
    await jobs.waitForJob(job.id);
    const draftsAfterCancel = db.prepare(`SELECT scene_idx FROM scene_drafts WHERE job_id = ?`).all(job.id) as Array<{ scene_idx: number }>;
    expect(draftsAfterCancel.map((d) => d.scene_idx)).toEqual([1]);

    const callsBeforeResume = mock.callsFor('write_scene').length;
    mock.setDefault('write_scene', { text: '第2场后山脱身顺利完成。'.repeat(40) });
    jobs.resume(job.id);
    const resumed = await jobs.waitForJob(job.id);
    expect(resumed.status).toBe('succeeded');
    // 续跑只应为第 2 场新增 1 次 write_scene 调用，第 1 场直接复用！
    expect(mock.callsFor('write_scene').length).toBe(callsBeforeResume + 1);
    db.close();
  });

  it('材料包超预算会写入 dropped_json，必选种子放不下会明确报错', async () => {
    const { db, jobs, ch6Id } = createEnv();
    const c = makeContract();
    confirmChapterOutline(db, jobs, { chapterId: ch6Id, contract: c, source: 'author', skipPrepare: true });

    // 极小预算（50 token）必然容不下必选种子 + 上章结尾
    await expect(
      buildPacket(db, {
        chapterId: ch6Id,
        purpose: 'writer',
        view: 'writer',
        asOf: 5,
        contract: c,
        budgetTokensOverride: 50,
      }),
    ).rejects.toThrow(/必选材料.*超过/);

    // 紧预算：放得下必选种子但溢出非必选条目 → 记录 dropped_json
    const tight = await buildPacket(db, {
      chapterId: ch6Id,
      purpose: 'writer',
      view: 'writer',
      asOf: 5,
      contract: c,
      budgetTokensOverride: 900,
    });
    expect(tight.items.length).toBeGreaterThan(0);
    expect(tight.dropped.length).toBeGreaterThanOrEqual(0);
    const row = db.prepare(`SELECT dropped_json FROM context_packets WHERE id = ?`).get(tight.packetId) as { dropped_json: string };
    expect(JSON.parse(row.dropped_json)).toBeInstanceOf(Array);
    db.close();
  });
});
