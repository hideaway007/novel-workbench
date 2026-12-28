import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { openDatabase } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { upsertProvider, updateModelsSettings } from '../../src/server/db/settings.js';
import { createApp } from '../../src/server/http/app.js';
import { JobExecutor } from '../../src/server/jobs/executor.js';
import { LlmGateway } from '../../src/server/llm/gateway.js';
import { MockLlmController } from '../../src/server/llm/mock-model.js';
import { createSecretsStore } from '../../src/server/llm/secrets.js';

const CANARY_KEY = 'sk-canary-SECRET-9876543210';

describe('模型网关、修复循环、安全中间件与密钥零泄露', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  function setup(mode: 'native' | 'prompt') {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-llm-test-'));
    dirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'workbench.sqlite');
    const db = openDatabase(dbPath);
    runMigrations(db, tmpDir);
    const secrets = createSecretsStore(tmpDir);
    const mock = new MockLlmController();
    const logs: string[] = [];

    const gateway = new LlmGateway({
      db,
      secrets,
      modelResolver: (p, m) => mock.createModel(p.id, m),
      retryBaseDelayMs: 1,
      firstChunkTimeoutMs: 500,
      logger: (level, msg) => logs.push(`[${level}] ${msg}`),
    });

    upsertProvider(db, secrets, {
      id: 'mock-prov',
      label: '测试服务商',
      type: 'openai-compatible',
      baseURL: 'http://127.0.0.1:1/v1',
      apiKey: CANARY_KEY,
    });
    updateModelsSettings(db, {
      applyToAllCore: {
        providerId: 'mock-prov',
        model: 'mock-v1',
        contextWindow: 32000,
        maxOutputTokens: 2000,
        temperature: null,
        structuredMode: mode,
        priceInputPerM: null,
        priceOutputPerM: null,
      },
    });

    const jobs = new JobExecutor({ db, redact: (s) => secrets.redact(s) });
    const app = createApp({
      db,
      dataDir: tmpDir,
      dbPath,
      runtime: 'web',
      version: '0.1.0',
      secrets,
      gateway,
      jobs,
      webDistDir: null,
    });

    return { tmpDir, db, secrets, mock, logs, gateway, app };
  }

  for (const mode of ['native', 'prompt'] as const) {
    it(`[${mode}] 第一次返回错误结构时自动修复成功，连续三次错误返回 MODEL_BAD_OUTPUT`, async () => {
      const { db, mock, gateway } = setup(mode);
      const schema = z.object({
        resolved: z.boolean(),
        sources: z.array(z.object({ source: z.string(), quote: z.string() })),
        newParagraph: z.string(),
        question: z.string(),
        options: z.array(z.string()),
      });

      // 场景 A：第 1 次缺字段，第 2 次修复成功
      mock.enqueue(
        'gap_check',
        { json: { wrongField: 123 } },
        { json: { resolved: true, sources: [{ source: 'S1', quote: '原句' }], why: '已明确' } },
      );
      const gapSchema = z.object({
        resolved: z.boolean(),
        sources: z.array(z.object({ source: z.string(), quote: z.string() })),
        why: z.string(),
      });
      const okRes = await gateway.callObject({
        role: 'checker',
        promptId: 'gap_check',
        vars: { question: '是谁？', evidence: '原句' },
        schema: gapSchema,
      });
      expect(okRes.resolved).toBe(true);
      const repairedRow = db.prepare(`SELECT status FROM llm_calls ORDER BY rowid DESC LIMIT 1`).get() as {
        status: string;
      };
      expect(repairedRow.status).toBe('repaired');

      // 场景 B：连续 3 次返回错误结构 => 抛出 MODEL_BAD_OUTPUT
      mock.enqueue(
        'resolve_marker',
        { text: '完全不是JSON' },
        { json: { broken: true } },
        { json: { resolved: 'not-a-bool' } },
      );
      await expect(
        gateway.callObject({
          role: 'checker',
          promptId: 'resolve_marker',
          vars: { paragraph: '段落', evidence: '证据' },
          schema,
        }),
      ).rejects.toMatchObject({ code: 'MODEL_BAD_OUTPUT' });

      const failedRow = db
        .prepare(`SELECT status, error_code FROM llm_calls ORDER BY rowid DESC LIMIT 1`)
        .get() as { status: string; error_code: string };
      expect(failedRow.status).toBe('failed');
      expect(failedRow.error_code).toBe('MODEL_BAD_OUTPUT');
      db.close();
    });
  }

  it('密钥零泄露：secrets.json 权限为 0600，接口/日志/数据库均搜不到假密钥', async () => {
    const { db, secrets, mock, logs, gateway, app } = setup('prompt');

    // 1. 文件权限为 0600
    const modeBits = fs.statSync(secrets.getFilePath()).mode & 0o777;
    expect(modeBits).toBe(0o600);

    // 2. 触发一次把密钥混进报错文本的异常与一次正常回复
    mock.enqueue('write_scene', { error: Object.assign(new Error(`401 bad key ${CANARY_KEY}`), { statusCode: 401 }) });
    await expect(
      gateway.callText({
        role: 'writer',
        promptId: 'write_scene',
        vars: {
          scene_chars: '800',
          writer_packet: '材料',
          writer_contract: '细纲',
          written_scenes: '',
          scene: '场景一',
        },
      }),
    ).rejects.toMatchObject({ code: 'MODEL_AUTH' });

    mock.enqueue('write_scene', `正文不小心带出 ${CANARY_KEY}`);
    await gateway.callText({
      role: 'writer',
      promptId: 'write_scene',
      vars: {
        scene_chars: '800',
        writer_packet: '材料',
        writer_contract: '细纲',
        written_scenes: '',
        scene: '场景一',
      },
    });

    // 3. 检查全部接口返回值
    for (const url of [
      '/api/system/status',
      '/api/settings/providers',
      '/api/settings/models',
      '/api/settings/backups',
      '/api/jobs',
    ]) {
      const res = await app.request(`http://127.0.0.1:3456${url}`, {
        headers: { Host: '127.0.0.1:3456' },
      });
      const text = await res.text();
      expect(text).not.toContain(CANARY_KEY);
    }

    // 4. 检查日志
    expect(logs.join('\n')).not.toContain(CANARY_KEY);

    // 5. 扫描 SQLite 所有表所有字段
    const tables = db
      .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'chunk_fts'`)
      .all() as Array<{ name: string }>;
    for (const { name } of tables) {
      const rows = db.prepare(`SELECT * FROM ${name}`).all();
      expect(JSON.stringify(rows), `表 ${name} 不应包含密钥`).not.toContain(CANARY_KEY);
    }
    db.close();
  });

  it('429 自动重试后成功，非本机 Host 与跨站 Origin 被拦截为 403', async () => {
    const { db, mock, gateway, app } = setup('native');

    mock.enqueue(
      'write_scene',
      { error: Object.assign(new Error('rate limit'), { statusCode: 429 }) },
      { text: '重试后的正文。' },
    );
    const out = await gateway.callText({
      role: 'writer',
      promptId: 'write_scene',
      vars: {
        scene_chars: '800',
        writer_packet: '材料',
        writer_contract: '细纲',
        written_scenes: '',
        scene: '场景一',
      },
    });
    expect(out).toBe('重试后的正文。');

    const badHost = await app.request('http://evil.example.com/api/system/status', {
      headers: { Host: 'evil.example.com' },
    });
    expect(badHost.status).toBe(403);

    const badOrigin = await app.request('http://127.0.0.1:3456/api/settings/backups', {
      method: 'POST',
      headers: { Host: '127.0.0.1:3456', Origin: 'https://evil.example.com' },
    });
    expect(badOrigin.status).toBe(403);

    db.close();
  });
});
