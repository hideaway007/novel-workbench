import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LanguageModelV3, LanguageModelV3StreamPart } from '@ai-sdk/provider';
import { openDatabase } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { updateModelsSettings, upsertProvider } from '../../src/server/db/settings.js';
import { createApp } from '../../src/server/http/app.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { PROVIDER_PRESETS } from '../../src/server/llm/presets.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';
import { registerMemoryExtractionJobs } from '../../src/server/memory/extract-job.js';
import { registerPostCommitJob } from '../../src/server/memory/post-commit-job.js';
import { registerWikiJob } from '../../src/server/memory/wiki.js';
import { registerChapterPlanningJobs } from '../../src/server/planning/propose-outlines.js';
import { registerDraftChapterJob } from '../../src/server/writing/draft-job.js';
import { registerCheckAndAutofixJobs } from '../../src/server/checks/engine.js';
import { computeFullreadSegmentBudget, packChapterSegments } from '../../src/shared/text.js';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createHarness(customModel?: LanguageModelV3) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-audit-'));
  tempDirs.push(dir);
  const dbPath = path.join(dir, 'workbench.sqlite');
  const db = openDatabase(dbPath);
  runMigrations(db, dir);
  const secrets = createSecretsStore(dir);
  const defaultModel: LanguageModelV3 = {
    specificationVersion: 'v3',
    provider: 'mock',
    modelId: 'mock',
    supportedUrls: {},
    doGenerate: async () => ({
      content: [{ type: 'text', text: '{}' }],
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } },
      warnings: [],
    }),
    doStream: async () => {
      throw new Error('unused');
    },
  };
  const model = customModel ?? defaultModel;
  const gateway = new LlmGateway({
    db,
    secrets,
    modelResolver: () => model,
    firstChunkTimeoutMs: 250,
    idleTimeoutMs: 250,
    retryBaseDelayMs: 5,
  });
  const jobs = new JobExecutor({ db, redact: (s) => secrets.redact(s) });
  registerMemoryExtractionJobs(jobs, gateway, () => db);
  registerWikiJob(jobs, gateway, () => db);
  registerPostCommitJob(jobs, gateway, () => db);
  registerChapterPlanningJobs(jobs, gateway, () => db);
  registerDraftChapterJob(jobs, gateway, () => db);
  registerCheckAndAutofixJobs(jobs, gateway, () => db);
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
  return { dir, db, secrets, gateway, jobs, app };
}

function configureSixRoles(db: ReturnType<typeof openDatabase>, secrets: ReturnType<typeof createSecretsStore>, contextWindow = 64000) {
  upsertProvider(db, secrets, {
    id: 'mock',
    label: 'Mock',
    type: 'openai-compatible',
    baseURL: 'https://mock.local/v1',
    apiKey: 'sk-test-key',
  });
  updateModelsSettings(db, {
    applyToAllCore: {
      providerId: 'mock',
      model: 'mock-model',
      contextWindow,
      maxOutputTokens: 8192,
      temperature: 0.7,
      structuredMode: 'prompt',
      priceInputPerM: 2,
      priceOutputPerM: 8,
    },
  });
}

