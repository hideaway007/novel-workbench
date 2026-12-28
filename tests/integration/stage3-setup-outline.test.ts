import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import {
  acceptChapterBeats,
  acceptSetupConcepts,
  acceptSetupOutline,
  acceptSetupStyle,
  acceptSetupWorld,
  acceptUnitPlans,
  createBook,
  createChapter,
  createUnit,
  createVolume,
  deletePlannedChapter,
  getBookOutlineTree,
  reorderChapters,
  undoLastEdit,
  updateChapterPlan,
  validateWorldSetup,
} from '../../src/server/db/planning-repo.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { queryKnowledgeMatrix, queryStatesAuthor, queryStatesWriter } from '../../src/server/memory/queries.js';
import { getLatestStepOutput, registerSetupPlanningJobs } from '../../src/server/planning/setup.js';

const tempDirs: string[] = [];

function createTestEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-stage3-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'workbench.db');
  const db: SqliteDb = openDatabase(dbPath);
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
  registerSetupPlanningJobs(jobs, gateway, () => db);
  return { db, mock, jobs, dir };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('阶段 3：开书向导与三级大纲', () => {
  it('不调用 AI 纯手工即可完整开书并进入待写状态', () => {
    const { db, mock } = createTestEnv();
    const { id: bookId } = createBook(db, { title: '山海余烬', genre: '玄幻' });
    acceptSetupConcepts(db, bookId, {
      concept: {
        title: '山海余烬',
        logline: '被废除宗籍的少年在边城追查父辈旧案。',
        protagonist: '陆沉',
        desire: '查清灭门真相',
        coreConflict: '边城宗门联手掩盖旧案',
        engine: '每卷揭开一层旧案参与者',
        differentiators: ['低魔写实', '重因果代价'],
        risks: ['前期节奏偏慢'],
      },
    });
    acceptSetupWorld(db, bookId, {
      premise: '边城宗门联手害死了陆沉父亲。',
      endingDirection: '陆沉公开旧案并重组边城秩序。',
      powerSystem: {
        name: '修行境界',
        levels: [
          { name: '炼气', meaning: '入门' },
          { name: '筑基', meaning: '小成' },
        ],
      },
      rules: [{ category: '功法', text: '越阶动用禁术必伤心脉', boundary: '无代价越阶', cost: '折寿', authorOnly: false }],
      entities: [
        {
          key: 'lu',
          type: 'character',
          name: '陆沉',
          tier: 'core',
          aliases: ['阿沉'],
          secretAliases: [],
          profile: null,
          description: '主角',
          secretNotes: '',
        },
        {
          key: 'gu',
          type: 'character',
          name: '顾长风',
          tier: 'core',
          aliases: ['顾执事'],
          secretAliases: ['灰衣人'],
          profile: null,
          description: '边城执事',
          secretNotes: '灭门当夜的灰衣人',
        },
      ],
      initialStates: [
        { entityKey: 'lu', attribute: 'realm', slot: '', value: '炼气', valueNum: null, objectKey: null, authorOnly: false },
        { entityKey: 'gu', attribute: 'location', slot: '', value: '执法堂', valueNum: null, objectKey: null, authorOnly: true },
      ],
      relations: [{ fromKey: 'lu', toKey: 'gu', attribute: 'trust', value: '信任', score: 2, authorOnly: false }],
      secrets: [], // 测试手工提交漏填秘密时自动补建秘密命题以保 CHECK 约束
    });
    acceptSetupStyle(db, bookId, { styleGuide: '短句为主，多用动作和环境留白。' });
    const vol = createVolume(db, { bookId, title: '第一卷 边城疑云' }) as { id: string };
    const unit = createUnit(db, { volumeId: vol.id, title: '第一单元 失窃名册' }) as { id: string };
    createChapter(db, { unitId: unit.id, title: '雨夜归来', beat: '陆沉回到边城' });
    createChapter(db, { unitId: unit.id, title: '旧堂名册', beat: '发现缺失页' });
    createChapter(db, { unitId: unit.id, title: '灰衣现身', beat: '遭遇伏击' });
    createChapter(db, { unitId: unit.id, title: '残灯问心', beat: '追问执事' });

    const tree = getBookOutlineTree(db, bookId);
    expect(mock.calls).toHaveLength(0);
    expect(tree.volumes[0]!.units[0]!.chapters).toHaveLength(4);
    expect(tree.volumes[0]!.units[0]!.chapters[0]!.isKey).toBe(true);
    expect(tree.volumes[0]!.units[0]!.chapters[2]!.isKey).toBe(true);
    expect(tree.volumes[0]!.units[0]!.chapters[3]!.isKey).toBe(false);

    // 验证隐藏称呼自动补建了 secret proposition
    const aliasRow = db
      .prepare(`SELECT is_secret, proposition_id FROM entity_aliases WHERE book_id = ? AND alias = '灰衣人'`)
      .get(bookId) as { is_secret: number; proposition_id: string | null };
    expect(aliasRow.is_secret).toBe(1);
    expect(aliasRow.proposition_id).toBeTruthy();

    // 验证 authorOnly 写入账本：作者可见执法堂，写手不可见
    const authorStates = queryStatesAuthor(db, bookId, 0);
    const writerStates = queryStatesWriter(db, bookId, 0);
    expect(authorStates.some((s) => s.value_text === '执法堂')).toBe(true);
    expect(writerStates.some((s) => s.value_text === '执法堂')).toBe(false);
    db.close();
  });

  it('假模型完整跑通四步开书向导与大纲三段生成/接受，验证 seq=0 状态、知情与伏笔', async () => {
    const { db, mock, jobs } = createTestEnv();
    const { id: bookId } = createBook(db, { title: '未定书名' });

    mock.enqueue('setup_concepts', {
      json: {
        concepts: [
          {
            title: '青灯录',
            logline: '守灯人发现镇魂灯每熄一盏便少一段记忆。',
            protagonist: '周砚',
            desire: '保住妹妹的记忆',
            coreConflict: '守灯规矩与私情冲突',
            engine: '每卷熄灯事件升级',
            differentiators: ['悬疑志怪', '规则怪谈味'],
            risks: ['需要控节奏'],
          },
          {
            title: '寒铁行',
            logline: '铁匠铺学徒继承断剑残谱。',
            protagonist: '陈默',
            desire: '重铸师父遗剑',
            coreConflict: '名门争夺',
            engine: '试炼递增',
            differentiators: ['器修', '群像'],
            risks: ['开篇常见'],
          },
          {
            title: '旧街当铺',
            logline: '典当遗憾的旧街夜铺。',
            protagonist: '林岚',
            desire: '赎回丢失的一年',
            coreConflict: '每笔交易有隐情',
            engine: '单元故事',
            differentiators: ['都市奇幻', '强情绪'],
            risks: ['主线易松散'],
          },
        ],
      },
    });
    const j1 = jobs.enqueue({ bookId, type: 'setup_concepts', params: { idea: '守灯悬疑' } });
    await jobs.waitForJob(j1.id);
    const out1 = getLatestStepOutput(db, bookId, 'setup_concepts')!.output as { concepts: Array<{ title: string; logline: string; protagonist: string; desire: string; coreConflict: string; engine: string; differentiators: string[]; risks: string[] }> };
    acceptSetupConcepts(db, bookId, { concept: out1.concepts[0]! });

    // 校验隐藏称呼缺少 revealsAlias 会被 validateWorldSetup 拦截
    const badWorld = {
      premise: '镇魂灯其实封着旧案真相。',
      endingDirection: '揭开守灯阁黑幕。',
      powerSystem: { name: '灯阶', levels: [{ name: '初明', meaning: '见鬼' }] },
      rules: [{ category: '灯规', text: '子夜不得添油', boundary: '擅自添油', cost: '失忆', authorOnly: false }],
      entities: [
        {
          key: 'zhou',
          type: 'character' as const,
          name: '周砚',
          tier: 'core' as const,
          aliases: ['周小哥'],
          secretAliases: [],
          profile: null,
          description: '守灯人',
          secretNotes: '',
        },
        {
          key: 'shen',
          type: 'character' as const,
          name: '沈阁老',
          tier: 'core' as const,
          aliases: ['阁老'],
          secretAliases: ['提灯客'],
          profile: null,
          description: '阁主',
          secretNotes: '就是提灯客',
        },
      ],
      initialStates: [{ entityKey: 'zhou', attribute: 'realm', slot: '', value: '初明', valueNum: null, objectKey: null, authorOnly: false }],
      relations: [{ fromKey: 'zhou', toKey: 'shen', attribute: 'trust' as const, value: '敬畏', score: 2, authorOnly: false }],
      secrets: [],
    };
    expect(validateWorldSetup(badWorld).ok).toBe(false);

    const goodWorld = {
      ...badWorld,
      secrets: [
        {
          text: '沈阁老就是子夜提灯客',
          truth: 'true' as const,
          topicKeys: ['shen'],
          knownByKeys: ['shen'],
          revealsAlias: { entityKey: 'shen', alias: '提灯客' },
        },
      ],
    };
    mock.enqueue('setup_world', { json: goodWorld });
    const j2 = jobs.enqueue({ bookId, type: 'setup_world' });
    await jobs.waitForJob(j2.id);
    acceptSetupWorld(db, bookId, goodWorld);

    // 验证 seq=0 秘密知情记录已写入且 author_only=1
    const km = queryKnowledgeMatrix(db, bookId, 0, 'author');
    expect(km.rows).toHaveLength(1);
    const shenId = (db.prepare(`SELECT id FROM entities WHERE book_id = ? AND name = '沈阁老'`).get(bookId) as { id: string }).id;
    expect(km.rows[0]!.holders[shenId]?.stance).toBe('knows');

    acceptSetupStyle(db, bookId, { styleGuide: '冷静克制，重细节描写。' });

    mock.enqueue('setup_outline', {
      json: {
        volumes: [{ title: '第一卷 守灯夜', goal: '守住七盏灯', gainLoss: '得线索失信任', endState: '灯灭三盏' }],
        plotlines: [{ title: '查明提灯客', kind: 'mystery', description: '追查提灯客身份', secretNotes: '就是沈阁老' }],
        threads: [{ type: 'foreshadow', title: '残油灯芯', description: '灯芯刻有旧姓', secretAnswer: '周父所留', importance: 3, plantInVolume: 1, resolveInVolume: 1 }],
      },
    });
    const j4a = jobs.enqueue({ bookId, type: 'setup_outline' });
    await jobs.waitForJob(j4a.id);
    const out4a = getLatestStepOutput(db, bookId, 'setup_outline')!.output as Parameters<typeof acceptSetupOutline>[2];
    const { volumeIds } = acceptSetupOutline(db, bookId, out4a);

    mock.enqueue('plan_units', {
      json: {
        units: [
          {
            title: '子夜失灯',
            goal: '找回第一盏失灯',
            obstacle: '坊间封口',
            climax: '古巷截击',
            outcome: '夺回灯盏发现刻字',
            estChapters: 5,
            payoffPlan: [{ position: '第3章', type: 'reveal', text: '发现刻字' }],
            plantThreads: ['F1'],
            resolveThreads: ['F1'],
            newThreads: [],
          },
        ],
      },
    });
    const j4b = jobs.enqueue({ bookId, type: 'plan_units', params: { volumeId: volumeIds[0] } });
    const j4bDone = await jobs.waitForJob(j4b.id);
    expect(j4bDone.errorMessage).toBeNull();
    expect(j4bDone.status).toBe('succeeded');
    const out4b = getLatestStepOutput(db, bookId, 'plan_units')!.output as Parameters<typeof acceptUnitPlans>[2];
    const { unitIds } = acceptUnitPlans(db, volumeIds[0]!, out4b);

    mock.enqueue('plan_beats', {
      json: {
        chapters: [
          { title: '熄灯', beat: '第一盏灯熄灭', isKey: false },
          { title: '旧芯', beat: '发现奇怪灯芯', isKey: false },
          { title: '夜巷', beat: '遇上提灯客', isKey: false },
          { title: '封口', beat: '街坊闭口不谈', isKey: false },
        ],
      },
    });
    const j4c = jobs.enqueue({ bookId, type: 'plan_beats', params: { unitId: unitIds[0] } });
    await jobs.waitForJob(j4c.id);
    const out4c = getLatestStepOutput(db, bookId, 'plan_beats')!.output as Parameters<typeof acceptChapterBeats>[2];
    const beatRes = acceptChapterBeats(db, unitIds[0]!, out4c);

    expect(beatRes.firstSeq).toBe(1);
    expect(beatRes.lastSeq).toBe(4);
    const threadRow = db.prepare(`SELECT due_from_seq, due_to_seq FROM threads WHERE book_id = ? AND code = 'F1'`).get(bookId) as { due_from_seq: number; due_to_seq: number };
    expect(threadRow.due_from_seq).toBe(1);
    expect(threadRow.due_to_seq).toBe(4);
    db.close();
  });

  it('已开始章节禁止调序/删除/重跑向导，未开始章节支持调序与撤销', () => {
    const { db } = createTestEnv();
    const { id: bookId } = createBook(db, { title: '调序测试书' });
    const vol = createVolume(db, { bookId, title: '第一卷' }) as { id: string };
    const unit = createUnit(db, { volumeId: vol.id, title: '第一单元' }) as { id: string };
    const c1 = createChapter(db, { unitId: unit.id, title: '甲' }) as { id: string };
    const c2 = createChapter(db, { unitId: unit.id, title: '乙' }) as { id: string };
    const c3 = createChapter(db, { unitId: unit.id, title: '丙' }) as { id: string };

    // 未开始时可以调序并撤销
    reorderChapters(db, bookId, [c1.id, c3.id, c2.id]);
    expect(getBookOutlineTree(db, bookId).volumes[0]!.units[0]!.chapters.map((c) => (c as unknown as { title: string }).title)).toEqual(['甲', '丙', '乙']);
    expect(undoLastEdit(db, bookId).ok).toBe(true);
    expect(getBookOutlineTree(db, bookId).volumes[0]!.units[0]!.chapters.map((c) => (c as unknown as { title: string }).title)).toEqual(['甲', '乙', '丙']);

    // 更新标题并撤销
    updateChapterPlan(db, c2.id, { title: '乙改' });
    expect(undoLastEdit(db, bookId).ok).toBe(true);
    expect((getBookOutlineTree(db, bookId).volumes[0]!.units[0]!.chapters[1] as unknown as { title: string }).title).toBe('乙');

    // 将第 1 章改为已开始（outline_ready）
    db.prepare(`UPDATE chapters SET status = 'outline_ready' WHERE id = ?`).run(c1.id);

    // 锁定第 1 章序号后，移动第 1 章必须报错
    expect(() => reorderChapters(db, bookId, [c2.id, c1.id, c3.id])).toThrow(/锁定|开始写作/);
    // 删除已开始章节必须报错
    expect(() => deletePlannedChapter(db, c1.id)).toThrow(/开始写作/);
    // 重跑开书向导必须报错
    expect(() => acceptSetupStyle(db, bookId, { styleGuide: '改文风' })).toThrow(/开始写作/);
    // 第 1 章序号不变时，后面未开始的第 2、3 章仍可互换
    reorderChapters(db, bookId, [c1.id, c3.id, c2.id]);
    expect(getBookOutlineTree(db, bookId).volumes[0]!.units[0]!.chapters.map((c) => (c as unknown as { title: string }).title)).toEqual(['甲', '丙', '乙']);

    // 删除末尾未开始章节成功
    deletePlannedChapter(db, c2.id);
    expect(getBookOutlineTree(db, bookId).volumes[0]!.units[0]!.chapters).toHaveLength(2);
    db.close();
  });
});
