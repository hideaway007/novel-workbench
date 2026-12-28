import type { SqliteDb } from '../db/connection.js';
import { runPreferenceLearning } from '../health/health.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { indexChapterEmbeddings } from '../retrieval/vector.js';

/**
 * 注册 `post_commit` 任务：入库后增量计算向量并归纳作者修改偏好（14.5）。
 * 不阻塞下一章写作，失败只提示可重试。
 */
export function registerPostCommitJob(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  jobs.register('post_commit', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) return;

    await ctx.runStep({
      stepKey: 'embeddings',
      label: '增量更新语义检索向量',
      doneIndex: 1,
      totalSteps: 2,
      hashInput: { chapterId: chId, embedder: gateway.hasEmbedderConfigured().modelKey },
      compute: async () => {
        if (!gateway.hasEmbedderConfigured().configured) {
          return { skipped: true, count: 0 };
        }
        const count = await indexChapterEmbeddings(db, gateway, ctx.job.bookId, chId, {
          signal: ctx.signal,
          jobId: ctx.job.id,
        });
        return { skipped: false, count };
      },
    });

    await ctx.runStep({
      stepKey: 'preferences',
      label: '学习你的改稿习惯',
      doneIndex: 2,
      totalSteps: 2,
      hashInput: { chapterId: chId },
      compute: async () => {
        const ch = db.prepare(`SELECT seq FROM chapters WHERE id = ?`).get(chId) as { seq: number } | undefined;
        if (!ch) return { skipped: true, count: 0 };
        try {
          return await runPreferenceLearning(db, gateway, ctx.job.bookId, chId, ch.seq, ctx.job.id, ctx.signal);
        } catch {
          return { skipped: true, count: 0 };
        }
      },
    });
  });
}
