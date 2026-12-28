import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDb } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { createChapter } from '../../src/server/db/planning-repo.js';
import { importMiniBook, loadMiniBookFixture } from '../../src/server/db/seed-mini-book.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { createApp } from '../../src/server/http/app.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { confirmChapterOutline, registerChapterPlanningJobs } from '../../src/server/planning/propose-outlines.js';
import {
  computeEffectiveSceneTargets,
  pasteAuthorDraft,
  registerDraftChapterJob,
} from '../../src/server/writing/draft-job.js';
import type { ChapterContract } from '../../src/shared/contracts.js';
import { countChars } from '../../src/shared/text.js';

const tempDirs: string[] = [];

function createEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-wordcount-'));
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
  upsertProvider(db, secrets, {
    id: 'mock',
    label: '假模型',
    type: 'openai-compatible',
    baseURL: 'http://localhost',
    apiKey: 'sk-test',
  });
  updateModelsSettings(db, {
    applyToAllCore: {
      providerId: 'mock',
      model: 'mock-v1',
      contextWindow: 64000,
      maxOutputTokens: 8192,
      temperature: 0.7,
      structuredMode: 'native',
      priceInputPerM: null,
      priceOutputPerM: null,
    },
  });
  const jobs = new JobExecutor({ db });
  registerChapterPlanningJobs(jobs, gateway, () => db);
  registerDraftChapterJob(jobs, gateway, () => db);
  const app = createApp({
    db,
    dataDir: dir,
    dbPath,
    runtime: 'web',
    version: '0.1.0',
    secrets,
    gateway,
    jobs,
    webDistDir: null,
  });

  const fixturePath = path.resolve(process.cwd(), 'fixtures/mini-book.json');
  const fixture = loadMiniBookFixture(fixturePath);
  const { bookId } = importMiniBook(db, fixture);
  const unitId = (db.prepare(`SELECT id FROM units WHERE book_id = ? LIMIT 1`).get(bookId) as { id: string }).id;
  const ch6 = createChapter(db, { unitId, title: '长章实测', beat: '深入宗门查探', targetChars: 3000 }) as {
    id: string;
  };
  return { db, mock, jobs, app, bookId, ch6Id: ch6.id };
}

function makeShortContract(): ChapterContract {
  return {
    title: '长章实测',
    summary: '主角深入查探，遭遇两次阻拦后找到线索。',
    change: '拿到关键名册',
    price: '暴露了行踪',
    scenes: [
      {
        idx: 1,
        pov: { entity: 'E1', as: '' },
        location: '外门书库',
        characters: [{ entity: 'E1', as: '' }],
        goal: '翻找名册',
        conflict: '巡夜弟子逼近',
        turn: '藏进暗格偷听到对话',
        directives: ['多写感官与动作细节'],
        targetChars: 500, // 刻意偏短，验证会被自动放大到章节目标 3000 字
      },
    ],
    hook: { type: 'crisis', text: '门锁突然响了一声' },
    payoffs: ['reveal'],
    threads: [],
    entities: ['E1'],
    newEntities: [],
    expectedChanges: [],
    reveals: [],
    forbidden: [],
    authorNotes: '',
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('3000 字章节篇幅保障与一键扩写回归', () => {
  it('细纲给出的场次总字数过长时等比缩回章节预算', () => {
    const map = computeEffectiveSceneTargets([{idx: 1, targetChars: 2000}, {idx: 2, targetChars: 3000}], 3000);
    expect([...map.values()]).toEqual([1200, 1800]);
  });
  it('computeEffectiveSceneTargets 自动将偏短的场景预算等比放大至章节目标字数', () => {
    const map = computeEffectiveSceneTargets(
      [
        { idx: 1, targetChars: 400 },
        { idx: 2, targetChars: 600 },
      ],
      3000,
    );
    expect(map.get(1)).toBe(1200);
    expect(map.get(2)).toBe(1800);
  });

  it('真 AI 写作支持最多两轮无缝续写，把单场不足目标 80% 的正文拉满至约 3000 字', async () => {
    const { db, mock, jobs, app, bookId, ch6Id } = createEnv();

    confirmChapterOutline(db, jobs, {
      chapterId: ch6Id,
      contract: makeShortContract(),
      source: 'author',
      skipPrepare: true,
    });

    const chunk950 = '风声穿过长廊，林凡贴在冰凉的石柱后放轻呼吸，指尖压住袖口里微凉的玉佩。'.repeat(28);
    mock.enqueue('write_scene', { text: chunk950 });
    mock.enqueue('continue_scene', { text: chunk950 }, { text: chunk950 });

    const job = jobs.enqueue({ bookId, chapterId: ch6Id, type: 'draft_chapter' });
    const done = await jobs.waitForJob(job.id);
    expect(done.status).toBe('succeeded');

    // 验证 write_scene 拿到的目标字数已自动放大到 3000，且触发了 2 轮 continue_scene
    const writeCalls = mock.callsFor('write_scene');
    expect(writeCalls).toHaveLength(1);
    expect(writeCalls[0]!.instructions).toContain('3000');
    expect(mock.callsFor('continue_scene')).toHaveLength(2);

    const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(ch6Id) as { body: string };
    expect(countChars(ws.body)).toBeGreaterThanOrEqual(2500);

    // 验证真 AI 稿件的 desk 详情里 isDemoDraft 为 false
    const deskRes = await app.request(`/api/books/${encodeURIComponent(bookId)}/chapters/6/detail`, {
      headers: { Host: '127.0.0.1:3456' },
    });
    expect(deskRes.status).toBe(200);
    const deskJson = (await deskRes.json()) as { isDemoDraft: boolean };
    expect(deskJson.isDemoDraft).toBe(false);
  });

  it('POST /api/chapters/:id/expand 能流式扩写偏短正文并落盘为新版本', async () => {
    const { db, mock, jobs, app, ch6Id } = createEnv();
    pasteAuthorDraft(db, ch6Id, '林凡推开暗门，看见桌上摆着一盏未熄的油灯。');

    const extraBlock = '油灯灯芯啪地爆出一个灯花，把墙上那道旧剑痕照得纤毫毕现。林凡没有立刻上前，先用剑鞘挑开桌角垂下的半截账簿。'.repeat(22);
    mock.enqueue('continue_scene', { text: extraBlock }, { text: extraBlock });

    const res = await app.request(`/api/chapters/${encodeURIComponent(ch6Id)}/expand`, {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetChars: 3000 }),
    });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    const done = await jobs.waitForJob(jobId);
    expect(done.status).toBe('succeeded');

    const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(ch6Id) as { body: string };
    expect(countChars(ws.body)).toBeGreaterThanOrEqual(2000);
  });

  it('demo_draft_chapter 会在 desk 详情里诚实标记 isDemoDraft: true', async () => {
    const { jobs, app, bookId, ch6Id } = createEnv();
    const res = await app.request(`/api/chapters/${encodeURIComponent(ch6Id)}/demo-draft`, {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(202);
    const { jobId } = (await res.json()) as { jobId: string };
    await jobs.waitForJob(jobId);

    const deskRes = await app.request(`/api/books/${encodeURIComponent(bookId)}/chapters/6/detail`, {
      headers: { Host: '127.0.0.1:3456' },
    });
    const deskJson = (await deskRes.json()) as { isDemoDraft: boolean };
    expect(deskJson.isDemoDraft).toBe(true);
  });
});
