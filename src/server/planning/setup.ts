import {
  LlmBookOutline,
  LlmChapterBeats,
  LlmConcepts,
  LlmStyleTrials,
  LlmUnitPlans,
  LlmWorldSetup,
} from '../../shared/contracts.js';
import type { SqliteDb } from '../db/connection.js';
import { getBookRow, validateWorldSetup } from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { queryAttributeDefs, queryLatestCommittedSeq, queryThreads } from '../memory/queries.js';

/**
 * 注册开书四步向导与滚动规划相关的 6 个 AI 任务（全部使用 planner 角色，绝不自动写入正式表，
 * 由作者审阅修改后调用 /accept 正式写入）。
 */
export function registerSetupPlanningJobs(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  // 1. 立项方向
  jobs.register('setup_concepts', async (ctx) => {
    const db = getDb();
    const book = getBookRow(db, ctx.job.bookId);
    const original = parseJsonSafe<{ authorTitle?: string; originalIdea?: string }>(String(book.concept_json), {});
    const idea = [
      original.authorTitle ? `作者已确定书名《${original.authorTitle}》，每个方向保留此书名。` : '',
      String(ctx.job.params.idea ?? original.originalIdea ?? book.synopsis ?? book.title ?? ''),
      ctx.job.params.note ? `作者补充：${String(ctx.job.params.note)}` : '',
    ].filter(Boolean).join('\n');
    const genre = String(ctx.job.params.genre ?? book.genre ?? '未定');
    const audience = String(ctx.job.params.audience || book.audience || '网文读者');
    const avoid = String(ctx.job.params.avoid ?? '无');

    await ctx.runStep({
      stepKey: 'setup_concepts',
      label: '构思开书方向方案',
      doneIndex: 1,
      totalSteps: 1,
      hashInput: { idea, genre, audience, avoid },
      compute: async () =>
        gateway.callObject({
          role: 'planner',
          promptId: 'setup_concepts',
          vars: { idea, genre, audience, avoid },
          schema: LlmConcepts,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        }),
    });
  });

  // 2. 世界与人物设定
  jobs.register('setup_world', async (ctx) => {
    const db = getDb();
    const book = getBookRow(db, ctx.job.bookId);
    const concept = JSON.stringify(
      ctx.job.params.concept ?? parseJsonSafe(book.concept_json as string, { title: book.title, logline: book.synopsis }),
    );
    const note = String(ctx.job.params.note ?? '无');
    const attrDefs = queryAttributeDefs(db, ctx.job.bookId, 0)
      .map((a) => `- ${a.key}（${a.label}）：${a.guidance}`)
      .join('\n');

    await ctx.runStep({
      stepKey: 'setup_world',
      label: '生成人物、规则与初始设定',
      doneIndex: 1,
      totalSteps: 1,
      hashInput: { concept, note, attrDefs },
      compute: async () =>
        gateway.callObject({
          role: 'planner',
          promptId: 'setup_world',
          vars: { concept, note, attribute_defs: attrDefs },
          schema: LlmWorldSetup,
          validate: (val) => validateWorldSetup(val),
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        }),
    });
  });

  // 3. 文风试写或归纳
  jobs.register('setup_style', async (ctx) => {
    const db = getDb();
    const book = getBookRow(db, ctx.job.bookId);
    const publicCast = db.prepare(
      `SELECT name, description FROM entities WHERE book_id = ? AND created_seq = 0 AND type = 'character' ORDER BY rowid LIMIT 12`,
    ).all(ctx.job.bookId);
    const premisePublic = [
      String(ctx.job.params.premisePublic || book.synopsis || book.title),
      `本书人物（沿用以下姓名）：${JSON.stringify(publicCast)}`,
    ].join('\n');
    const scene = [
      String(ctx.job.params.scene || '用主角在关键转折前的一次试探对话呈现开篇冲突。'),
      ctx.job.params.note ? `作者对文风或场景的补充：${String(ctx.job.params.note)}` : '',
    ].filter(Boolean).join('\n');
    const authorSamples = String(ctx.job.params.authorSamples ?? '无');

    await ctx.runStep({
      stepKey: 'setup_style',
      label: '为你试写 3 种不同风格的开篇',
      doneIndex: 1,
      totalSteps: 1,
      hashInput: { premisePublic, scene, authorSamples },
      compute: async () => {
        try {
          return await gateway.callObject({
            role: 'writer',
            promptId: 'setup_style',
            vars: { premise_public: premisePublic, scene, author_samples: authorSamples },
            schema: LlmStyleTrials,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ctx.job.bookId,
          });
        } catch (err) {
          if (err instanceof AppError && err.code === 'MODEL_NOT_CONFIGURED') {
            return gateway.callObject({
              role: 'planner',
              promptId: 'setup_style',
              vars: { premise_public: premisePublic, scene, author_samples: authorSamples },
              schema: LlmStyleTrials,
              signal: ctx.signal,
              jobId: ctx.job.id,
              bookId: ctx.job.bookId,
            });
          }
          throw err;
        }
      },
    });
  });

  // 4a. 全书卷纲、剧情线与伏笔（支持 chainOpeningArc 在同一任务内串联生成第一卷单元与黄金开篇章节）
  jobs.register('setup_outline', async (ctx) => {
    const db = getDb();
    const book = getBookRow(db, ctx.job.bookId);
    const entities = db
      .prepare(`SELECT code, name, type, tier, description FROM entities WHERE book_id = ? AND created_seq = 0`)
      .all(ctx.job.bookId);
    const rules = db
      .prepare(`SELECT code, category, text FROM world_rules WHERE book_id = ? AND created_seq = 0`)
      .all(ctx.job.bookId);
    const setup = JSON.stringify({
      title: book.title,
      genre: book.genre,
      concept: parseJsonSafe(String(book.concept_json), {}),
      styleGuide: book.style_guide,
      premise: book.premise,
      endingDirection: book.ending_direction,
      entities,
      rules,
    });
    const scale = String(ctx.job.params.scale ?? '预计 3 卷，约 60～100 章');
    const note = String(ctx.job.params.note ?? '无');
    const chain = Boolean(ctx.job.params.chainOpeningArc);
    const totalSteps = chain ? 3 : 1;

    const outlineRes = await ctx.runStep({
      stepKey: 'setup_outline',
      label: '搭建全书主线、各卷方向与核心伏笔',
      doneIndex: 1,
      totalSteps,
      hashInput: { setup, scale, note, chain },
      compute: async () =>
        gateway.callObject({
          role: 'planner',
          promptId: 'setup_outline',
          vars: { setup, scale, note },
          schema: LlmBookOutline,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        }),
    });

    if (!chain) return;

    // 候选只保存在本次任务中。写入正式卷纲前按同样的分配顺序预估编号，避免生成中断时覆盖旧大纲。
    const firstF = parseJsonSafe<{ F?: number }>(String(book.code_counters_json), {}).F ?? 0;
    const proposedThreads = outlineRes.threads.map((item, index) => ({
      ...item, code: `F${firstF + index + 1}`,
    }));
    const threads = proposedThreads.map((t) => `${t.code}：${t.title}（${t.description}）`).join('\n');
    const direction = `${setup}\n本卷第一个单元安排 5～8 章，明确前三章各自的进展。`;
    const unitStep = await ctx.runStep({
      stepKey: 'chain_units',
      label: '拆出第一卷的冲突单元',
      doneIndex: 2,
      totalSteps,
      hashInput: { outlineRes, note, firstF, direction },
      compute: async () => {
        const unitPlans = await gateway.callObject({
          role: 'planner',
          promptId: 'plan_units',
          vars: {
            book_direction: direction,
            volume: JSON.stringify({ idx: 1, ...outlineRes.volumes[0] }),
            history: '尚无已写章节',
            threads: threads || '暂无',
            health_suggestions: '无',
            note,
          },
          schema: LlmUnitPlans,
          validate: (plans) => {
            const codes = new Set(proposedThreads.map((t) => t.code));
            const invalid = plans.units.flatMap((u) => [...u.plantThreads, ...u.resolveThreads]).filter((code) => !codes.has(code));
            return invalid.length
              ? { ok: false, errors: [`伏笔编号 ${invalid.join('、')} 无效。只使用已提供的编号，没有对应线索时填空数组。`] }
              : { ok: true, value: plans };
          },
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        });
        return { unitPlans, firstF };
      },
    });

    // Step 3: 为第一单元生成黄金开篇章节看点（留待客户拍板后写入 chapters）
    await ctx.runStep({
      stepKey: 'chain_beats',
      label: '编排黄金三章与开篇看点',
      doneIndex: 3,
      totalSteps,
      hashInput: { unit: unitStep.unitPlans.units[0], setup, threads, note },
      compute: async () => {
        const unit = unitStep.unitPlans.units[0]!;
        const beats = await gateway.callObject({
          role: 'planner',
          promptId: 'plan_beats',
          vars: {
            unit: JSON.stringify({ ...unit, setup: JSON.parse(setup), note }),
            previous_end: '开篇第一章，尚无前文。',
            threads: threads || '暂无',
            est_chapters: String(Math.min(8, Math.max(3, unit.estChapters))),
          },
          schema: LlmChapterBeats,
          validate: (result) => result.chapters.length >= 3
            ? { ok: true, value: result }
            : { ok: false, errors: ['开篇至少需要三章，请补齐前三章的标题和看点。'] },
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        });
        return { beats };
      },
    });
  });

  // 4b. 指定卷分单元
  jobs.register('plan_units', async (ctx) => {
    const db = getDb();
    const volumeId = String(ctx.job.params.volumeId ?? '');
    const vol = db.prepare(`SELECT * FROM volumes WHERE id = ? AND book_id = ?`).get(volumeId, ctx.job.bookId) as
      | Record<string, unknown>
      | undefined;
    if (!vol) throw new AppError('NOT_FOUND', '找不到要规划的卷。');

    const book = getBookRow(db, ctx.job.bookId);
    const asOf = queryLatestCommittedSeq(db, ctx.job.bookId);
    const threads = queryThreads(db, ctx.job.bookId, asOf)
      .filter((t) => t.state === 'open' || t.state === 'planned')
      .map((t) => `${t.code}：${t.title}（${t.description}）`)
      .join('\n');
    const digests = db
      .prepare(`SELECT d.seq, d.digest_json FROM chapter_digests d JOIN chapters c ON c.id = d.chapter_id WHERE c.book_id = ? ORDER BY d.seq DESC LIMIT 12`)
      .all(ctx.job.bookId) as Array<{ seq: number; digest_json: string }>;
    const history =
      digests.length > 0
        ? digests
            .reverse()
            .map((d) => {
              const p = parseJsonSafe<{ summary?: string }>(d.digest_json, {});
              return `第 ${d.seq} 章：${p.summary ?? ''}`;
            })
            .join('\n')
        : '尚无已写章节';

    const latestHealth = db
      .prepare(`SELECT audit_json FROM health_reports WHERE book_id = ? ORDER BY created_at DESC LIMIT 1`)
      .get(ctx.job.bookId) as { audit_json: string } | undefined;
    const healthSuggestions = latestHealth ? latestHealth.audit_json : '无';
    const note = String(ctx.job.params.note ?? '无');

    await ctx.runStep({
      stepKey: 'plan_units',
      label: '将本卷拆分为剧情单元',
      doneIndex: 1,
      totalSteps: 1,
      hashInput: { volumeId, history, threads, healthSuggestions, note },
      compute: async () =>
        gateway.callObject({
          role: 'planner',
          promptId: 'plan_units',
          vars: {
            book_direction: `${book.premise}\n结局方向：${book.ending_direction}`,
            volume: JSON.stringify({
              idx: vol.idx,
              title: vol.title,
              goal: vol.goal,
              gainLoss: vol.gain_loss,
              endState: vol.end_state,
            }),
            history,
            threads: threads || '暂无',
            health_suggestions: healthSuggestions,
            note,
          },
          schema: LlmUnitPlans,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        }),
    });
  });

  // 4c. 指定单元分章
  jobs.register('plan_beats', async (ctx) => {
    const db = getDb();
    const unitId = String(ctx.job.params.unitId ?? '');
    const unit = db.prepare(`SELECT * FROM units WHERE id = ? AND book_id = ?`).get(unitId, ctx.job.bookId) as
      | Record<string, unknown>
      | undefined;
    if (!unit) throw new AppError('NOT_FOUND', '找不到要分章的剧情单元。');

    const asOf = queryLatestCommittedSeq(db, ctx.job.bookId);
    const threads = queryThreads(db, ctx.job.bookId, asOf)
      .filter((t) => t.state === 'open' || t.state === 'planned')
      .map((t) => `${t.code}：${t.title}`)
      .join('\n');
    const prevDigest = db
      .prepare(
        `SELECT d.seq, d.digest_json FROM chapter_digests d
         JOIN chapters c ON c.id = d.chapter_id
         WHERE c.book_id = ? ORDER BY d.seq DESC LIMIT 1`,
      )
      .get(ctx.job.bookId) as { seq: number; digest_json: string } | undefined;
    const previousEnd = prevDigest
      ? `第 ${prevDigest.seq} 章摘要：${parseJsonSafe<{ summary?: string }>(prevDigest.digest_json, {}).summary ?? ''}`
      : '开篇第一章，尚无前文。';
    const estChapters = String(ctx.job.params.estChapters ?? unit.est_chapters ?? 10);

    await ctx.runStep({
      stepKey: 'plan_beats',
      label: '将本单元拆分为章节看点',
      doneIndex: 1,
      totalSteps: 1,
      hashInput: { unitId, previousEnd, threads, estChapters },
      compute: async () =>
        gateway.callObject({
          role: 'planner',
          promptId: 'plan_beats',
          vars: {
            unit: JSON.stringify({
              title: unit.title,
              goal: unit.goal,
              obstacle: unit.obstacle,
              climax: unit.climax,
              outcome: unit.outcome,
            }),
            previous_end: previousEnd,
            threads: threads || '暂无',
            est_chapters: estChapters,
          },
          schema: LlmChapterBeats,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        }),
    });
  });
}

