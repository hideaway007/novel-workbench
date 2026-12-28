import { z } from 'zod';
import {
  ChapterContract,
  LlmCliches,
  LlmDependencyPlan,
  LlmFragmentSafety,
  LlmGapAnalysis,
  LlmGapCheck,
  LlmOldDebts,
  LlmProposals,
  LlmProposalReview,
  LlmSegmentRead,
  PlanningNotes,
} from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { computeFullreadSegmentBudget, estimateTokens, packChapterSegments } from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import {
  assertPreviousChaptersCommitted,
  transitionChapter,
} from '../db/memory-repo.js';
import { parseBookSettings } from '../db/planning-repo.js';
import { getModelsSettings } from '../db/settings.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import {
  queryEntities,
  queryPlotlines,
  queryPropositions,
  querySecretContext,
  queryThreads,
} from '../memory/queries.js';
import { assertNoSecretLeak, toWriterContract } from '../memory/visibility.js';
import { searchBookMemory } from '../retrieval/hybrid.js';
import { buildPacket } from '../retrieval/packet.js';
import { deliveryBrief } from './delivery-brief.js';

/**
 * 修正并核查细纲合同（8.3 节）：
 * 1. 场景字数和不在目标 ±20% 时按比例缩放，不再额外调用模型
 * 2. entities 自动补齐各场景已出现的已有实体编号
 * 3. 若出场者有未揭开隐藏称呼而场景 `as` 为空，返回警告供作者确认
 */
export function normalizeAndCheckContract(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  targetChars: number,
  contract: ChapterContract,
): { contract: ChapterContract; warnings: string[] } {
  const warnings: string[] = [];
  const entities = queryEntities(db, bookId, asOf);
  const entByCode = new Map(entities.map((e) => [e.code, e]));
  const secretCtx = querySecretContext(db, bookId, asOf, contract.reveals);

  const entityCodes = new Set(contract.entities);
  for (const sc of contract.scenes) {
    for (const cast of [sc.pov, ...sc.characters]) {
      if (cast.entity.startsWith('new:')) continue;
      if (entByCode.has(cast.entity)) {
        entityCodes.add(cast.entity);
        const ent = entByCode.get(cast.entity)!;
        const hiddenAlias = secretCtx.unrevealedAliases.find((u) => u.entityId === ent.id);
        if (hiddenAlias && !cast.as.trim()) {
          warnings.push(
            `场景 ${sc.idx} 出场人物「${ent.name}」有未揭开的秘密称呼「${hiddenAlias.alias}」，请确认本章是以本名还是秘密称呼出场。`,
          );
        }
      }
    }
  }

  let scenes = contract.scenes.map((s, idx) => ({ ...s, idx: idx + 1 }));
  const sumChars = scenes.reduce((acc, s) => acc + s.targetChars, 0);
  if (sumChars > 0 && (sumChars < targetChars * 0.8 || sumChars > targetChars * 1.2)) {
    const ratio = targetChars / sumChars;
    scenes = scenes.map((s) => ({
      ...s,
      targetChars: Math.max(200, Math.round((s.targetChars * ratio) / 50) * 50),
    }));
  }

  return {
    contract: {
      ...contract,
      scenes,
      entities: Array.from(entityCodes),
    },
    warnings: [...new Set(warnings)],
  };
}

/**
 * 确认细纲（支持直接选、修改后选、作者手写、跨方案混搭）：
 * - 重新选细纲时保留历史版本、删除工作区、将未解决问题标为 stale
 * - 自动排队 prepare_chapter（除非 skipPrepare = true）
 */
