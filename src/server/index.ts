import { serve } from '@hono/node-server';
import type http from 'node:http';
import { pathToFileURL } from 'node:url';
import { ensureDailyBackup } from './db/backup.js';
import { openDatabase } from './db/connection.js';
import { runMigrations } from './db/migrate.js';
import { restoreMissingDigests } from './db/memory-repo.js';
import { activateStagedConnection } from './db/settings.js';
import { resolveDataDir, resolveDbPath } from './db/paths.js';
import { createApp } from './http/app.js';
import { JobExecutor, recoverInterruptedJobs } from './jobs/executor.js';
import { LlmGateway, type ModelResolver } from './llm/gateway.js';
import { createSecretsStore } from './llm/secrets.js';
import { registerCheckAndAutofixJobs } from './checks/engine.js';
import { registerHealthCheckJob } from './health/health.js';
import { registerMemoryExtractionJobs } from './memory/extract-job.js';
import { registerPostCommitJob } from './memory/post-commit-job.js';
import { registerWikiJob } from './memory/wiki.js';
import { registerChapterPlanningJobs } from './planning/propose-outlines.js';
import { registerSetupPlanningJobs } from './planning/setup.js';
import { registerDraftChapterJob } from './writing/draft-job.js';

export interface StartServerOptions {
  port?: number;
  dataDir?: string;
  runtime?: 'web' | 'desktop';
  modelResolver?: ModelResolver;
  seedMiniBook?: boolean;
  webDistDir?: string | null;
}

export async function startWorkbenchServer(opts: StartServerOptions = {}): Promise<{
  server: http.Server;
  port: number;
  dataDir: string;
  dbPath: string;
  close: () => Promise<void>;
}> {
  const dataDir = resolveDataDir(opts.dataDir);
  const dbPath = resolveDbPath(dataDir);
  const runtime = opts.runtime ?? (process.env.WORKBENCH_RUNTIME === 'desktop' ? 'desktop' : 'web');
  const desiredPort = opts.port ?? Number(process.env.PORT ?? 3456);

  const db = openDatabase(dbPath);
  runMigrations(db, dataDir);
  ensureDailyBackup(db, dataDir);
  restoreMissingDigests(db);
  const interrupted = recoverInterruptedJobs(db);
  if (interrupted > 0) {
    console.info(`检测到 ${interrupted} 个上次未完成的任务，已标为“已中断”（不会自动继续）。`);
  }

  const secrets = createSecretsStore(dataDir);
  activateStagedConnection(db, secrets);
  const gateway = new LlmGateway({
    db,
    secrets,
    modelResolver: opts.modelResolver,
  });
  const jobs = new JobExecutor({
    db,
    redact: (s) => secrets.redact(s),
  });
  registerMemoryExtractionJobs(jobs, gateway, () => db);
  registerWikiJob(jobs, gateway, () => db);
  registerPostCommitJob(jobs, gateway, () => db);
  registerSetupPlanningJobs(jobs, gateway, () => db);
  registerChapterPlanningJobs(jobs, gateway, () => db);
  registerDraftChapterJob(jobs, gateway, () => db);
  registerCheckAndAutofixJobs(jobs, gateway, () => db);
  registerHealthCheckJob(jobs, gateway, () => db);

  const app = createApp({
    db,
    dataDir,
    dbPath,
    runtime,
    version: '0.1.0',
    secrets,
    gateway,
    jobs,
    webDistDir: opts.webDistDir,
  });

  const server = await new Promise<http.Server>((resolve, reject) => {
    const instance = serve(
      {
        fetch: app.fetch,
        hostname: '127.0.0.1',
        port: desiredPort,
      },
      () => {
        resolve(instance as unknown as http.Server);
      },
    );
    (instance as unknown as http.Server).on('error', reject);
  });

  const addr = server.address();
  const actualPort = addr && typeof addr === 'object' ? addr.port : desiredPort;
  console.info(`叙事工坊本地服务已启动：http://127.0.0.1:${actualPort}（数据目录：${dataDir}）`);

  return {
    server,
    port: actualPort,
    dataDir,
    dbPath,
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

// 仅作为入口直接运行（如 tsx src/server/index.ts 或 node dist/server/server/index.js）
const isDirectMain =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectMain) {
  startWorkbenchServer().catch((err) => {
    console.error('启动本地服务失败：', err);
    process.exit(1);
  });
}
