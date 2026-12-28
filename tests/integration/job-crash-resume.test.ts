import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/server/db/connection.js';
import { runMigrations } from '../../src/server/db/migrate.js';
import { registerThreeStepDemoJob } from '../../src/server/jobs/demo-job.js';
import { JobExecutor, recoverInterruptedJobs } from '../../src/server/jobs/executor.js';

describe('任务执行器：崩溃强杀后中断恢复与断点续跑', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('3 步任务在第 2 步后被 SIGKILL 强杀，重启标为 interrupted，继续后第 1/2 步不再调用模型', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-crash-test-'));
    dirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'workbench.sqlite');
    const callsLogPath = path.join(tmpDir, 'calls.log');

    const dbInit = openDatabase(dbPath);
    runMigrations(dbInit, tmpDir);
    dbInit
      .prepare(
        `INSERT INTO books (id, title, created_at, updated_at)
         VALUES ('book-1', '断点测试', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
      )
      .run();
    dbInit.close();

    const connUrl = pathToFileURL(path.resolve('src/server/db/connection.ts')).href;
    const execUrl = pathToFileURL(path.resolve('src/server/jobs/executor.ts')).href;
    const demoUrl = pathToFileURL(path.resolve('src/server/jobs/demo-job.ts')).href;

    // 独立子进程脚本：第 1、2 步落库后，进入第 3 步前打印标记并挂起等待 SIGKILL
    const cleanWorkerCode = `
      import fs from 'node:fs';
      import { openDatabase } from ${JSON.stringify(connUrl)};
      import { JobExecutor } from ${JSON.stringify(execUrl)};
      import { registerThreeStepDemoJob } from ${JSON.stringify(demoUrl)};

      const db = openDatabase(process.env.TEST_DB_PATH);
      const callsLog = process.env.TEST_CALLS_LOG;
      const executor = new JobExecutor({ db });

      let jobId = '';
      registerThreeStepDemoJob(executor, {
        async run(step, prev) {
          if (step === 3) {
            // 此时第 1、2 步及其 job_steps 均已在各自事务内提交完毕
            process.stdout.write('AFTER_STEP2:' + jobId + '\\n');
            await new Promise(() => {});
          }
          fs.appendFileSync(callsLog, 'step:' + step + '\\n');
          return 'out-' + step + (prev.length ? ':' + prev.join(',') : '');
        }
      });

      const job = executor.enqueue({ bookId: 'book-1', type: 'setup_concepts', params: { seed: 'v1' } });
      jobId = job.id;
    `;
    const workerFile = path.join(tmpDir, 'worker.mjs');
    fs.writeFileSync(workerFile, cleanWorkerCode, 'utf8');

    const jobId = await new Promise<string>((resolve, reject) => {
      const child = spawn(process.execPath, ['--import', 'tsx', workerFile], {
        cwd: process.cwd(),
        env: { ...process.env, TEST_DB_PATH: dbPath, TEST_CALLS_LOG: callsLogPath },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      child.stderr.on('data', (d) => {
        stderr += d.toString();
      });
      child.stdout.on('data', (d) => {
        const text = d.toString();
        const m = /AFTER_STEP2:(\S+)/.exec(text);
        if (m) {
          child.kill('SIGKILL');
          child.once('exit', () => resolve(m[1]!));
        }
      });
      child.once('exit', (code, signal) => {
        if (signal !== 'SIGKILL' && code !== 0) {
          reject(new Error(`子进程异常退出: code=${code} signal=${signal} stderr=${stderr}`));
        }
      });
    });

    // 重新打开数据库模拟重启
    const db2 = openDatabase(dbPath);
    try {
      const recovered = recoverInterruptedJobs(db2);
      expect(recovered).toBe(1);

      const executor2 = new JobExecutor({ db: db2 });
      const beforeJob = executor2.getJob(jobId);
      expect(beforeJob?.status).toBe('interrupted');
      expect(executor2.getCompletedStepKeys(jobId)).toEqual(['demo_step_1', 'demo_step_2']);

      // 同一本书在 interrupted 释放后可以继续原任务
      registerThreeStepDemoJob(executor2, {
        async run(step, prev) {
          fs.appendFileSync(callsLogPath, `step:${step}\n`);
          return `out-${step}:${prev.join('|')}`;
        },
      });

      executor2.resume(jobId);
      const finished = await executor2.waitForJob(jobId);
      expect(finished.status).toBe('succeeded');

      const recordedCalls = fs
        .readFileSync(callsLogPath, 'utf8')
        .trim()
        .split('\n');
      // 核心断言：第 1、2 步绝未再次调用模型！总共严格执行 step:1, step:2, step:3
      expect(recordedCalls).toEqual(['step:1', 'step:2', 'step:3']);
    } finally {
      db2.close();
    }
  });

  it('同一本书禁止同时运行两个改动数据的任务（返回 JOB_RUNNING）', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-lock-test-'));
    dirs.push(tmpDir);
    const db = openDatabase(path.join(tmpDir, 'workbench.sqlite'));
    runMigrations(db, tmpDir);
    db.prepare(
      `INSERT INTO books (id, title, created_at, updated_at)
       VALUES ('book-1', '并发锁测试', '2026-12-22T00:00:00.000Z', '2026-12-22T00:00:00.000Z')`,
    ).run();

    const executor = new JobExecutor({ db });
    executor.register('setup_concepts', async () => {
      await new Promise((r) => setTimeout(r, 150));
    });

    const j1 = executor.enqueue({ bookId: 'book-1', type: 'setup_concepts' });
    expect(() => executor.enqueue({ bookId: 'book-1', type: 'setup_concepts' })).toThrow(/正在执行/);

    await executor.waitForJob(j1.id);
    db.close();
  });
});
