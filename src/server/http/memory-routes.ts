import path from 'node:path';
import type { Hono } from 'hono';
import { z } from 'zod';
import { CommitFactsBody, ManualLedgerBody } from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { resolveSparkPack } from '../../shared/starter-sparks.js';
import { deleteBook } from '../db/books.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import {
  allocateShortCode,
  assertPreviousChaptersCommitted,
  commitChapterFactsTx,
  finalizeChapter,
  insertManualLedgerEvent,
  mergeCommittedEntities,
  reopenChapter,
  resetStagedExtraction,
  saveChapterWorkspace,
  supersedeLedgerEvent,
  transitionChapter,
} from '../db/memory-repo.js';
import { resolveFixturesDir } from '../db/paths.js';
import { getCoreRolesStatus } from '../db/settings.js';
import { importMiniBook, loadMiniBookFixture } from '../db/seed-mini-book.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import {
  queryAttributeDefs,
  queryEntities,
  queryKnowledgeMatrix,
  queryLatestCommittedSeq,
  queryPlotlines,
  queryPowerLevels,
  queryPropositions,
  queryRelationsAuthor,
  queryRelationsWriter,
  queryResources,
  querySecretContext,
  queryStateHistory,
  queryStatesAuthor,
  queryStatesWriter,
  queryThreads,
  queryTimelineSafe,
  queryWorldRules,
  type MemoryView,
} from '../memory/queries.js';
import {
  formatStanceLabel,
  formatThreadActionLabel,
  formatTruthLabel,
  toWriterEntity,
  toWriterView,
} from '../memory/visibility.js';
import { getWikiPageDetail, getWikiPages } from '../memory/wiki.js';
import { searchBookMemory } from '../retrieval/hybrid.js';
import { invalidateVectorCache } from '../retrieval/vector.js';

export interface MemoryRouteDeps {
  db: SqliteDb;
  gateway: LlmGateway;
  jobs: JobExecutor;
}

function parseView(raw: string | undefined): MemoryView {
  return raw === 'writer' ? 'writer' : 'author';
}

function parseAsOf(db: SqliteDb, bookId: string, raw: string | undefined): number {
  if (raw === undefined || raw === '') {
    return queryLatestCommittedSeq(db, bookId);
  }
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new AppError('VALIDATION', '截至章节（asOf）必须是不小于 0 的整数。');
  }
  return n;
}

function assertBookExists(db: SqliteDb, bookId: string): { id: string; title: string; genre: string } {
  const row = db.prepare(`SELECT id, title, genre FROM books WHERE id = ?`).get(bookId) as
    | { id: string; title: string; genre: string }
    | undefined;
  if (!row) {
    throw new AppError('NOT_FOUND', `找不到这本书（${bookId}）。`);
  }
  return row;
}

