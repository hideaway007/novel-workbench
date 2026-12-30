import type { Hono } from 'hono';
import { z } from 'zod';
import {
  BookSettings,
  LlmBookOutline,
  LlmChapterBeats,
  LlmConcepts,
  LlmUnitPlans,
  LlmWorldSetup,
} from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { allocateShortCode } from '../db/memory-repo.js';
import {
  acceptChapterBeats,
  acceptSetupConcepts,
  acceptSetupOutline,
  acceptSetupStyle,
  acceptSetupWorld,
  acceptUnitPlans,
  createBook,
  createChapter,
  createUnit,
  createVolume,
  deletePlannedChapter,
  deleteUnit,
  deleteVolume,
  getBookOutlineTree,
  getBookRow,
  hasBookStartedWriting,
  parseBookSettings,
  reorderChapters,
  undoLastEdit,
  updateBook,
  updateChapterPlan,
  updateUnit,
  updateVolume,
} from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';

export interface PlanningRouteDeps {
  db: SqliteDb;
  jobs: JobExecutor;
}

const ConceptAcceptBody = z.object({
  concept: LlmConcepts.shape.concepts.element,
  avoid: z.string().optional(),
  scale: z.string().optional(),
  genre: z.string().optional(),
  audience: z.string().optional(),
});

const StyleAcceptBody = z.object({
  styleGuide: z.string().min(1),
  samples: z
    .array(
      z.object({
        kind: z.enum(['narration', 'dialogue', 'action', 'emotion', 'humor']),
        body: z.string().min(1),
        source: z.enum(['author', 'approved_ai', 'final_chapter']).optional(),
      }),
    )
    .optional(),
});

type OpeningJob = {
  id: string;
  status: string;
  error: string | null;
  revision: string | null;
  startedAt: string | null;
  createdAt: string | null;
};

function latestOpening(db: SqliteDb, bookId: string, type: string): OpeningJob | undefined {
  return db.prepare(
    `SELECT id, status, error_message AS error, json_extract(params_json, '$.setupRevision') AS revision,
            started_at AS startedAt, created_at AS createdAt
     FROM jobs WHERE book_id = ? AND type = ? ORDER BY rowid DESC LIMIT 1`,
  ).get(bookId, type) as OpeningJob | undefined;
}

function openingDraft(db: SqliteDb, job: OpeningJob | undefined, key: string) {
  if (!job || job.status !== 'succeeded') return null;
  const row = db.prepare('SELECT output_json FROM job_steps WHERE job_id = ? AND step_key = ?')
    .get(job.id, key) as { output_json: string } | undefined;
  return row ? { jobId: job.id, status: job.status, output: JSON.parse(row.output_json) as unknown } : null;
}

function checkOpeningVersion(book: Record<string, unknown>, revision: unknown) {
  if (revision !== undefined && revision !== book.updated_at) {
    throw new AppError('VERSION_CONFLICT', '另一个窗口已修改开书资料。请刷新页面后继续，现有内容已保留。');
  }
}

