import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { JobSummary } from '../../shared/api-types.js';
import type { JobEvent } from '../../shared/contracts.js';
import { canonicalJson, defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { AppError, isAppError } from '../errors.js';

export interface JobRecord {
  id: string;
  bookId: string;
  chapterId: string | null;
  type: string;
  params: Record<string, unknown>;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'interrupted';
  progress: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface StepOptions<T> {
  stepKey: string;
  label: string;
  doneIndex: number;
  totalSteps: number;
  hashInput: unknown;
  promptVersion?: string;
  model?: string;
  compute: () => Promise<T>;
  /** 与 job_steps 写入在同一个 BEGIN IMMEDIATE 事务中执行的业务副作用 */
  commitSideEffects?: (result: T) => void;
}

export interface JobExecutionContext {
  job: JobRecord;
  db: SqliteDb;
  signal: AbortSignal;
  emitProgress(step: string, label: string, done: number, total: number): void;
  emitText(variant: number, scene: number, delta: string): void;
  runStep<T>(opts: StepOptions<T>): Promise<T>;
  /** 在当前任务标为 succeeded 的同一事务内执行的后续排队动作（避免占住 idx_jobs_one_active） */
  scheduleAfterSuccess(fn: () => void): void;
}

export type JobHandler = (ctx: JobExecutionContext) => Promise<void>;

export interface JobCanResumeCheck {
  (db: SqliteDb, job: JobRecord): { ok: true } | { ok: false; reason: string };
}

interface RawJobRow {
  id: string;
  book_id: string;
  chapter_id: string | null;
  type: string;
  params_json: string;
  status: JobRecord['status'];
  progress_json: string;
  error_code: string | null;
  error_message: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

function mapJobRow(row: RawJobRow): JobRecord {
  let params: Record<string, unknown> = {};
  let progress: Record<string, unknown> = {};
  try {
    params = JSON.parse(row.params_json) as Record<string, unknown>;
  } catch {
    params = {};
  }
  try {
    progress = JSON.parse(row.progress_json) as Record<string, unknown>;
  } catch {
    progress = {};
  }
  return {
    id: row.id,
    bookId: row.book_id,
    chapterId: row.chapter_id,
    type: row.type,
    params,
    status: row.status,
    progress,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
  };
}

export function toJobSummary(job: JobRecord): JobSummary {
  return {
    id: job.id,
    bookId: job.bookId,
    chapterId: job.chapterId,
    type: job.type,
    status: job.status,
    progress: job.progress,
    errorCode: job.errorCode,
    errorMessage: job.errorMessage,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

/**
 * 服务启动时执行：将所有遗留的 `running` 和 `queued` 任务标记为 `interrupted`，
 * 释放唯一索引 `idx_jobs_one_active`，且绝不自动续跑避免意外模型费用。
 */
export function recoverInterruptedJobs(db: SqliteDb, clock: Clock = systemClock): number {
  const now = clock.nowIso();
  return writeTx(db, () => {
    const info = db
      .prepare(
        `UPDATE jobs
         SET status = 'interrupted',
             error_code = COALESCE(error_code, 'INTERNAL'),
             error_message = COALESCE(error_message, '上次关闭时任务尚未完成，已完成步骤已保留，可选择继续执行。'),
             finished_at = ?
         WHERE status IN ('queued', 'running')`,
      )
      .run(now);
    return info.changes;
  });
}

export class JobExecutor {
  private readonly db: SqliteDb;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly redact: (s: string) => string;
  private readonly handlers = new Map<string, JobHandler>();
  private readonly resumeChecks = new Map<string, JobCanResumeCheck>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly runningPromises = new Map<string, Promise<void>>();
  private readonly emitter = new EventEmitter();

  constructor(options: {
    db: SqliteDb;
    clock?: Clock;
    ids?: IdGenerator;
    redact?: (s: string) => string;
  }) {
    this.db = options.db;
    this.clock = options.clock ?? systemClock;
    this.ids = options.ids ?? defaultUlid;
    this.redact = options.redact ?? ((s) => s);
    this.emitter.setMaxListeners(100);
  }

  register(type: string, handler: JobHandler, canResume?: JobCanResumeCheck): void {
    this.handlers.set(type, handler);
    if (canResume) {
      this.resumeChecks.set(type, canResume);
    }
  }

  getJob(jobId: string): JobRecord | null {
    const row = this.db.prepare(`SELECT * FROM jobs WHERE id = ?`).get(jobId) as RawJobRow | undefined;
    return row ? mapJobRow(row) : null;
  }

  listJobs(filter: { bookId?: string; status?: JobRecord['status'][] } = {}): JobRecord[] {
    const clauses: string[] = [];
    const params: unknown[] = [];
    if (filter.bookId) {
      clauses.push('book_id = ?');
      params.push(filter.bookId);
    }
    if (filter.status && filter.status.length > 0) {
      clauses.push(`status IN (${filter.status.map(() => '?').join(',')})`);
      params.push(...filter.status);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM jobs ${where} ORDER BY created_at DESC LIMIT 100`)
      .all(...params) as RawJobRow[];
    return rows.map(mapJobRow);
  }

  getCompletedStepKeys(jobId: string): string[] {
    const rows = this.db
      .prepare(`SELECT step_key FROM job_steps WHERE job_id = ? ORDER BY finished_at ASC`)
      .all(jobId) as Array<{ step_key: string }>;
    return rows.map((r) => r.step_key);
  }

  enqueue(input: {
    bookId: string;
    chapterId?: string | null;
    type: string;
    params?: Record<string, unknown>;
    autoStart?: boolean;
  }): JobRecord {
    const handler = this.handlers.get(input.type);
    if (!handler) {
      throw new AppError('VALIDATION', `未知的任务类型：${input.type}`);
    }

    const jobId = this.ids.next();
    const now = this.clock.nowIso();
    const paramsJson = JSON.stringify(input.params ?? {});

    try {
      writeTx(this.db, () => {
        this.db
          .prepare(
            `INSERT INTO jobs (id, book_id, chapter_id, type, params_json, status, progress_json, created_at)
             VALUES (?, ?, ?, ?, ?, 'queued', '{}', ?)`,
          )
          .run(jobId, input.bookId, input.chapterId ?? null, input.type, paramsJson, now);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint failed') && msg.includes('jobs')) {
        throw new AppError(
          'JOB_RUNNING',
          '这本书当前已经有一个正在执行的任务，请等待它完成或先取消后再试。',
        );
      }
      throw err;
    }

    const job = this.getJob(jobId)!;
    if (input.autoStart !== false) {
      this.startAsync(jobId);
    }
    return job;
  }

  resume(jobId: string, options: { autoStart?: boolean } = {}): JobRecord {
    const job = this.getJob(jobId);
    if (!job) {
      throw new AppError('NOT_FOUND', `找不到任务 ${jobId}。`);
    }
    if (!['interrupted', 'failed', 'cancelled'].includes(job.status)) {
      throw new AppError('INVALID_STATE', `当前任务状态为「${job.status}」，不需要继续执行。`);
    }

    const check = this.resumeChecks.get(job.type);
    if (check) {
      const result = check(this.db, job);
      if (!result.ok) {
        throw new AppError('INVALID_STATE', result.reason);
      }
    }

    try {
      writeTx(this.db, () => {
        this.db
          .prepare(
            `UPDATE jobs
             SET status = 'queued', error_code = NULL, error_message = NULL, finished_at = NULL
             WHERE id = ?`,
          )
          .run(jobId);
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes('UNIQUE constraint failed') && msg.includes('jobs')) {
        throw new AppError(
          'JOB_RUNNING',
          '这本书当前已有另一个正在运行的任务，请等待它结束再继续本任务。',
        );
      }
      throw err;
    }

    const updated = this.getJob(jobId)!;
    if (options.autoStart !== false) {
      this.startAsync(jobId);
    }
    return updated;
  }

  cancel(jobId: string): JobRecord {
    const job = this.getJob(jobId);
    if (!job) {
      throw new AppError('NOT_FOUND', `找不到任务 ${jobId}。`);
    }
    if (job.status === 'succeeded' || job.status === 'cancelled') {
      return job;
    }

    const controller = this.controllers.get(jobId);
    if (controller) {
      controller.abort();
    }

    const now = this.clock.nowIso();
    writeTx(this.db, () => {
      this.db
        .prepare(
          `UPDATE jobs
           SET status = 'cancelled', error_code = NULL, error_message = '任务已由作者取消，已完成步骤已保留。', finished_at = ?
           WHERE id = ? AND status IN ('queued', 'running', 'interrupted', 'failed')`,
        )
        .run(now, jobId);
    });

    const updated = this.getJob(jobId)!;
    this.emit(jobId, {
      type: 'finished',
      jobId,
      status: 'cancelled',
      errorCode: null,
      errorMessage: updated.errorMessage,
    });
    return updated;
  }

  /**
   * 同步等待某个任务执行完毕（供测试及后台调度使用）。
   */
  async waitForJob(jobId: string): Promise<JobRecord> {
    const p = this.runningPromises.get(jobId);
    if (p) {
      await p;
    }
    const job = this.getJob(jobId);
    if (!job) throw new AppError('NOT_FOUND', `找不到任务 ${jobId}。`);
    return job;
  }

  /**
   * 订阅某个任务的 SSE 事件流。
   */
  subscribe(jobId: string, listener: (ev: JobEvent) => void): () => void {
    const channel = `job:${jobId}`;
    this.emitter.on(channel, listener);
    return () => {
      this.emitter.off(channel, listener);
    };
  }

  /**
   * 读取连接 SSE 时应立即发送的快照事件（含已完成 scene_drafts）。
   */
  getSnapshotEvents(jobId: string): JobEvent[] {
    const job = this.getJob(jobId);
    if (!job) return [];
    const events: JobEvent[] = [];
    const prog = job.progress;
    events.push({
      type: 'progress',
      jobId,
      step: typeof prog.step === 'string' ? prog.step : job.status,
      label: typeof prog.label === 'string' ? prog.label : statusLabel(job.status),
      done: typeof prog.done === 'number' ? prog.done : 0,
      total: typeof prog.total === 'number' ? prog.total : 1,
    });

    const drafts = this.db
      .prepare(
        `SELECT variant, scene_idx, body FROM scene_drafts WHERE job_id = ? ORDER BY variant ASC, scene_idx ASC`,
      )
      .all(jobId) as Array<{ variant: number; scene_idx: number; body: string }>;
    for (const d of drafts) {
      events.push({
        type: 'text',
        jobId,
        variant: d.variant,
        scene: d.scene_idx,
        delta: d.body,
      });
    }

    if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(job.status)) {
      events.push({
        type: 'finished',
        jobId,
        status: job.status as 'succeeded' | 'failed' | 'cancelled' | 'interrupted',
        errorCode: job.errorCode,
        errorMessage: job.errorMessage,
      });
    }
    return events;
  }

  private emit(jobId: string, ev: JobEvent): void {
    this.emitter.emit(`job:${jobId}`, ev);
  }

  startAsync(jobId: string): Promise<void> {
    const existing = this.runningPromises.get(jobId);
    if (existing) return existing;

    const promise = this.runJob(jobId).finally(() => {
      this.runningPromises.delete(jobId);
      this.controllers.delete(jobId);
    });
    this.runningPromises.set(jobId, promise);
    return promise;
  }

  private async runJob(jobId: string): Promise<void> {
    const initial = this.getJob(jobId);
    if (!initial || initial.status !== 'queued') return;
    const handler = this.handlers.get(initial.type);
    if (!handler) return;

    const controller = new AbortController();
    this.controllers.set(jobId, controller);

    const startedAt = this.clock.nowIso();
    writeTx(this.db, () => {
      this.db
        .prepare(`UPDATE jobs SET status = 'running', started_at = COALESCE(started_at, ?) WHERE id = ?`)
        .run(startedAt, jobId);
    });

    // 记录已完成步骤顺序，遇到哈希变化时清掉该步及后续步骤
    let invalidated = false;
    const seenOrder: string[] = [];
    const afterSuccessFns: Array<() => void> = [];

    const ctx: JobExecutionContext = {
      job: this.getJob(jobId)!,
      db: this.db,
      signal: controller.signal,
      scheduleAfterSuccess: (fn) => {
        afterSuccessFns.push(fn);
      },
      emitProgress: (step, label, done, total) => {
        const progress = { step, label, done, total };
        writeTx(this.db, () => {
          this.db
            .prepare(`UPDATE jobs SET progress_json = ? WHERE id = ?`)
            .run(JSON.stringify(progress), jobId);
        });
        this.emit(jobId, { type: 'progress', jobId, step, label, done, total });
      },
      emitText: (variant, scene, delta) => {
        this.emit(jobId, { type: 'text', jobId, variant, scene, delta });
      },
      runStep: async <T>(opts: StepOptions<T>): Promise<T> => {
        if (controller.signal.aborted) {
          throw new AbortError();
        }
        seenOrder.push(opts.stepKey);

        const inputHash = computeStepInputHash({
          hashInput: opts.hashInput,
          promptVersion: opts.promptVersion ?? '',
          model: opts.model ?? '',
        });

        if (!invalidated) {
          const cached = this.db
            .prepare(`SELECT input_hash, output_json FROM job_steps WHERE job_id = ? AND step_key = ?`)
            .get(jobId, opts.stepKey) as { input_hash: string; output_json: string } | undefined;

          if (cached && cached.input_hash === inputHash) {
            ctx.emitProgress(opts.stepKey, `${opts.label}（已跳过，复用上次结果）`, opts.doneIndex, opts.totalSteps);
            return JSON.parse(cached.output_json) as T;
          }
          if (cached && cached.input_hash !== inputHash) {
            invalidated = true;
            // 删除本步及所有未命中的后续缓存步骤
            const keepSet = new Set(seenOrder.slice(0, -1));
            const allRows = this.db
              .prepare(`SELECT step_key FROM job_steps WHERE job_id = ?`)
              .all(jobId) as Array<{ step_key: string }>;
            writeTx(this.db, () => {
              const delStmt = this.db.prepare(`DELETE FROM job_steps WHERE job_id = ? AND step_key = ?`);
              for (const r of allRows) {
                if (!keepSet.has(r.step_key)) {
                  delStmt.run(jobId, r.step_key);
                }
              }
            });
          }
        }

        ctx.emitProgress(opts.stepKey, opts.label, Math.max(0, opts.doneIndex - 1), opts.totalSteps);
        const result = await opts.compute();

        if (controller.signal.aborted) {
          throw new AbortError();
        }

        const finishedAt = this.clock.nowIso();
        const outputJson = JSON.stringify(result);
        const progress = {
          step: opts.stepKey,
          label: `${opts.label}（已完成）`,
          done: opts.doneIndex,
          total: opts.totalSteps,
        };

        // 严格要求：业务表副作用与 job_steps 必须在同一事务中落库
        writeTx(this.db, () => {
          if (opts.commitSideEffects) {
            opts.commitSideEffects(result);
          }
          this.db
            .prepare(
              `INSERT INTO job_steps (job_id, step_key, input_hash, output_json, finished_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(job_id, step_key) DO UPDATE SET
                 input_hash = excluded.input_hash,
                 output_json = excluded.output_json,
                 finished_at = excluded.finished_at`,
            )
            .run(jobId, opts.stepKey, inputHash, outputJson, finishedAt);
          this.db
            .prepare(`UPDATE jobs SET progress_json = ? WHERE id = ?`)
            .run(JSON.stringify(progress), jobId);
        });

        this.emit(jobId, {
          type: 'progress',
          jobId,
          step: progress.step,
          label: progress.label,
          done: progress.done,
          total: progress.total,
        });
        return result;
      },
    };

    try {
      await handler(ctx);
      if (controller.signal.aborted) {
        return;
      }
      const now = this.clock.nowIso();
      writeTx(this.db, () => {
        this.db
          .prepare(`UPDATE jobs SET status = 'succeeded', finished_at = ? WHERE id = ? AND status = 'running'`)
          .run(now, jobId);
        for (const fn of afterSuccessFns) {
          fn();
        }
      });
      this.emit(jobId, {
        type: 'finished',
        jobId,
        status: 'succeeded',
        errorCode: null,
        errorMessage: null,
      });
    } catch (err) {
      if (controller.signal.aborted || err instanceof AbortError) {
        return;
      }
      const now = this.clock.nowIso();
      const errorCode = isAppError(err) ? err.code : 'INTERNAL';
      const rawMessage = err instanceof Error ? err.message : String(err);
      const safeMessage = this.redact(rawMessage);
      writeTx(this.db, () => {
        this.db
          .prepare(
            `UPDATE jobs SET status = 'failed', error_code = ?, error_message = ?, finished_at = ?
             WHERE id = ? AND status = 'running'`,
          )
          .run(errorCode, safeMessage, now, jobId);
      });
      this.emit(jobId, {
        type: 'finished',
        jobId,
        status: 'failed',
        errorCode,
        errorMessage: safeMessage,
      });
    }
  }
}

class AbortError extends Error {
  constructor() {
    super('任务已取消');
    this.name = 'AbortError';
  }
}

export function computeStepInputHash(payload: {
  hashInput: unknown;
  promptVersion: string;
  model: string;
}): string {
  return crypto.createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex');
}

function statusLabel(status: JobRecord['status']): string {
  switch (status) {
    case 'queued':
      return '排队等待中';
    case 'running':
      return '正在执行';
    case 'succeeded':
      return '已完成';
    case 'failed':
      return '执行失败';
    case 'cancelled':
      return '已取消';
    case 'interrupted':
      return '已中断，可继续执行';
  }
}
