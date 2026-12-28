import type { Hono } from 'hono';
import { z } from 'zod';
import { LlmRewrite, ManualLedgerBody } from '../../shared/contracts.js';
import { systemClock } from '../../shared/ids.js';
import { resolveSparkPack } from '../../shared/starter-sparks.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { insertManualLedgerEvent } from '../db/memory-repo.js';
import { getModelsSettings } from '../db/settings.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { estimateC13Tokens } from '../checks/engine.js';

export interface CheckRouteDeps {
  db: SqliteDb;
  gateway: LlmGateway;
  jobs: JobExecutor;
}

export function registerCheckRoutes(app: Hono, deps: CheckRouteDeps): void {
  const { db, gateway, jobs } = deps;

  app.post('/api/chapters/:id/check', async (c) => {
    const chId = c.req.param('id');
    const ch = db.prepare(`SELECT id, book_id FROM chapters WHERE id = ?`).get(chId) as
      | { id: string; book_id: string }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    const raw = await c.req.json().catch(() => ({}));
    const checks = Array.isArray((raw as { checks?: unknown }).checks)
      ? ((raw as { checks: string[] }).checks)
      : undefined;
    // 手动检查绝不开启 autoAfterDraft！
    const job = jobs.enqueue({
      bookId: ch.book_id,
      chapterId: chId,
      type: 'check_chapter',
      params: { checks, autoAfterDraft: false },
    });
    return c.json({ jobId: job.id }, 202);
  });

  app.get('/api/chapters/:id/c13-estimate', (c) => {
    return c.json(estimateC13Tokens(db, c.req.param('id')));
  });

  app.get('/api/chapters/:id/findings', (c) => {
    const chId = c.req.param('id');
    const rows = db
      .prepare(
        `SELECT * FROM findings WHERE chapter_id = ? AND status <> 'stale'
         ORDER BY CASE severity WHEN 'blocker' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, COALESCE(para, 9999) ASC`,
      )
      .all(chId);
    const runs = db
      .prepare(
        `SELECT check_id AS checkId, status, error_code AS errorCode, error_message AS errorMessage, created_at AS createdAt
         FROM check_runs WHERE chapter_id = ? ORDER BY created_at DESC`,
      )
      .all(chId) as Array<{ checkId: string; status: string; errorCode: string | null; errorMessage: string | null; createdAt: string }>;
    const latestMap = new Map<string, (typeof runs)[number]>();
    for (const r of runs) if (!latestMap.has(r.checkId)) latestMap.set(r.checkId, r);
    return c.json({ findings: rows, checkRuns: Array.from(latestMap.values()) });
  });

  app.patch('/api/findings/:id', async (c) => {
    const id = c.req.param('id');
    const body = z
      .object({
        status: z.enum(['open', 'fixed', 'ignored', 'accepted_new', 'intentional']),
        resolutionNote: z.string().optional(),
      })
      .parse(await c.req.json());
    if (body.status === 'ignored' && !(body.resolutionNote ?? '').trim()) {
      throw new AppError('VALIDATION', '忽略问题时请简单写一句理由。');
    }
    writeTx(db, () => {
      const hit = db.prepare(`SELECT id FROM findings WHERE id = ?`).get(id);
      if (!hit) throw new AppError('NOT_FOUND', '找不到这条检查结果。');
      db.prepare(`UPDATE findings SET status = ?, resolution_note = ? WHERE id = ?`).run(
        body.status,
        (body.resolutionNote ?? '').trim(),
        id,
      );
    });
    return c.json({ ok: true });
  });

  app.post('/api/findings/:id/suggest-fix', async (c) => {
    const id = c.req.param('id');
    const f = db
      .prepare(`SELECT * FROM findings WHERE id = ?`)
      .get(id) as
      | { id: string; chapter_id: string; para: number | null; message: string; quote: string; suggestion: string }
      | undefined;
    if (!f) throw new AppError('NOT_FOUND', '找不到这条问题。');
    const ch = db.prepare(`SELECT book_id FROM chapters WHERE id = ?`).get(f.chapter_id) as { book_id: string };
    const book = db.prepare(`SELECT title, genre, style_guide FROM books WHERE id = ?`).get(ch.book_id) as {
      title: string;
      genre: string;
      style_guide: string;
    };
    const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(f.chapter_id) as
      | { body: string }
      | undefined;
    if (!ws) throw new AppError('INVALID_STATE', '请先打开本章正文工作区。');
    const lines = ws.body.split('\n');
    const targetIdx =
      f.para && f.para >= 1 && f.para <= lines.length
        ? f.para - 1
        : Math.max(0, lines.findIndex((l) => f.quote && l.includes(f.quote)));
    const targetLine = lines[targetIdx] ?? '';
    if (!getModelsSettings(db).roles.writer) {
      const source = db.prepare(`SELECT r.meta_json FROM chapter_workspaces w
        JOIN chapter_revisions r ON r.id=w.base_revision_id WHERE w.chapter_id=?`).get(f.chapter_id) as {meta_json:string}|undefined;
      if (!source || !JSON.parse(source.meta_json||'{}').demoPreview) {
        throw new AppError('MODEL_NOT_CONFIGURED','当前未连接写手模型。请在设置中心连接后再生成修改建议。');
      }
      const spark = resolveSparkPack(book.genre, book.title);
      const matched = spark.sampleDraft.findings.find(
        (sf) => sf.para === targetIdx + 1 || (sf.quote && targetLine.includes(sf.quote.slice(0, 10))),
      );
      return c.json({
        para: targetIdx + 1,
        original: targetLine,
        options: matched?.fixOptions ?? [
          { text: targetLine.replace(/不禁|五味杂陈|不由自主地/g, ''), note: '精简套话版' },
        ],
      });
    }
    const rw = await gateway.callObject({
      role: 'writer',
      promptId: 'rewrite_selection',
      vars: {
        count: '2',
        style: book.style_guide || '自然流畅',
        characters: '按本章语境',
        before: lines[targetIdx - 1] ?? '',
        selection: targetLine,
        after: lines[targetIdx + 1] ?? '',
        instruction: `解决以下问题：${f.message}。${f.suggestion}`,
      },
      schema: LlmRewrite,
      bookId: ch.book_id,
    });
    return c.json({
      para: targetIdx + 1,
      original: targetLine,
      options: rw.options,
    });
  });

  app.get('/api/chapters/:id/claims', (c) => {
    const rows = db
      .prepare(`SELECT * FROM claims WHERE chapter_id = ? ORDER BY para ASC, created_at DESC`)
      .all(c.req.param('id'));
    return c.json({ claims: rows });
  });

  app.post('/api/claims/:id/backfill', async (c) => {
    const claimId = c.req.param('id');
    const claim = db
      .prepare(`SELECT id, chapter_id FROM claims WHERE id = ?`)
      .get(claimId) as { id: string; chapter_id: string } | undefined;
    if (!claim) throw new AppError('NOT_FOUND', '找不到这条核对记录。');
    const ch = db.prepare(`SELECT book_id FROM chapters WHERE id = ?`).get(claim.chapter_id) as { book_id: string };
    const body = ManualLedgerBody.parse(await c.req.json());
    const result = insertManualLedgerEvent(db, ch.book_id, body, 'backfill');
    void systemClock;
    return c.json(result, 201);
  });
}