async function seedSimpleBookWithChapters(
  app: ReturnType<typeof createApp>,
  chapterCount: number,
  bodyPerChapter?: string,
) {
  const req = (p: string, body?: unknown, method = 'POST') =>
    app.request(p, {
      method,
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  const bRes = await req('/api/books', { title: '测试长篇', genre: '武侠江湖', synopsis: '测试' });
  const { bookId } = (await bRes.json()) as { bookId: string };
  const vRes = await req('/api/volumes', { bookId, title: '第一卷' });
  const { volume } = (await vRes.json()) as { volume: { id: string } };
  const uRes = await req('/api/units', { volumeId: volume.id, title: '第一单元' });
  const { unit } = (await uRes.json()) as { unit: { id: string } };
  const chapterIds: string[] = [];
  for (let i = 1; i <= chapterCount; i++) {
    const cRes = await req('/api/chapters', { unitId: unit.id, title: `第${i}章` });
    const { chapter } = (await cRes.json()) as { chapter: { id: string } };
    chapterIds.push(chapter.id);
    if (bodyPerChapter && i < chapterCount) {
      await req(`/api/chapters/${chapter.id}/paste-draft`, { body: bodyPerChapter });
      await req(`/api/chapters/${chapter.id}/finalize`, {});
      await req(`/api/chapters/${chapter.id}/commit`, { entities: [], decisions: [], confirmRemainingMedium: true });
    }
  }
  return { bookId, chapterIds };
}

describe('Claude 审计缺陷回归验证（全部核心项）', () => {
  it('#6 预设模型不再包含已停用的 deepseek-chat 或 claude-sonnet-4-20250514', () => {
    for (const preset of PROVIDER_PRESETS) {
      expect(preset.recommendedModel).not.toBe('deepseek-chat');
      expect(preset.recommendedModel).not.toBe('claude-sonnet-4-20250514');
      expect(preset.recommendedModel).not.toBe('anthropic/claude-sonnet-4');
    }
    const ds = PROVIDER_PRESETS.find((p) => p.id === 'deepseek');
    expect(ds?.recommendedModel).toBe('deepseek-flash');
    expect((ds?.contextWindow ?? 0) >= 128000).toBe(true);
  });

  it('#4 流式生成只要持续出字，总耗时超过首字超时也不会被中途掐断', async () => {
    const slowStreamModel: LanguageModelV3 = {
      specificationVersion: 'v3',
      provider: 'mock-slow',
      modelId: 'slow-writer',
      supportedUrls: {},
      doGenerate: async () => ({
        content: [{ type: 'text', text: 'ok' }],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } },
        warnings: [],
      }),
      doStream: async () => {
        const chunks = ['第一段雨落青瓦。', '第二段断剑轻鸣。', '第三段灯火摇曳。', '第四段掌门敲门。'];
        const stream = new ReadableStream<LanguageModelV3StreamPart>({
          async start(controller) {
            controller.enqueue({ type: 'stream-start', warnings: [] });
            controller.enqueue({ type: 'text-start', id: 't1' });
            for (const c of chunks) {
              await new Promise((r) => setTimeout(r, 80)); // 4 * 80 = 320ms > firstChunkTimeoutMs (150ms)
              controller.enqueue({ type: 'text-delta', id: 't1', delta: c });
            }
            controller.enqueue({ type: 'text-end', id: 't1' });
            controller.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 40, text: 40, reasoning: 0 } },
            });
            controller.close();
          },
        });
        return { stream };
      },
    };

    const h = createHarness(slowStreamModel);
    const shortGateway = new LlmGateway({
      db: h.db,
      secrets: h.secrets,
      modelResolver: () => slowStreamModel,
      firstChunkTimeoutMs: 150,
      idleTimeoutMs: 180,
      retryBaseDelayMs: 5,
    });
    configureSixRoles(h.db, h.secrets);

    const deltas: string[] = [];
    const text = await shortGateway.callText({
      role: 'writer',
      promptId: 'write_scene',
      vars: {
        scene_chars: '1500',
        writer_packet: '无',
        writer_contract: '写一场雨夜戏',
        written_scenes: '无',
        scene: '第一场景',
      },
      onDelta: (d) => deltas.push(d),
    });
    expect(deltas.length).toBe(4);
    expect(text).toContain('第四段掌门敲门。');
    h.db.close();
  });

  it('#5 写到第 16 章的关键章全书精读在 64K 窗口下自动分段，不会超出窗口上限', () => {
    const body3000 = '陆沉握着断剑站在青石台阶上，雨点砸在瓦片上沙沙作响。'.repeat(120); // ~3000 chars -> ~4500 tokens/ch
    const chapters = Array.from({ length: 15 }, (_, i) => ({
      seq: i + 1,
      title: `第${i + 1}章`,
      body: body3000,
    }));
    const budget = computeFullreadSegmentBudget({
      contextWindow: 64000,
      maxOutputTokens: 8192,
      targetTokens: 2500,
    });
    const segments = packChapterSegments(chapters, budget, 20);
    // 15 章 * ~4500 tokens ≈ 67500 tokens，原硬编码 20 章一段必炸，现在必拆成 >= 2 段且每段均 <= budget
    expect(segments.length).toBeGreaterThanOrEqual(2);
    for (const seg of segments) {
      expect(seg.estTokens).toBeLessThanOrEqual(budget);
    }
    expect(segments.reduce((acc, s) => acc + s.chapters.length, 0)).toBe(15);
  });

  it('#1 #2 #3 未配模型粘贴定稿不卡死；AI 失败暴露 lastFailedJob 且 skip-extract 可逃生', async () => {
    const authFailModel: LanguageModelV3 = {
      specificationVersion: 'v3',
      provider: 'bad-auth',
      modelId: 'bad',
      supportedUrls: {},
      doGenerate: async () => {
        const err = new Error('Invalid API key') as Error & { statusCode: number };
        err.statusCode = 401;
        throw err;
      },
      doStream: async () => {
        throw new Error('Unauthorized');
      },
    };

    const h = createHarness(authFailModel);
    const { bookId, chapterIds } = await seedSimpleBookWithChapters(h.app, 2);

    // A. 未配模型时粘贴正文 + 附带最新改动 body 立刻定稿 -> 不丢字且直接进入 facts_review（不卡死）
    const ch1 = chapterIds[0]!;
    await h.app.request(`/api/chapters/${ch1}/paste-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ body: '初始正文。' }),
    });
    const finRes = await h.app.request(`/api/chapters/${ch1}/finalize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ body: '最后半秒刚改好的正文！', version: 1 }),
    });
    expect(finRes.status).toBe(202);
    const desk1 = (await (
      await h.app.request(`/api/books/${bookId}/chapters/1/detail`, { headers: { Host: '127.0.0.1:3456' } })
    ).json()) as { chapter: { status: string }; finalRevision: { body: string } };
    expect(desk1.chapter.status).toBe('facts_review');
    expect(desk1.finalRevision.body).toBe('最后半秒刚改好的正文！');

    // 入库第 1 章，解锁第 2 章
    await h.app.request(`/api/chapters/${ch1}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ entities: [], decisions: [], confirmRemainingMedium: true }),
    });

    // B. 配了错误密钥 -> 第 2 章粘贴定稿后 extract_facts 异步失败 -> desk 暴露 lastFailedJob 且 skip-extract 可逃生
    configureSixRoles(h.db, h.secrets);
    const ch2 = chapterIds[1]!;
    await h.app.request(`/api/chapters/${ch2}/paste-draft`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ body: '第二章正文。' }),
    });
    const fin2 = (await (
      await h.app.request(`/api/chapters/${ch2}/finalize`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
        body: JSON.stringify({}),
      })
    ).json()) as { jobId: string };
    await h.jobs.waitForJob(fin2.jobId);

    const desk2 = (await (
      await h.app.request(`/api/books/${bookId}/chapters/2/detail`, { headers: { Host: '127.0.0.1:3456' } })
    ).json()) as {
      chapter: { status: string };
      lastFailedJob: { type: string; errorCode: string; errorMessage: string } | null;
    };
    expect(desk2.chapter.status).toBe('finalized');
    expect(desk2.lastFailedJob).not.toBeNull();
    expect(desk2.lastFailedJob?.errorCode).toBe('MODEL_AUTH');

    const skipRes = await h.app.request(`/api/chapters/${ch2}/skip-extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
    });
    expect(skipRes.status).toBe(200);
    const desk2After = (await (
      await h.app.request(`/api/books/${bookId}/chapters/2/detail`, { headers: { Host: '127.0.0.1:3456' } })
    ).json()) as { chapter: { status: string } };
    expect(desk2After.chapter.status).toBe('facts_review');
    h.db.close();
  });

  it('#7 #8 #12 #16 选区改写传入真实要求、恢复旧版本自动存快照、示例稿不伪造 C08 且界面偏好落盘 SQLite', async () => {
    let seenPrompt = '';
    const captureModel: LanguageModelV3 = {
      specificationVersion: 'v3',
      provider: 'capture',
      modelId: 'capture',
      supportedUrls: {},
      doGenerate: async (opts) => {
        seenPrompt = JSON.stringify(opts.prompt);
        return {
          content: [{ type: 'text', text: JSON.stringify({ options: [{ text: '大雨倾盆，陆沉收剑入鞘。', note: '已改成下雨天' }] }) }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: { inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 20, text: 20, reasoning: 0 } },
          warnings: [],
        };
      },
      doStream: async () => {
        throw new Error('unused');
      },
    };

    const h = createHarness(captureModel);
    const { bookId, chapterIds } = await seedSimpleBookWithChapters(h.app, 2);
    const ch1 = chapterIds[0]!;

    // #12 示例稿不伪造 C08 检查通过
    const demoRes = (await (
      await h.app.request(`/api/chapters/${ch1}/demo-draft`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
        body: JSON.stringify({}),
      })
    ).json()) as { jobId: string };
    await h.jobs.waitForJob(demoRes.jobId);
    const deskDemo = (await (
      await h.app.request(`/api/books/${bookId}/chapters/1/detail`, { headers: { Host: '127.0.0.1:3456' } })
    ).json()) as { checkRuns: Array<{ checkId: string }>; revisions: Array<{ id: string; body: string }> };
    expect(deskDemo.checkRuns.map((c) => c.checkId)).not.toContain('C08');
    expect(deskDemo.checkRuns.map((c) => c.checkId)).toContain('C05');

    // #8 恢复旧版本前若工作区有未存快照的修改，自动先存一份快照不丢字
    await h.app.request(`/api/chapters/${ch1}/workspace`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ body: '这段刚刚手动改完但还没来得及存版本！', version: 1 }),
    });
    const oldRevId = deskDemo.revisions[deskDemo.revisions.length - 1]!.id;
    const restoreRes = (await (
      await h.app.request(`/api/chapters/${ch1}/revisions/${oldRevId}/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      })
    ).json()) as { autoSavedSnapshot: { id: string; revNo: number } | null };
    expect(restoreRes.autoSavedSnapshot).not.toBeNull();
    const allRevs = (await (
      await h.app.request(`/api/chapters/${ch1}/revisions`, { headers: { Host: '127.0.0.1:3456' } })
    ).json()) as { revisions: Array<{ body: string }> };
    expect(allRevs.revisions.some((r) => r.body.includes('这段刚刚手动改完但还没来得及存版本！'))).toBe(true);

    // #7 选区改写确实把用户写的「改成下雨天」发给了模型
    configureSixRoles(h.db, h.secrets);
    const rwRes = await h.app.request(`/api/chapters/${ch1}/rewrite`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ selection: '天色晴朗。', instruction: '改成下雨天', count: 1 }),
    });
    expect(rwRes.status).toBe(200);
    expect(seenPrompt).toContain('改成下雨天');

    // #16 界面主题与字号存入 SQLite app_settings
    const putPrefs = await h.app.request('/api/settings/ui-prefs', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Host: '127.0.0.1:3456' },
      body: JSON.stringify({ theme: 'dark', fontSize: 21 }),
    });
    expect(putPrefs.status).toBe(200);
    const getPrefs = (await (
      await h.app.request('/api/settings/ui-prefs', { headers: { Host: '127.0.0.1:3456' } })
    ).json()) as { prefs: { theme: string; fontSize: number } };
    expect(getPrefs.prefs.theme).toBe('dark');
    expect(getPrefs.prefs.fontSize).toBe(21);

    h.db.close();
  });
});