export function confirmChapterOutline(
  db: SqliteDb,
  jobs: JobExecutor,
  opts: {
    chapterId: string;
    contract: ChapterContract;
    source: 'ai' | 'author' | 'mixed';
    proposalId?: string | null;
    skipPrepare?: boolean;
    autoDraft?: boolean;
  },
): { proposalId: string; prepareJobId: string | null; warnings: string[] } {
  const ch = db
    .prepare(`SELECT id, book_id, seq, target_chars, status FROM chapters WHERE id = ?`)
    .get(opts.chapterId) as
    | { id: string; book_id: string; seq: number; target_chars: number; status: string }
    | undefined;
  if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
  if (['finalized', 'facts_review', 'committed'].includes(ch.status)) {
    throw new AppError('INVALID_STATE', `第 ${ch.seq} 章正在整理或已入库，不能重新选择细纲。`);
  }

  assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
  const asOf = Math.max(0, ch.seq - 1);
  const { contract, warnings } = normalizeAndCheckContract(
    db,
    ch.book_id,
    asOf,
    ch.target_chars,
    ChapterContract.parse(opts.contract),
  );

  // 混搭或手写时做一次写手侧防泄密检查（提醒而非阻塞作者自己）
  const entities = queryEntities(db, ch.book_id, asOf);
  const threads = queryThreads(db, ch.book_id, asOf);
  const props = queryPropositions(db, ch.book_id, asOf);
  const secretCtx = querySecretContext(db, ch.book_id, asOf, contract.reveals);
  const { writerContract } = toWriterContract(contract, {
    entities,
    threads,
    propositions: props,
    unrevealedAliases: secretCtx.unrevealedAliases,
  });
  try {
    assertNoSecretLeak({
      db,
      bookId: ch.book_id,
      asOf,
      reveals: contract.reveals,
      items: [
        {
          sourceType: 'entity',
          sourceId: 'writer-contract',
          seq: null,
          para: null,
          quote: '',
          groupKey: 'contract',
          label: '细纲',
          text: JSON.stringify(writerContract),
        },
      ],
    });
  } catch (err) {
    warnings.push(
      `细纲给写手的字段里可能带有剧透内容：${err instanceof Error ? err.message : '请检查场景指令和简介。'}`,
    );
  }

  const now = systemClock.nowIso();
  const chosenId = opts.proposalId && opts.source === 'ai' ? opts.proposalId : defaultUlid.next();

  writeTx(db, () => {
    const maxBatchRow = db
      .prepare(`SELECT COALESCE(MAX(batch_no), 0) AS m FROM outline_proposals WHERE chapter_id = ?`)
      .get(opts.chapterId) as { m: number };

    db.prepare(`UPDATE outline_proposals SET status = 'discarded' WHERE chapter_id = ? AND status = 'proposed'`).run(
      opts.chapterId,
    );

    if (opts.proposalId && opts.source === 'ai') {
      db.prepare(`UPDATE outline_proposals SET contract_json = ?, status = 'chosen' WHERE id = ?`).run(
        JSON.stringify(contract),
        opts.proposalId,
      );
    } else {
      db.prepare(
        `INSERT INTO outline_proposals (
          id, chapter_id, batch_no, angle, cliches_json, pitch, contract_json, review_json, source, status, created_at
        ) VALUES (?, ?, ?, ?, '[]', ?, ?, ?, ?, 'chosen', ?)`,
      ).run(
        chosenId,
        opts.chapterId,
        maxBatchRow.m + 1,
        opts.source === 'mixed' ? 'mixed' : 'author',
        opts.source === 'mixed' ? '混搭自多个方案' : '作者手写细纲',
        JSON.stringify(contract),
        JSON.stringify({ warnings }),
        opts.source,
        now,
      );
    }

    // 重新选细纲：保留已有版本记录，清空工作区，旧未解决问题标 stale
    db.prepare(`DELETE FROM chapter_workspaces WHERE chapter_id = ?`).run(opts.chapterId);
    db.prepare(`UPDATE questions SET status = 'stale' WHERE chapter_id = ? AND status = 'open'`).run(opts.chapterId);

    db.prepare(`UPDATE chapters SET confirmed_outline_id = ?, updated_at = ? WHERE id = ?`).run(
      chosenId,
      now,
      opts.chapterId,
    );
    transitionChapter(
      db,
      opts.chapterId,
      ['planned', 'outline_ready', 'outline_confirmed', 'questions_pending', 'ready_to_write', 'in_review'],
      'outline_confirmed',
    );
  });

  let prepareJobId: string | null = null;
  if (!opts.skipPrepare) {
    const job = jobs.enqueue({
      bookId: ch.book_id,
      chapterId: opts.chapterId,
      type: 'prepare_chapter',
      params: opts.autoDraft ? { autoDraft: true } : {},
    });
    prepareJobId = job.id;
  }

  return { proposalId: chosenId, prepareJobId, warnings };
}

/**
 * 注册 `propose_outlines` 和 `prepare_chapter` 任务。
 */