export function registerMemoryRoutes(app: Hono, deps: MemoryRouteDeps): void {
  const { db, gateway, jobs } = deps;

  // ── 示例书一键导入 & 书籍详情/删除 ──
  app.post('/api/books/demo-mini-book', (c) => {
    const fixturePath = path.join(resolveFixturesDir(), 'mini-book.json');
    const fixture = loadMiniBookFixture(fixturePath);
    const imported = importMiniBook(db, fixture);
    return c.json({ bookId: imported.bookId, title: fixture.book.title }, 201);
  });

  app.get('/api/books/:id', (c) => {
    const bookId = c.req.param('id');
    const book = assertBookExists(db, bookId);
    const chapters = db
      .prepare(
        `SELECT id, seq, title, status, is_key AS isKey, target_chars AS targetChars, committed_at AS committedAt, published_at AS publishedAt
         FROM chapters WHERE book_id = ? ORDER BY seq ASC`,
      )
      .all(bookId) as Array<{
      id: string;
      seq: number;
      title: string;
      status: string;
      isKey: number;
      targetChars: number;
      committedAt: string | null;
      publishedAt: string | null;
    }>;
    const maxCommittedSeq = queryLatestCommittedSeq(db, bookId);
    return c.json({ book, maxCommittedSeq, chapters });
  });

  app.delete('/api/books/:id', async (c) => {
    const bookId = c.req.param('id');
    const book = assertBookExists(db, bookId);
    const raw = await c.req.json().catch(() => ({}));
    const body = z.object({ confirmTitle: z.string().min(1) }).parse(raw);
    if (body.confirmTitle.trim() !== book.title.trim()) {
      throw new AppError('VALIDATION', `确认书名不匹配，请输入完整书名「${book.title}」后再删除。`);
    }
    deleteBook(db, bookId);
    invalidateVectorCache(bookId);
    return c.json({ ok: true });
  });

  // ── 指定章节原文段落（用于右侧原文溯源抽屉高亮） ──
  app.get('/api/books/:id/chapters/:seq/text', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const seq = Number(c.req.param('seq'));
    if (!Number.isInteger(seq) || seq < 1) {
      throw new AppError('VALIDATION', '章节序号必须是正整数。');
    }
    const ch = db
      .prepare(
        `SELECT c.id, c.seq, c.title, c.status, r.id AS revisionId, r.body, r.char_count AS charCount
         FROM chapters c
         LEFT JOIN chapter_revisions r ON r.id = c.final_revision_id
         WHERE c.book_id = ? AND c.seq = ?`,
      )
      .get(bookId, seq) as
      | {
          id: string;
          seq: number;
          title: string;
          status: string;
          revisionId: string | null;
          body: string | null;
          charCount: number | null;
        }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', `找不到第 ${seq} 章。`);
    const body = ch.body ?? '';
    return c.json({
      chapter: { id: ch.id, seq: ch.seq, title: ch.title, status: ch.status, revisionId: ch.revisionId },
      paragraphs: body ? body.split('\n') : [],
      charCount: ch.charCount ?? 0,
    });
  });

  // ── 章节工作区、定稿、待确认变化、入库、重开、发布 ──
  app.get('/api/chapters/:id', (c) => {
    const chId = c.req.param('id');
    const ch = db.prepare(`SELECT * FROM chapters WHERE id = ?`).get(chId) as Record<string, unknown> | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到该章节。');
    const ws = db.prepare(`SELECT * FROM chapter_workspaces WHERE chapter_id = ?`).get(chId) ?? null;
    return c.json({ chapter: ch, workspace: ws });
  });

  app.put('/api/chapters/:id/workspace', async (c) => {
    const body = z.object({ body: z.string(), version: z.number().int().min(1) }).parse(await c.req.json());
    const res = saveChapterWorkspace(db, c.req.param('id'), body.body, body.version);
    return c.json(res);
  });

  app.post('/api/chapters/:id/finalize', async (c) => {
    const chId = c.req.param('id');
    const ch = db.prepare(`SELECT book_id,seq FROM chapters WHERE id = ?`).get(chId) as { book_id: string;seq:number } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到该章节。');
    const raw = await c.req.json().catch(() => ({}));
    const parsedRaw = raw as { allowFailedChecks?: unknown; body?: unknown; version?: unknown };
    // 保持版本校验。确认提示、复读等阻断返回时，必须同时回滚本次兜底保存产生的版本号。
    const fin = writeTx(db, () => {
      assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
      if (typeof parsedRaw.body === 'string' && typeof parsedRaw.version === 'number') {
        saveChapterWorkspace(db, chId, parsedRaw.body, parsedRaw.version);
      }
      if (parsedRaw.allowFailedChecks !== true) {
        const latest = db.prepare(
          `SELECT check_id FROM (
             SELECT r.check_id, r.status,
               ROW_NUMBER() OVER (PARTITION BY r.check_id ORDER BY r.created_at DESC, r.rowid DESC) AS rn
             FROM check_runs r JOIN chapter_workspaces w
               ON w.chapter_id = r.chapter_id AND w.base_revision_id = r.revision_id
             WHERE r.chapter_id = ?
           ) WHERE rn = 1 AND status = 'failed' ORDER BY check_id`,
        ).all(chId) as Array<{ check_id: string }>;
        const failedChecks = latest.map((row) => row.check_id);
        if (failedChecks.length > 0) {
          throw new AppError(
            'UNRESOLVED_BLOCKERS',
            `有 ${failedChecks.length} 项检查上次没有完成（${failedChecks.join('、')}）。你可以先重查，或确认「仍然定稿」。`,
            { failedChecks },
          );
        }
      }
      return finalizeChapter(db, chId);
    });
    const revMetaRow = db
      .prepare(`SELECT meta_json FROM chapter_revisions WHERE chapter_id = ? AND kind = 'draft' ORDER BY rev_no DESC LIMIT 1`)
      .get(chId) as { meta_json: string } | undefined;
    const isDemoDraft = Boolean(revMetaRow?.meta_json && revMetaRow.meta_json.includes('"demoPreview":true'));
    const rolesReady = getCoreRolesStatus(db).coreRolesConfigured;
    if (!rolesReady && isDemoDraft) {
      const chRow = db
        .prepare(`SELECT id, book_id, seq FROM chapters WHERE id = ?`)
        .get(chId) as { id: string; book_id: string; seq: number };
      const bookRow = db
        .prepare(`SELECT title, genre FROM books WHERE id = ?`)
        .get(chRow.book_id) as { title: string; genre: string };
      const spark = resolveSparkPack(bookRow.genre, bookRow.title);
      const now = systemClock.nowIso();
      writeTx(db, () => {
        if (chRow.seq === 1) {
          spark.sampleDraft.facts.events.forEach((ev, idx) => {
            db.prepare(
              `INSERT INTO ledger_events (id, book_id, chapter_id, revision_id, seq, ordinal, kind, summary, evidence_quote, evidence_para, risk, status, origin, created_at)
               VALUES (?, ?, ?, ?, ?, ?, 'event', ?, ?, ?, ?, 'pending', 'extracted', ?)`,
            ).run(
              defaultUlid.next(),
              chRow.book_id,
              chRow.id,
              fin.revisionId,
              chRow.seq,
              idx + 1,
              ev.summary,
              ev.evidence_quote,
              ev.evidence_para,
              ev.risk,
              now,
            );
          });
          for (const ne of spark.sampleDraft.facts.newEntities) {
            const exists = db
              .prepare(`SELECT id FROM entities WHERE book_id = ? AND name = ?`)
              .get(chRow.book_id, ne.name);
            if (!exists) {
              const code = allocateShortCode(db, chRow.book_id, 'E');
              db.prepare(
                `INSERT INTO entities (id, book_id, code, type, name, tier, description, created_seq, is_provisional, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, 'secondary', ?, ?, 1, ?, ?)`,
              ).run(defaultUlid.next(), chRow.book_id, code, ne.type, ne.name, ne.description, chRow.seq, now, now);
            }
          }
        }
        transitionChapter(db, chId, ['finalized'], 'facts_review');
      });
      return c.json({ ...fin, jobId: null, demoPreview: true }, 202);
    }

    // 未配置模型且作者自贴正文定稿时，不再排必然失败的提取任务，直接进入确认入库页避免卡死
    if (!rolesReady) {
      writeTx(db, () => {
        db.prepare(`UPDATE chapters SET extraction_report_json = ?, updated_at = ? WHERE id = ?`).run(
          JSON.stringify({
            expectedButAbsent: [],
            dropped: [],
            skippedReason: '尚未配置 AI 模型，已跳过自动整理变化；你可以直接确认入库，或配好模型后点「重新整理变化」。',
          }),
          systemClock.nowIso(),
          chId,
        );
        transitionChapter(db, chId, ['finalized'], 'facts_review');
      });
      return c.json({ ...fin, jobId: null, skippedExtract: true }, 202);
    }

    let jobId: string | null = null;
    try {
      const job = jobs.enqueue({ bookId: ch.book_id, chapterId: chId, type: 'extract_facts' });
      jobId = job.id;
    } catch {
      jobId = null;
    }
    return c.json({ ...fin, jobId }, 202);
  });

  // ── 定稿后提取失败的逃生通道：重试提取 / 跳过提取直接入库 ──
  app.post('/api/chapters/:id/retry-extract', (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, status FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; status: string } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到该章节。');
    if (!['finalized', 'facts_review'].includes(ch.status)) {
      throw new AppError('INVALID_STATE', '只有已定稿或核对变化中的章节才能重新整理变化。');
    }
    if (!getCoreRolesStatus(db).coreRolesConfigured) {
      throw new AppError('MODEL_NOT_CONFIGURED', '尚未配置模型，无法运行 AI 整理变化；请先前往设置页配置模型，或直接点「跳过提取并入库」。');
    }
    // 定稿未变时沿用已完成步骤。runStep 会校验版本、上下文和前序步骤的输入摘要。
    if (ch.status === 'finalized') {
      const latest = db.prepare(
        "SELECT id, status FROM jobs WHERE chapter_id = ? AND type = 'extract_facts' ORDER BY rowid DESC LIMIT 1",
      ).get(chId) as { id: string; status: string } | undefined;
      if (latest && ['failed', 'interrupted'].includes(latest.status)) {
        const job = jobs.resume(latest.id);
        return c.json({ jobId: job.id }, 202);
      }
    }
    writeTx(db, () => {
      resetStagedExtraction(db, ch.book_id, chId);
      if (ch.status === 'facts_review') {
        transitionChapter(db, chId, ['facts_review'], 'finalized');
      }
    });
    const job = jobs.enqueue({ bookId: ch.book_id, chapterId: chId, type: 'extract_facts' });
    return c.json({ jobId: job.id }, 202);
  });

  app.post('/api/chapters/:id/skip-extract', (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, status FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; status: string } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到该章节。');
    if (ch.status === 'facts_review') {
      return c.json({ ok: true, status: 'facts_review' });
    }
    if (ch.status !== 'finalized') {
      throw new AppError('INVALID_STATE', '只有刚定稿尚未完成整理的章节才能跳过提取。');
    }
    writeTx(db, () => {
      db.prepare(`UPDATE chapters SET extraction_report_json = ?, updated_at = ? WHERE id = ?`).run(
        JSON.stringify({
          expectedButAbsent: [],
          dropped: [],
          skippedReason: '已跳过自动整理变化，可直接点「确认并进入下一章」入库，后续随时可在故事记忆页补录。',
        }),
        systemClock.nowIso(),
        chId,
      );
      transitionChapter(db, chId, ['finalized'], 'facts_review');
    });
    return c.json({ ok: true, status: 'facts_review' });
  });

  app.get('/api/chapters/:id/facts', (c) => {
    const chId = c.req.param('id');
    const ch = db
      .prepare(`SELECT id, book_id, seq, status, extraction_report_json FROM chapters WHERE id = ?`)
      .get(chId) as
      | { id: string; book_id: string; seq: number; status: string; extraction_report_json: string }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到该章节。');
    const pendingEvents = db
      .prepare(`SELECT * FROM ledger_events WHERE chapter_id = ? AND status = 'pending' ORDER BY ordinal ASC`)
      .all(chId);
    const provisionalEntities = db
      .prepare(`SELECT * FROM entities WHERE book_id = ? AND created_seq = ? AND is_provisional = 1`)
      .all(ch.book_id, ch.seq);
    let report = { expectedButAbsent: [], dropped: [] };
    try {
      report = JSON.parse(ch.extraction_report_json) as typeof report;
    } catch {
      // ignore
    }
    return c.json({
      chapterId: ch.id,
      seq: ch.seq,
      status: ch.status,
      events: pendingEvents,
      newEntities: provisionalEntities,
      report,
    });
  });

  app.post('/api/chapters/:id/commit', async (c) => {
    const chId = c.req.param('id');
    const body = CommitFactsBody.parse(await c.req.json());
    const result = commitChapterFactsTx(db, {
      chapterId: chId,
      body,
      enqueueFollowUpJobs: ({ bookId, chapterId }) => {
        const wikiJob = jobs.enqueue({ bookId, chapterId, type: 'rebuild_wiki', autoStart: false });
        const postJob = jobs.enqueue({ bookId, chapterId, type: 'post_commit', autoStart: false });
        return { wikiJobId: wikiJob.id, postCommitJobId: postJob.id };
      },
    });
    if (result.queuedWikiJobId) setTimeout(() => void jobs.startAsync(result.queuedWikiJobId!).catch(() => {}), 0);
    if (result.queuedPostCommitJobId) setTimeout(() => void jobs.startAsync(result.queuedPostCommitJobId!).catch(() => {}), 0);
    return c.json(result);
  });

  app.post('/api/chapters/:id/reopen', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = z.object({ unlock: z.boolean().optional() }).parse(raw);
    const res = reopenChapter(db, c.req.param('id'), Boolean(body.unlock));
    return c.json(res);
  });

  app.post('/api/chapters/:id/publish', (c) => {
    const chId = c.req.param('id');
    const ch = db.prepare(`SELECT id, status FROM chapters WHERE id = ?`).get(chId) as
      | { id: string; status: string }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到该章节。');
    const now = systemClock.nowIso();
    writeTx(db, () => {
      db.prepare(`UPDATE chapters SET published_at = ?, updated_at = ? WHERE id = ?`).run(now, now, chId);
    });
    return c.json({ ok: true, publishedAt: now });
  });

  // ── 实体名录与合并 ──
  app.get('/api/books/:id/entities', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const entities = queryEntities(db, bookId, asOf);
    const props = queryPropositions(db, bookId, asOf);
    const propCodeById = new Map(props.map((p) => [p.id, p.code]));

    if (view === 'writer') {
      return c.json({
        asOf,
        view,
        entities: entities.map((e) => ({
          id: e.id,
          ...toWriterEntity(e, e.aliases, asOf, [], propCodeById),
        })),
      });
    }

    return c.json({ asOf, view, entities });
  });

  app.get('/api/entities/:id', (c) => {
    const id = c.req.param('id');
    const row = db.prepare(`SELECT * FROM entities WHERE id = ?`).get(id) as
      | { id: string; book_id: string }
      | undefined;
    if (!row) throw new AppError('NOT_FOUND', '找不到该实体。');
    const asOf = parseAsOf(db, row.book_id, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const entities = queryEntities(db, row.book_id, asOf);
    const ent = entities.find((e) => e.id === id);
    if (!ent) throw new AppError('NOT_FOUND', '截至该章时该实体尚未建立或已被合并。');
    const states =
      view === 'writer'
        ? queryStatesWriter(db, row.book_id, asOf).filter((s) => s.subject_key === id && !s.subject_mask)
        : queryStatesAuthor(db, row.book_id, asOf, id);
    const history = queryStateHistory(db, row.book_id, { subjectId: id }, asOf, view);
    return c.json({ asOf, view, entity: ent, states, history });
  });

  app.patch('/api/entities/:id', async (c) => {
    const id = c.req.param('id');
    const body = z
      .object({
        name: z.string().min(1).optional(),
        description: z.string().optional(),
        tier: z.enum(['core', 'important', 'secondary', 'minor']).optional(),
        secret_notes: z.string().optional(),
      })
      .parse(await c.req.json());
    const now = systemClock.nowIso();
    writeTx(db, () => {
      const cur = db.prepare(`SELECT * FROM entities WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      if (!cur) throw new AppError('NOT_FOUND', '找不到该实体。');
      db.prepare(
        `UPDATE entities SET name = ?, description = ?, tier = ?, secret_notes = ?, updated_at = ? WHERE id = ?`,
      ).run(
        body.name ?? cur.name,
        body.description ?? cur.description,
        body.tier ?? cur.tier,
        body.secret_notes ?? cur.secret_notes,
        now,
        id,
      );
    });
    return c.json({ ok: true });
  });

  app.post('/api/entities/:id/merge', async (c) => {
    const body = z
      .object({
        targetEntityId: z.string().min(1),
        aliasIsSecret: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const result = mergeCommittedEntities(db, c.req.param('id'), body.targetEntityId, body.aliasIsSecret);
    invalidateVectorCache();
    return c.json(result);
  });

  // ── 状态、资源、关系与历史溯源 ──
  app.get('/api/books/:id/state', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const filterEntityId = c.req.query('entity') || undefined;

    const entities = queryEntities(db, bookId, asOf);
    const entityMap = new Map(entities.map((e) => [e.id, e]));
    const attrDefs = queryAttributeDefs(db, bookId, asOf);
    const attrLabels = new Map(attrDefs.map((a) => [a.key, a.label]));
    const secretCtx = querySecretContext(db, bookId, asOf, []);

    const rawStates =
      view === 'writer'
        ? queryStatesWriter(db, bookId, asOf)
        : queryStatesAuthor(db, bookId, asOf, filterEntityId);
    const rawRelations =
      view === 'writer'
        ? queryRelationsWriter(db, bookId, asOf)
        : queryRelationsAuthor(db, bookId, asOf, filterEntityId);
    const resources = queryResources(db, bookId, asOf, view);

    const states = rawStates
      .map((s) => {
        if (view === 'writer') {
          const masked = Boolean(s.subject_mask);
          if (filterEntityId && (masked || s.subject_key !== filterEntityId)) return null;
          const rendered = toWriterView(
            { row: s, entityMap, unrevealedAliases: secretCtx.unrevealedAliases, attrLabels },
            asOf,
            [],
          );
          if (!rendered) return null;
          const objMasked = Boolean(s.object_mask);
          const displayVal = objMasked
            ? s.object_mask!
            : s.object_key
              ? entityMap.get(s.object_key)?.name ?? s.value_text ?? ''
              : s.value_text ?? (s.value_num !== null ? String(s.value_num) : '');
          return {
            id: s.id,
            groupKey: rendered.groupKey,
            subjectId: masked ? null : s.subject_key,
            subjectMask: s.subject_mask ?? '',
            attribute: s.attribute ?? '',
            attributeLabel: s.attribute ? attrLabels.get(s.attribute) ?? s.attribute : '',
            slot: s.slot,
            value: displayVal,
            seq: s.seq,
            para: s.evidence_para,
            quote: s.evidence_quote,
            summary: rendered.text,
            expiresText: s.expires_text,
            authorOnly: false,
          };
        }
        const subName = s.subject_key ? entityMap.get(s.subject_key)?.name ?? '未知' : '未知';
        const objName = s.object_key ? entityMap.get(s.object_key)?.name ?? s.value_text ?? '' : '';
        const val = objName || s.value_text || (s.value_num !== null ? String(s.value_num) : '');
        const disguise =
          s.subject_called && s.subject_called !== subName ? `（以“${s.subject_called}”身份）` : '';
        return {
          id: s.id,
          groupKey: subName,
          subjectId: s.subject_key,
          subjectMask: '',
          attribute: s.attribute ?? '',
          attributeLabel: s.attribute ? attrLabels.get(s.attribute) ?? s.attribute : '',
          slot: s.slot,
          value: val,
          seq: s.seq,
          para: s.evidence_para,
          quote: s.evidence_quote,
          summary: `${subName}${disguise}：${s.summary}`,
          expiresText: s.expires_text,
          authorOnly: s.author_only === 1,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const relations = rawRelations
      .map((r) => {
        if (view === 'writer') {
          const rendered = toWriterView(
            { row: r, entityMap, unrevealedAliases: secretCtx.unrevealedAliases, attrLabels },
            asOf,
            [],
          );
          if (!rendered) return null;
          const from = r.subject_mask || (r.subject_key ? entityMap.get(r.subject_key)?.name ?? '未知' : '未知');
          const to = r.object_mask || (r.object_key ? entityMap.get(r.object_key)?.name ?? '未知' : '未知');
          return {
            id: r.id,
            from,
            to,
            fromId: r.subject_mask ? null : r.subject_key,
            toId: r.object_mask ? null : r.object_key,
            attribute: r.attribute ?? '',
            value: r.value_text ?? '',
            score: r.value_num,
            seq: r.seq,
            para: r.evidence_para,
            quote: r.evidence_quote,
            summary: rendered.text,
            authorOnly: false,
          };
        }
        return {
          id: r.id,
          from: r.subject_key ? entityMap.get(r.subject_key)?.name ?? '未知' : '未知',
          to: r.object_key ? entityMap.get(r.object_key)?.name ?? '未知' : '未知',
          fromId: r.subject_key,
          toId: r.object_key,
          attribute: r.attribute ?? '',
          value: r.value_text ?? '',
          score: r.value_num,
          seq: r.seq,
          para: r.evidence_para,
          quote: r.evidence_quote,
          summary: r.summary,
          authorOnly: r.author_only === 1,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const renderedResources = resources.map((res) => ({
      ...res,
      ownerName: res.subjectMask
        ? `身份未知：${res.subjectMask}`
        : entityMap.get(res.subjectKey)?.name ?? '未知',
    }));

    return c.json({
      asOf,
      view,
      states,
      relations,
      resources: renderedResources,
      attributeDefs: attrDefs,
    });
  });

  app.get('/api/books/:id/history', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const subjectId = c.req.query('subjectId') || undefined;
    const objectId = c.req.query('objectId') || undefined;
    const attribute = c.req.query('attribute') || undefined;
    const slot = c.req.query('slot');
    const threadId = c.req.query('threadId') || undefined;
    const propositionId = c.req.query('propositionId') || undefined;
    const kind = (c.req.query('kind') || undefined) as
      | 'state'
      | 'resource'
      | 'relation'
      | 'knowledge'
      | 'thread'
      | 'rule'
      | 'event'
      | undefined;

    const history = queryStateHistory(
      db,
      bookId,
      { subjectId, objectId, attribute, slot, threadId, propositionId, kind },
      asOf,
      view,
    );
    return c.json({
      asOf,
      view,
      history: history.map((h) => ({
        id: h.id,
        seq: h.seq,
        ordinal: h.ordinal,
        kind: h.kind,
        op: h.op,
        valueText: h.value_text,
        valueNum: h.value_num,
        summary: h.summary,
        truthLabel: formatTruthLabel(h.truth_status, h.reader_knows_truth, view),
        timeMode: h.time_mode,
        authorNote: view === 'author' ? h.author_note : '',
        authorOnly: h.author_only === 1,
        quote: h.evidence_quote,
        para: h.evidence_para,
        origin: h.origin,
      })),
    });
  });

  // ── 知情表 ──
  app.get('/api/books/:id/knowledge', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const matrix = queryKnowledgeMatrix(db, bookId, asOf, view, []);

    return c.json({
      asOf,
      view,
      characters: matrix.characters.map((ch) => ({ id: ch.id, code: ch.code, name: ch.name })),
      rows: matrix.rows.map((r) => ({
        proposition: {
          id: r.proposition.id,
          code: r.proposition.code,
          text: r.proposition.text,
          truth: view === 'author' ? r.proposition.truth : undefined,
          isSecret: r.proposition.is_secret === 1,
          createdSeq: r.proposition.created_seq,
        },
        holders: Object.fromEntries(
          Object.entries(r.holders).map(([cid, info]) => [
            cid,
            {
              stance: info.stance,
              label: formatStanceLabel(info.stance, view),
              seq: info.seq,
            },
          ]),
        ),
        reader: {
          stance: r.reader.stance,
          label: formatStanceLabel(r.reader.stance, view),
          seq: r.reader.seq,
        },
      })),
    });
  });

  // ── 伏笔线索 ──
  app.get('/api/books/:id/threads', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const list = queryThreads(db, bookId, asOf).filter((t) => view === 'author' || t.state !== 'planned');
    return c.json({
      asOf,
      view,
      threads: list.map((t) => ({
        ...t,
        secret_answer: view === 'author' ? t.secret_answer : '',
        lastActionLabel: t.last_action ? formatThreadActionLabel(t.last_action, 1, view) : null,
      })),
    });
  });

  app.post('/api/books/:id/threads', async (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const body = z
      .object({
        type: z.enum(['foreshadow', 'promise', 'question', 'appointment', 'debt', 'subplot']),
        title: z.string().min(1),
        description: z.string().default(''),
        secret_answer: z.string().default(''),
        importance: z.number().int().min(1).max(3).default(2),
        due_from_seq: z.number().int().nullable().default(null),
        due_to_seq: z.number().int().nullable().default(null),
        created_seq: z.number().int().min(0).default(0),
      })
      .parse(await c.req.json());

    const id = defaultUlid.next();
    let code = '';
    writeTx(db, () => {
      code = allocateShortCode(db, bookId, 'F');
      db.prepare(
        `INSERT INTO threads (id, book_id, code, type, title, description, secret_answer, importance, due_from_seq, due_to_seq, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      ).run(
        id,
        bookId,
        code,
        body.type,
        body.title,
        body.description,
        body.secret_answer,
        body.importance,
        body.due_from_seq,
        body.due_to_seq,
        body.created_seq,
      );
    });
    return c.json({ id, code }, 201);
  });

  // ── 剧情线、世界规则、命题 ──
  app.get('/api/books/:id/plotlines', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const plotlines = queryPlotlines(db, bookId, asOf).map((p) => ({
      ...p,
      secret_notes: view === 'author' ? p.secret_notes : '',
    }));
    return c.json({ asOf, view, plotlines });
  });

  app.get('/api/books/:id/rules', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    return c.json({
      asOf,
      view,
      powerLevels: queryPowerLevels(db, bookId, asOf),
      rules: queryWorldRules(db, bookId, asOf, view),
    });
  });

  app.post('/api/books/:id/rules', async (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const body = z
      .object({
        category: z.string().default('other'),
        text: z.string().min(1),
        boundary: z.string().default(''),
        cost: z.string().default(''),
        author_only: z.boolean().default(false),
        created_seq: z.number().int().min(0).default(0),
      })
      .parse(await c.req.json());
    const id = defaultUlid.next();
    let code = '';
    writeTx(db, () => {
      code = allocateShortCode(db, bookId, 'R');
      db.prepare(
        `INSERT INTO world_rules (id, book_id, code, category, text, boundary, cost, author_only, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
      ).run(id, bookId, code, body.category, body.text, body.boundary, body.cost, body.author_only ? 1 : 0, body.created_seq);
    });
    return c.json({ id, code }, 201);
  });

  app.get('/api/books/:id/propositions', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const props = queryPropositions(db, bookId, asOf);
    if (view === 'writer') {
      const km = queryKnowledgeMatrix(db, bookId, asOf, 'writer', []);
      return c.json({
        asOf,
        view,
        propositions: km.rows.map((r) => ({
          id: r.proposition.id,
          code: r.proposition.code,
          text: r.proposition.text,
          is_secret: r.proposition.is_secret,
          created_seq: r.proposition.created_seq,
        })),
      });
    }
    return c.json({ asOf, view, propositions: props });
  });

  app.post('/api/books/:id/propositions', async (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const body = z
      .object({
        text: z.string().min(1),
        truth: z.enum(['true', 'false', 'unknown']).default('true'),
        is_secret: z.boolean().default(false),
        created_seq: z.number().int().min(0).default(0),
      })
      .parse(await c.req.json());
    const id = defaultUlid.next();
    let code = '';
    writeTx(db, () => {
      code = allocateShortCode(db, bookId, 'P');
      db.prepare(
        `INSERT INTO propositions (id, book_id, code, text, truth, is_secret, topic_entity_ids_json, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, '[]', 0, ?)`,
      ).run(id, bookId, code, body.text, body.truth, body.is_secret ? 1 : 0, body.created_seq);
    });
    return c.json({ id, code }, 201);
  });

  // ── 时间线 ──
  app.get('/api/books/:id/timeline', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const entities = queryEntities(db, bookId, asOf);
    const entityMap = new Map(entities.map((e) => [e.id, e]));
    const attrLabels = new Map(queryAttributeDefs(db, bookId, asOf).map((a) => [a.key, a.label]));
    const secretCtx = querySecretContext(db, bookId, asOf, []);
    const raw = queryTimelineSafe(db, bookId, asOf, view, { order: 'desc', limit: 300 });

    const events = raw
      .map((row) => {
        if (view === 'writer') {
          const rendered = toWriterView(
            { row, entityMap, unrevealedAliases: secretCtx.unrevealedAliases, attrLabels },
            asOf,
            [],
          );
          if (!rendered) return null;
          return {
            id: row.id,
            seq: row.seq,
            ordinal: row.ordinal,
            kind: row.kind,
            truthLabel: rendered.label,
            timeMode: row.time_mode,
            storyDay: row.story_day,
            summary: rendered.text,
            authorNote: '',
            authorOnly: false,
            quote: row.evidence_quote,
            para: row.evidence_para,
            origin: row.origin,
          };
        }
        return {
          id: row.id,
          seq: row.seq,
          ordinal: row.ordinal,
          kind: row.kind,
          truthLabel: formatTruthLabel(row.truth_status, row.reader_knows_truth, 'author'),
          timeMode: row.time_mode,
          storyDay: row.story_day,
          summary: row.summary,
          authorNote: row.author_note,
          authorOnly: row.author_only === 1,
          quote: row.evidence_quote,
          para: row.evidence_para,
          origin: row.origin,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    return c.json({ asOf, view, events });
  });

  // ── 手动增加变化 & 更正 ──
  app.post('/api/books/:id/ledger', async (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const body = ManualLedgerBody.parse(await c.req.json());
    const res = insertManualLedgerEvent(db, bookId, body, 'author');
    return c.json(res, 201);
  });

  app.post('/api/ledger/:id/supersede', async (c) => {
    const raw = await c.req.json().catch(() => ({}));
    const body = z.object({ replacement: ManualLedgerBody.optional() }).parse(raw);
    const res = supersedeLedgerEvent(db, c.req.param('id'), body.replacement);
    return c.json(res);
  });

  // ── 混合检索（全文 + 可选向量 + 账本） ──
  app.get('/api/books/:id/search', async (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const q = c.req.query('q') ?? '';
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const result = await searchBookMemory({
      db,
      gateway,
      bookId,
      queries: [q],
      asOf,
      view,
      limit: 20,
    });
    return c.json({ asOf, view, query: q, ...result });
  });

  // ── Wiki ──
  app.get('/api/books/:id/wiki', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const pages = getWikiPages(db, bookId, asOf, view);
    return c.json({ asOf, view, pages });
  });

  app.get('/api/books/:id/wiki/:kind/:key', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const kind = c.req.param('kind');
    if (kind !== 'entity' && kind !== 'relationship' && kind !== 'plotline') {
      throw new AppError('VALIDATION', '不支持的百科页面类型。');
    }
    const key = decodeURIComponent(c.req.param('key'));
    const asOf = parseAsOf(db, bookId, c.req.query('asOf'));
    const view = parseView(c.req.query('view'));
    const detail = getWikiPageDetail(db, bookId, kind, key, asOf, view);
    return c.json({ asOf, view, pageKind: kind, pageKey: key, ...detail });
  });

  app.post('/api/books/:id/wiki/rebuild', (c) => {
    const bookId = c.req.param('id');
    assertBookExists(db, bookId);
    const job = jobs.enqueue({ bookId, type: 'rebuild_wiki' });
    return c.json({ jobId: job.id }, 202);
  });
}
