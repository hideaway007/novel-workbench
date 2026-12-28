import {
  ChapterDigest,
  LlmCompleteness,
  LlmExtraction,
  type ChapterContract,
} from '../../shared/contracts.js';
import { numberParagraphs } from '../../shared/text.js';
import {
  buildValidationCatalog,
  commitChapterFactsTx,
  resetStagedExtraction,
  stageExtractionResults,
  transitionChapter,
} from '../db/memory-repo.js';
import type { SqliteDb } from '../db/connection.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import {
  queryAttributeDefs,
  queryEntities,
  queryLatestStoryDay,
  queryPlotlines,
  queryPowerLevels,
  queryPropositions,
  queryStatesAuthor,
  queryThreads,
  queryWorldRules,
} from './queries.js';
import { validateExtractedBatch, type ValidationResult } from './validate.js';
import { toWriterEntity } from './visibility.js';

function formatContextForExtraction(db: SqliteDb, bookId: string, asOf: number) {
  const entities = queryEntities(db, bookId, asOf);
  const entMap = new Map(entities.map((e) => [e.id, e]));
  const props = queryPropositions(db, bookId, asOf);
  const threads = queryThreads(db, bookId, asOf).filter((t) => t.state === 'open' || t.state === 'planned');
  const plotlines = queryPlotlines(db, bookId, asOf);
  const attrs = queryAttributeDefs(db, bookId, asOf);
  const powers = queryPowerLevels(db, bookId, asOf);
  const rules = queryWorldRules(db, bookId, asOf, 'author');
  const states = queryStatesAuthor(db, bookId, asOf);
  const latestDay = queryLatestStoryDay(db, bookId, asOf);

  const roster = entities
    .map((e) => {
      const publicAliases = e.aliases.filter((a) => a.is_secret === 0).map((a) => a.alias);
      const secretAliases = e.aliases
        .filter((a) => a.is_secret === 1)
        .map((a) => `${a.alias}${a.revealed_seq !== null && a.revealed_seq <= asOf ? '(已揭开)' : '(隐藏身份)'}`);
      return `${e.code} ${e.name} [${e.type}/${e.tier}]${publicAliases.length ? ` 别名:${publicAliases.join(',')}` : ''}${secretAliases.length ? ` 隐藏:${secretAliases.join(',')}` : ''}${e.secret_notes ? ` 秘密:${e.secret_notes}` : ''}`;
    })
    .join('\n') || '（无）';

  const statesText = states
    .map((s) => {
      const sub = s.subject_key ? entMap.get(s.subject_key)?.code ?? '' : '';
      const val = s.object_key ? entMap.get(s.object_key)?.code ?? s.value_text ?? '' : s.value_text ?? '';
      return `${sub}.${s.attribute}${s.slot ? `[${s.slot}]` : ''} = ${val}`;
    })
    .join('\n') || '（无）';

  const threadsText = threads
    .map((t) => `${t.code} [${t.state}] ${t.title}${t.secret_answer ? `（谜底：${t.secret_answer}）` : ''}`)
    .join('\n') || '（无）';

  const propsText = props
    .map((p) => `${p.code}${p.is_secret ? '[秘密]' : ''} ${p.text}（真相：${p.truth}）`)
    .join('\n') || '（无）';

  const plotlinesText = plotlines.map((l) => `${l.code} ${l.title}：${l.description}`).join('\n') || '（无）';
  const attrsText = attrs.map((a) => `${a.key}(${a.label}) 适用:${a.applies_to_json} 默认风险:${a.default_risk} ${a.guidance}`).join('\n');
  const powersText = powers.map((p) => `${p.rank}.${p.name}`).join(' → ') || '（无）';
  const rulesText = rules.map((r) => `${r.code}: ${r.current_text}`).join('\n') || '（无）';

  return {
    roster,
    statesText,
    threadsText,
    propsText,
    plotlinesText,
    attrsText,
    powersText,
    rulesText,
    latestDay: latestDay === null ? '未知' : String(latestDay),
    writerRoster: entities
      .map((e) => {
        const w = toWriterEntity(e, e.aliases, asOf, [], new Map(props.map((p) => [p.id, p.code])));
        return `${w.name} [${w.type}]${w.aliases.length ? ` 公开称呼:${w.aliases.join(',')}` : ''}`;
      })
      .join('\n') || '（无）',
  };
}