export function registerPlanningRoutes(app: Hono, deps: PlanningRouteDeps): void {
  const { db, jobs } = deps;

  // ── 建书与更新书籍信息/设置 ──
  app.post('/api/books', async (c) => {
    const body = z
      .object({
        title: z.string().min(1),
        keepTitle: z.boolean().optional(),
        genre: z.string().optional(),
        audience: z.string().optional(),
        synopsis: z.string().optional(),
        targetChars: z.number().int().min(500).max(20000).optional(),
      })
      .parse(await c.req.json());
    const created = createBook(db, body);
    return c.json({ bookId: created.id, title: created.title }, 201);
  });

  app.patch('/api/books/:id', async (c) => {
    const bookId = c.req.param('id');
    const body = z
      .object({
        title: z.string().min(1).optional(),
        genre: z.string().optional(),
        audience: z.string().optional(),
        synopsis: z.string().optional(),
        premise: z.string().optional(),
        protagonistGoal: z.string().optional(),
        endingDirection: z.string().optional(),
        styleGuide: z.string().optional(),
        settings: BookSettings.partial().optional(),
      })
      .parse(await c.req.json());
    const updated = updateBook(db, bookId, body);
    return c.json({
      book: {
        id: updated.id,
        title: updated.title,
        genre: updated.genre,
        audience: updated.audience,
        synopsis: updated.synopsis,
        premise: updated.premise,
        protagonistGoal: updated.protagonist_goal,
        endingDirection: updated.ending_direction,
        styleGuide: updated.style_guide,
        setupStep: updated.setup_step,
        settings: parseBookSettings(updated.settings_json as string),
      },
    });
  });

  // ── 开书向导总览与四步生成/接受 ──
  app.get('/api/books/:id/setup', (c) => {
    const bookId = c.req.param('id');
    const book = getBookRow(db, bookId);
    const entities = db
      .prepare(`SELECT id, code, name, type, tier, description FROM entities WHERE book_id = ? AND created_seq = 0 ORDER BY code ASC`)
      .all(bookId);
    const rules = db
      .prepare(`SELECT id, code, category, text, boundary, cost, author_only FROM world_rules WHERE book_id = ? AND created_seq = 0 ORDER BY code ASC`)
      .all(bookId);
    const powerLevels = db
      .prepare(`SELECT id, system, rank, name, meaning FROM power_levels WHERE book_id = ? ORDER BY rank ASC`)
      .all(bookId);
    const samples = db
      .prepare(`SELECT id, kind, body, source, is_active FROM style_samples WHERE book_id = ? ORDER BY created_at DESC`)
      .all(bookId);
    const outline = getBookOutlineTree(db, bookId);

    let concept: Record<string, unknown> | null = null;
    try {
      const parsed = JSON.parse((book.concept_json as string) || '{}') as Record<string, unknown>;
      concept = Object.keys(parsed).length > 0 ? parsed : null;
    } catch {
      concept = null;
    }

    const steps = ['concept', 'world', 'style', 'outline', 'done'];
    const currentIndex = steps.indexOf(String(book.setup_step));
    const generation = (idx: number, type: string) => {
      if (idx > currentIndex) return undefined;
      const job = latestOpening(db, bookId, type);
      if (idx === currentIndex && job?.revision && job.revision !== book.updated_at) return undefined;
      return job;
    };
    const concepts = generation(0, 'setup_concepts');
    const world = generation(1, 'setup_world');
    const style = generation(2, 'setup_style');
    const arc = generation(3, 'setup_outline');
    const latest = [concepts, world, style, arc][currentIndex];
    return c.json({
      revision: book.updated_at,
      currentJob: latest ?? null,
      book: {
        id: book.id,
        title: book.title,
        genre: book.genre,
        audience: book.audience,
        synopsis: book.synopsis,
        premise: book.premise,
        protagonistGoal: book.protagonist_goal,
        endingDirection: book.ending_direction,
        styleGuide: book.style_guide,
        setupStep: book.setup_step,
        settings: parseBookSettings(book.settings_json as string),
        authorTitle: concept?.authorTitle || '',
        originalIdea: concept?.originalIdea ?? book.synopsis,
        concept: concept?.logline ? concept : null,
      },
      locked: hasBookStartedWriting(db, bookId),
      world: { entities, rules, powerLevels },
      samples,
      outline: outline.volumes,
      latestDrafts: {
        concepts: openingDraft(db, concepts, 'setup_concepts'),
        world: openingDraft(db, world, 'setup_world'),
        style: openingDraft(db, style, 'setup_style'),
        outline: openingDraft(db, arc, 'setup_outline'),
        units: openingDraft(db, arc, 'chain_units'),
        beats: openingDraft(db, arc, 'chain_beats'),
      },
    });
  });

  app.post('/api/books/:id/setup/:step', async (c) => {
    const bookId = c.req.param('id');
    const step = c.req.param('step');
    getBookRow(db, bookId);
    if (hasBookStartedWriting(db, bookId)) {
      throw new AppError('INVALID_STATE', '本书已开始写作，不能重跑开书向导；请直接在大纲或故事记忆中逐项修改。');
    }
    const jobMap: Record<string, string> = {
      concepts: 'setup_concepts',
      world: 'setup_world',
      style: 'setup_style',
      outline: 'setup_outline',
    };
    const jobType = jobMap[step];
    if (!jobType) {
      throw new AppError('NOT_FOUND', `不支持的开书步骤：${step}`);
    }
    const raw = await c.req.json().catch(() => ({}));
    const params = z.record(z.string(), z.unknown()).parse(raw);
    const book = getBookRow(db, bookId);
    checkOpeningVersion(book, params.setupRevision);
    const previous = latestOpening(db, bookId, jobType);
    // 刷新页面只跟踪原任务，同版本的自动请求不重复计费。手动换一批仍可创建新任务。
    if (previous && (previous.status === 'queued' || previous.status === 'running'
      || (params.automatic === true && previous.revision === book.updated_at))) {
      return c.json({ jobId: previous.id }, 202);
    }
    const job = jobs.enqueue({
      bookId,
      type: jobType,
      params: { ...params, setupRevision: book.updated_at },
    });
    return c.json({ jobId: job.id }, 202);
  });

  app.post('/api/books/:id/setup/:step/accept', async (c) => {
    const bookId = c.req.param('id');
    const step = c.req.param('step');
    const raw = z.record(z.string(), z.unknown()).parse(await c.req.json());
    const book = getBookRow(db, bookId);
    checkOpeningVersion(book, raw?.setupRevision);
    const latest = latestOpening(db, bookId, step === 'opening' ? 'setup_outline' : `setup_${step}`);
    if (raw?.sourceJobId && (latest?.id !== raw.sourceJobId || latest?.status !== 'succeeded')) {
      throw new AppError('VERSION_CONFLICT', '此候选已更新。请刷新后使用最新的一组结果。');
    }
    if (step === 'opening') {
      if (!raw?.sourceJobId || !latest) throw new AppError('VALIDATION', '请先生成完整的开篇方案。');
      if (latest.revision) checkOpeningVersion(book, latest.revision);
      const outline = LlmBookOutline.parse(openingDraft(db, latest, 'setup_outline')?.output);
      const units = z.object({ unitPlans: LlmUnitPlans, firstF: z.number().int() }).parse(
        openingDraft(db, latest, 'chain_units')?.output,
      );
      const { beats } = z.object({ beats: LlmChapterBeats }).parse(openingDraft(db, latest, 'chain_beats')?.output);
      if ((JSON.parse(String(book.code_counters_json)).F ?? 0) !== units.firstF) {
        throw new AppError('VERSION_CONFLICT', '伏笔编号已变动，请重新规划开篇。');
      }
      const accepted = writeTx(db, () => {
        const { volumeIds } = acceptSetupOutline(db, bookId, outline);
        const { unitIds } = acceptUnitPlans(db, volumeIds[0]!, units.unitPlans);
        return acceptChapterBeats(db, unitIds[0]!, beats);
      });
      return c.json({ ok: true, ...accepted });
    }
    if (step === 'concepts') {
      const body = ConceptAcceptBody.parse(raw);
      acceptSetupConcepts(db, bookId, body);
      return c.json({ ok: true, setupStep: 'world' });
    }
    if (step === 'world') {
      const body = LlmWorldSetup.parse(raw);
      const res = acceptSetupWorld(db, bookId, body);
      return c.json({ ok: true, setupStep: 'style', ...res });
    }
    if (step === 'style') {
      const body = StyleAcceptBody.parse(raw);
      acceptSetupStyle(db, bookId, body);
      return c.json({ ok: true, setupStep: 'outline' });
    }
    if (step === 'outline') {
      const body = LlmBookOutline.parse(raw);
      const res = acceptSetupOutline(db, bookId, body);
      return c.json({ ok: true, ...res });
    }
    throw new AppError('NOT_FOUND', `不支持的开书步骤：${step}`);
  });

  // ── 单元与章节看点规划 ──
  app.post('/api/volumes/:id/plan-units', async (c) => {
    const volumeId = c.req.param('id');
    const vol = db.prepare(`SELECT id, book_id FROM volumes WHERE id = ?`).get(volumeId) as
      | { id: string; book_id: string }
      | undefined;
    if (!vol) throw new AppError('NOT_FOUND', '找不到这一卷。');
    const raw = await c.req.json().catch(() => ({}));
    const job = jobs.enqueue({
      bookId: vol.book_id,
      type: 'plan_units',
      params: { ...(typeof raw === 'object' && raw !== null ? raw : {}), volumeId },
    });
    return c.json({ jobId: job.id }, 202);
  });

  app.post('/api/volumes/:id/plan-units/accept', async (c) => {
    const volumeId = c.req.param('id');
    const body = LlmUnitPlans.parse(await c.req.json());
    const res = acceptUnitPlans(db, volumeId, body);
    return c.json({ ok: true, ...res });
  });

  app.post('/api/units/:id/plan-beats', async (c) => {
    const unitId = c.req.param('id');
    const unit = db.prepare(`SELECT id, book_id FROM units WHERE id = ?`).get(unitId) as
      | { id: string; book_id: string }
      | undefined;
    if (!unit) throw new AppError('NOT_FOUND', '找不到这个剧情单元。');
    const raw = await c.req.json().catch(() => ({}));
    const job = jobs.enqueue({
      bookId: unit.book_id,
      type: 'plan_beats',
      params: { ...(typeof raw === 'object' && raw !== null ? raw : {}), unitId },
    });
    return c.json({ jobId: job.id }, 202);
  });

  app.post('/api/units/:id/plan-beats/accept', async (c) => {
    const unitId = c.req.param('id');
    const body = LlmChapterBeats.parse(await c.req.json());
    const res = acceptChapterBeats(db, unitId, body);
    return c.json({ ok: true, ...res });
  });

  // ── 三级大纲 CRUD 与撤销 ──
  app.get('/api/books/:id/outline', (c) => {
    return c.json(getBookOutlineTree(db, c.req.param('id')));
  });

  app.post('/api/books/:id/undo', (c) => {
    const res = undoLastEdit(db, c.req.param('id'));
    return c.json(res);
  });

  app.post('/api/volumes', async (c) => {
    const body = z
      .object({
        bookId: z.string().min(1),
        title: z.string().min(1),
        goal: z.string().optional(),
        gainLoss: z.string().optional(),
        endState: z.string().optional(),
      })
      .parse(await c.req.json());
    return c.json({ volume: createVolume(db, body) }, 201);
  });

  app.patch('/api/volumes/:id', async (c) => {
    const body = z
      .object({
        title: z.string().min(1).optional(),
        goal: z.string().optional(),
        gainLoss: z.string().optional(),
        endState: z.string().optional(),
        status: z.enum(['planned', 'active', 'done']).optional(),
      })
      .parse(await c.req.json());
    return c.json({ volume: updateVolume(db, c.req.param('id'), body) });
  });

  app.delete('/api/volumes/:id', (c) => {
    deleteVolume(db, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/units', async (c) => {
    const body = z
      .object({
        volumeId: z.string().min(1),
        title: z.string().min(1),
        goal: z.string().optional(),
        obstacle: z.string().optional(),
        climax: z.string().optional(),
        outcome: z.string().optional(),
        estChapters: z.number().int().min(1).max(60).optional(),
      })
      .parse(await c.req.json());
    return c.json({ unit: createUnit(db, body) }, 201);
  });

  app.patch('/api/units/:id', async (c) => {
    const body = z
      .object({
        title: z.string().min(1).optional(),
        goal: z.string().optional(),
        obstacle: z.string().optional(),
        climax: z.string().optional(),
        outcome: z.string().optional(),
        estChapters: z.number().int().min(1).max(60).optional(),
        status: z.enum(['planned', 'active', 'done']).optional(),
      })
      .parse(await c.req.json());
    return c.json({ unit: updateUnit(db, c.req.param('id'), body) });
  });

  app.delete('/api/units/:id', (c) => {
    deleteUnit(db, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/chapters', async (c) => {
    const body = z
      .object({
        unitId: z.string().min(1),
        title: z.string().optional(),
        beat: z.string().optional(),
        isKey: z.boolean().optional(),
        targetChars: z.number().int().min(500).max(20000).optional(),
      })
      .parse(await c.req.json());
    return c.json({ chapter: createChapter(db, body) }, 201);
  });

  app.patch('/api/chapters/:id', async (c) => {
    const body = z
      .object({
        title: z.string().optional(),
        beat: z.string().optional(),
        isKey: z.boolean().optional(),
        targetChars: z.number().int().min(500).max(20000).optional(),
      })
      .parse(await c.req.json());
    return c.json({ chapter: updateChapterPlan(db, c.req.param('id'), body) });
  });

  app.delete('/api/chapters/:id', (c) => {
    deletePlannedChapter(db, c.req.param('id'));
    return c.json({ ok: true });
  });

  app.post('/api/books/:id/chapters/reorder', async (c) => {
    const body = z.object({ chapterIds: z.array(z.string().min(1)) }).parse(await c.req.json());
    const order = reorderChapters(db, c.req.param('id'), body.chapterIds);
    return c.json({ ok: true, order });
  });

  // ── 剧情线、伏笔、规则、命题快速增改 ──
  app.post('/api/books/:id/plotlines', async (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const body = z
      .object({
        title: z.string().min(1),
        kind: z.enum(['goal', 'conflict', 'relationship', 'mystery', 'growth']),
        description: z.string().default(''),
        secretNotes: z.string().default(''),
      })
      .parse(await c.req.json());
    const id = defaultUlid.next();
    writeTx(db, () => {
      const code = allocateShortCode(db, bookId, 'L');
      db.prepare(
        `INSERT INTO plotlines (id, book_id, code, title, kind, description, secret_notes, status, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0)`,
      ).run(id, bookId, code, body.title.trim(), body.kind, body.description.trim(), body.secretNotes.trim());
    });
    return c.json({ id }, 201);
  });

  app.post('/api/books/:id/threads', async (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const body = z
      .object({
        type: z.enum(['foreshadow', 'promise', 'question', 'appointment', 'debt', 'subplot']),
        title: z.string().min(1),
        description: z.string().default(''),
        secretAnswer: z.string().default(''),
        importance: z.number().int().min(1).max(3).default(2),
        dueFromSeq: z.number().int().min(1).nullable().optional(),
        dueToSeq: z.number().int().min(1).nullable().optional(),
      })
      .parse(await c.req.json());
    const id = defaultUlid.next();
    writeTx(db, () => {
      const code = allocateShortCode(db, bookId, 'F');
      db.prepare(
        `INSERT INTO threads (id, book_id, code, type, title, description, secret_answer, importance, due_from_seq, due_to_seq, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
      ).run(
        id,
        bookId,
        code,
        body.type,
        body.title.trim(),
        body.description.trim(),
        body.secretAnswer.trim(),
        body.importance,
        body.dueFromSeq ?? null,
        body.dueToSeq ?? null,
      );
    });
    return c.json({ id }, 201);
  });

  app.patch('/api/books/:id/threads/:threadId', async (c) => {
    const threadId = c.req.param('threadId');
    const body = z
      .object({
        title: z.string().min(1).optional(),
        description: z.string().optional(),
        secretAnswer: z.string().optional(),
        importance: z.number().int().min(1).max(3).optional(),
        dueFromSeq: z.number().int().min(1).nullable().optional(),
        dueToSeq: z.number().int().min(1).nullable().optional(),
      })
      .parse(await c.req.json());
    writeTx(db, () => {
      const cur = db.prepare(`SELECT * FROM threads WHERE id = ?`).get(threadId) as Record<string, unknown> | undefined;
      if (!cur) throw new AppError('NOT_FOUND', '找不到这条伏笔。');
      db.prepare(
        `UPDATE threads SET title = ?, description = ?, secret_answer = ?, importance = ?, due_from_seq = ?, due_to_seq = ? WHERE id = ?`,
      ).run(
        body.title ?? cur.title,
        body.description ?? cur.description,
        body.secretAnswer ?? cur.secret_answer,
        body.importance ?? cur.importance,
        body.dueFromSeq !== undefined ? body.dueFromSeq : cur.due_from_seq,
        body.dueToSeq !== undefined ? body.dueToSeq : cur.due_to_seq,
        threadId,
      );
    });
    return c.json({ ok: true });
  });

  app.post('/api/books/:id/rules', async (c) => {
    const bookId = c.req.param('id');
    getBookRow(db, bookId);
    const body = z
      .object({
        category: z.string().default('other'),
        text: z.string().min(1),
        boundary: z.string().default(''),
        cost: z.string().default(''),
        authorOnly: z.boolean().default(false),
      })
      .parse(await c.req.json());
    const id = defaultUlid.next();
    writeTx(db, () => {
      const code = allocateShortCode(db, bookId, 'R');
      db.prepare(
        `INSERT INTO world_rules (id, book_id, code, category, text, boundary, cost, author_only, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
      ).run(id, bookId, code, body.category, body.text.trim(), body.boundary.trim(), body.cost.trim(), body.authorOnly ? 1 : 0);
      db.prepare(
        `INSERT INTO ledger_events (id, book_id, seq, ordinal, kind, rule_id, rule_action, op, value_text, truth_status, time_mode, author_only, reader_knows_truth, summary, risk, status, origin, created_at, decided_at)
         VALUES (?, ?, 0, 1, 'rule', ?, 'add', 'set', ?, 'fact', 'present', ?, 1, ?, 'low', 'confirmed', 'author', ?, ?)`,
      ).run(
        defaultUlid.next(),
        bookId,
        id,
        body.text.trim(),
        body.authorOnly ? 1 : 0,
        `规则：${body.text.trim()}`,
        systemClock.nowIso(),
        systemClock.nowIso(),
      );
    });
    return c.json({ id }, 201);
  });
}