export function registerChapterPlanningJobs(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  // ── propose_outlines (8.3) ──
  jobs.register('propose_outlines', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, title, beat, target_chars, status FROM chapters WHERE id = ?`)
      .get(chId) as {
      id: string;
      book_id: string;
      seq: number;
      title: string;
      beat: string;
      target_chars: number;
      status: string;
    };
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    const asOf = Math.max(0, ch.seq - 1);
    const book = db
      .prepare(`SELECT genre, settings_json FROM books WHERE id = ?`)
      .get(ch.book_id) as { genre: string; settings_json: string };
    const settings = parseBookSettings(book.settings_json);
    const note = String(ctx.job.params.note ?? '无');
    const sourceBrief = deliveryBrief(db, chId, note);

    // Step 1: 组装规划材料
    const packet = await ctx.runStep({
      stepKey: 'packet',
      label: '整理规划材料',
      doneIndex: 1,
      totalSteps: 6,
      hashInput: { chId, asOf, note },
      compute: async () =>
        buildPacket(db, {
          chapterId: chId,
          purpose: 'planner',
          view: 'author',
          asOf,
        }),
    });

    // Step 2: 旧账提醒
    const debts = await ctx.runStep({
      stepKey: 'debts',
      label: '检查可呼应的旧伏笔与旧账',
      doneIndex: 2,
      totalSteps: 6,
      hashInput: { chId, asOf },
      compute: async () => {
        const allThreads = queryThreads(db, ch.book_id, asOf).filter(
          (t) => t.state === 'open' && (t.is_overdue || t.is_stale_long || t.importance === 3),
        );
        const candidates = allThreads.slice(0, 12).map((t, i) => ({
          label: `S${i + 1}`,
          id: t.id,
          seq: t.last_seq ?? t.created_seq,
          text: `${t.title}：${t.description}`,
        }));
        if (candidates.length === 0) {
          return { debts: [] as Array<{ text: string; suggestion: string; seqs: number[]; sourceIds: string[] }> };
        }
        const out = await gateway.callObject({
          role: 'checker',
          promptId: 'old_debts',
          vars: {
            beat: ch.beat || ch.title,
            candidates: candidates.map((c) => `[${c.label}] ${c.text}`).join('\n'),
          },
          schema: LlmOldDebts,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ch.book_id,
        });
        const candMap = new Map(candidates.map((c) => [c.label, c]));
        const mapped = out.debts.map((d) => ({
          text: d.text,
          suggestion: d.suggestion,
          seqs: d.sources.map((s) => candMap.get(s)?.seq ?? 0).filter((n) => n > 0),
          sourceIds: d.sources.map((s) => candMap.get(s)?.id ?? '').filter(Boolean),
        }));
        return { debts: mapped };
      },
      commitSideEffects: (res) => {
        const notes = PlanningNotes.parse(res);
        db.prepare(`UPDATE chapters SET planning_notes_json = ? WHERE id = ?`).run(JSON.stringify(notes), chId);
      },
    });

    // Step 3: 排除最容易猜到的套路走向
    const recentRows = db
      .prepare(`SELECT d.seq, d.digest_json FROM chapter_digests d JOIN chapters c ON c.id = d.chapter_id WHERE c.book_id = ? AND d.seq <= ? ORDER BY d.seq DESC LIMIT 8`)
      .all(ch.book_id, asOf) as Array<{ seq: number; digest_json: string }>;
    const recentTropes = recentRows
      .map((r) => {
        try {
          const p = JSON.parse(r.digest_json) as { trope?: string; summary?: string };
          return `第 ${r.seq} 章：${p.trope || p.summary || ''}`;
        } catch {
          return '';
        }
      })
      .filter(Boolean)
      .join('\n');

    const clicheRes = await ctx.runStep({
      stepKey: 'cliches',
      label: '先排查容易猜到的俗套走向',
      doneIndex: 3,
      totalSteps: 6,
      hashInput: { chId, asOf, recentTropes },
      compute: async () =>
        gateway.callObject({
          role: 'planner',
          promptId: 'cliches',
          vars: {
            recent: recentTropes || '尚无前文',
            beat: ch.beat || ch.title,
            genre: book.genre || '长篇网文',
          },
          schema: LlmCliches,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ch.book_id,
        }),
    });

    const prevChRow =
      ch.seq > 1
        ? (db
            .prepare(`SELECT extraction_report_json FROM chapters WHERE book_id = ? AND seq = ?`)
            .get(ch.book_id, ch.seq - 1) as { extraction_report_json: string } | undefined)
        : undefined;
    let expectedButAbsent = '无';
    if (prevChRow?.extraction_report_json) {
      try {
        const rep = JSON.parse(prevChRow.extraction_report_json) as {
          expectedButAbsent?: Array<{ expected: string; why: string }>;
        };
        if (rep.expectedButAbsent && rep.expectedButAbsent.length > 0) {
          expectedButAbsent = rep.expectedButAbsent.map((x) => `${x.expected}（${x.why}）`).join('；');
        }
      } catch {
        expectedButAbsent = '无';
      }
    }
    const prevTailRow =
      ch.seq > 1
        ? (db
            .prepare(`SELECT r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id WHERE c.book_id = ? AND c.seq = ?`)
            .get(ch.book_id, ch.seq - 1) as { body: string } | undefined)
        : undefined;
    const prevTail = prevTailRow?.body ? prevTailRow.body.slice(-400) : '开篇首章，无上章结尾';

    // 同一个核心事实先定清楚，再允许三个方案在不同人物代价和转折上分叉。
    const hasIntent=Boolean(note.trim() && note!=='无') || Boolean(JSON.parse(sourceBrief).开书时作者原话);
    const anchors=hasIntent ? await ctx.runStep({
      stepKey:'plan_delivery',label:'核对开书要求、本章行动与到期承诺',doneIndex:3,totalSteps:6,
      hashInput:{sourceBrief,prevTail,expectedButAbsent},
      compute:()=>gateway.callObject({
        role:'planner',promptId:'plan_delivery',
        vars:{brief:sourceBrief,tail:prevTail,absent:expectedButAbsent},
        schema:z.object({mustShow:z.array(z.string().min(1)).min(1).max(5),keepOpen:z.array(z.string()).max(3)}),
        signal:ctx.signal,jobId:ctx.job.id,bookId:ch.book_id,chapterId:chId,
      }),
    }) : null;
    const brief=anchors?JSON.stringify({本章必写清单:anchors.mustShow,本章只铺垫不揭晓:anchors.keepOpen,依据:JSON.parse(sourceBrief)}):sourceBrief;
    // Step 4: 生成 3 个角度的细纲方案
    const generateProposals = (feedback: string) =>
      gateway.callObject({
        role: 'planner',
        promptId: 'propose_outlines',
        vars: {
          scene_min: String(settings.sceneCountMin),
          scene_max: String(settings.sceneCountMax),
          target_chars: String(ch.target_chars),
          planner_packet: packet.rendered,
          delivery_brief: brief,
          beat: ch.beat || ch.title,
          previous_tail: prevTail,
          debts: debts.debts.map((d) => `${d.text}（建议：${d.suggestion}）`).join('\n') || '无',
          cliches: clicheRes.cliches.map((c) => `${c.text}（${c.why}）`).join('\n'),
          recent_tropes: recentTropes || '无',
          expected_but_absent: expectedButAbsent,
          note,
          review_feedback: feedback,
        },
        schema: LlmProposals,
        signal: ctx.signal,
        jobId: ctx.job.id,
        bookId: ch.book_id,
      });

    const firstProposals = await ctx.runStep({
      stepKey: 'propose',
      label: '构思 3 套不同角度的细纲',
      doneIndex: 4,
      totalSteps: 6,
      hashInput: { packetId: packet.packetId, note, brief, prevTail, expectedButAbsent },
      compute: async () => generateProposals('无'),
    });

    // Step 5: 复查雷同、泄密与俗套
    const entities = queryEntities(db, ch.book_id, asOf);
    const threads = queryThreads(db, ch.book_id, asOf);
    const props = queryPropositions(db, ch.book_id, asOf);
    const secretsText = props
      .filter((p) => p.is_secret === 1)
      .map((p) => `${p.code}：${p.text}`)
      .join('\n');

    const reviewBatch = async (propObj: typeof firstProposals) => {
      const writerVisible = propObj.proposals.map((p, idx) => {
        const sc = querySecretContext(db, ch.book_id, asOf, p.contract.reveals);
        return {
          proposalIndex: idx,
          angle: p.angle,
          contract: toWriterContract(p.contract, {
            entities,
            threads,
            propositions: props,
            unrevealedAliases: sc.unrevealedAliases,
          }).writerContract,
        };
      });
      return gateway.callObject({
        role: 'checker',
        promptId: 'review_proposals',
        vars: {
          delivery_brief: brief,
          secrets: secretsText || '无秘密',
          cliches: clicheRes.cliches.map((c) => c.text).join('\n'),
          writer_visible_proposals: JSON.stringify(writerVisible),
        },
        schema: LlmProposalReview,
        signal: ctx.signal,
        jobId: ctx.job.id,
        bookId: ch.book_id,
      });
    };

    const review1 = await ctx.runStep({
      stepKey: 'review',
      label: '检查情节兑现、雷同与剧透',
      doneIndex: 5,
      totalSteps: 6,
      hashInput: { firstProposals, brief },
      compute: async () => reviewBatch(firstProposals),
    });

    // Step 6: 若复查有问题，带着意见重做一次并落库
    await ctx.runStep({
      stepKey: 'retry',
      label: '整理最终可选细纲',
      doneIndex: 6,
      totalSteps: 6,
      hashInput: { review1, firstProposals, brief },
      compute: async () => {
        const hasIssue =
          review1.sameAs.length > 0 || review1.leaks.length > 0 || review1.clicheHits.length > 0 ||
          Boolean(review1.missing?.length);
        if (!hasIssue) {
          return { proposals: firstProposals, review: review1 };
        }
        const feedback = JSON.stringify(review1);
        const retried = await generateProposals(feedback);
        const review2 = await reviewBatch(retried);
        return { proposals: retried, review: review2 };
      },
      commitSideEffects: (finalRes) => {
        const maxBatchRow = db
          .prepare(`SELECT COALESCE(MAX(batch_no), 0) AS m FROM outline_proposals WHERE chapter_id = ?`)
          .get(chId) as { m: number };
        const batchNo = maxBatchRow.m + 1;
        const now = systemClock.nowIso();

        db.prepare(`UPDATE outline_proposals SET status = 'discarded' WHERE chapter_id = ? AND status = 'proposed'`).run(
          chId,
        );
        const insertProp = db.prepare(
          `INSERT INTO outline_proposals (
            id, chapter_id, batch_no, angle, cliches_json, pitch, contract_json, review_json, source, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', 'proposed', ?)`,
        );

        finalRes.proposals.proposals.forEach((p, idx) => {
          const checked = normalizeAndCheckContract(db, ch.book_id, asOf, ch.target_chars, p.contract);
          if(checked.contract.payoffs.some(item=>item!=='none')) checked.contract.payoffs=checked.contract.payoffs.filter(item=>item!=='none');
          // 对遗漏新字段的兼容服务商，沿用本场原定转折。旧书已选细纲保持原样。
          for (const scene of checked.contract.scenes) scene.delivery ||= scene.turn;
          const relatedReview = {
            leaks: finalRes.review.leaks.filter((l) => l.proposal === idx),
            clicheHits: finalRes.review.clicheHits.filter((c) => c.proposal === idx),
            sameAs: finalRes.review.sameAs.filter((s) => s.a === idx || s.b === idx),
            warnings: [...checked.warnings, ...(finalRes.review.missing ?? [])
              .filter((m) => m.proposal === idx).map((m) => '仍需补足：' + m.reason)],
          };
          insertProp.run(
            defaultUlid.next(),
            chId,
            batchNo,
            p.angle,
            JSON.stringify(clicheRes.cliches),
            p.pitch,
            JSON.stringify(checked.contract),
            JSON.stringify(relatedReview),
            now,
          );
        });

        if (ch.status === 'planned') {
          transitionChapter(db, chId, ['planned'], 'outline_ready');
        }
      },
    });
  });

  // ── prepare_chapter (8.4) ──
  jobs.register('prepare_chapter', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, confirmed_outline_id, is_key, status FROM chapters WHERE id = ?`)
      .get(chId) as {
      id: string;
      book_id: string;
      seq: number;
      confirmed_outline_id: string | null;
      is_key: number;
      status: string;
    };
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    if (!ch.confirmed_outline_id) {
      throw new AppError('INVALID_STATE', '请先确认本章细纲，再开始备料。');
    }
    const proposalRow = db
      .prepare(`SELECT contract_json FROM outline_proposals WHERE id = ?`)
      .get(ch.confirmed_outline_id) as { contract_json: string };
    const contract = ChapterContract.parse(JSON.parse(proposalRow.contract_json));
    const asOf = Math.max(0, ch.seq - 1);

    if (ctx.job.params.afterAnswers && ['questions_pending','ready_to_write'].includes(ch.status)) {
      const unfinished=db.prepare("SELECT 1 FROM questions WHERE chapter_id=? AND is_blocking=1 AND status='open'").get(chId);
      if(unfinished)throw new AppError('INVALID_STATE','还有需要确认的问题，请先处理。');
      const prior=db.prepare(`SELECT dependencies_json FROM writing_preparations
        WHERE chapter_id=? AND outline_id=? AND as_of_seq=?`).get(chId,ch.confirmed_outline_id,asOf) as
        {dependencies_json:string}|undefined;
      if(prior) {
        const deps=JSON.parse(prior.dependencies_json);
        ctx.emitProgress('answers','把已确认的回答加入本章写作材料',0,1);
        const built=await buildPacket(db,{
          chapterId:chId,purpose:'writer',view:'writer',asOf,contract,
          extraEntityIds:deps.extraEntityIds,extraThreadCodes:deps.extraThreadCodes,
          extraQueries:deps.extraQueries,extraSafeFragments:deps.extraSafeFragments,
          adjustments:deps.adjustments,
        });
        if(ctx.signal.aborted)throw new AppError('INVALID_STATE','已停止更新本章材料。');
        if(ch.status==='questions_pending')writeTx(db,()=>transitionChapter(db,chId,['questions_pending'],'ready_to_write'));
        if(ctx.job.params.autoDraft)ctx.scheduleAfterSuccess(()=>jobs.enqueue({
          bookId:ch.book_id,chapterId:chId,type:'draft_chapter',params:{packetId:built.packetId},autoStart:true,
        }));
        return;
      }
    }

    const entities = queryEntities(db, ch.book_id, asOf);
    const threads = queryThreads(db, ch.book_id, asOf);
    const props = queryPropositions(db, ch.book_id, asOf);
    const secretCtx = querySecretContext(db, ch.book_id, asOf, contract.reveals);
    const plotlines = queryPlotlines(db, ch.book_id, asOf);
    const { writerContract } = toWriterContract(contract, {
      entities,
      threads,
      propositions: props,
      unrevealedAliases: secretCtx.unrevealedAliases,
    });

    // Step 1: 依赖规划
    const depPlan = await ctx.runStep({
      stepKey: 'plan',
      label: '分析写作前还要查哪些前文',
      doneIndex: 1,
      totalSteps: 6,
      hashInput: { chId, contract },
      compute: async () =>
        gateway.callObject({
          role: 'checker',
          promptId: 'dependency_plan',
          vars: {
            contract: JSON.stringify(contract),
            roster: entities
              .filter((e) => e.tier === 'core' || e.tier === 'important')
              .map((e) => `${e.code} ${e.name}：${e.description}`)
              .join('\n'),
            threads: threads
              .filter((t) => t.state === 'open')
              .map((t) => `${t.code} ${t.title}`)
              .join('\n') || '无',
            propositions: props.map((p) => `${p.code} ${p.text}`).join('\n') || '无',
          },
          schema: LlmDependencyPlan,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ch.book_id,
        }),
    });

    const extraEntityIds = depPlan.extraEntities
      .map((x) => entities.find((e) => e.code === x.entity)?.id)
      .filter((v): v is string => Boolean(v));
    const extraThreadCodes = depPlan.extraThreads.map((x) => x.thread);
    const extraQueries = depPlan.queries.map((x) => x.query);

    // Step 2: 组装写作材料（writer 视图，严防泄密）
    const packet = await ctx.runStep({
      stepKey: 'packet',
      label: '组装写作材料包',
      doneIndex: 2,
      totalSteps: 6,
      hashInput: { chId, asOf, depPlan },
      compute: async () =>
        buildPacket(db, {
          chapterId: chId,
          purpose: 'writer',
          view: 'writer',
          asOf,
          contract,
          extraEntityIds,
          extraThreadCodes,
          extraQueries,
        }),
    });

    // Step 3: 关键章精读（仅关键章且开启 fullReadOnKeyChapters 时执行，经 fragment_safety 过滤）
    const bookSettingsRow = db
      .prepare(`SELECT settings_json FROM books WHERE id = ?`)
      .get(ch.book_id) as { settings_json: string };
    const bookSettings = parseBookSettings(bookSettingsRow.settings_json);

    const fullreadRes = await ctx.runStep({
      stepKey: 'fullread',
      label: '核对关键章前后衔接',
      doneIndex: 3,
      totalSteps: 6,
      hashInput: { chId, isKey: ch.is_key, asOf, enabled: bookSettings.fullReadOnKeyChapters },
      compute: async () => {
        if (ch.is_key !== 1 || !bookSettings.fullReadOnKeyChapters || asOf < 1) {
          return { skipped: true, safeFragments: [] as Array<{ sourceId: string; seq: number; body: string; reason: string }> };
        }
        const priorChapters = db
          .prepare(
            `SELECT c.seq, c.title, r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
             WHERE c.book_id = ? AND c.seq <= ? AND c.status = 'committed' ORDER BY c.seq ASC`,
          )
          .all(ch.book_id, asOf) as Array<{ seq: number; title: string; body: string }>;
        if (priorChapters.length === 0) {
          return { skipped: true, safeFragments: [] as Array<{ sourceId: string; seq: number; body: string; reason: string }> };
        }
        const targetStr = JSON.stringify(writerContract);
        const checkerCfg = getModelsSettings(db).roles.checker;
        const segBudget = computeFullreadSegmentBudget({
          contextWindow: checkerCfg?.contextWindow ?? 64000,
          maxOutputTokens: checkerCfg?.maxOutputTokens ?? 8192,
          targetTokens: estimateTokens(targetStr),
        });
        const packedSegments = packChapterSegments(priorChapters, segBudget, 20);
        const candidates: Array<{ label: string; sourceId: string; seq: number; body: string; why: string }> = [];
        for (let segIdx = 0; segIdx < packedSegments.length; segIdx++) {
          const packed = packedSegments[segIdx]!;
          const seg = packed.chapters;
          ctx.emitProgress(
            'fullread',
            `核对关键章前后衔接（第 ${segIdx + 1}/${packedSegments.length} 段：第 ${seg[0]!.seq}～${seg[seg.length - 1]!.seq} 章）`,
            3,
            6,
          );
          const segRes = await gateway.callObject({
            role: 'checker',
            promptId: 'segment_read',
            vars: {
              target: targetStr,
              seq_from: String(seg[0]!.seq),
              seq_to: String(seg[seg.length - 1]!.seq),
              segment: packed.rendered,
            },
            schema: LlmSegmentRead,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ch.book_id,
          });
          for (const rel of segRes.relevant) {
            const target = seg.find((c) => c.seq === rel.seq);
            if (!target || !target.body.includes(rel.at.quote)) continue;
            candidates.push({
              label: `S${candidates.length + 1}`,
              sourceId: `fullread:${rel.seq}:${rel.at.para}`,
              seq: rel.seq,
              body: rel.at.quote,
              why: rel.why,
            });
          }
        }
        if (candidates.length === 0) {
          return { skipped: false, safeFragments: [] as Array<{ sourceId: string; seq: number; body: string; reason: string }> };
        }
        const secretText = props
          .filter((p) => p.is_secret === 1 && !contract.reveals.includes(p.code))
          .map((p) => `${p.code}：${p.text}`)
          .join('\n');
        const safety = await gateway.callObject({
          role: 'checker',
          promptId: 'fragment_safety',
          vars: {
            secrets: secretText || '无未揭开秘密',
            writer_contract: JSON.stringify(writerContract),
            fragments: candidates.map((c) => `[${c.label}] 第 ${c.seq} 章：${c.body}`).join('\n'),
          },
          schema: LlmFragmentSafety,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ch.book_id,
        });
        const safeSet = new Set(safety.fragments.filter((f) => f.verdict === 'safe').map((f) => f.source));
        const safeFragments = candidates
          .filter((c) => safeSet.has(c.label))
          .map((c) => ({ sourceId: c.sourceId, seq: c.seq, body: c.body, reason: `精读核验安全：${c.why}` }));
        return { skipped: false, safeFragments };
      },
    });

    const activePacket =
      fullreadRes.safeFragments.length > 0
        ? await buildPacket(db, {
            chapterId: chId,
            purpose: 'writer',
            view: 'writer',
            asOf,
            contract,
            extraEntityIds,
            extraThreadCodes,
            extraQueries,
            extraSafeFragments: fullreadRes.safeFragments,
          })
        : packet;

    // Step 4: 查缺
    const gapRes = await ctx.runStep({
      stepKey: 'gaps',
      label: '检查写作材料还缺什么细节',
      doneIndex: 4,
      totalSteps: 6,
      hashInput: { packetId: activePacket.packetId },
      compute: async () =>
        gateway.callObject({
          role: 'checker',
          promptId: 'gap_analysis',
          vars: {
            writer_contract: JSON.stringify(writerContract),
            writer_packet: activePacket.rendered,
          },
          schema: LlmGapAnalysis,
          signal: ctx.signal,
          jobId: ctx.job.id,
          bookId: ch.book_id,
        }),
    });

    // Step 5: 对每个缺口二次检索 + gap_check
    const unresolvedGaps = await ctx.runStep({
      stepKey: 'lookup',
      label: '针对疑问再查一遍前文',
      doneIndex: 5,
      totalSteps: 6,
      hashInput: { gapRes },
      compute: async () => {
        const remaining: typeof gapRes.gaps = [];
        for (const gap of gapRes.gaps) {
          const hits = await searchBookMemory({
            db,
            bookId: ch.book_id,
            queries: [gap.question],
            asOf,
            view: 'writer',
            reveals: contract.reveals,
            limit: 4,
          });
          if (hits.chunks.length === 0 && hits.events.length === 0) {
            remaining.push(gap);
            continue;
          }
          const evidence = [
            ...hits.events.map((e, i) => `[S${i + 1}] 第 ${e.seq} 章：${e.summary}`),
            ...hits.chunks.map((c, i) => `[S${hits.events.length + i + 1}] 第 ${c.seq} 章原文：${c.expandedBody || c.body}`),
          ].join('\n');
          const check = await gateway.callObject({
            role: 'checker',
            promptId: 'gap_check',
            vars: { question: gap.question, evidence },
            schema: LlmGapCheck,
            signal: ctx.signal,
            jobId: ctx.job.id,
            bookId: ch.book_id,
          });
          if (!check.resolved) {
            remaining.push(gap);
          }
        }
        return remaining;
      },
    });

    // Step 6: 写入问题表，决定进入 questions_pending 还是 ready_to_write（若开启 autoDraft 且无阻塞疑问则直接衔接写作）
    let shouldAutoDraft = false;
    await ctx.runStep({
      stepKey: 'ask',
      label: '整理需要你拍板的小问题',
      doneIndex: 6,
      totalSteps: 6,
      hashInput: { unresolvedGaps },
      compute: async () => ({ count: unresolvedGaps.length }),
      commitSideEffects: () => {
        const existingQuestions = db
          .prepare(`SELECT question, status FROM questions WHERE chapter_id = ? AND source = 'prepare'`)
          .all(chId) as Array<{ question: string; status: string }>;
        const existingSet = new Set(existingQuestions.map((q) => q.question.trim()));
        const now = systemClock.nowIso();

        const insertQ = db.prepare(
          `INSERT INTO questions (id, chapter_id, source, question, why, options_json, is_blocking, status, answer, created_at)
           VALUES (?, ?, 'prepare', ?, ?, ?, ?, 'open', '', ?)`,
        );
        for (const gap of unresolvedGaps) {
          if (existingSet.has(gap.question.trim())) continue;
          insertQ.run(
            defaultUlid.next(),
            chId,
            gap.question,
            gap.why,
            JSON.stringify(gap.options),
            gap.blocking ? 1 : 0,
            now,
          );
        }

        const openBlocking = db
          .prepare(`SELECT COUNT(*) AS cnt FROM questions WHERE chapter_id = ? AND status = 'open' AND is_blocking = 1`)
          .get(chId) as { cnt: number };

        db.prepare(`INSERT OR REPLACE INTO writing_preparations
          (chapter_id,outline_id,as_of_seq,dependencies_json) VALUES (?,?,?,?)`)
          .run(chId,ch.confirmed_outline_id,asOf,JSON.stringify({
            extraEntityIds,extraThreadCodes,extraQueries,extraSafeFragments:fullreadRes.safeFragments,
          }));
        const targetStatus = openBlocking.cnt > 0 ? 'questions_pending' : 'ready_to_write';
        shouldAutoDraft = openBlocking.cnt === 0 && Boolean(ctx.job.params.autoDraft);
        transitionChapter(
          db,
          chId,
          ['outline_confirmed', 'questions_pending', 'ready_to_write'],
          targetStatus,
        );
      },
    });

    if (shouldAutoDraft) {
      ctx.scheduleAfterSuccess(() => {
        try {
          jobs.enqueue({
            bookId: ch.book_id,
            chapterId: chId,
            type: 'draft_chapter',
            autoStart: true,
          });
        } catch {
          // 忽略偶发锁冲突，界面仍会显示“开始写正文”按钮
        }
      });
    }

    void plotlines;
  });
}