function getExpectedChangesText(db: SqliteDb, chapterId: string): string {
  const row = db
    .prepare(
      `SELECT op.contract_json FROM chapters c
       JOIN outline_proposals op ON op.id = c.confirmed_outline_id
       WHERE c.id = ?`,
    )
    .get(chapterId) as { contract_json: string } | undefined;
  if (!row) return '（本章无细纲预期）';
  try {
    const contract = JSON.parse(row.contract_json) as ChapterContract;
    if (!contract.expectedChanges || contract.expectedChanges.length === 0) return '（无）';
    return contract.expectedChanges
      .map((e) => `- [${e.kind}] ${e.subject ?? ''}${e.thread ?? ''} ${e.description}`)
      .join('\n');
  } catch {
    return '（无）';
  }
}

/**
 * 注册 `extract_facts`（6 步可断点续跑）与自动 `commit_facts` 任务处理器。
 */
export function registerMemoryExtractionJobs(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  jobs.register(
    'extract_facts',
    async (ctx) => {
      const db = getDb();
      const ch = db
        .prepare(
          `SELECT c.id, c.book_id, c.seq, c.status, c.final_revision_id, r.body
           FROM chapters c
           JOIN chapter_revisions r ON r.id = c.final_revision_id
           WHERE c.id = ?`,
        )
        .get(ctx.job.chapterId) as
        | { id: string; book_id: string; seq: number; status: string; final_revision_id: string; body: string }
        | undefined;
      if (!ch) throw new AppError('NOT_FOUND', '找不到待提取变化的章节或定稿。');

      const asOf = Math.max(0, ch.seq - 1);
      const numberedChapter = numberParagraphs(ch.body);
      const expectedChanges = getExpectedChangesText(db, ch.id);
      const context = formatContextForExtraction(db, ch.book_id, asOf);

      // 1. reset
      await ctx.runStep({
        stepKey: 'reset',
        label: '步骤 1/6：清理上次未确认的暂存变化',
        doneIndex: 1,
        totalSteps: 6,
        hashInput: { chapterId: ch.id, revisionId: ch.final_revision_id },
        compute: async () => ({ cleared: true }),
        commitSideEffects: () => {
          resetStagedExtraction(db, ch.book_id, ch.id);
        },
      });

      // 2. extract
      const rawExtraction = await ctx.runStep({
        stepKey: 'extract',
        label: '步骤 2/6：从定稿提取变化',
        doneIndex: 2,
        totalSteps: 6,
        hashInput: { revisionId: ch.final_revision_id, asOf, roster: context.roster, states: context.statesText },
        compute: () =>
          gateway.callObject({
            role: 'extractor',
            promptId: 'extract_facts',
            vars: {
              roster: context.roster,
              states: context.statesText,
              threads: context.threadsText,
              propositions: context.propsText,
              plotlines: context.plotlinesText,
              attribute_defs: context.attrsText,
              power_levels: context.powersText,
              rules: context.rulesText,
              previous_story_day: context.latestDay,
              expected_changes: expectedChanges,
              seq: String(ch.seq),
              chapter: numberedChapter,
            },
            schema: LlmExtraction,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ch.book_id,
          }),
      });

      // 3. validate（第一遍）
      const validatedFirst = await ctx.runStep<ValidationResult>({
        stepKey: 'validate',
        label: '步骤 3/6：执行 17 条校验规则',
        doneIndex: 3,
        totalSteps: 6,
        hashInput: { revisionId: ch.final_revision_id, rawExtraction },
        compute: async () => {
          const catalog = buildValidationCatalog(db, ch.book_id, asOf, ch.body);
          return validateExtractedBatch(rawExtraction, catalog);
        },
      });

      // 4. complete（查漏并统一重新按段号编号）
      const completeness = await ctx.runStep({
        stepKey: 'complete',
        label: '步骤 4/6：对比正文与细纲预期查漏',
        doneIndex: 4,
        totalSteps: 6,
        hashInput: { revisionId: ch.final_revision_id, firstCount: validatedFirst.events.length, expectedChanges },
        compute: () =>
          gateway.callObject({
            role: 'extractor',
            promptId: 'complete_facts',
            vars: {
              extracted: JSON.stringify(
                validatedFirst.events.map((e) => ({
                  para: e.event.evidence.para,
                  kind: e.event.kind,
                  summary: e.event.summary,
                })),
              ),
              expected_changes: expectedChanges,
              roster: context.roster,
              states: context.statesText,
              threads: context.threadsText,
              propositions: context.propsText,
              plotlines: context.plotlinesText,
              power_levels: context.powersText,
              rules: context.rulesText,
              attribute_defs: context.attrsText,
              seq: String(ch.seq),
              chapter: numberedChapter,
            },
            schema: LlmCompleteness,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ch.book_id,
          }),
      });

      // 5. digest（使用写作视图名册生成摘要）
      const digest = await ctx.runStep({
        stepKey: 'digest',
        label: '步骤 5/6：生成本章摘要与节奏标签',
        doneIndex: 5,
        totalSteps: 6,
        hashInput: { revisionId: ch.final_revision_id },
        compute: () =>
          gateway.callObject({
            role: 'extractor',
            promptId: 'digest',
            vars: {
              roster: context.writerRoster,
              chapter: numberedChapter,
            },
            schema: ChapterDigest,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ch.book_id,
          }),
      });

      // 合并第一遍与查漏，统一按 evidence.para 升序重新校验编号（防止早段漏项盖过后段！）
      const mergedInput: LlmExtraction = {
        newEntities: [...rawExtraction.newEntities, ...completeness.missingEvents.newEntities],
        newPropositions: [...rawExtraction.newPropositions, ...completeness.missingEvents.newPropositions],
        newThreads: [...rawExtraction.newThreads, ...completeness.missingEvents.newThreads],
        events: [...rawExtraction.events, ...completeness.missingEvents.events],
      };

      // 6. stage（写入暂存行并切入 facts_review）
      let autoCommitNeeded = false;
      await ctx.runStep({
        stepKey: 'stage',
        label: '步骤 6/6：写入待确认变化清单',
        doneIndex: 6,
        totalSteps: 6,
        hashInput: { revisionId: ch.final_revision_id, mergedCount: mergedInput.events.length },
        compute: async () => {
          const catalog = buildValidationCatalog(db, ch.book_id, asOf, ch.body);
          return validateExtractedBatch(mergedInput, catalog);
        },
        commitSideEffects: (mergedValidation) => {
          resetStagedExtraction(db, ch.book_id, ch.id);
          const stageInfo = stageExtractionResults(db, {
            bookId: ch.book_id,
            chapterId: ch.id,
            revisionId: ch.final_revision_id,
            seq: ch.seq,
            validation: mergedValidation,
            expectedButAbsent: completeness.expectedButAbsent,
          });
          autoCommitNeeded = !stageInfo.needsReview;
          transitionChapter(db, ch.id, ['finalized'], 'facts_review');
        },
      });

      // 若无需人工确认，在 extract_facts 标为 succeeded 的同一事务内排队 commit_facts（避免与唯一索引冲突）
      if (autoCommitNeeded) {
        const digestJson = JSON.stringify(digest);
        ctx.scheduleAfterSuccess(() => {
          jobs.enqueue({
            bookId: ch.book_id,
            chapterId: ch.id,
            type: 'commit_facts',
            params: { auto: true, digestJson },
            autoStart: true,
          });
        });
      }
    },
    (db, job) => {
      const ch = db.prepare(`SELECT status FROM chapters WHERE id = ?`).get(job.chapterId) as
        | { status: string }
        | undefined;
      if (!ch || ch.status !== 'finalized') {
        return { ok: false, reason: '章节已不在已定稿（finalized）状态，无法继续提取。' };
      }
      return { ok: true };
    },
  );

  jobs.register('commit_facts', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', 'commit_facts 缺少 chapterId。');

    const digestJson =
      typeof ctx.job.params.digestJson === 'string' ? ctx.job.params.digestJson : null;

    await ctx.runStep({
      stepKey: 'commit',
      label: '自动入库低风险变化',
      doneIndex: 1,
      totalSteps: 1,
      hashInput: { chapterId: chId, digestJson },
      compute: async () => ({ ok: true }),
      commitSideEffects: () => {
        commitChapterFactsTx(db, {
          chapterId: chId,
          body: {
            entities: [],
            decisions: [],
            confirmRemainingMedium: true,
          },
          digestJson,
          enqueueFollowUpJobs: ({ bookId, chapterId, staleWikiCount }) => {
            const wikiJob =
              staleWikiCount > 0 || true
                ? jobs.enqueue({
                    bookId,
                    chapterId,
                    type: 'rebuild_wiki',
                    autoStart: false,
                  })
                : null;
            const postJob = jobs.enqueue({
              bookId,
              chapterId,
              type: 'post_commit',
              autoStart: false,
            });
            return {
              wikiJobId: wikiJob?.id ?? null,
              postCommitJobId: postJob.id,
            };
          },
        });
      },
    });
  });
}
