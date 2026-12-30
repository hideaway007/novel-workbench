import fs from 'node:fs';
import path from 'node:path';
import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import {
  ModelsUpdateBody,
  ProviderUpsertBody,
  ReadingPreferences,
  TestModelBody,
  type SystemStatus,
} from '../../shared/api-types.js';
import type { JobEvent } from '../../shared/contracts.js';
import { createBackup, listBackups } from '../db/backup.js';
import { listBooks } from '../db/books.js';
import type { SqliteDb } from '../db/connection.js';
import { resolveWebDistDir } from '../db/paths.js';
import {
  deleteProvider,
  getCoreRolesStatus,
  getModelsSettings,
  getUiPrefs,
  listProvidersPublic,
  listStoredProviders,
  updateModelsSettings,
  updateUiPrefs,
  upsertProvider,
} from '../db/settings.js';
import { AppError, isAppError } from '../errors.js';
import { toJobSummary, type JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { PROVIDER_PRESETS } from '../llm/presets.js';
import type { SecretsStore } from '../llm/secrets.js';
import {community} from '../community/app.js';
import {registerMedia} from './media-routes.js';
import { registerLabRoutes } from './lab-routes.js';
import { registerStudioRoutes } from './studio-routes.js';
import { registerAssistRoutes } from './assist-routes.js';
import { registerAgentBridgeRoutes } from './agent-bridge-routes.js';
import { registerCheckRoutes } from './check-routes.js';
import { registerMemoryRoutes } from './memory-routes.js';
import { registerPlanningRoutes } from './planning-routes.js';
import { registerStage6Routes } from './stage6-routes.js';
import { localSecurityMiddleware } from './security.js';
import { registerWritingRoutes } from './writing-routes.js';

export interface AppDependencies {
  db: SqliteDb;
  dataDir: string;
  dbPath: string;
  runtime: 'web' | 'desktop';
  version: string;
  secrets: SecretsStore;
  gateway: LlmGateway;
  jobs: JobExecutor;
  webDistDir?: string | null;
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

export function createApp(deps: AppDependencies): Hono {
  const app = new Hono();
  const webDistDir = deps.webDistDir !== undefined ? deps.webDistDir : resolveWebDistDir();

  app.use('*', localSecurityMiddleware);

  app.onError((err, c) => {
    if (err instanceof z.ZodError) {
      return c.json(
        {
          error: {
            code: 'VALIDATION',
            message: `请求参数校验失败：${err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('；')}`,
            details: err.issues,
          },
        },
        400,
      );
    }
    if (isAppError(err)) {
      const safeMessage = deps.secrets.redact(err.message);
      const safeDetails = err.details
        ? JSON.parse(deps.secrets.redact(JSON.stringify(err.details)))
        : null;
      return c.json(
        { error: { code: err.code, message: safeMessage, details: safeDetails } },
        err.status as 400 | 404 | 409 | 500 | 502,
      );
    }

    const safeMessage = deps.secrets.redact(err instanceof Error ? err.message : String(err));
    console.error('[server error]', safeMessage);
    return c.json(
      {
        error: {
          code: 'INTERNAL',
          message: `服务处理时出现未预期错误：${safeMessage}`,
          details: null,
        },
      },
      500,
    );
  });

  // ── 系统状态与书架 ──
  app.get('/api/system/status', (c) => {
    let dbSizeBytes = 0;
    try {
      dbSizeBytes = fs.statSync(deps.dbPath).size;
    } catch {
      dbSizeBytes = 0;
    }
    const backups = listBackups(deps.dataDir);
    const rolesStatus = getCoreRolesStatus(deps.db, deps.secrets);
    const interruptedCount = deps.jobs.listJobs({ status: ['interrupted'] }).length;
    const runningCount = deps.jobs.listJobs({ status: ['queued', 'running'] }).length;

    const writerCfg = getModelsSettings(deps.db).roles.writer;
    const writerProvider = writerCfg
      ? listStoredProviders(deps.db).find((p) => p.id === writerCfg.providerId) ?? null
      : null;

    const payload: SystemStatus = {
      appName: '叙事工坊',
      version: deps.version,
      runtime: deps.runtime,
      dataDir: deps.dataDir,
      dbPath: deps.dbPath,
      dbSizeBytes,
      backupCount: backups.length,
      latestBackupAt: backups[0]?.createdAt ?? null,
      coreRolesConfigured: rolesStatus.coreRolesConfigured,
      configuredRoleCount: rolesStatus.configuredRoleCount,
      writerModel: writerCfg?.model ?? null,
      writerProviderId: writerProvider?.id ?? null,
      writerProviderLabel: writerProvider?.label ?? null,
      writerProviderType: writerProvider?.type ?? null,
      activeBridgeAgent: deps.gateway.getAgentBridge().activeAgentName(),
      interruptedJobCount: interruptedCount,
      runningJobCount: runningCount,
    };
    return c.json(payload);
  });

  app.get('/api/books', (c) => {
    return c.json({ books: listBooks(deps.db) });
  });

  // ── 模型服务商与角色设置 ──
  app.get('/api/settings/provider-presets', (c) => {
    return c.json({ presets: PROVIDER_PRESETS });
  });

  app.get('/api/settings/providers', (c) => {
    return c.json({ providers: listProvidersPublic(deps.db, deps.secrets) });
  });

  app.put('/api/settings/providers', async (c) => {
    const raw = await c.req.json();
    const body = ProviderUpsertBody.parse(raw);
    const saved = upsertProvider(deps.db, deps.secrets, body);
    return c.json({ provider: saved });
  });

  app.delete('/api/settings/providers/:id', (c) => {
    deleteProvider(deps.db, deps.secrets, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.get('/api/settings/models', (c) => {
    return c.json(getModelsSettings(deps.db));
  });

  app.put('/api/settings/models', async (c) => {
    const raw = await c.req.json();
    const body = ModelsUpdateBody.parse(raw);
    const updated = updateModelsSettings(deps.db, body);
    return c.json(updated);
  });

  app.post('/api/settings/test', async (c) => {
    const raw = await c.req.json();
    const body = TestModelBody.parse(raw);
    const result = await deps.gateway.testConnection(body);
    return c.json(result);
  });

  // ── 界面阅读偏好持久化（存入 SQLite，避免桌面端更换本地端口后重置主题和字号） ──
  app.get('/api/settings/ui-prefs', (c) => {
    return c.json({ prefs: getUiPrefs(deps.db) });
  });

  app.put('/api/settings/ui-prefs', async (c) => {
    const raw = await c.req.json();
    const patch = ReadingPreferences.partial().parse(raw);
    const prefs = updateUiPrefs(deps.db, patch);
    return c.json({ prefs });
  });

  // ── 本地备份 ──
  app.get('/api/settings/backups', (c) => {
    return c.json({ backups: listBackups(deps.dataDir), dataDir: deps.dataDir });
  });

  app.post('/api/settings/backups', (c) => {
    const backup = createBackup(deps.db, deps.dataDir, 'manual');
    return c.json({ backup, backups: listBackups(deps.dataDir) }, 201);
  });

  // ── 任务系统与 SSE ──
  app.get('/api/jobs', (c) => {
    const bookId = c.req.query('bookId') || undefined;
    const statusParam = c.req.query('status');
    const statuses = statusParam
      ? (statusParam.split(',').filter(Boolean) as Array<
          'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted'
        >)
      : undefined;
    const jobs = deps.jobs.listJobs({ bookId, status: statuses }).map(toJobSummary);
    return c.json({ jobs });
  });

  app.get('/api/jobs/:id', (c) => {
    const job = deps.jobs.getJob(c.req.param('id'));
    if (!job) {
      throw new AppError('NOT_FOUND', '找不到这个任务记录。');
    }
    return c.json({ job: toJobSummary(job) });
  });

  app.post('/api/jobs/:id/cancel', (c) => {
    const job = deps.jobs.cancel(c.req.param('id'));
    return c.json({ job: toJobSummary(job) });
  });

  app.post('/api/jobs/:id/resume', (c) => {
    const job = deps.jobs.resume(c.req.param('id'));
    return c.json({ job: toJobSummary(job) }, 202);
  });

  app.get('/api/jobs/:id/events', (c) => {
    const jobId = c.req.param('id');
    const job = deps.jobs.getJob(jobId);
    if (!job) {
      throw new AppError('NOT_FOUND', '找不到这个任务记录。');
    }

    return streamSSE(c, async (stream) => {
      const writeEvent = async (ev: JobEvent) => {
        await stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev),
        });
      };

      const snapshots = deps.jobs.getSnapshotEvents(jobId);
      for (const snap of snapshots) {
        await writeEvent(snap);
      }

      if (snapshots.some((e) => e.type === 'finished')) {
        return;
      }

      let closed = false;
      const queue: JobEvent[] = [];
      let resolveWake: (() => void) | null = null;
      const wake = () => {
        if (resolveWake) {
          resolveWake();
          resolveWake = null;
        }
      };

      const unsubscribe = deps.jobs.subscribe(jobId, (ev) => {
        queue.push(ev);
        wake();
      });

      stream.onAbort(() => {
        closed = true;
        wake();
      });

      const heartbeat = setInterval(() => {
        void stream.write(': heartbeat\n\n').catch(() => {
          closed = true;
          wake();
        });
      }, 15_000);

      try {
        while (!closed) {
          while (queue.length > 0) {
            const ev = queue.shift()!;
            await writeEvent(ev);
            if (ev.type === 'finished') {
              closed = true;
              break;
            }
          }
          if (closed) break;
          await new Promise<void>((resolve) => {
            resolveWake = resolve;
          });
        }
      } finally {
        clearInterval(heartbeat);
        unsubscribe();
      }
    });
  });

  // ── 桌面 Agent 接力队列与本地 CLI 状态路由 ──
  registerAgentBridgeRoutes(app, deps.gateway.getAgentBridge());

  // ── 故事记忆与检索路由（阶段 2） ──
  registerStudioRoutes(app,deps.db);
  registerLabRoutes(app,deps);
  registerMedia(app,deps);
  app.route('/',community(deps.db));
  registerMemoryRoutes(app, { db: deps.db, gateway: deps.gateway, jobs: deps.jobs });

  // ── 开书向导与大纲路由（阶段 3） ──
  registerPlanningRoutes(app, { db: deps.db, jobs: deps.jobs });

  // ── 逐章写作台路由（阶段 4） ──
  registerAssistRoutes(app, deps);
  registerWritingRoutes(app, { db: deps.db, gateway: deps.gateway, jobs: deps.jobs });

  // ── 质量检查与局部自动修改路由（阶段 5） ──
  registerCheckRoutes(app, { db: deps.db, gateway: deps.gateway, jobs: deps.jobs });

  // ── 体检、偏好学习、导出与用量路由（阶段 6） ──
  registerStage6Routes(app, { db: deps.db, jobs: deps.jobs });

  // ── 未匹配 API 统一返回 404 JSON ──
  app.all('/api/*', (c) => {
    return c.json(
      { error: { code: 'NOT_FOUND', message: `接口不存在：${c.req.path}`, details: null } },
      404,
    );
  });

  // ── 生产模式同端口托管前端静态文件与 SPA 回退 ──
  if (webDistDir) {
    const resolvedRoot = path.resolve(webDistDir);
    app.get('*', (c) => {
      const reqPath = c.req.path === '/' ? '/index.html' : c.req.path;
      const normalized = path.normalize(reqPath).replace(/^(\.\.(\/|\\|$))+/, '');
      const fullPath = path.join(resolvedRoot, normalized);

      if (
        fullPath.startsWith(resolvedRoot) &&
        fs.existsSync(fullPath) &&
        fs.statSync(fullPath).isFile()
      ) {
        const ext = path.extname(fullPath).toLowerCase();
        const contentType = MIME_BY_EXT[ext] ?? 'application/octet-stream';
        const data = fs.readFileSync(fullPath);
        return new Response(data, {
          status: 200,
          headers: { 'Content-Type': contentType },
        });
      }

      const indexFile = path.join(resolvedRoot, 'index.html');
      if (fs.existsSync(indexFile)) {
        const html = fs.readFileSync(indexFile, 'utf8');
        return c.html(html);
      }
      return c.text('前端构建产物尚未生成，请先执行 npm run build。', 404);
    });
  }

  return app;
}
