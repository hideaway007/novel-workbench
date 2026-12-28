import type { Hono } from 'hono';
import { z } from 'zod';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { formatForPlatform } from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { getBookRow } from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import { queryEntities, queryStatesAuthor } from '../memory/queries.js';

export function registerStage6Routes(app: Hono, deps: { db: SqliteDb; jobs: JobExecutor }): void {
  const { db, jobs } = deps;

  // ── 单元体检报告与启动 ──
  app.post('/api/units/:id/health', (c) => {
    const unitId = c.req.param('id');
    const unit = db.prepare(`SELECT id, book_id FROM units WHERE id = ?`).get(unitId) as
      | { id: string; book_id: string }
      | undefined;
    if (!unit) throw new AppError('NOT_FOUND', '找不到这个单元。');
    const job = jobs.enqueue({ bookId: unit.book_id, type: 'health_check', params: { unitId } });
    return c.json({ jobId: job.id }, 202);
  });

  app.get('/api/books/:id/health', (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const rows = db
      .prepare(`SELECT * FROM health_reports WHERE book_id = ? ORDER BY created_at DESC`)
      .all(bookId) as Array<Record<string, unknown>>;
    return c.json({
      reports: rows.map((r) => ({
        id: r.id,
        scope: r.scope,
        scopeId: r.scope_id,
        seqFrom: r.seq_from,
        seqTo: r.seq_to,
        metrics: safeJson(r.metrics_json as string, {}),
        audit: safeJson(r.audit_json as string, {}),
        createdAt: r.created_at,
      })),
    });
  });

  // ── 卷末复盘抽查（14.2 节：20 条随机变化 + 全部核心人物当前状态） ──
  app.get('/api/volumes/:id/review-sample', (c) => {
    const volumeId = c.req.param('id');
    const vol = db.prepare(`SELECT id, book_id, idx, title FROM volumes WHERE id = ?`).get(volumeId) as
      | { id: string; book_id: string; idx: number; title: string }
      | undefined;
    if (!vol) throw new AppError('NOT_FOUND', '找不到这一卷。');
    const seqs = db
      .prepare(
        `SELECT MIN(c.seq) AS sFrom, MAX(c.seq) AS sTo
         FROM chapters c JOIN units u ON u.id = c.unit_id
         WHERE u.volume_id = ? AND c.status = 'committed'`,
      )
      .get(volumeId) as { sFrom: number | null; sTo: number | null };
    if (seqs.sFrom == null || seqs.sTo == null) {
      return c.json({ volume: vol, seqFrom: 0, seqTo: 0, randomEvents: [], coreStates: [] });
    }
    const sFrom = seqs.sFrom;
    const sTo = seqs.sTo;

    const events = db
      .prepare(
        `SELECT id, seq, summary, evidence_quote AS quote,evidence_para AS para FROM v_ledger
         WHERE book_id = ? AND seq BETWEEN ? AND ? ORDER BY RANDOM() LIMIT 20`,
      )
      .all(vol.book_id, sFrom, sTo);
    const coreEntities = queryEntities(db, vol.book_id, sTo).filter((e) => e.tier === 'core');
    const coreStates = queryStatesAuthor(db, vol.book_id, sTo)
      .filter((s) => s.subject_key && coreEntities.some((ce) => ce.id === s.subject_key))
      .map((s) => ({
        id: s.id,
        entityName: coreEntities.find((ce) => ce.id === s.subject_key)?.name ?? '',
        summary: s.summary,
        para: s.evidence_para, quote: s.evidence_quote,
        seq: s.seq,
      }));
    return c.json({ volume: vol, seqFrom: sFrom, seqTo: sTo, randomEvents: events, coreStates });
  });

  app.post('/api/volumes/:id/review-submit', async (c) => {
    const volumeId = c.req.param('id');
    const vol = db.prepare(`SELECT id, book_id FROM volumes WHERE id = ?`).get(volumeId) as
      | { id: string; book_id: string }
      | undefined;
    if (!vol) throw new AppError('NOT_FOUND', '找不到这一卷。');
    const body = z
      .object({
        seqFrom: z.number().int(),
        seqTo: z.number().int(),
        totalChecked: z.number().int().min(1),
        accurateCount: z.number().int().min(0),
        samples: z.array(z.object({id:z.string(),label:z.string(),ok:z.boolean(),seq:z.number().int().optional(),
          name:z.string().optional(),quote:z.string().nullish(),para:z.number().int().nullish()})).optional(),
        notes: z.string().default(''),
      })
      .parse(await c.req.json());
    if (body.accurateCount > body.totalChecked || (body.samples &&
      (body.samples.length !== body.totalChecked || body.samples.filter((s) => s.ok).length !== body.accurateCount))) {
      throw new AppError('VALIDATION', '抽查总数与认可条目不一致，请重新核对。');
    }
    const accuracy = Math.round((body.accurateCount / body.totalChecked) * 100);
    const id = defaultUlid.next();
    writeTx(db, () => {
      db.prepare(
        `INSERT INTO health_reports (id, book_id, scope, scope_id, seq_from, seq_to, metrics_json, audit_json, created_at)
         VALUES (?, ?, 'volume', ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        vol.book_id,
        volumeId,
        body.seqFrom,
        body.seqTo,
        JSON.stringify({ totalChecked: body.totalChecked, accurateCount: body.accurateCount, accuracyPct: accuracy }),
        JSON.stringify({ notes: body.notes, samples: body.samples }),
        systemClock.nowIso(),
      );
    });
    return c.json({ id, accuracyPct: accuracy }, 201);
  });

  // ── 写作偏好规则（candidate 只有 >=2 章支持才浮出提示） ──
  app.get('/api/books/:id/preferences', (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const includeAll = c.req.query('all') === '1';
    const rows = db
      .prepare(`SELECT * FROM preferences WHERE book_id = ? ORDER BY updated_at DESC`)
      .all(bookId) as Array<Record<string, unknown>>;
    const mapped = rows.map((r) => {
      const support = safeJson<number[]>(r.support_chapters_json as string, []);
      return {
        id: r.id,
        category: r.category,
        rule: r.rule,
        status: r.status,
        source: r.source,
        supportChapters: support,
        supportCount: support.length,
        examples: safeJson(r.examples_json as string, []),
        readyToPrompt: r.status === 'candidate' && support.length >= 2,
      };
    });
    return c.json({
      preferences: includeAll
        ? mapped
        : mapped.filter(
            (p) =>
              p.status === 'active' ||
              (p.status === 'candidate' && p.supportCount >= 2),
          ),
      activeCount: mapped.filter((p) => p.status === 'active').length,
    });
  });

  app.post('/api/books/:id/preferences', async (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const body = z
      .object({
        category: z.enum(['wording', 'sentence', 'dialogue', 'pacing', 'description', 'content', 'other']).default('wording'),
        rule: z.string().min(1).max(120),
      })
      .parse(await c.req.json());
    const activeCount = (
      db.prepare(`SELECT COUNT(*) AS cnt FROM preferences WHERE book_id = ? AND status = 'active'`).get(bookId) as { cnt: number }
    ).cnt;
    if (activeCount >= 20) {
      throw new AppError('VALIDATION', '生效的写作偏好已满 20 条，请先停用或合并旧规则再新增。');
    }
    const id = defaultUlid.next();
    const now = systemClock.nowIso();
    writeTx(db, () => {
      db.prepare(
        `INSERT INTO preferences (id, book_id, category, rule, status, source, support_chapters_json, examples_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'active', 'author', '[]', '[]', ?, ?)`,
      ).run(id, bookId, body.category, body.rule.trim(), now, now);
    });
    return c.json({ id }, 201);
  });

  app.patch('/api/books/:id/preferences/:prefId', async (c) => {
    const bookId = c.req.param('id');
    const prefId = c.req.param('prefId');
    const body = z
      .object({
        status: z.enum(['active', 'rejected', 'retired']).optional(),
        rule: z.string().min(1).max(120).optional(),
      })
      .parse(await c.req.json());
    writeTx(db, () => {
      const cur = db.prepare(`SELECT * FROM preferences WHERE id = ? AND book_id = ?`).get(prefId, bookId) as
        | Record<string, unknown>
        | undefined;
      if (!cur) throw new AppError('NOT_FOUND', '找不到这条写作偏好。');
      if (body.status === 'active' && cur.status !== 'active') {
        const activeCount = (
          db.prepare(`SELECT COUNT(*) AS cnt FROM preferences WHERE book_id = ? AND status = 'active'`).get(bookId) as { cnt: number }
        ).cnt;
        if (activeCount >= 20) {
          throw new AppError('VALIDATION', '生效的写作偏好最多 20 条，请先停用旧规则。');
        }
      }
      db.prepare(`UPDATE preferences SET status = ?, rule = ?, updated_at = ? WHERE id = ?`).run(
        body.status ?? cur.status,
        body.rule ? body.rule.trim() : cur.rule,
        systemClock.nowIso(),
        prefId,
      );
    });
    return c.json({ ok: true });
  });

  // ── 文风样例管理 ──
  app.get('/api/books/:id/samples', (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const rows = db
      .prepare(`SELECT * FROM style_samples WHERE book_id = ? ORDER BY created_at DESC`)
      .all(bookId);
    return c.json({ samples: rows });
  });

  app.post('/api/books/:id/samples', async (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const body = z
      .object({
        kind: z.enum(['narration', 'dialogue', 'action', 'emotion', 'humor']).default('narration'),
        body: z.string().min(1),
        source: z.enum(['author', 'approved_ai', 'final_chapter']).default('final_chapter'),
      })
      .parse(await c.req.json());
    const id = defaultUlid.next();
    writeTx(db, () => {
      db.prepare(
        `INSERT INTO style_samples (id, book_id, kind, entity_id, body, source, is_active, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, 1, ?)`,
      ).run(id, bookId, body.kind, body.body.trim(), body.source, systemClock.nowIso());
    });
    return c.json({ id }, 201);
  });

  app.delete('/api/books/:id/samples/:sampleId', (c) => {
    writeTx(db, () => {
      db.prepare(`DELETE FROM style_samples WHERE id = ? AND book_id = ?`).run(
        c.req.param('sampleId'),
        c.req.param('id'),
      );
    });
    return c.json({ ok: true });
  });

  // ── 导出 TXT / Markdown（默认与 final revision 逐字一致！） ──
  app.get('/api/books/:id/export', (c) => {
    const bookId = c.req.param('id');
    const book = getBookRow(db, bookId);
    const format = c.req.query('format') === 'md' ? 'md' : 'txt';
    const indent = c.req.query('indent') === '1';
    const includeTitles = c.req.query('titles') !== '0';
    const fromSeq = Number(c.req.query('from') ?? 1);
    const toSeq = Number(c.req.query('to') ?? 999999);

    if (![fromSeq, toSeq].every(n => Number.isSafeInteger(n) && n > 0) || fromSeq > toSeq) {
      throw new AppError('VALIDATION', '请选择有效的起止章节。');
    }
    const rows = db
      .prepare(
        `SELECT c.seq, c.title, r.body
         FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
         WHERE c.book_id = ? AND c.status = 'committed' AND c.seq BETWEEN ? AND ?
         ORDER BY c.seq ASC`,
      )
      .all(bookId, Number.isFinite(fromSeq) ? fromSeq : 1, Number.isFinite(toSeq) ? toSeq : 999999) as Array<{
      seq: number;
      title: string;
      body: string;
    }>;

    if (!rows.length && (c.req.query('from') || c.req.query('to'))) {
      throw new AppError('VALIDATION', '所选范围没有已入库的定稿。');
    }
    const pieces = rows.map((r) => {
      const text = indent ? formatForPlatform(r.body, { indentFirstLine: true }) : r.body;
      if (format === 'md') {
        return `## 第 ${r.seq} 章 ${r.title}\n\n${text}`;
      }
      if (!includeTitles) return text;
      return `第 ${r.seq} 章 ${r.title}\n\n${text}`;
    });

    const content = format === 'md' ? `# ${book.title}\n\n${pieces.join('\n\n---\n\n')}` : pieces.join('\n\n');
    const range = c.req.query('from') && c.req.query('to') ? `-第${fromSeq}至${toSeq}章` : '';
    const filename = `${String(book.title)}${range}.${format}`;
    return new Response(content, {
      status: 200,
      headers: {
        'Content-Type': format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      },
    });
  });

  // ── 用量与估算费用 ──
  app.get('/api/books/:id/usage', (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const totals = `COUNT(*) AS calls, COALESCE(SUM(input_tokens),0) AS inputTokens,
      COALESCE(SUM(cached_tokens),0) AS cachedTokens, COALESCE(SUM(output_tokens),0) AS outputTokens,
      SUM(estimated_cost) AS cost, COUNT(*) - COUNT(estimated_cost) AS unpriced`;
    const byRole = db.prepare(`SELECT role, ${totals} FROM writing_usage WHERE book_id = ?
      GROUP BY role ORDER BY inputTokens DESC`).all(bookId);
    const byChapter = db.prepare(`SELECT seq, title, ${totals} FROM writing_usage WHERE book_id = ?
      GROUP BY seq, title ORDER BY seq DESC`).all(bookId);
    const total = db.prepare(`SELECT ${totals} FROM writing_usage WHERE book_id = ?`).get(bookId);
    const offset = Math.max(0, Math.trunc(Number(c.req.query('offset')) || 0));
    const calls = db.prepare(`SELECT id, role, seq, title, model, provider, task, mode, prompt_id AS prompt,
      input_tokens AS inputTokens, output_tokens AS outputTokens, cached_tokens AS cachedTokens,
      price_input_per_m AS priceIn, price_output_per_m AS priceOut, estimated_cost AS cost,
      duration_ms AS durationMs, created_at AS createdAt, status
      FROM writing_usage WHERE book_id = ? ORDER BY created_at DESC, id DESC LIMIT 25 OFFSET ?`).all(bookId,offset);
    return c.json({ total, byRole, byChapter, calls });
  });
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
