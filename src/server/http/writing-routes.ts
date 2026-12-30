import type { Hono } from 'hono';
import { z } from 'zod';
import { launchAssist } from './assist-routes.js';
import { ChapterContract, LlmRewrite } from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { resolveSparkPack } from '../../shared/starter-sparks.js';
import { countChars, normalizeBody } from '../../shared/text.js';
import { runForbiddenAndFatigueChecks } from '../checks/rules-words.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import {
  assertPreviousChaptersCommitted,
  resetStagedExtraction,
  saveChapterWorkspace,
  transitionChapter,
} from '../db/memory-repo.js';
import { parseBookSettings } from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { queryEntities, querySecretContext } from '../memory/queries.js';
import { toWriterEntity } from '../memory/visibility.js';
import { confirmChapterOutline } from '../planning/propose-outlines.js';
import { buildPacket, getLatestPacketForChapter } from '../retrieval/packet.js';
import { chooseDraftVariant, insertRevision, pasteAuthorDraft, upsertWorkspace } from '../writing/draft-job.js';

export interface WritingRouteDeps {
  db: SqliteDb;
  gateway: LlmGateway;
  jobs: JobExecutor;
}

export function registerWritingRoutes(app: Hono, deps: WritingRouteDeps): void {
  const { db, gateway, jobs } = deps;

  // 注册免密钥体验流式演示任务（清晰标注 demoPreview，绝不伪造未执行过的检查通过记录）
  jobs.register('demo_draft_chapter', async (ctx) => {
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');
    const ch = db
      .prepare(`SELECT id, book_id, seq, title, beat, target_chars, status FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number; title: string; beat: string; target_chars: number; status: string } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    const book = db
      .prepare(`SELECT id, title, genre, settings_json FROM books WHERE id = ?`)
      .get(ch.book_id) as { id: string; title: string; genre: string; settings_json: string };
    const spark = resolveSparkPack(book.genre, book.title);
    const castNames = queryEntities(db, ch.book_id, Math.max(0, ch.seq - 1))
      .filter((e) => e.type === 'character')
      .map((e) => e.name);
    const lead = castNames[0] || spark.concepts[0]?.protagonist || '主角';
    const ally = castNames[1] || '同伴';

    let fullText: string;
    let altText: string;
    if (ch.seq === 1) {
      fullText = spark.sampleDraft.variants[0];
      altText = spark.sampleDraft.variants[1];
    } else {
      const beatHint = ch.beat?.trim() || `承接上一章的暗线，${lead}与${ally}面对新一轮试探。`;
      fullText = [
        `第 ${ch.seq} 章《${ch.title || '新章'}》风声比预想中来得更快。`,
        `${lead}合上手里留下的线索，盯着窗外渐渐压低的天色——${beatHint}`,
        `门外脚步声刚停，${ally}压低声音推门进来，将一封没署名的急件拍在桌上：“上一回留下的尾巴已经惊动了暗处的人，咱们最多只有半个时辰。”`,
        `${lead}盯着信封上那道熟悉的折痕，心里不禁泛起一阵五味杂陈，手指缓缓收紧。`,
        `“怕也没用。”${lead}把灯芯挑亮一分，抬起眼，“既然对方先递了招，今晚就换我们来定规矩。”`,
      ].join('\n');
      altText = [
        `天还没亮透，${ally}就带着坏消息找上门来。`,
        `${beatHint}`,
        `${lead}听完一言不发，只把桌上的旧物件翻过背面，露出那道常人绝不会留意的刻痕：“别急着退，这一局才刚开牌。”`,
      ].join('\n');
    }

    const chunkCount = 12;
    const chunkSize = Math.max(1, Math.ceil(fullText.length / chunkCount));

    ctx.emitProgress('streaming', '正在流式生成示例体验稿…', 0, chunkCount);
    for (let i = 0; i < chunkCount; i++) {
      if (ctx.signal.aborted) return;
      const slice = fullText.slice(i * chunkSize, (i + 1) * chunkSize);
      if (slice) ctx.emitText(1, 1, slice);
      ctx.emitProgress('streaming', '正在流式生成示例体验稿…', i + 1, chunkCount);
      await new Promise((r) => setTimeout(r, 95));
    }

    writeTx(db, () => {
      const revA = insertRevision(db, {
        chapterId: chId,
        kind: 'draft',
        variant: 1,
        rawBody: fullText,
        meta: { demoPreview: true, modelId: 'demo-preview', label: `第 ${ch.seq} 章示例体验稿 A` },
      });
      insertRevision(db, {
        chapterId: chId,
        kind: 'draft',
        variant: 2,
        rawBody: altText,
        meta: { demoPreview: true, modelId: 'demo-preview', label: `第 ${ch.seq} 章示例体验稿 B` },
      });
      upsertWorkspace(db, chId, revA.id, revA.body);
      const now = systemClock.nowIso();
      db.prepare(`UPDATE findings SET status = 'stale' WHERE chapter_id = ? AND status = 'open'`).run(chId);

      // 诚实原则：只记录真正跑过的纯程序检查（C01 字数、C05 禁用/疲劳词），绝不伪造未执行的 AI 核对通过
      const bookSettings = parseBookSettings(book.settings_json);
      const realC05 = runForbiddenAndFatigueChecks(revA.body, bookSettings);
      const realChars = countChars(revA.body);
      for (const checkId of ['C01', 'C05']) {
        db.prepare(
          `INSERT INTO check_runs (id, chapter_id, revision_id, job_id, check_id, status, created_at)
           VALUES (?, ?, ?, ?, ?, 'succeeded', ?)`,
        ).run(defaultUlid.next(), chId, revA.id, ctx.job.id, checkId, now);
      }

      const insertedQuotes = new Set<string>();
      if (ch.seq === 1) {
        for (const fd of spark.sampleDraft.findings) {
          insertedQuotes.add(fd.quote);
          db.prepare(
            `INSERT INTO findings (id, chapter_id, revision_id, check_id, category, severity, message, quote, para, evidence_json, suggestion, autofixable, status, resolution_note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'open', '', ?)`,
          ).run(
            defaultUlid.next(),
            chId,
            revA.id,
            fd.checkId === 'C05' ? 'C05' : 'DEMO',
            fd.checkId === 'C05' ? fd.category : `示例修改演示·${fd.category}`,
            fd.severity,
            fd.message,
            fd.quote,
            fd.para,
            JSON.stringify(fd.evidence),
            fd.suggestion,
            now,
          );
        }
      }
      for (const issue of realC05) {
        if (Array.from(insertedQuotes).some((q) => q.includes(issue.quote) || issue.quote.includes(q))) continue;
        db.prepare(
          `INSERT INTO findings (id, chapter_id, revision_id, check_id, category, severity, message, quote, para, evidence_json, suggestion, autofixable, status, resolution_note, created_at)
           VALUES (?, ?, ?, 'C05', ?, ?, ?, ?, ?, '[]', ?, ?, 'open', '', ?)`,
        ).run(
          defaultUlid.next(),
          chId,
          revA.id,
          issue.category,
          issue.severity,
          issue.message,
          issue.quote,
          issue.para,
          issue.suggestion,
          issue.autofixable ? 1 : 0,
          now,
        );
      }
      if (realChars < Math.round(ch.target_chars * 0.6)) {
        db.prepare(
          `INSERT INTO findings (id, chapter_id, revision_id, check_id, category, severity, message, quote, para, evidence_json, suggestion, autofixable, status, resolution_note, created_at)
           VALUES (?, ?, ?, 'C01', 'char_count', 'info', ?, '', NULL, '[]', '当前为短篇幅体验稿；接入真实模型后可按目标字数完整展开。', 0, 'open', '', ?)`,
        ).run(defaultUlid.next(), chId, revA.id, `示例体验稿约 ${realChars} 字（目标 ${ch.target_chars} 字），AI 前文连贯核对未在离线示例模式下运行。`, now);
      }

      transitionChapter(
        db,
        chId,
        ['planned', 'outline_ready', 'outline_confirmed', 'questions_pending', 'ready_to_write', 'in_review'],
        'in_review',
      );
    });
  });

  // ── 章节详情（按 id 或 bookId+seq 获取写作台完整状态） ──
  app.get('/api/books/:id/chapters/:seq/detail', (c) => {
    const bookId = c.req.param('id');
    const seq = Number(c.req.param('seq'));
    if (!Number.isInteger(seq) || seq < 1) {
      throw new AppError('VALIDATION', '章节序号必须是正整数。');
    }
    const ch = db
      .prepare(`SELECT * FROM chapters WHERE book_id = ? AND seq = ?`)
      .get(bookId, seq) as Record<string, unknown> | undefined;
    if (!ch) throw new AppError('NOT_FOUND', `找不到第 ${seq} 章。`);
    return c.json(buildChapterDeskPayload(db, jobs, ch.id as string));
  });

  app.get('/api/chapters/:id/desk', (c) => {
    return c.json(buildChapterDeskPayload(db, jobs, c.req.param('id')));
  });

  // ── 细纲方案生成、查看与确认 ──
  app.post('/api/chapters/:id/propose-outlines', async (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    const raw = await c.req.json().catch(() => ({}));
    const note = typeof (raw as { note?: unknown }).note === 'string' ? (raw as { note: string }).note : '';
    const job = jobs.enqueue({
      bookId: ch.book_id,
      chapterId: chId,
      type: 'propose_outlines',
      params: { note },
    });
    return c.json({ jobId: job.id }, 202);
  });

  app.get('/api/chapters/:id/proposals', (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, planning_notes_json, confirmed_outline_id FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; planning_notes_json: string; confirmed_outline_id: string | null } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    const rows = db
      .prepare(`SELECT * FROM outline_proposals WHERE chapter_id = ? ORDER BY batch_no DESC, created_at ASC`)
      .all(chId) as Array<Record<string, unknown>>;
    return c.json({
      confirmedOutlineId: ch.confirmed_outline_id,
      planningNotes: safeJson(ch.planning_notes_json, { debts: [] }),
      proposals: rows.map((r) => ({
        id: r.id,
        batchNo: r.batch_no,
        angle: r.angle,
        pitch: r.pitch,
        source: r.source,
        status: r.status,
        cliches: safeJson(r.cliches_json as string, []),
        contract: safeJson(r.contract_json as string, null),
        review: safeJson(r.review_json as string, {}),
        createdAt: r.created_at,
      })),
    });
  });

  app.post('/api/chapters/:id/confirm-outline', async (c) => {
    const body = z
      .object({
        contract: ChapterContract,
        source: z.enum(['ai', 'author', 'mixed']).default('ai'),
        proposalId: z.string().nullable().optional(),
        skipPrepare: z.boolean().optional(),
        autoDraft: z.boolean().optional(),
      })
      .parse(await c.req.json());
    const res = confirmChapterOutline(db, jobs, {
      chapterId: c.req.param('id'),
      contract: body.contract,
      source: body.source,
      proposalId: body.proposalId,
      skipPrepare: body.skipPrepare,
      autoDraft: body.autoDraft,
    });
    return c.json(res);
  });

  // ── 备料与问题回答 ──
  app.post('/api/chapters/:id/prepare', (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    const job = jobs.enqueue({ bookId: ch.book_id, chapterId: chId, type: 'prepare_chapter' });
    return c.json({ jobId: job.id }, 202);
  });

  app.get('/api/chapters/:id/questions', (c) => {
    const rows = db
      .prepare(`SELECT * FROM questions WHERE chapter_id = ? ORDER BY is_blocking DESC, created_at ASC`)
      .all(c.req.param('id')) as Array<Record<string, unknown>>;
    return c.json({
      questions: rows.map((q) => ({
        id: q.id,
        source: q.source,
        para: q.para,
        markerText: q.marker_text,
        question: q.question,
        why: q.why,
        options: safeJson(q.options_json as string, []),
        isBlocking: Boolean(q.is_blocking),
        status: q.status,
        answer: q.answer,
        createdAt: q.created_at,
      })),
    });
  });

  app.patch('/api/questions/:id', async (c) => {
    const qId = c.req.param('id');
    const body = z
      .object({
        status: z.enum(['answered', 'dismissed']),
        answer: z.string().optional(),
        autoDraft: z.boolean().optional(),
      })
      .parse(await c.req.json());

    const q = db
      .prepare(`SELECT * FROM questions WHERE id = ?`)
      .get(qId) as
      | { id: string; chapter_id: string; source: string; para: number | null; marker_text: string; question: string }
      | undefined;
    if (!q) throw new AppError('NOT_FOUND', '找不到这个问题。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, status FROM chapters WHERE id = ?`)
      .get(q.chapter_id) as { id: string; book_id: string; seq: number; status: string };

    writeTx(db, () => {
      db.prepare(`UPDATE questions SET status = ?, answer = ? WHERE id = ?`).run(
        body.status,
        (body.answer ?? '').trim(),
        qId,
      );
    });

    // 阻塞问题答完只更新本章引用，不允许重新生成一批近义问题让作者反复确认。
    let prepareJobId: string | null = null;
    if (q.source === 'prepare') {
      const remainBlocking = db
        .prepare(`SELECT COUNT(*) AS cnt FROM questions WHERE chapter_id = ? AND source = 'prepare' AND status = 'open' AND is_blocking = 1`)
        .get(q.chapter_id) as { cnt: number };
      if (remainBlocking.cnt === 0 && ['questions_pending','ready_to_write'].includes(ch.status)) {
        const job = jobs.enqueue({
          bookId: ch.book_id,
          chapterId: ch.id,
          type: 'prepare_chapter',
          params: { afterAnswers:true,autoDraft:ch.status==='questions_pending' && Boolean(body.autoDraft) },
        });
        prepareJobId = job.id;
      }
    }

    // 若是正文标记问题且作者给出了答案，返回改写建议供作者点“采用”
    let suggestion: string | null = null;
    if (q.source === 'draft_marker' && body.status === 'answered' && body.answer?.trim()) {
      const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(q.chapter_id) as
        | { body: string }
        | undefined;
      if (ws) {
        const lines = ws.body.split('\n');
        const targetIdx = lines.findIndex((l) => q.marker_text && l.includes(q.marker_text));
        if (targetIdx >= 0) {
          try {
            const book = db.prepare(`SELECT style_guide FROM books WHERE id = ?`).get(ch.book_id) as { style_guide: string };
            const rw = await gateway.callObject({
              role: 'writer',
              promptId: 'rewrite_selection',
              vars: {
                count: '1',
                style: book.style_guide || '自然流畅',
                characters: '按正文语境',
                before: lines[targetIdx - 1] ?? '',
                selection: lines[targetIdx]!,
                after: lines[targetIdx + 1] ?? '',
                instruction: `去掉标记「${q.marker_text}」，并按作者确认的事实改写为：${body.answer.trim()}`,
              },
              schema: LlmRewrite,
              bookId: ch.book_id,
            });
            suggestion = rw.options[0]?.text ?? null;
          } catch {
            suggestion = lines[targetIdx]!.replace(q.marker_text, body.answer.trim());
          }
        }
      }
    }

    return c.json({ ok: true, prepareJobId, suggestion });
  });

  // ── 材料包查看与手工调整 ──
  app.get('/api/chapters/:id/packet', (c) => {
    const purposeRaw = c.req.query('purpose');
    const purpose = purposeRaw === 'writer' || purposeRaw === 'planner' || purposeRaw === 'checker' ? purposeRaw : undefined;
    const packet = getLatestPacketForChapter(db, c.req.param('id'), purpose);
    return c.json({ packet });
  });

  app.post('/api/chapters/:id/packet/adjust', async (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq, confirmed_outline_id FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number; confirmed_outline_id: string | null } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    const body = z
      .object({
        excludeSourceIds: z.array(z.string()).optional(),
        addEntityIds: z.array(z.string()).optional(),
        addQueries: z.array(z.string()).optional(),
      })
      .parse(await c.req.json());

    let contract = null;
    if (ch.confirmed_outline_id) {
      const pRow = db
        .prepare(`SELECT contract_json FROM outline_proposals WHERE id = ?`)
        .get(ch.confirmed_outline_id) as { contract_json: string } | undefined;
      if (pRow) contract = ChapterContract.parse(JSON.parse(pRow.contract_json));
    }

    const previous = db.prepare(`SELECT dependencies_json FROM writing_preparations
      WHERE chapter_id=? AND outline_id=? AND as_of_seq=?`).get(chId,ch.confirmed_outline_id,Math.max(0,ch.seq-1)) as
      { dependencies_json:string }|undefined;
    const deps=previous ? JSON.parse(previous.dependencies_json) : {};
    const built = await buildPacket(db, {
      chapterId: chId,
      purpose: 'writer',
      view: 'writer',
      asOf: Math.max(0, ch.seq - 1),
      contract,
      extraEntityIds:deps.extraEntityIds,extraThreadCodes:deps.extraThreadCodes,
      extraQueries:deps.extraQueries,extraSafeFragments:deps.extraSafeFragments,
      adjustments: body,
    });
    if(previous)db.prepare('UPDATE writing_preparations SET dependencies_json=? WHERE chapter_id=? AND outline_id=?')
      .run(JSON.stringify({...deps,adjustments:body}),chId,ch.confirmed_outline_id);
    return c.json({ packet: getLatestPacketForChapter(db, chId, 'writer'), built });
  });

  // ── 写正文、一键扩写、粘贴自写正文、多稿选稿 ──
  app.post('/api/chapters/:id/draft', (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    const job = jobs.enqueue({ bookId: ch.book_id, chapterId: chId, type: 'draft_chapter' });
    return c.json({ jobId: job.id }, 202);
  });

  app.post('/api/chapters/:id/expand', async (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq, status, target_chars FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number; status: string; target_chars: number } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    if (ch.status !== 'in_review') {
      throw new AppError('INVALID_STATE', '只有改稿中的章节才能一键扩写。');
    }
    const raw = await c.req.json().catch(() => ({}));
    const targetChars =
      typeof (raw as { targetChars?: unknown }).targetChars === 'number'
        ? Math.max(500, Math.min(20000, Math.round((raw as { targetChars: number }).targetChars)))
        : ch.target_chars || 3000;
    const job = jobs.enqueue({
      bookId: ch.book_id,
      chapterId: chId,
      type: 'expand_chapter',
      params: { targetChars },
    });
    return c.json({ jobId: job.id }, 202);
  });

  app.post('/api/chapters/:id/demo-draft', async (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq, status, confirmed_outline_id FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number; status: string; confirmed_outline_id: string | null } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    const raw = await c.req.json().catch(() => ({}));
    const parsedContract = ChapterContract.safeParse((raw as { contract?: unknown }).contract);
    if (parsedContract.success && !ch.confirmed_outline_id && ['planned', 'outline_ready'].includes(ch.status)) {
      confirmChapterOutline(db, jobs, {
        chapterId: chId,
        contract: parsedContract.data,
        source: 'author',
        skipPrepare: true,
        autoDraft: false,
      });
    }
    const job = jobs.enqueue({ bookId: ch.book_id, chapterId: chId, type: 'demo_draft_chapter' });
    return c.json({ jobId: job.id, demoPreview: true }, 202);
  });

  app.post('/api/chapters/:id/paste-draft', async (c) => {
    const body = z.object({ body: z.string().min(1) }).parse(await c.req.json());
    const rev = pasteAuthorDraft(db, c.req.param('id'), body.body);
    return c.json({ revision: rev }, 201);
  });

  app.post('/api/chapters/:id/choose-variant', async (c) => {
    const body = z
      .object({
        revisionId: z.string().optional(),
        customBody: z.string().optional(),
      })
      .parse(await c.req.json());
    const res = chooseDraftVariant(db, jobs, {
      chapterId: c.req.param('id'),
      revisionId: body.revisionId,
      customBody: body.customBody,
    });
    return c.json(res);
  });

  // ── 版本列表、手动存版本、恢复版本 ──
  app.get('/api/chapters/:id/revisions', (c) => {
    const rows = db
      .prepare(
        `SELECT id, rev_no AS revNo, kind, variant, parent_id AS parentId, body, char_count AS charCount, created_at AS createdAt
         FROM chapter_revisions WHERE chapter_id = ? ORDER BY rev_no DESC`,
      )
      .all(c.req.param('id'));
    return c.json({ revisions: rows });
  });

  app.post('/api/chapters/:id/revisions', async (c) => {
    const chId = c.req.param('id');
    const raw = await c.req.json().catch(() => ({}));
    const bodyParam = typeof (raw as { body?: unknown }).body === 'string' ? (raw as { body: string }).body : null;
    const saved = writeTx(db, () => {
      const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(chId) as
        | { body: string }
        | undefined;
      const content = bodyParam ?? ws?.body ?? '';
      if (!content.trim()) throw new AppError('VALIDATION', '正文为空，无法保存版本。');
      const rev = insertRevision(db, { chapterId: chId, kind: 'author', rawBody: content });
      upsertWorkspace(db, chId, rev.id, rev.body);
      return rev;
    });
    return c.json({ revision: saved }, 201);
  });

  app.post('/api/chapters/:id/revisions/:rev/restore', (c) => {
    const chId = c.req.param('id');
    const revId = c.req.param('rev');
    const result = writeTx(db, () => {
      const old = db
        .prepare(`SELECT body FROM chapter_revisions WHERE id = ? AND chapter_id = ?`)
        .get(revId, chId) as { body: string } | undefined;
      if (!old) throw new AppError('NOT_FOUND', '找不到要恢复的版本。');

      // 恢复前若工作区有尚未存成版本的改动，先自动存一份快照，确保绝不丢失当前修改
      let autoSavedSnapshot: { id: string; revNo: number } | null = null;
      const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(chId) as
        | { body: string }
        | undefined;
      const latestRev = db
        .prepare(`SELECT body FROM chapter_revisions WHERE chapter_id = ? ORDER BY rev_no DESC LIMIT 1`)
        .get(chId) as { body: string } | undefined;
      if (ws && ws.body.trim()) {
        const normalizedWs = normalizeBody(ws.body);
        if (normalizedWs && normalizedWs !== (latestRev?.body ?? '')) {
          const snap = insertRevision(db, {
            chapterId: chId,
            kind: 'author',
            rawBody: ws.body,
            meta: { autoSnapshotBeforeRestore: true },
          });
          autoSavedSnapshot = { id: snap.id, revNo: snap.revNo };
        }
      }

      const next = insertRevision(db, {
        chapterId: chId,
        kind: 'author',
        parentId: revId,
        rawBody: old.body,
        meta: { restoredFrom: revId },
      });
      upsertWorkspace(db, chId, next.id, next.body);
      return { revision: next, autoSavedSnapshot };
    });
    return c.json(result);
  });

  // ── 新编辑器将改写纳入候选历史，保留旧客户端同步请求 ──
  app.post('/api/chapters/:id/rewrite', async (c) => {
    const chId = c.req.param('id');
    const raw = await c.req.json();
    if(raw && typeof raw==='object' && 'input' in raw) return c.json(await launchAssist(deps,chId,raw,true),202);
    const ch = db
      .prepare(`SELECT id, book_id, seq FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    const body = z
      .object({
        before: z.string().default(''),
        selection: z.string().min(1),
        after: z.string().default(''),
        instruction: z.string().min(1),
        count: z.number().int().min(1).max(3).default(2),
      })
      .parse(raw);

    const book = db.prepare(`SELECT style_guide FROM books WHERE id = ?`).get(ch.book_id) as { style_guide: string };
    const asOf = Math.max(0, ch.seq - 1);
    const entities = queryEntities(db, ch.book_id, asOf).filter((e) => e.type === 'character' && (e.tier === 'core' || e.tier === 'important'));
    const secretCtx = querySecretContext(db, ch.book_id, asOf, []);
    const characters = entities
      .filter((e) => !secretCtx.unrevealedAliases.some((u) => u.entityId === e.id && body.selection.includes(u.alias)))
      .map((e) => {
        const we = toWriterEntity(e, e.aliases, asOf, []);
        return `${we.name}：${we.speechHabits.join('；') || we.description}`;
      })
      .join('\n');

    const res = await gateway.callObject({
      role: 'writer',
      promptId: 'rewrite_selection',
      chapterId: ch.id,
      vars: {
        count: String(body.count),
        style: book.style_guide || '自然流畅',
        characters: characters || '无',
        before: body.before.slice(-500),
        selection: body.selection,
        after: body.after.slice(0, 500),
        instruction: body.instruction,
      },
      schema: LlmRewrite,
      bookId: ch.book_id,
    });
    return c.json(res);
  });

  // ── 撤回定稿（取消运行中的提取任务、清理暂存并回到改稿中） ──
  app.post('/api/chapters/:id/unfinalize', async (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, status FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; status: string } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    if (!['finalized', 'facts_review'].includes(ch.status)) {
      throw new AppError('INVALID_STATE', '只有已定稿或核对变化中的章节才能撤回定稿。');
    }

    const activeJobs = jobs
      .listJobs({ bookId: ch.book_id, status: ['queued', 'running'] })
      .filter((j) => j.chapterId === chId && j.type === 'extract_facts');
    for (const j of activeJobs) {
      jobs.cancel(j.id);
      await jobs.waitForJob(j.id).catch(() => {});
    }

    writeTx(db, () => {
      resetStagedExtraction(db, ch.book_id, chId);
      db.prepare(`UPDATE chapters SET final_revision_id = NULL, updated_at = ? WHERE id = ?`).run(
        systemClock.nowIso(),
        chId,
      );
      transitionChapter(db, chId, ['finalized', 'facts_review'], 'in_review');
    });
    return c.json({ ok: true, status: 'in_review' });
  });

  // 保持 saveChapterWorkspace 被引用以方便后续共享
  void saveChapterWorkspace;
}

function safeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function buildChapterDeskPayload(db: SqliteDb, jobs: JobExecutor, chId: string) {
  const ch = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(chId) as Record<string, unknown> | undefined;
  if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
  const bookId = ch.book_id as string;
  const book = db.prepare(`SELECT id, title, genre, settings_json FROM books WHERE id = ?`).get(bookId) as {
    id: string;
    title: string;
    genre: string;
    settings_json: string;
  };
  const chaptersNav = db
    .prepare(`SELECT id, seq, title, status, is_key AS isKey FROM chapters WHERE book_id = ? ORDER BY seq ASC`)
    .all(bookId);
  const ws = db.prepare(`SELECT * FROM chapter_workspaces WHERE chapter_id = ?`).get(chId) as
    | { chapter_id: string; base_revision_id: string; body: string; version: number; updated_at: string }
    | undefined;
  const latestDraftRevs = db
    .prepare(
      `SELECT id, rev_no AS revNo, kind, variant, parent_id AS parentId, body, char_count AS charCount, meta_json AS metaJson, created_at AS createdAt
       FROM chapter_revisions WHERE chapter_id = ? ORDER BY rev_no DESC`,
    )
    .all(chId) as Array<{
    id: string;
    revNo: number;
    kind: string;
    variant: number;
    body: string;
    charCount: number;
    metaJson: string;
    parentId: string | null;
    createdAt: string;
  }>;
  const activeBaseRev = ws ? latestDraftRevs.find((r) => r.id === ws.base_revision_id) : latestDraftRevs[0];
  const isDemoDraft = Boolean(safeJson<{ demoPreview?: boolean }>(activeBaseRev?.metaJson, {}).demoPreview);

  let confirmedOutline = null;
  if (ch.confirmed_outline_id) {
    const p = db
      .prepare(`SELECT id, angle, pitch, contract_json, source FROM outline_proposals WHERE id = ?`)
      .get(ch.confirmed_outline_id) as Record<string, unknown> | undefined;
    if (p) {
      confirmedOutline = {
        id: p.id,
        angle: p.angle,
        pitch: p.pitch,
        source: p.source,
        contract: safeJson(p.contract_json as string, null),
      };
    }
  }

  const proposals = db
    .prepare(`SELECT * FROM outline_proposals WHERE chapter_id = ? AND status = 'proposed' ORDER BY batch_no DESC, created_at ASC`)
    .all(chId) as Array<Record<string, unknown>>;

  const questions = db
    .prepare(`SELECT * FROM questions WHERE chapter_id = ? AND status <> 'stale' ORDER BY is_blocking DESC, created_at ASC`)
    .all(chId) as Array<Record<string, unknown>>;

  const activeJobs = jobs
    .listJobs({ bookId, status: ['queued', 'running'] })
    .filter(
      (j) =>
        (j.chapterId === chId || j.chapterId === null) &&
        !['rebuild_wiki', 'post_commit', 'health_check'].includes(j.type),
    );

  // 暴露本章最近一次前台任务是否失败/中断，避免 AI 出错时写作台静默无提示
  const latestChJob = db
    .prepare(
      `SELECT id, type, status, error_code AS errorCode, error_message AS errorMessage, finished_at AS finishedAt
       FROM jobs
       WHERE book_id = ? AND chapter_id = ? AND type NOT IN ('rebuild_wiki', 'post_commit', 'health_check')
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    )
    .get(bookId, chId) as
    | { id: string; type: string; status: string; errorCode: string | null; errorMessage: string | null; finishedAt: string | null }
    | undefined;
  const lastFailedJob =
    latestChJob && ['failed', 'interrupted'].includes(latestChJob.status) ? latestChJob : null;

  const checkRuns = ws
    ? (db
        .prepare(
          `SELECT check_id AS checkId, status, error_code AS errorCode, error_message AS errorMessage, created_at AS createdAt
           FROM check_runs WHERE chapter_id = ? AND revision_id = ? ORDER BY created_at DESC, rowid DESC`,
        )
        .all(chId, ws.base_revision_id) as Array<{ checkId: string; status: string; errorCode: string | null; errorMessage: string | null; createdAt: string }>)
    : [];

  // 每项检查只取最新一条结果
  const latestCheckMap = new Map<string, (typeof checkRuns)[number]>();
  for (const r of checkRuns) {
    if (!latestCheckMap.has(r.checkId)) latestCheckMap.set(r.checkId, r);
  }

  const findingsRaw = db
    .prepare(
      `SELECT f.*, c.verdict AS claimVerdict
       FROM findings f LEFT JOIN claims c ON c.id = f.claim_id
       WHERE f.chapter_id = ? AND f.status <> 'stale'
       ORDER BY CASE f.severity WHEN 'blocker' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, COALESCE(f.para, 9999) ASC`,
    )
    .all(chId) as Array<Record<string, unknown>>;

  const wsLines = (ws?.body ?? '').split('\n');
  const findings = findingsRaw.map((f) => {
    const quote = String(f.quote ?? '');
    const para = typeof f.para === 'number' ? f.para : null;
    const possiblyOutdated =
      Boolean(ws) && quote.length > 0 && para !== null && !(wsLines[para - 1] ?? '').includes(quote);
    return {
      id: f.id,
      checkId: f.check_id,
      category: f.category,
      severity: f.severity,
      message: f.message,
      quote,
      para,
      evidence: safeJson(f.evidence_json as string, []),
      suggestion: f.suggestion,
      autofixable: Boolean(f.autofixable),
      claimId: f.claim_id,
      status: f.status,
      resolutionNote: f.resolution_note,
      possiblyOutdated,
    };
  });

  const entities = queryEntities(db, bookId, Math.max(0, Number(ch.seq) - 1)).filter((e) => e.type === 'character');
  const finalRev = ch.final_revision_id
    ? latestDraftRevs.find((r) => r.id === ch.final_revision_id) ?? null
    : null;

  return {
    book: { id: book.id, title: book.title, genre: book.genre },
    chapter: {
      id: ch.id,
      seq: ch.seq,
      title: ch.title,
      beat: ch.beat,
      isKey: Boolean(ch.is_key),
      targetChars: ch.target_chars,
      status: ch.status,
      publishedAt: ch.published_at,
      planningNotes: safeJson(ch.planning_notes_json as string, { debts: [] }),
      extractionReport: safeJson(ch.extraction_report_json as string, { expectedButAbsent: [], dropped: [] }),
    },
    chaptersNav,
    castPreview: entities.slice(0, 8).map((e) => ({ id: e.id, name: e.name, description: e.description })),
    workspace: ws ?? null,
    revisions: latestDraftRevs,
    finalRevision: finalRev,
    confirmedOutline,
    proposals: proposals.map((r) => ({
      id: r.id,
      angle: r.angle,
      pitch: r.pitch,
      source: r.source,
      status: r.status,
      cliches: safeJson(r.cliches_json as string, []),
      contract: safeJson(r.contract_json as string, null),
      review: safeJson(r.review_json as string, {}),
    })),
    questions: questions.map((q) => ({
      id: q.id,
      source: q.source,
      para: q.para,
      markerText: q.marker_text,
      question: q.question,
      why: q.why,
      options: safeJson(q.options_json as string, []),
      isBlocking: Boolean(q.is_blocking),
      status: q.status,
      answer: q.answer,
    })),
    checkRuns: Array.from(latestCheckMap.values()),
    findings,
    activeJobs: activeJobs.map((j) => ({
      id: j.id,
      type: j.type,
      status: j.status,
      progress: j.progress,
      startedAt: j.startedAt,
      createdAt: j.createdAt,
    })),
    lastFailedJob,
    isDemoDraft,
    awaitingVariantChoice: !ws && latestDraftRevs.filter((r) => r.kind === 'draft').length > 1,
    autofixAvailable: (() => {
      const latestAutofix = latestDraftRevs.find((r) => r.kind === 'autofix');
      if (!latestAutofix || !ws) return null;
      return latestAutofix.body !== ws.body && latestAutofix.revNo > (latestDraftRevs.find((r) => r.id === ws.base_revision_id)?.revNo ?? 0)
        ? latestAutofix
        : null;
    })(),
  };
}
