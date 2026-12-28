import { textRole } from '../../shared/lab.js';
import { AssistRequest } from '../../shared/writing-assist.js';
import { getAssistChapter, prepareAssist } from './assist.js';
import { checkDelivery, sceneInstruction } from './delivery.js';
import crypto from 'node:crypto';
import { ChapterContract } from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { countChars, normalizeBody } from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import {
  assertPreviousChaptersCommitted,
  transitionChapter,
} from '../db/memory-repo.js';
import { parseBookSettings } from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import { chapterBand, sceneBudget, requestSceneText, fitScene, publishScene } from './chapter-length.js';
import type { LlmGateway } from '../llm/gateway.js';
import {
  queryEntities,
  queryPropositions,
  querySecretContext,
  queryThreads,
} from '../memory/queries.js';
import { assertNoSecretLeak, toWriterContract } from '../memory/visibility.js';
import { buildPacket, getLatestPacketForChapter } from '../retrieval/packet.js';

// 指定材料包的任务（含断点续写）始终用原包。下一次普通写作或扩写不能继承临时文风。
function writerPacketForTask(db: SqliteDb, chapterId: string, pinnedId?: string) {
  const packet = getLatestPacketForChapter(db, chapterId, 'writer', pinnedId);
  if (!pinnedId && packet?.items.some(item => item.source_type === 'answer' && item.source_id === 'one-style')) {
    return null;
  }
  return packet;
}

export function nextRevNo(db: SqliteDb, chapterId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(MAX(rev_no), 0) AS m FROM chapter_revisions WHERE chapter_id = ?`)
    .get(chapterId) as { m: number };
  return row.m + 1;
}

export function insertRevision(
  db: SqliteDb,
  opts: {
    chapterId: string;
    kind: 'draft' | 'autofix' | 'author' | 'final';
    variant?: number;
    parentId?: string | null;
    rawBody: string;
    /** 作者快照保存预览中的完整文本，包括章标题、空行和缩进。 */
    preserveBody?: boolean;
    meta?: Record<string, unknown>;
  },
): { id: string; revNo: number; body: string; charCount: number } {
  const body = opts.kind === 'author' && opts.preserveBody ? opts.rawBody : normalizeBody(opts.rawBody);
  const charCount = countChars(body);
  const sha = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
  const id = defaultUlid.next();
  const revNo = nextRevNo(db, opts.chapterId);
  db.prepare(
    `INSERT INTO chapter_revisions (id, chapter_id, rev_no, kind, variant, parent_id, body, char_count, body_sha256, meta_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    opts.chapterId,
    revNo,
    opts.kind,
    opts.variant ?? 1,
    opts.parentId ?? null,
    body,
    charCount,
    sha,
    JSON.stringify(opts.meta ?? {}),
    systemClock.nowIso(),
  );
  return { id, revNo, body, charCount };
}

export function upsertWorkspace(db: SqliteDb, chapterId: string, revisionId: string, body: string): void {
  const now = systemClock.nowIso();
  const existing = db
    .prepare(`SELECT chapter_id FROM chapter_workspaces WHERE chapter_id = ?`)
    .get(chapterId);
  if (existing) {
    db.prepare(
      `UPDATE chapter_workspaces SET base_revision_id = ?, body = ?, version = version + 1, updated_at = ? WHERE chapter_id = ?`,
    ).run(revisionId, body, now, chapterId);
  } else {
    db.prepare(
      `INSERT INTO chapter_workspaces (chapter_id, base_revision_id, body, version, updated_at)
       VALUES (?, ?, ?, 1, ?)`,
    ).run(chapterId, revisionId, body, now);
  }
}

/**
 * 跳过 AI 写作：作者直接粘贴自己写的正文，进入改稿审阅状态。
 */
