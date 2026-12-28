import {
  LlmHealthAudit,
  LlmPreferenceCandidates,
  LlmDialogueLines,
  LlmVoiceGuess,
} from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { queryEntities, queryPlotlines, queryThreads } from '../memory/queries.js';
import { computeStyleStats } from '../checks/stylestat.js';
import { extractPreferenceEdits } from './preference-edits.js';

export { extractPreferenceEdits };

export interface UnitHealthMetrics {
  chapterCount: number;
  seqFrom: number;
  seqTo: number;
  payoffGaps: number[];
  maxPayoffGap: number;
  hookDistribution: Record<string, number>;
  openingDistribution: Record<string, number>;
  endingDistribution: Record<string, number>;
  conflictDistribution: Record<string, number>;
  consecutiveRepeats: Array<{ field: string; value: string; seqFrom: number; seqTo: number }>;
  overdueThreads: Array<{ code: string; title: string; dueToSeq: number }>;
  staleThreads: Array<{ code: string; title: string; lastSeq: number }>;
  threadsPlanted: number;
  threadsResolved: number;
  realmCurve: Array<{ entityName: string; changes: Array<{ seq: number; value: string }> }>;
  topPhrases: Array<{ text: string; count: number }>;
}

/**
 * 纯程序计算单元体检指标（14.3 节），确保与人工手算结果 100% 一致。
 */
export function computeUnitHealthMetrics(
  db: SqliteDb,
  bookId: string,
  seqFrom: number,
  seqTo: number,
): UnitHealthMetrics {
  const digests = db
    .prepare(
      `SELECT d.seq, d.digest_json FROM chapter_digests d
       JOIN chapters c ON c.id = d.chapter_id
       WHERE c.book_id = ? AND d.seq BETWEEN ? AND ?
       ORDER BY d.seq ASC`,
    )
    .all(bookId, seqFrom, seqTo) as Array<{ seq: number; digest_json: string }>;

  const hookDistribution: Record<string, number> = {};
  const openingDistribution: Record<string, number> = {};
  const endingDistribution: Record<string, number> = {};
  const conflictDistribution: Record<string, number> = {};
  const payoffSeqs: number[] = [];
  const consecutiveRepeats: UnitHealthMetrics['consecutiveRepeats'] = [];

  const inc = (map: Record<string, number>, key?: string) => {
    if (!key) return;
    map[key] = (map[key] ?? 0) + 1;
  };

  let prevHook = '';
  let prevOpen = '';
  let prevConflict = '';
  let prevSeq = 0;

  for (const d of digests) {
    let parsed: {
      hookType?: string;
      openingType?: string;
      endingType?: string;
      conflictType?: string;
      payoffs?: string[];
    } = {};
    try {
      parsed = JSON.parse(d.digest_json) as typeof parsed;
    } catch {
      continue;
    }
    inc(hookDistribution, parsed.hookType);
    inc(openingDistribution, parsed.openingType);
    inc(endingDistribution, parsed.endingType);
    inc(conflictDistribution, parsed.conflictType);

    const hasRealPayoff = (parsed.payoffs ?? []).some((p) => p !== 'none');
    if (hasRealPayoff) payoffSeqs.push(d.seq);

    if (prevSeq > 0) {
      if (parsed.hookType && parsed.hookType === prevHook) {
        consecutiveRepeats.push({ field: '章末钩子', value: parsed.hookType, seqFrom: prevSeq, seqTo: d.seq });
      }
      if (parsed.openingType && parsed.openingType === prevOpen) {
        consecutiveRepeats.push({ field: '开头方式', value: parsed.openingType, seqFrom: prevSeq, seqTo: d.seq });
      }
      if (parsed.conflictType && parsed.conflictType === prevConflict && parsed.conflictType !== 'none') {
        consecutiveRepeats.push({ field: '冲突类型', value: parsed.conflictType, seqFrom: prevSeq, seqTo: d.seq });
      }
    }
    prevHook = parsed.hookType ?? '';
    prevOpen = parsed.openingType ?? '';
    prevConflict = parsed.conflictType ?? '';
    prevSeq = d.seq;
  }

  const payoffGaps: number[] = [];
  for (let i = 1; i < payoffSeqs.length; i++) {
    payoffGaps.push(payoffSeqs[i]! - payoffSeqs[i - 1]!);
  }
  const maxPayoffGap = payoffGaps.length > 0 ? Math.max(...payoffGaps) : digests.length;

  const threads = queryThreads(db, bookId, seqTo);
  const overdueThreads = threads
    .filter((t) => t.is_overdue && t.due_to_seq !== null)
    .map((t) => ({ code: t.code, title: t.title, dueToSeq: t.due_to_seq! }));
  const staleThreads = threads
    .filter((t) => t.is_stale_long && t.last_seq !== null)
    .map((t) => ({ code: t.code, title: t.title, lastSeq: t.last_seq! }));

  const threadCounts = db
    .prepare(
      `SELECT thread_action, COUNT(*) AS cnt FROM v_ledger
       WHERE book_id = ? AND kind = 'thread' AND seq BETWEEN ? AND ?
       GROUP BY thread_action`,
    )
    .all(bookId, seqFrom, seqTo) as Array<{ thread_action: string; cnt: number }>;
  const threadsPlanted = threadCounts.find((r) => r.thread_action === 'plant')?.cnt ?? 0;
  const threadsResolved = threadCounts.find((r) => r.thread_action === 'resolve')?.cnt ?? 0;

  // 核心人物境界曲线
  const coreChars = queryEntities(db, bookId, seqTo).filter((e) => e.type === 'character' && e.tier === 'core');
  const realmCurve = coreChars.map((ch) => {
    const changes = db
      .prepare(
        `SELECT seq, value_text AS value FROM v_ledger
         WHERE book_id = ? AND kind = 'state' AND subject_key = ? AND attribute = 'realm' AND seq <= ?
         ORDER BY seq ASC, ordinal ASC`,
      )
      .all(bookId, ch.id, seqTo) as Array<{ seq: number; value: string }>;
    return { entityName: ch.name, changes };
  });

  // 高频短语（复用 C06）
  const bodies = db
    .prepare(
      `SELECT r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
       WHERE c.book_id = ? AND c.seq BETWEEN ? AND ? AND c.status = 'committed' ORDER BY c.seq ASC`,
    )
    .all(bookId, Math.max(1, seqTo - 19), seqTo) as Array<{ body: string }>;
  const styleStats = computeStyleStats(
    bodies.map((b) => b.body),
    queryEntities(db, bookId, seqTo).map((e) => e.name),
  );

  return {
    chapterCount: digests.length,
    seqFrom,
    seqTo,
    payoffGaps,
    maxPayoffGap,
    hookDistribution,
    openingDistribution,
    endingDistribution,
    conflictDistribution,
    consecutiveRepeats,
    overdueThreads,
    staleThreads,
    threadsPlanted,
    threadsResolved,
    realmCurve,
    topPhrases: styleStats?.topPhrases ?? [],
  };
}