function parseJsonSafe<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function getLatestStepOutput(
  db: SqliteDb,
  bookId: string,
  jobType: string,
  stepKey?: string,
): {
  jobId: string;
  status: string;
  output: unknown;
} | null {
  const row = stepKey
    ? (db
        .prepare(
          `SELECT j.id AS jobId, j.status, s.output_json AS outputJson
           FROM jobs j
           JOIN job_steps s ON s.job_id = j.id AND s.step_key = ?
           WHERE j.book_id = ? AND j.type = ?
           ORDER BY j.created_at DESC LIMIT 1`,
        )
        .get(stepKey, bookId, jobType) as { jobId: string; status: string; outputJson: string | null } | undefined)
    : (db
        .prepare(
          `SELECT j.id AS jobId, j.status, s.output_json AS outputJson
           FROM jobs j
           LEFT JOIN job_steps s ON s.job_id = j.id
           WHERE j.book_id = ? AND j.type = ?
           ORDER BY j.created_at DESC LIMIT 1`,
        )
        .get(bookId, jobType) as { jobId: string; status: string; outputJson: string | null } | undefined);
  if (!row || !row.outputJson) return null;
  return {
    jobId: row.jobId,
    status: row.status,
    output: parseJsonSafe(row.outputJson, null),
  };
}