export function pasteAuthorDraft(db: SqliteDb, chapterId: string, rawBody: string) {
  const body = normalizeBody(rawBody);
  if (!body) throw new AppError('VALIDATION', '粘贴的正文内容不能为空。');
  return writeTx(db, () => {
    const ch = db
      .prepare(`SELECT id, book_id, seq, status FROM chapters WHERE id = ?`)
      .get(chapterId) as { id: string; book_id: string; seq: number; status: string } | undefined;
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    if (['finalized', 'facts_review', 'committed'].includes(ch.status)) {
      throw new AppError('INVALID_STATE', '本章已经定稿或入库，如需重写请先撤回或重开。');
    }
    const rev = insertRevision(db, { chapterId, kind: 'author', rawBody: body });
    upsertWorkspace(db, chapterId, rev.id, rev.body);
    transitionChapter(
      db,
      chapterId,
      ['planned', 'outline_ready', 'outline_confirmed', 'questions_pending', 'ready_to_write', 'in_review'],
      'in_review',
    );
    return rev;
  });
}

/**
 * 拼接场景正文：相邻场景地点相同且未显式切换时直接换行，否则用 `***` 分隔。
 */
export function joinScenes(
  scenes: Array<{ location: string; body: string }>,
): string {
  const parts: string[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const cleaned = normalizeBody(scenes[i]!.body);
    if (!cleaned) continue;
    if (i > 0 && parts.length > 0) {
      const sameLoc = scenes[i]!.location.trim() === scenes[i - 1]!.location.trim();
      parts.push(sameLoc ? cleaned : `***\n${cleaned}`);
    } else {
      parts.push(cleaned);
    }
  }
  return normalizeBody(parts.join('\n'));
}

/**
 * 计算每个场景的实际目标字数：
 * 按原先各场权重将整章目标分完，累计取整避免每场独立四舍五入的误差。
 */
export function computeEffectiveSceneTargets(
  scenes: Array<{ idx: number; targetChars: number }>,
  chapterTargetChars: number,
): Map<number, number> {
  const map = new Map<number, number>();
  if (scenes.length === 0) return map;
  const rawSum = scenes.reduce((acc, s) => acc + Math.max(200, s.targetChars), 0);
  const total = chapterTargetChars > 0 ? chapterTargetChars : rawSum;
  let taken = 0;
  let weight = 0;
  for (const sc of scenes) {
    weight += Math.max(200, sc.targetChars);
    const allocated = Math.max(1, Math.round(weight * total / rawSum) - taken);
    map.set(sc.idx, allocated);
    taken += allocated;
  }
  return map;
}

/**
 * 注册 `draft_chapter` 写作任务（8.5 节）及 `expand_chapter` 一键扩写任务：
 * - 按场景串行流式生成，每场景完成立即写入 `scene_drafts` 供取消/崩溃后断点续写
 * - 依据前场实际字数重分配余量。过短时最多续写两次，过长时只精简生成中的单场。
 * - 原始场景与纠偏输出分别留在 job_steps，只用经核对的场次继续写下一场。
 * - 单稿直接建工作区并排队 `check_chapter(autoAfterDraft: true)`
 * - 多稿暂不建工作区，待作者调用 `choose-variant` 后再查错
 */