/**
 * 偏好学习候选入库（14.5 节）：
 * - 匹配已有 candidate/active 规则则累加支持章节，绝不复活 rejected 规则
 * - 仅当 support_chapters >= 2 时才向作者展示
 */
export function recordLearnedPreferenceCandidates(
  db: SqliteDb,
  bookId: string,
  seq: number,
  candidates: Array<{
    category: 'wording' | 'sentence' | 'dialogue' | 'pacing' | 'description' | 'content' | 'other';
    rule: string;
    matchesExisting: string | null;
    examples: Array<{ before: string; after: string; seq: number }>;
  }>,
): void {
  const now = systemClock.nowIso();
  writeTx(db, () => {
    for (const c of candidates) {
      const ruleText = c.rule.trim();
      if (!ruleText) continue;

      const existing = c.matchesExisting
        ? (db
            .prepare(`SELECT * FROM preferences WHERE id = ? AND book_id = ?`)
            .get(c.matchesExisting, bookId) as Record<string, unknown> | undefined)
        : (db
            .prepare(`SELECT * FROM preferences WHERE book_id = ? AND rule = ?`)
            .get(bookId, ruleText) as Record<string, unknown> | undefined);

      if (existing) {
        // 被拒绝过的规则永不再提出！
        if (existing.status === 'rejected') continue;
        const sup = safeParseArray<number>(existing.support_chapters_json as string);
        if (!sup.includes(seq)) sup.push(seq);
        const ex = safeParseArray<{ before: string; after: string; seq: number }>(existing.examples_json as string);
        const nextEx = [...ex, ...c.examples].slice(-6);
        db.prepare(
          `UPDATE preferences SET support_chapters_json = ?, examples_json = ?, updated_at = ? WHERE id = ?`,
        ).run(JSON.stringify(sup), JSON.stringify(nextEx), now, existing.id);
      } else {
        db.prepare(
          `INSERT INTO preferences (
            id, book_id, category, rule, status, source, support_chapters_json, examples_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'candidate', 'learned', ?, ?, ?, ?)`,
        ).run(
          defaultUlid.next(),
          bookId,
          c.category,
          ruleText,
          JSON.stringify([seq]),
          JSON.stringify(c.examples.slice(0, 3)),
          now,
          now,
        );
      }
    }
  });
}

function safeParseArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * 在 post_commit 中运行偏好学习（若改动不足 3 处则跳过）。
 */
export async function runPreferenceLearning(
  db: SqliteDb,
  gateway: LlmGateway,
  bookId: string,
  chapterId: string,
  seq: number,
  jobId: string,
  signal: AbortSignal,
): Promise<{ skipped: boolean; count: number }> {
  const edits = extractPreferenceEdits(db, chapterId, seq);
  if (edits.length < 3) {
    return { skipped: true, count: 0 };
  }
  const currentFinal = db.prepare(
    'SELECT final_revision_id FROM chapters WHERE id = ? AND book_id = ? AND seq = ?',
  );
  const source = currentFinal.get(chapterId, bookId, seq) as { final_revision_id: string } | undefined;
  if (!source?.final_revision_id) return { skipped: true, count: 0 };
  const existingRules = db
    .prepare(`SELECT id, rule, status FROM preferences WHERE book_id = ?`)
    .all(bookId) as Array<{ id: string; rule: string; status: string }>;
  const out = await gateway.callObject({
    role: 'extractor',
    promptId: 'learn_preferences',
    vars: {
      edits: edits.map((e, i) => `[${i}] 原句：${e.before}\n修改后：${e.after}`).join('\n\n'),
      existing_rules: existingRules.map((r) => `${r.id}（${r.status}）：${r.rule}`).join('\n') || '暂无',
    },
    schema: LlmPreferenceCandidates,
    signal,
    jobId,
    bookId,
  });
  // 后台学习期间若作者重新定稿，旧请求的结果不能写入新一轮偏好。
  const latest = currentFinal.get(chapterId, bookId, seq) as { final_revision_id: string } | undefined;
  if (latest?.final_revision_id !== source.final_revision_id) return { skipped: true, count: 0 };
  recordLearnedPreferenceCandidates(
    db,
    bookId,
    seq,
    out.candidates.map((c) => ({
      category: c.category,
      rule: c.rule,
      matchesExisting: c.matchesExisting,
      examples: c.editIndexes.map((idx) => edits[idx]).filter((x): x is NonNullable<typeof x> => Boolean(x)),
    })),
  );
  return { skipped: false, count: out.candidates.length };
}

/**
 * 注册 `health_check` 单元体检任务（包含对白辨识度盲测，14.3 & 14.4）。
 */