export function registerDraftChapterJob(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  jobs.register('draft_chapter', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, confirmed_outline_id, is_key, target_chars, status FROM chapters WHERE id = ?`)
      .get(chId) as {
      id: string;
      book_id: string;
      seq: number;
      confirmed_outline_id: string | null;
      is_key: number;
      target_chars: number;
      status: string;
    };
    assertPreviousChaptersCommitted(db, ch.book_id, ch.seq);
    if (!ch.confirmed_outline_id) {
      throw new AppError('INVALID_STATE', '请先确认细纲，再开始写正文。');
    }

    const book = db
      .prepare(`SELECT settings_json FROM books WHERE id = ?`)
      .get(ch.book_id) as { settings_json: string };
    const settings = parseBookSettings(book.settings_json);
    const variantCount = ch.is_key === 1 ? settings.keyChapterVariants : 1;
    const asOf = Math.max(0, ch.seq - 1);

    const proposalRow = db
      .prepare(`SELECT contract_json FROM outline_proposals WHERE id = ?`)
      .get(ch.confirmed_outline_id) as { contract_json: string };
    const contract = ChapterContract.parse(JSON.parse(proposalRow.contract_json));

    // 获取或重建最新的写作材料包（writer 视图）
    const pinnedId = typeof ctx.job.params.packetId === 'string' ? ctx.job.params.packetId : undefined;
    const modelSlot=textRole.parse(ctx.job.params.modelSlot??'writer');
    const modelName=typeof ctx.job.params.modelName==='string'?ctx.job.params.modelName:undefined;
    if(pinnedId&&ctx.job.params.approved){
      const live=getAssistChapter(db,chId);
      const approved=await prepareAssist(db,live,AssistRequest.parse(ctx.job.params.approved),live.body);
      if(approved.preview.stamp!==ctx.job.params.stamp)throw new AppError('VERSION_CONFLICT','整章用到的模型、文风或材料发生变化，请重新确认。');
    }
    const latestPacket = writerPacketForTask(db, chId, pinnedId);
    if (pinnedId && (!latestPacket || latestPacket.packet.as_of_seq !== asOf)) {
      throw new AppError('INVALID_STATE', '指定的写手材料已过期，请重新确认本章引用。');
    }
    let usedPacketId = latestPacket?.packet.id;
    let packetRendered: string;
    if (latestPacket && Number(latestPacket.packet.as_of_seq) === asOf) {
      packetRendered = String(latestPacket.packet.rendered);
      assertNoSecretLeak({
        db,
        bookId: ch.book_id,
        asOf,
        reveals: contract.reveals,
        items: latestPacket.items.map((it) => ({
          sourceType: it.source_type === 'chunk' ? 'chunk' : 'entity',
          sourceId: String(it.source_id),
          seq: null,
          para: null,
          quote: '',
          groupKey: String(it.section),
          label: String(it.section),
          text: String(it.body),
        })),
      });
    } else {
      const built = await buildPacket(db, {
        chapterId: chId,
        purpose: 'writer',
        view: 'writer',
        asOf,
        contract,
      });
      usedPacketId = built.packetId;
      packetRendered = built.rendered;
    }

    const entities = queryEntities(db, ch.book_id, asOf);
    const threads = queryThreads(db, ch.book_id, asOf);
    const props = queryPropositions(db, ch.book_id, asOf);
    const secretCtx = querySecretContext(db, ch.book_id, asOf, contract.reveals);
    const { writerContract: visibleContract } = toWriterContract(contract, {
      entities,
      threads,
      propositions: props,
      unrevealedAliases: secretCtx.unrevealedAliases,
    });
    const writerContract = visibleContract;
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

    const totalScenes = variantCount * writerContract.scenes.length;
    const goal = ch.target_chars || settings.targetChars || 3000;
    const tolerance = Math.min(0.15, settings.charTolerance);
    const effectiveTargets = computeEffectiveSceneTargets(writerContract.scenes, goal);
    let doneCount = 0;
    const createdRevisions: Array<{ id: string; variant: number; body: string }> = [];

    for (let variant = 1; variant <= variantCount; variant++) {
      const writtenScenes: Array<{ location: string; body: string }> = [];
      const lengths: Array<{ idx: number; target: number; chars: number }> = [];
      let remainingWeight = Array.from(effectiveTargets.values()).reduce((sum,n) => sum + n, 0);

      for (const sc of writerContract.scenes) {
        doneCount += 1;
        // 根据这一稿已写出的实际字数调整余下场次。保留收尾空间，不截断模型正文。
        const weight = effectiveTargets.get(sc.idx) ?? sc.targetChars;
        const used = writtenScenes.reduce((sum, scene) => sum + countChars(scene.body), 0);
        const budget = sceneBudget(goal, tolerance, used, weight, remainingWeight);
        const scTarget = budget.targetChars;
        remainingWeight -= weight;
        const scForPrompt = { ...sc, targetChars: scTarget, lengthBudget: budget };
        const step = { ctx, gateway, variant, sceneIdx: sc.idx, done: doneCount, total: totalScenes, modelSlot, modelName };
        // 断点续写：检查 scene_drafts 是否已存在本任务完成的该场景
        const existingDraft = db
          .prepare(`SELECT body FROM scene_drafts WHERE job_id = ? AND variant = ? AND scene_idx = ?`)
          .get(ctx.job.id, variant, sc.idx) as { body: string } | undefined;

        if (existingDraft) {
          writtenScenes.push({ location: sc.location, body: existingDraft.body });
          lengths.push({ idx: sc.idx, target: scTarget, chars: countChars(existingDraft.body) });
          publishScene(step, existingDraft.body, `已复用第 ${variant} 稿第 ${sc.idx} 场`);
          continue;
        }

        if (ctx.signal.aborted) {
          throw new AppError('INTERNAL', '任务已取消。');
        }

        const priorText =
          writtenScenes.length > 0
            ? writtenScenes.map((ws, i) => `【第 ${i + 1} 场】\n${ws.body}`).join('\n\n')
            : '这是本章开场。';

        const materials = {
          writer_packet: packetRendered,
          writer_contract: JSON.stringify(sceneInstruction(writerContract.scenes.length === 1
            ? { ...writerContract, scenes: [scForPrompt] } : writerContract, sc.idx)),
          scene: JSON.stringify(scForPrompt),
        };
        let sceneBody = normalizeBody(await requestSceneText(step, 'write_scene', {
          ...materials, scene_chars: String(scTarget), written_scenes: priorText,
        }, `正在写第 ${variant} 稿 · 第 ${sc.idx}/${writerContract.scenes.length} 场（目标约 ${scTarget} 字）`));

        // 追加长度不设固定下限，否则只差约一百字的短章容易凭空多出几百字。
        let canExpand = true;
        for (let pass = 1; pass <= 2; pass++) {
          const curChars = countChars(sceneBody);
          if (curChars >= budget.minChars || ctx.signal.aborted) break;
          const extra = normalizeBody(await requestSceneText(step, 'continue_scene', {
            ...materials, remaining_chars: String(scTarget - curChars), scene_text: sceneBody,
          }, `正在补足第 ${variant} 稿 · 第 ${sc.idx} 场篇幅（已写 ${curChars} / 约 ${scTarget} 字）`, pass));
          const addedChars = countChars(extra);
          if (addedChars > 0) {
            sceneBody = `${sceneBody}\n${extra}`;
          }
          if (addedChars < 80) {
            canExpand = false;
            break;
          }
        }

        const normalizedScene = await fitScene(step, sceneBody, budget, materials, budget.finalScene && canExpand);
        if (ctx.signal.aborted) throw new AppError('INTERNAL', '任务已取消。');
        const finalChars = countChars(normalizedScene);
        // 写入 scene_drafts 供崩溃或取消后续写
        writeTx(db, () => {
          db.prepare(
            `INSERT OR REPLACE INTO scene_drafts (id, job_id, chapter_id, variant, scene_idx, body, char_count, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(
            defaultUlid.next(),
            ctx.job.id,
            chId,
            variant,
            sc.idx,
            normalizedScene,
            finalChars,
            systemClock.nowIso(),
          );
        });
        writtenScenes.push({ location: sc.location, body: normalizedScene });
        lengths.push({ idx: sc.idx, target: scTarget, chars: finalChars });
        publishScene(step, normalizedScene, `第 ${variant} 稿第 ${sc.idx} 场完成，本稿 ${used + finalChars} / ${goal} 字`);
      }

      const { minChars, maxChars } = chapterBand(goal, tolerance);
      const targets = contract.scenes.map(sc=>({scene:sc.idx,goal:sc.delivery || sc.turn}));
      // 旧版及作者手写的细纲不隐式增加额外模型请求。
      const checked = contract.scenes.some(sc=>sc.delivery) ? await checkDelivery({
        ctx,gateway,variant,contract:writerContract,targets,scenes:writtenScenes,min:minChars,max:maxChars,
        auto:settings.autofixMaxRounds > 0,modelSlot,modelName,
      }) : null;
      const finalScenes = checked?.scenes ?? writtenScenes;
      for (const [i,sc] of finalScenes.entries()) {
        if (sc.body === writtenScenes[i]!.body) continue;
        lengths[i]!.chars=countChars(sc.body);
        publishScene({ctx,gateway,variant,sceneIdx:i+1,done:doneCount,total:totalScenes},
          sc.body,`第 ${variant} 稿第 ${i+1} 场已补足关键动作`);
      }
      const fullBody = joinScenes(finalScenes);
      const actual = countChars(fullBody);
      const inBand = actual >= minChars && actual <= maxChars;
      if (!inBand) {
        ctx.emitProgress('length_review', `第 ${variant} 稿 ${actual} 字，仍超出 ${minChars}–${maxChars} 字范围，已保留完整稿供审阅`, doneCount, totalScenes);
      }
      const saved = writeTx(db, () => {
        // 多稿写作在后续稿中断时，已保存的前稿不能多出同名副本。
        const existing = db.prepare(`SELECT id, body FROM chapter_revisions
          WHERE chapter_id = ? AND kind = 'draft' AND variant = ?
            AND json_extract(meta_json, '$.jobId') = ? ORDER BY rev_no DESC LIMIT 1`)
          .get(chId, variant, ctx.job.id) as { id: string; body: string } | undefined;
        if (existing?.body === fullBody) return existing;
        return insertRevision(db, {
          chapterId: chId,
          kind: 'draft',
          variant,
          rawBody: fullBody,
          meta: {
            jobId: ctx.job.id, packetId: usedPacketId, scenes: finalScenes.map((s) => s.body),
            delivery: checked?.report,
            length: { target: goal, minChars, maxChars, actual, inBand, scenes: lengths },
          },
        });
      });
      createdRevisions.push({ id: saved.id, variant, body: saved.body });
    }

    // 落库完成：更新状态，单稿自动建工作区并排队 check_chapter(autoAfterDraft: true)
    writeTx(db, () => {
      if (variantCount === 1 && createdRevisions[0]) {
        upsertWorkspace(db, chId, createdRevisions[0].id, createdRevisions[0].body);
      } else {
        // 多稿待选稿期间没有工作区，禁止直接检查和定稿
        db.prepare(`DELETE FROM chapter_workspaces WHERE chapter_id = ?`).run(chId);
      }
      transitionChapter(
        db,
        chId,
        ['ready_to_write', 'outline_confirmed', 'in_review'],
        'in_review',
      );
    });

    if (variantCount === 1 && createdRevisions[0]) {
      const targetRevId = createdRevisions[0].id;
      ctx.scheduleAfterSuccess(() => {
        try {
          jobs.enqueue({
            bookId: ch.book_id,
            chapterId: chId,
            type: 'check_chapter',
            params: { revisionId: targetRevId, autoAfterDraft: true },
            autoStart: true,
          });
        } catch {
          // 忽略偶发调度冲突，作者可在界面手动点击检查
        }
      });
    }
  });

  // ── 一键扩写补足篇幅（流式续写当前工作区至目标字数） ──
  jobs.register('expand_chapter', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, title, beat, confirmed_outline_id, target_chars, status FROM chapters WHERE id = ?`)
      .get(chId) as {
      id: string;
      book_id: string;
      seq: number;
      title: string;
      beat: string;
      confirmed_outline_id: string | null;
      target_chars: number;
      status: string;
    };
    if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
    if (ch.status !== 'in_review') {
      throw new AppError('INVALID_STATE', '只有改稿中的章节才能一键扩写。');
    }

    const ws = db
      .prepare(`SELECT base_revision_id, body, version FROM chapter_workspaces WHERE chapter_id = ?`)
      .get(chId) as { base_revision_id: string; body: string; version: number } | undefined;
    if (!ws || !ws.body.trim()) {
      throw new AppError('VALIDATION', '当前正文为空，请先写初稿再扩写。');
    }

    const asOf = Math.max(0, ch.seq - 1);
    const desiredTarget =
      typeof ctx.job.params.targetChars === 'number' && ctx.job.params.targetChars >= 500
        ? Math.round(ctx.job.params.targetChars)
        : ch.target_chars || 3000;
    const startChars = countChars(ws.body);
    const goalChars = desiredTarget;
    if (startChars >= goalChars) {
      ctx.emitProgress('expand_chapter', `已达到 ${goalChars} 字目标，保留现有正文。`, 1, 1);
      return;
    }
    const book = db.prepare('SELECT settings_json FROM books WHERE id = ?').get(ch.book_id) as { settings_json: string };
    const tolerance = Math.min(0.15, parseBookSettings(book.settings_json).charTolerance);
    const gap = goalChars - startChars;
    const budget = sceneBudget(goalChars, tolerance, startChars, gap, gap);

    let contract: ChapterContract | null = null;
    if (ch.confirmed_outline_id) {
      const pRow = db
        .prepare(`SELECT contract_json FROM outline_proposals WHERE id = ?`)
        .get(ch.confirmed_outline_id) as { contract_json: string } | undefined;
      if (pRow) {
        try {
          contract = ChapterContract.parse(JSON.parse(pRow.contract_json));
        } catch {
          contract = null;
        }
      }
    }

    const latestPacket = writerPacketForTask(db, chId);
    let usedPacketId = latestPacket?.packet.id;
    let packetRendered = latestPacket?.packet.rendered ? String(latestPacket.packet.rendered) : '';
    if (!packetRendered) {
      const built = await buildPacket(db, {
        chapterId: chId,
        purpose: 'writer',
        view: 'writer',
        asOf,
        contract,
      });
      usedPacketId = built.packetId;
      packetRendered = built.rendered;
    }

    let writerContractJson = JSON.stringify({
      title: ch.title || `第 ${ch.seq} 章`,
      summary: ch.beat || '顺着当前剧情自然展开冲突、对话与转折',
    });
    let sceneHint = JSON.stringify({
      idx: 1,
      goal: ch.beat || '承接当前正文继续把冲突推高',
      targetChars: goalChars,
    });
    if (contract) {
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
      writerContractJson = JSON.stringify(writerContract);
      const lastScene = writerContract.scenes[writerContract.scenes.length - 1];
      if (lastScene) {
        sceneHint = JSON.stringify({ ...lastScene, targetChars: goalChars });
      }
    }

    const prefix = normalizeBody(ws.body);
    const materials = { writer_packet: packetRendered, writer_contract: writerContractJson, scene: sceneHint };
    const step = { ctx, gateway, variant: 1, sceneIdx: 1, done: 1, total: 2 };
    ctx.emitText(1, 1, `${prefix}\n`);
    let addition = '';
    let canExpand = true;

    for (let pass = 1; pass <= 2; pass++) {
      const curChars = startChars + countChars(addition);
      if (pass > 1 && curChars >= Math.max(goalChars * 0.9, startChars + budget.minChars)) break;
      const combined = addition ? `${prefix}\n${addition}` : prefix;
      const extra = normalizeBody(await requestSceneText({ ...step, done: pass }, 'continue_scene', {
        ...materials, remaining_chars: String(goalChars - curChars), scene_text: combined.slice(-3000),
      }, `正在扩写补足篇幅（已写 ${curChars} / 目标 ${goalChars} 字）`, pass));
      const addedChars = countChars(extra);
      if (addedChars > 0) {
        addition = addition ? `${addition}\n${extra}` : extra;
      }
      if (addedChars < 80) {
        canExpand = false;
        break;
      }
    }
    // 只调整新生成的续文，模型永远不接管作者已经写好的部分。
    const fitted = await fitScene(step, addition, budget, materials, canExpand);
    const combined = `${prefix}\n${fitted}`;
    if (ctx.signal.aborted) throw new AppError('INTERNAL', '任务已取消。');

    const saved = writeTx(db, () => {
      const current = db.prepare(`SELECT 1 AS valid FROM chapter_workspaces w JOIN chapters c ON c.id = w.chapter_id
        WHERE w.chapter_id = ? AND w.version = ? AND w.base_revision_id = ? AND c.status = 'in_review'`)
        .get(chId, ws.version, ws.base_revision_id);
      if (!current) throw new AppError('VERSION_CONFLICT', '扩写期间正文发生变化，已保留最新正文。');
      const rev = insertRevision(db, {
        chapterId: chId,
        kind: 'draft',
        parentId: ws.base_revision_id,
        rawBody: combined,
        meta: { expandedFromChars: startChars, targetChars: goalChars, jobId: ctx.job.id, packetId: usedPacketId },
      });
      upsertWorkspace(db, chId, rev.id, rev.body);
      return rev;
    });

    const band = chapterBand(goalChars, tolerance);
    const suffix = saved.charCount < band.minChars || saved.charCount > band.maxChars
      ? `，仍超出 ${band.minChars}–${band.maxChars} 字范围，已保留完整续文供审阅` : '';
    publishScene({ ...step, done: 2 }, saved.body, `扩写完成，当前共 ${saved.charCount} 字${suffix}`);
  });
}

/**
 * 多稿选稿或按场景拼接，生成工作区并自动排队检查（8.5 第 8 步）。
 */
export function chooseDraftVariant(
  db: SqliteDb,
  jobs: JobExecutor,
  opts: {
    chapterId: string;
    revisionId?: string;
    customBody?: string;
  },
): { revisionId: string; checkJobId: string | null } {
  const ch = db
    .prepare(`SELECT id, book_id, seq, status FROM chapters WHERE id = ?`)
    .get(opts.chapterId) as { id: string; book_id: string; seq: number; status: string } | undefined;
  if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');

  let chosenBody = '';
  let chosenRevId = '';

  writeTx(db, () => {
    if (opts.customBody && opts.customBody.trim()) {
      const rev = insertRevision(db, {
        chapterId: opts.chapterId,
        kind: 'author',
        rawBody: opts.customBody,
        meta: { fromVariants: true },
      });
      chosenBody = rev.body;
      chosenRevId = rev.id;
    } else if (opts.revisionId) {
      const rev = db
        .prepare(`SELECT id, body FROM chapter_revisions WHERE id = ? AND chapter_id = ?`)
        .get(opts.revisionId, opts.chapterId) as { id: string; body: string } | undefined;
      if (!rev) throw new AppError('NOT_FOUND', '找不到要选定的稿件版本。');
      chosenBody = rev.body;
      chosenRevId = rev.id;
    } else {
      throw new AppError('VALIDATION', '请先选择其中一稿或拼接好内容。');
    }
    upsertWorkspace(db, opts.chapterId, chosenRevId, chosenBody);
  });

  let checkJobId: string | null = null;
  try {
    const job = jobs.enqueue({
      bookId: ch.book_id,
      chapterId: opts.chapterId,
      type: 'check_chapter',
      params: { revisionId: chosenRevId, autoAfterDraft: true },
    });
    checkJobId = job.id;
  } catch {
    checkJobId = null;
  }
  return { revisionId: chosenRevId, checkJobId };
}