export function registerHealthCheckJob(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  jobs.register('health_check', async (ctx) => {
    const db = getDb();
    const unitId = String(ctx.job.params.unitId ?? '');
    const unit = db.prepare(`SELECT * FROM units WHERE id = ? AND book_id = ?`).get(unitId, ctx.job.bookId) as
      | Record<string, unknown>
      | undefined;
    if (!unit) throw new AppError('NOT_FOUND', '找不到要体检的剧情单元。');

    const seqRow = db
      .prepare(`SELECT MIN(seq) AS sFrom, MAX(seq) AS sTo FROM chapters WHERE unit_id = ? AND status = 'committed'`)
      .get(unitId) as { sFrom: number | null; sTo: number | null };
    if (seqRow.sFrom == null || seqRow.sTo == null) {
      throw new AppError('VALIDATION', '这个单元还没有已入库章节，暂时无法体检。');
    }
    const seqFrom = seqRow.sFrom;
    const seqTo = seqRow.sTo;

    const metrics = await ctx.runStep({
      stepKey: 'metrics',
      label: '统计本单元节奏与伏笔指标',
      doneIndex: 1,
      totalSteps: 3,
      hashInput: { unitId, seqFrom, seqTo },
      compute: async () => computeUnitHealthMetrics(db, ctx.job.bookId, seqFrom, seqTo),
    });

    // 对白辨识度测试（14.4）
    const voiceReport = await ctx.runStep({
      stepKey: 'dialogue_voice',
      label: '抽查主要人物对白辨识度',
      doneIndex: 2,
      totalSteps: 3,
      hashInput: { unitId, seqFrom, seqTo },
      compute: async () => {
        const chs = db
          .prepare(
            `SELECT c.seq, r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
             WHERE c.unit_id = ? AND c.status = 'committed' ORDER BY c.seq ASC`,
          )
          .all(unitId) as Array<{ seq: number; body: string }>;
        const chars = queryEntities(db, ctx.job.bookId, seqTo).filter((e) => e.type === 'character' && e.tier === 'core');
        if (chs.length === 0 || chars.length < 2) {
          return { skipped: true, reason: '章节或核心人物不足', results: [] };
        }
        try {
          const marked = await gateway.callObject({
            role: 'extractor',
            promptId: 'mark_dialogue',
            vars: {
              characters: chars.map((c) => `${c.code} ${c.name}`).join('\n'),
              chapters: chs.map((c) => `【第 ${c.seq} 章】\n${c.body.slice(0, 1200)}`).join('\n\n'),
            },
            schema: LlmDialogueLines,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ctx.job.bookId,
          });
          if (marked.lines.length < 5) {
            return { skipped: true, reason: '对白样本不足 5 句，不下结论', results: [] };
          }
          const sampled = marked.lines.slice(0, 16);
          const guess = await gateway.callObject({
            role: 'reader',
            promptId: 'guess_speaker',
            vars: {
              profiles: chars.map((c) => `${c.code} ${c.name}：${c.description}`).join('\n'),
              lines: sampled.map((l, idx) => `[${idx}] 「${l.at.quote}」`).join('\n'),
            },
            schema: LlmVoiceGuess,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ctx.job.bookId,
          });
          const bySpeaker = new Map<string, { total: number; correct: number }>();
          sampled.forEach((l, idx) => {
            const g = guess.guesses.find((x) => x.line === idx);
            const rec = bySpeaker.get(l.speaker) ?? { total: 0, correct: 0 };
            rec.total += 1;
            if (g?.speaker === l.speaker) rec.correct += 1;
            bySpeaker.set(l.speaker, rec);
          });
          return {
            skipped: false,
            reason: '',
            results: chars.map((c) => {
              const r = bySpeaker.get(c.code) ?? { total: 0, correct: 0 };
              return {
                name: c.name,
                samples: r.total,
                correct: r.correct,
                insufficient: r.total < 5,
                accuracy: r.total >= 5 ? Math.round((r.correct / r.total) * 100) : null,
              };
            }),
          };
        } catch {
          return { skipped: true, reason: '对白测试未完成', results: [] };
        }
      },
    });

    // 模型审查
    await ctx.runStep({
      stepKey: 'audit',
      label: '汇总节奏问题与改进建议',
      doneIndex: 3,
      totalSteps: 3,
      hashInput: { unitId, metrics },
      compute: async () => {
        const digestRows = db
          .prepare(
            `SELECT d.seq, d.digest_json FROM chapter_digests d JOIN chapters c ON c.id = d.chapter_id
             WHERE c.book_id = ? AND d.seq BETWEEN ? AND ? ORDER BY d.seq ASC`,
          )
          .all(ctx.job.bookId, Math.max(1, seqFrom - 12), seqTo) as Array<{ seq: number; digest_json: string }>;
        const audit = await gateway.callObject({
          role: 'checker',
          promptId: 'health_audit',
          vars: {
            unit: JSON.stringify({ title: unit.title, goal: unit.goal }),
            digests: digestRows.map((d) => `第 ${d.seq} 章：${d.digest_json}`).join('\n') || '暂无摘要',
            metrics: JSON.stringify(metrics),
            characters: queryEntities(db, ctx.job.bookId, seqTo)
              .filter((e) => e.type === 'character')
              .map((e) => `${e.code} ${e.name}`)
              .join('、'),
            plotlines: queryPlotlines(db, ctx.job.bookId, seqTo)
              .map((p) => `${p.code} ${p.title}`)
              .join('、'),
            threads: queryThreads(db, ctx.job.bookId, seqTo)
              .map((t) => `${t.code} ${t.title}（${t.state}）`)
              .join('、'),
          },
          schema: LlmHealthAudit,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ctx.job.bookId,
        });
        return { ...audit, voiceReport };
      },
      commitSideEffects: (auditWithVoice) => {
        db.prepare(
          `INSERT INTO health_reports (id, book_id, scope, scope_id, seq_from, seq_to, metrics_json, audit_json, created_at)
           VALUES (?, ?, 'unit', ?, ?, ?, ?, ?, ?)`,
        ).run(
          defaultUlid.next(),
          ctx.job.bookId,
          unitId,
          seqFrom,
          seqTo,
          JSON.stringify(metrics),
          JSON.stringify(auditWithVoice),
          systemClock.nowIso(),
        );
      },
    });
  });
}
