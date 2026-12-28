import crypto from 'node:crypto';
import type { z } from 'zod';
import {
  ChapterDigest,
  CommitFactsBody,
  ExtractionReport,
  type ChapterStatus,
  type ManualLedgerBody,
} from '../../shared/contracts.js';
import { defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { toBigramText } from '../../shared/bigram.js';
import { chunkNormalizedBody, countChars, normalizeBody } from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { AppError } from '../errors.js';
import { computeStepInputHash } from '../jobs/executor.js';
import {
  loadNamedQueries,
  queryAttributeDefs,
  queryEntities,
  queryLatestStoryDay,
  queryPlotlines,
  queryPowerLevels,
  queryPropositions,
  queryRelationsAuthor,
  queryStatesAuthor,
  queryThreads,
  queryWorldRules,
  type LedgerRow,
} from '../memory/queries.js';
import {
  isUnwaivableRule,
  validateExtractedBatch,
  verifyQuoteInParagraphs,
  type ValidationCatalog,
  type ValidationResult,
} from '../memory/validate.js';

export type ChapterStatusType = z.infer<typeof ChapterStatus>;
export type CommitFactsBodyType = z.infer<typeof CommitFactsBody>;
export type ManualLedgerBodyType = z.infer<typeof ManualLedgerBody>;

export interface ImpactReportItem {
  eventId: string;
  changeType: 'changed' | 'removed' | 'added';
  summary: string;
  affectedChapters: number[];
  affectedLaterEventIds: string[];
}

export interface CommitResult {
  chapterId: string;
  seq: number;
  confirmedCount: number;
  rejectedCount: number;
  supersededCount: number;
  impactReport: ImpactReportItem[];
  queuedWikiJobId: string | null;
  queuedPostCommitJobId: string | null;
}

/**
 * 书内短编号单调递增分配器（E/P/F/L/R，永不复用）。
 */
export function allocateShortCode(
  db: SqliteDb,
  bookId: string,
  prefix: 'E' | 'P' | 'F' | 'L' | 'R',
): string {
  const row = db.prepare(`SELECT code_counters_json FROM books WHERE id = ?`).get(bookId) as
    | { code_counters_json: string }
    | undefined;
  if (!row) {
    throw new AppError('NOT_FOUND', `找不到书籍 ${bookId}。`);
  }
  let counters: Record<string, number> = {};
  try {
    counters = JSON.parse(row.code_counters_json) as Record<string, number>;
  } catch {
    counters = {};
  }
  const nextNum = (counters[prefix] ?? 0) + 1;
  counters[prefix] = nextNum;
  db.prepare(`UPDATE books SET code_counters_json = ? WHERE id = ?`).run(
    JSON.stringify(counters),
    bookId,
  );
  return `${prefix}${nextNum}`;
}

/**
 * 唯一章节状态转换入口（设计文档 8.1 节）。
 */
export function transitionChapter(
  db: SqliteDb,
  chapterId: string,
  fromStatuses: ChapterStatusType[],
  toStatus: ChapterStatusType,
  clock: Clock = systemClock,
): void {
  const row = db.prepare(`SELECT status, seq FROM chapters WHERE id = ?`).get(chapterId) as
    | { status: ChapterStatusType; seq: number }
    | undefined;
  if (!row) {
    throw new AppError('NOT_FOUND', `找不到章节 ${chapterId}。`);
  }
  if (!fromStatuses.includes(row.status)) {
    throw new AppError(
      'INVALID_STATE',
      `第 ${row.seq} 章当前状态为「${row.status}」，不能直接变更为「${toStatus}」。`,
    );
  }
  db.prepare(`UPDATE chapters SET status = ?, updated_at = ? WHERE id = ?`).run(
    toStatus,
    clock.nowIso(),
    chapterId,
  );
}

/**
 * 检查第 1～seq-1 章是否全部为 committed（设计文档 8.1 节）。
 */
export function assertPreviousChaptersCommitted(db: SqliteDb, bookId: string, seq: number): void {
  const openRow = db
    .prepare(
      `SELECT seq, title, status FROM chapters
       WHERE book_id = ? AND seq < ? AND status <> 'committed'
       ORDER BY seq ASC LIMIT 1`,
    )
    .get(bookId, seq) as { seq: number; title: string; status: string } | undefined;
  if (openRow) {
    throw new AppError(
      'PREVIOUS_CHAPTER_OPEN',
      `第 ${openRow.seq} 章《${openRow.title || '未命名'}》尚未入库（当前状态：${openRow.status}），请先完成该章入库再操作第 ${seq} 章。`,
    );
  }
}

export function runRecomputeRevealed(db: SqliteDb, bookId: string): void {
  const q = loadNamedQueries();
  db.prepare(q.recompute_revealed).run({ book: bookId });
}

export function recomputeFirstSeq(db: SqliteDb, bookId: string): void {
  db.prepare(
    `UPDATE entities SET first_seq = (
      SELECT MIN(seq) FROM (
        SELECT l.seq FROM v_ledger l WHERE l.book_id = ? AND (l.subject_key = entities.id OR l.object_key = entities.id)
        UNION ALL
        SELECT l.seq FROM v_ledger l
        JOIN event_participants ep ON ep.event_id = l.id
        JOIN entities e2 ON e2.id = ep.entity_id
        WHERE l.book_id = ? AND COALESCE(e2.merged_into, ep.entity_id) = entities.id
      )
    ) WHERE book_id = ?`,
  ).run(bookId, bookId, bookId);
}

export function buildValidationCatalog(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  chapterBody: string,
  allowMissingQuote = false,
): ValidationCatalog {
  return {
    chapterBody,
    entities: queryEntities(db, bookId, asOf),
    propositions: queryPropositions(db, bookId, asOf),
    threads: queryThreads(db, bookId, asOf),
    plotlines: queryPlotlines(db, bookId, asOf),
    rules: queryWorldRules(db, bookId, asOf, 'author'),
    powerLevels: queryPowerLevels(db, bookId, asOf),
    attributeDefs: queryAttributeDefs(db, bookId, asOf),
    currentStates: queryStatesAuthor(db, bookId, asOf),
    currentRelations: queryRelationsAuthor(db, bookId, asOf),
    latestStoryDay: queryLatestStoryDay(db, bookId, asOf),
    asOf,
    allowMissingQuote,
  };
}

/**
 * 清理本章此前 pending 且 origin='extracted' 的变化，以及不再被引用的暂存名录行（6.6 步骤 1 reset）。
 */
export function resetStagedExtraction(db: SqliteDb, bookId: string, chapterId: string): void {
  db.prepare(
    `DELETE FROM ledger_events WHERE chapter_id = ? AND status = 'pending' AND origin = 'extracted'`,
  ).run(chapterId);
  cleanupOrphanProvisionalRows(db, bookId);
}

export function cleanupOrphanProvisionalRows(db: SqliteDb, bookId: string): void {
  // 先清理暂存别名引用，再删除未被任何 ledger_events 或 event_participants 引用的暂存名录
  db.prepare(
    `DELETE FROM entity_aliases
     WHERE book_id = ? AND entity_id IN (
       SELECT id FROM entities WHERE book_id = ? AND is_provisional = 1
       AND id NOT IN (SELECT subject_id FROM ledger_events WHERE subject_id IS NOT NULL)
       AND id NOT IN (SELECT object_id FROM ledger_events WHERE object_id IS NOT NULL)
       AND id NOT IN (SELECT entity_id FROM event_participants)
     )`,
  ).run(bookId, bookId);

  db.prepare(
    `DELETE FROM entities
     WHERE book_id = ? AND is_provisional = 1
       AND id NOT IN (SELECT subject_id FROM ledger_events WHERE subject_id IS NOT NULL)
       AND id NOT IN (SELECT object_id FROM ledger_events WHERE object_id IS NOT NULL)
       AND id NOT IN (SELECT entity_id FROM event_participants)`,
  ).run(bookId);

  db.prepare(
    `DELETE FROM propositions
     WHERE book_id = ? AND is_provisional = 1
       AND id NOT IN (SELECT proposition_id FROM ledger_events WHERE proposition_id IS NOT NULL)
       AND id NOT IN (SELECT proposition_id FROM entity_aliases WHERE proposition_id IS NOT NULL)`,
  ).run(bookId);

  db.prepare(
    `DELETE FROM threads
     WHERE book_id = ? AND is_provisional = 1
       AND id NOT IN (SELECT thread_id FROM ledger_events WHERE thread_id IS NOT NULL)`,
  ).run(bookId);

  db.prepare(
    `DELETE FROM world_rules
     WHERE book_id = ? AND is_provisional = 1
       AND id NOT IN (SELECT rule_id FROM ledger_events WHERE rule_id IS NOT NULL)`,
  ).run(bookId);
}

/**
 * 写入提取阶段校验后的暂存名录行与 pending 变化（6.6 步骤 6 stage）。
 */
export function stageExtractionResults(
  db: SqliteDb,
  opts: {
    bookId: string;
    chapterId: string;
    revisionId: string;
    seq: number;
    validation: ValidationResult;
    expectedButAbsent: Array<{ expected: string; why: string }>;
    clock?: Clock;
    ids?: IdGenerator;
  },
): {
  needsReview: boolean;
  stagedEventIds: string[];
  stagedEntityIds: string[];
} {
  const clock = opts.clock ?? systemClock;
  const ids = opts.ids ?? defaultUlid;
  const now = clock.nowIso();

  const existingEntByCode = new Map(
    queryEntities(db, opts.bookId, opts.seq).map((e) => [e.code, e.id]),
  );
  const existingPropByCode = new Map(
    queryPropositions(db, opts.bookId, opts.seq).map((p) => [p.code, p.id]),
  );
  const existingThreadByCode = new Map(
    queryThreads(db, opts.bookId, opts.seq).map((t) => [t.code, t.id]),
  );
  const existingPlotByCode = new Map(
    queryPlotlines(db, opts.bookId, opts.seq).map((l) => [l.code, l.id]),
  );
  const existingRuleByCode = new Map(
    queryWorldRules(db, opts.bookId, opts.seq, 'author').map((r) => [r.code, r.id]),
  );

  const newEntIdByRef = new Map<string, string>();
  const newPropIdByRef = new Map<string, string>();
  const newThreadIdByRef = new Map<string, string>();
  const newRuleIdByRef = new Map<string, string>();
  const stagedEntityIds: string[] = [];

  for (const ne of opts.validation.newEntities) {
    if (ne.remappedToExistingCode) {
      const hit = existingEntByCode.get(ne.remappedToExistingCode);
      if (hit) newEntIdByRef.set(ne.originalRef, hit);
      continue;
    }
    const id = ids.next();
    const code = allocateShortCode(db, opts.bookId, 'E');
    db.prepare(
      `INSERT INTO entities (id, book_id, code, type, name, tier, description, profile_json, secret_notes, created_seq, is_provisional, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '{}', '', ?, 1, ?, ?)`,
    ).run(id, opts.bookId, code, ne.type, ne.name, ne.likelyRecurring ? 'important' : 'secondary', ne.brief, opts.seq, now, now);

    for (const alias of ne.aliases) {
      db.prepare(
        `INSERT OR IGNORE INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
         VALUES (?, ?, ?, ?, 'name', 0, NULL, NULL)`,
      ).run(ids.next(), opts.bookId, id, alias);
    }

    newEntIdByRef.set(ne.originalRef, id);
    stagedEntityIds.push(id);
  }

  const resolveEntId = (ref: string | null | undefined): string | null => {
    if (!ref) return null;
    if (newEntIdByRef.has(ref)) return newEntIdByRef.get(ref)!;
    return existingEntByCode.get(ref) ?? null;
  };

  for (const np of opts.validation.newPropositions) {
    const id = ids.next();
    const code = allocateShortCode(db, opts.bookId, 'P');
    const topicIds = np.topics.map(resolveEntId).filter((x): x is string => Boolean(x));
    db.prepare(
      `INSERT INTO propositions (id, book_id, code, text, truth, is_secret, topic_entity_ids_json, is_provisional, created_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)`,
    ).run(id, opts.bookId, code, np.text, np.truth, np.isSecret ? 1 : 0, JSON.stringify(topicIds), opts.seq);
    newPropIdByRef.set(`new:${np.key}`, id);
  }

  for (const nt of opts.validation.newThreads) {
    const id = ids.next();
    const code = allocateShortCode(db, opts.bookId, 'F');
    db.prepare(
      `INSERT INTO threads (id, book_id, code, type, title, description, secret_answer, importance, is_provisional, created_seq)
       VALUES (?, ?, ?, ?, ?, ?, '', ?, 1, ?)`,
    ).run(id, opts.bookId, code, nt.type, nt.title, nt.description, nt.importance, opts.seq);
    newThreadIdByRef.set(`new:${nt.key}`, id);
  }

  const resolvePropId = (ref: string): string | null =>
    newPropIdByRef.get(ref) ?? existingPropByCode.get(ref) ?? null;
  const resolveThreadId = (ref: string): string | null =>
    newThreadIdByRef.get(ref) ?? existingThreadByCode.get(ref) ?? null;
  const ensureRuleId = (ref: string, ruleText: string): string => {
    const hit = newRuleIdByRef.get(ref) ?? existingRuleByCode.get(ref);
    if (hit) return hit;
    const id = ids.next();
    const code = allocateShortCode(db, opts.bookId, 'R');
    db.prepare(
      `INSERT INTO world_rules (id, book_id, code, category, text, boundary, cost, author_only, is_provisional, created_seq)
       VALUES (?, ?, ?, 'other', ?, '', '', 0, 1, ?)`,
    ).run(id, opts.bookId, code, ruleText, opts.seq);
    newRuleIdByRef.set(ref, id);
    return id;
  };

  const insertEvent = db.prepare(
    `INSERT INTO ledger_events (
      id, book_id, chapter_id, revision_id, seq, ordinal, kind,
      subject_id, object_id, attribute, slot, op, value_text, value_num,
      proposition_id, holder_kind, stance, learned_by,
      thread_id, thread_action, rule_id, rule_action,
      truth_status, time_mode, story_day, story_time_text, expires_text,
      author_only, reader_knows_truth, subject_surface, object_surface,
      summary, author_note, evidence_quote, evidence_para,
      risk, risk_reasons_json, status, origin, created_at
    ) VALUES (
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?, ?,
      0, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, 'pending', 'extracted', ?
    )`,
  );
  const insertPart = db.prepare(
    `INSERT OR IGNORE INTO event_participants (event_id, entity_id, role, surface_name) VALUES (?, ?, ?, ?)`,
  );
  const insertPlot = db.prepare(
    `INSERT OR IGNORE INTO event_plotlines (event_id, plotline_id) VALUES (?, ?)`,
  );

  const stagedEventIds: string[] = [];
  let hasMediumOrHigh = false;
  const dropped = [...opts.validation.dropped];

  for (const item of opts.validation.events) {
    const ev = item.event;
    // 模型可以返回形状正确、却没有声明命题/人物/线索的引用。
    // 不给它编造对象或放宽数据库约束，保留引句供作者核对，其余变化照常暂存。
    if (item.hardErrors.length) {
      dropped.push({
        rule: 'V02', summary: ev.summary, quote: ev.evidence.quote,
        reason: item.hardErrors.map(s => s.replace(/^V02:\s*/, '').replace(/new:/g, '').replace('holder 缺失', '缺少知情人物')).join(' '),
      });
      hasMediumOrHigh = true;
      continue;
    }
    if (item.risk === 'medium' || item.risk === 'high') {
      hasMediumOrHigh = true;
    }
    const evId = ids.next();

    let subjectId: string | null = null;
    let objectId: string | null = null;
    let attribute: string | null = null;
    let slot = '';
    let op: 'set' | 'clear' | 'delta' = 'set';
    let valueText: string | null = null;
    let valueNum: number | null = null;
    let propId: string | null = null;
    let holderKind: string | null = null;
    let stance: string | null = null;
    let learnedBy: string | null = null;
    let threadId: string | null = null;
    let threadAction: string | null = null;
    let ruleId: string | null = null;
    let ruleAction: string | null = null;
    let expiresText = '';

    if (ev.kind === 'state') {
      subjectId = resolveEntId(ev.subject);
      objectId = resolveEntId(ev.object);
      attribute = ev.attribute;
      slot = ev.slot;
      op = ev.op;
      valueText = ev.value;
      valueNum = ev.valueNum;
      expiresText = ev.expiresText;
    } else if (ev.kind === 'resource') {
      subjectId = resolveEntId(ev.subject);
      attribute = 'amount';
      slot = ev.resource;
      op = ev.op;
      valueNum = ev.amount;
    } else if (ev.kind === 'relation') {
      subjectId = resolveEntId(ev.subject);
      objectId = resolveEntId(ev.object);
      attribute = ev.attribute;
      op = ev.op;
      valueText = ev.value;
      valueNum = ev.score;
    } else if (ev.kind === 'knowledge') {
      holderKind = ev.holderKind;
      subjectId = ev.holderKind === 'character' ? resolveEntId(ev.holder) : null;
      propId = resolvePropId(ev.proposition);
      stance = ev.stance;
      learnedBy = ev.learnedBy;
    } else if (ev.kind === 'thread') {
      threadId = resolveThreadId(ev.thread);
      threadAction = ev.action;
    } else if (ev.kind === 'rule') {
      ruleId = ensureRuleId(ev.rule, ev.ruleText);
      ruleAction = ev.action;
      valueText = ev.ruleText;
    }

    insertEvent.run(
      evId,
      opts.bookId,
      opts.chapterId,
      opts.revisionId,
      opts.seq,
      item.ordinal,
      ev.kind,
      subjectId,
      objectId,
      attribute,
      slot,
      op,
      valueText,
      valueNum,
      propId,
      holderKind,
      stance,
      learnedBy,
      threadId,
      threadAction,
      ruleId,
      ruleAction,
      ev.truthStatus,
      ev.timeMode,
      ev.storyDay,
      ev.storyTimeText,
      expiresText,
      ev.readerKnowsTruth ? 1 : 0,
      item.subjectSurface,
      item.objectSurface,
      ev.summary,
      ev.authorNote,
      ev.evidence.quote,
      ev.evidence.para,
      item.risk,
      JSON.stringify(item.riskReasons),
      now,
    );

    if (ev.kind === 'event') {
      for (const p of ev.participants) {
        const eid = resolveEntId(p);
        if (eid) insertPart.run(evId, eid, 'participant', item.participantSurfaces[p] ?? '');
      }
      for (const w of ev.witnesses) {
        const eid = resolveEntId(w);
        if (eid) insertPart.run(evId, eid, 'witness', item.participantSurfaces[w] ?? '');
      }
      if (ev.location) {
        const eid = resolveEntId(ev.location);
        if (eid) insertPart.run(evId, eid, 'location', item.participantSurfaces[ev.location] ?? '');
      }
    }

    for (const plCode of ev.plotlines) {
      const plId = existingPlotByCode.get(plCode);
      if (plId) insertPlot.run(evId, plId);
    }

    stagedEventIds.push(evId);
  }

  // 检查重开后作者手动/补录变化若在新稿中引文已不存在，也提升为需确认高风险
  const chBody = (
    db.prepare(`SELECT body FROM chapter_revisions WHERE id = ?`).get(opts.revisionId) as { body: string }
  ).body;
  const paragraphs = chBody ? chBody.split('\n') : [];
  const manualRows = db
    .prepare(
      `SELECT id, evidence_para, evidence_quote FROM ledger_events
       WHERE chapter_id = ? AND status = 'confirmed' AND origin IN ('author','backfill') AND evidence_quote <> ''`,
    )
    .all(opts.chapterId) as Array<{ id: string; evidence_para: number | null; evidence_quote: string }>;
  let hasStaleManual = false;
  for (const mr of manualRows) {
    const check = verifyQuoteInParagraphs(paragraphs, mr.evidence_para ?? 1, mr.evidence_quote);
    if (!check.ok) {
      hasStaleManual = true;
      db.prepare(
        `UPDATE ledger_events SET risk = 'high', risk_reasons_json = ? WHERE id = ?`,
      ).run(
        JSON.stringify([{ rule: 'V01', level: 'high', message: '重新定稿后，该条手动记录的原引文在新稿中已不存在，请确认保留或更正。' }]),
        mr.id,
      );
    }
  }

  const report = ExtractionReport.parse({
    expectedButAbsent: opts.expectedButAbsent,
    dropped,
  });
  db.prepare(`UPDATE chapters SET extraction_report_json = ?, updated_at = ? WHERE id = ?`).run(
    JSON.stringify(report),
    now,
    opts.chapterId,
  );

  return {
    needsReview: hasMediumOrHigh || stagedEntityIds.length > 0 || hasStaleManual,
    stagedEventIds,
    stagedEntityIds,
  };
}

/**
 * 解析最终合并目标，压平多级 merged_into 指向。
 */
function resolveFinalEntityTarget(db: SqliteDb, targetId: string): string {
  let cur = targetId;
  const seen = new Set<string>();
  while (true) {
    if (seen.has(cur)) {
      throw new AppError('VALIDATION', '实体合并存在循环引用。');
    }
    seen.add(cur);
    const row = db.prepare(`SELECT merged_into FROM entities WHERE id = ?`).get(cur) as
      | { merged_into: string | null }
      | undefined;
    if (!row) {
      throw new AppError('NOT_FOUND', `合并目标实体不存在（${cur}）。`);
    }
    if (!row.merged_into) return cur;
    cur = row.merged_into;
  }
}

function extractedDigest(db: SqliteDb, chapterId: string, revisionId: string): string | null {
  // 手动确认与自动入库使用同一份概要。精确匹配提取时的定稿，不能沿用重开前的内容。
  const hash = computeStepInputHash({ hashInput: {revisionId}, promptVersion: '', model: '' });
  const row = db.prepare(
    `SELECT s.output_json FROM jobs j
     JOIN job_steps s ON s.job_id=j.id AND s.step_key='digest' AND s.input_hash=?
     JOIN job_steps done ON done.job_id=j.id AND done.step_key='stage'
     JOIN chapters c ON c.id=j.chapter_id AND c.final_revision_id=?
     WHERE j.chapter_id=? AND j.type='extract_facts' AND j.status IN ('succeeded','running')
       AND CASE WHEN json_valid(c.extraction_report_json) THEN json_extract(c.extraction_report_json,'$.skippedReason') IS NULL ELSE 0 END
     ORDER BY j.rowid DESC LIMIT 1`,
  ).get(hash, revisionId, chapterId) as {output_json:string}|undefined;
  if (!row) return null;
  try {
    return ChapterDigest.safeParse(JSON.parse(row.output_json)).success ? row.output_json : null;
  } catch { return null; }
}

/** 只补回旧版本遗漏的同一份定稿概要。不发新请求，不覆盖任何手写或已保存的概要。 */
export function restoreMissingDigests(db: SqliteDb): number {
  const missing = db.prepare(
    `SELECT c.id,c.final_revision_id AS revisionId,c.seq FROM chapters c
     WHERE c.status='committed' AND c.final_revision_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM chapter_digests d WHERE d.chapter_id=c.id)
       AND EXISTS (SELECT 1 FROM jobs j WHERE j.chapter_id=c.id AND j.type='extract_facts' AND j.status='succeeded')`,
  ).all() as Array<{id:string;revisionId:string;seq:number}>;
  if (!missing.length) return 0;
  return writeTx(db, () => {
    const add = db.prepare(`INSERT INTO chapter_digests(chapter_id,revision_id,seq,digest_json,created_at)
      VALUES (?,?,?,?,?) ON CONFLICT(chapter_id) DO NOTHING`);
    let count = 0;
    for (const row of missing) {
      const digest = extractedDigest(db, row.id, row.revisionId);
      if (digest) count += add.run(row.id,row.revisionId,row.seq,digest,systemClock.nowIso()).changes;
    }
    return count;
  });
}

/** 设计文档 6.8 节 10 步原子入库事务。faultInjectAtStep 仅供回滚测试。 */
export function commitChapterFactsTx(
  db: SqliteDb,
  opts: {
    chapterId: string;
    body: CommitFactsBodyType;
    digestJson?: string | null;
    clock?: Clock;
    ids?: IdGenerator;
    /** 仅用于原子回滚测试：在步骤 1～10 抛出模拟异常 */
    faultInjectAtStep?: number;
    /** 可选：在同一事务内排队 rebuild_wiki / post_commit */
    enqueueFollowUpJobs?: (info: { bookId: string; chapterId: string; staleWikiCount: number }) => {
      wikiJobId: string | null;
      postCommitJobId: string | null;
    };
  },
): CommitResult {
  const clock = opts.clock ?? systemClock;
  const ids = opts.ids ?? defaultUlid;
  const now = clock.nowIso();

  const maybeFault = (step: number) => {
    if (opts.faultInjectAtStep === step) {
      throw new Error(`模拟故障注入：第 ${step} 步写入失败`);
    }
  };

  return writeTx(db, () => {
    const ch = db
      .prepare(`SELECT id, book_id, seq, status, final_revision_id FROM chapters WHERE id = ?`)
      .get(opts.chapterId) as
      | {
          id: string;
          book_id: string;
          seq: number;
          status: ChapterStatusType;
          final_revision_id: string | null;
        }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', `找不到章节 ${opts.chapterId}。`);

    // 1. 核对章节状态与待决定条目
    if (ch.status !== 'facts_review') {
      throw new AppError('INVALID_STATE', `第 ${ch.seq} 章当前状态为「${ch.status}」，不在待确认变化状态。`);
    }
    if (!ch.final_revision_id) {
      throw new AppError('INVALID_STATE', `第 ${ch.seq} 章缺少定稿版本。`);
    }

    const pendingEvents = db
      .prepare(`SELECT * FROM ledger_events WHERE chapter_id = ? AND status = 'pending' ORDER BY ordinal ASC`)
      .all(ch.id) as LedgerRow[];
    const provisionalEntities = db
      .prepare(`SELECT * FROM entities WHERE book_id = ? AND created_seq = ? AND is_provisional = 1`)
      .all(ch.book_id, ch.seq) as Array<{ id: string; name: string; code: string }>;

    const entityDecMap = new Map(opts.body.entities.map((d) => [d.entityId, d]));
    const eventDecMap = new Map(opts.body.decisions.map((d) => [d.eventId, d]));

    const missingEntities = provisionalEntities.filter((e) => !entityDecMap.has(e.id));
    if (missingEntities.length > 0) {
      throw new AppError(
        'UNDECIDED_FACTS',
        `仍有 ${missingEntities.length} 个新实体尚未决定（${missingEntities.map((e) => e.name).join('、')}）。`,
      );
    }

    const missingHigh = pendingEvents.filter((e) => e.risk === 'high' && !eventDecMap.has(e.id));
    if (missingHigh.length > 0) {
      throw new AppError(
        'UNDECIDED_FACTS',
        `仍有 ${missingHigh.length} 条高风险变化尚未逐条决定。`,
      );
    }

    if (!opts.body.confirmRemainingMedium) {
      const missingMed = pendingEvents.filter((e) => e.risk === 'medium' && !eventDecMap.has(e.id));
      if (missingMed.length > 0) {
        throw new AppError(
          'UNDECIDED_FACTS',
          `仍有 ${missingMed.length} 条中风险变化尚未决定。`,
        );
      }
    }
    maybeFault(1);

    // 记录旧的已确认变化（用于生成影响报告与识别受影响 Wiki 节）
    const oldConfirmed = db
      .prepare(`SELECT * FROM ledger_events WHERE chapter_id = ? AND status = 'confirmed' ORDER BY ordinal ASC`)
      .all(ch.id) as LedgerRow[];
    const isRecommit = oldConfirmed.some((e) => e.origin === 'extracted');

    // 2. 若本章是重新入库，将旧的 confirmed 且 origin='extracted' 的变化标为 superseded（保留 author/backfill）
    let supersededCount = 0;
    if (isRecommit) {
      const info = db
        .prepare(
          `UPDATE ledger_events
           SET status = 'superseded', decided_at = ?
           WHERE chapter_id = ? AND status = 'confirmed' AND origin = 'extracted'`,
        )
        .run(now, ch.id);
      supersededCount = info.changes;
    }
    maybeFault(2);

    // 3. 记录决定（编辑后的条目需重新走 6.7 校验；V01/V02 不可坚持）
    const finalRev = db
      .prepare(`SELECT body FROM chapter_revisions WHERE id = ?`)
      .get(ch.final_revision_id) as { body: string };

    const confirmedIds = new Set<string>();
    const rejectedIds = new Set<string>();

    for (const ev of pendingEvents) {
      const dec = eventDecMap.get(ev.id);
      if (!dec) {
        // 未显式指定 => low 自动接受；medium 在 confirmRemainingMedium=true 时接受
        if (ev.risk === 'low' || (ev.risk === 'medium' && opts.body.confirmRemainingMedium)) {
          confirmedIds.add(ev.id);
        }
        continue;
      }

      if (dec.action === 'reject') {
        rejectedIds.add(ev.id);
        continue;
      }

      if (dec.action === 'edit') {
        if (!dec.edited) {
          throw new AppError('VALIDATION', `条目 ${ev.id} 选择了修改，但未提供 edited 内容。`);
        }
        const catalog = buildValidationCatalog(db, ch.book_id, ch.seq - 1, finalRev.body);
        const recheck = validateExtractedBatch(
          { newEntities: [], newPropositions: [], newThreads: [], events: [dec.edited] },
          catalog,
        );
        if (recheck.dropped.length > 0) {
          throw new AppError('VALIDATION', `修改后的条目未通过校验：${recheck.dropped[0]!.reason}`);
        }
        const checkedItem = recheck.events[0]!;
        if (checkedItem.hardErrors.length > 0) {
          throw new AppError('VALIDATION', `修改后的条目包含不可忽略的错误：${checkedItem.hardErrors.join('；')}`);
        }
        const unacked = checkedItem.riskReasons.filter(
          (r) =>
            r.level === 'high' &&
            (isUnwaivableRule(r.rule) || !dec.acknowledgedWarnings.includes(r.rule)),
        );
        if (unacked.length > 0) {
          throw new AppError(
            'VALIDATION',
            `修改后的条目仍有未确认的风险：${unacked.map((u) => `${u.rule} ${u.message}`).join('；')}`,
          );
        }
        // pending 行允许直接更新内容
        db.prepare(
          `UPDATE ledger_events
           SET summary = ?, author_note = ?, truth_status = ?, time_mode = ?,
               story_day = ?, evidence_quote = ?, evidence_para = ?,
               risk = ?, risk_reasons_json = ?
           WHERE id = ? AND status = 'pending'`,
        ).run(
          checkedItem.event.summary,
          checkedItem.event.authorNote,
          checkedItem.event.truthStatus,
          checkedItem.event.timeMode,
          checkedItem.event.storyDay,
          checkedItem.event.evidence.quote,
          checkedItem.event.evidence.para,
          checkedItem.risk,
          JSON.stringify(checkedItem.riskReasons),
          ev.id,
        );
      }

      confirmedIds.add(ev.id);
    }
    maybeFault(3);

    // 4. 处理新实体决定（confirm / merge / reject）
    const confirmedEntityIds = new Set<string>();
    const rejectedEntityIds: string[] = [];
    const oldRevealed = db
      .prepare(`SELECT id, revealed_seq, entity_id FROM entity_aliases WHERE book_id = ? AND is_secret = 1`)
      .all(ch.book_id) as Array<{ id: string; revealed_seq: number | null; entity_id: string }>;

    for (const pe of provisionalEntities) {
      const dec = entityDecMap.get(pe.id)!;
      if (dec.action === 'confirm') {
        if (dec.name && dec.name.trim().length > 0) {
          db.prepare(`UPDATE entities SET name = ?, updated_at = ? WHERE id = ?`).run(
            dec.name.trim(),
            now,
            pe.id,
          );
        }
        confirmedEntityIds.add(pe.id);
      } else if (dec.action === 'merge') {
        if (!dec.mergeInto) {
          throw new AppError('VALIDATION', `合并新实体「${pe.name}」时必须指定目标实体。`);
        }
        const finalTargetId = resolveFinalEntityTarget(db, dec.mergeInto);
        const targetEnt = db.prepare(`SELECT id, name FROM entities WHERE id = ?`).get(finalTargetId) as {
          id: string;
          name: string;
        };

        // 改指本章待确认变化的主语与宾语
        db.prepare(
          `UPDATE ledger_events
           SET subject_id = ?, subject_surface = CASE WHEN subject_surface = '' THEN ? ELSE subject_surface END
           WHERE chapter_id = ? AND status = 'pending' AND subject_id = ?`,
        ).run(finalTargetId, pe.name, ch.id, pe.id);
        db.prepare(
          `UPDATE ledger_events
           SET object_id = ?, object_surface = CASE WHEN object_surface = '' THEN ? ELSE object_surface END
           WHERE chapter_id = ? AND status = 'pending' AND object_id = ?`,
        ).run(finalTargetId, pe.name, ch.id, pe.id);

        // 同一情节里两者都是参与者时先去重，再改指
        const sharedEvents = db
          .prepare(
            `SELECT ep1.event_id, ep1.role FROM event_participants ep1
             JOIN event_participants ep2 ON ep1.event_id = ep2.event_id AND ep1.role = ep2.role
             WHERE ep1.entity_id = ? AND ep2.entity_id = ?`,
          )
          .all(pe.id, finalTargetId) as Array<{ event_id: string; role: string }>;
        for (const se of sharedEvents) {
          db.prepare(`DELETE FROM event_participants WHERE event_id = ? AND entity_id = ? AND role = ?`).run(
            se.event_id,
            pe.id,
            se.role,
          );
        }
        db.prepare(
          `UPDATE event_participants
           SET entity_id = ?, surface_name = CASE WHEN surface_name = '' THEN ? ELSE surface_name END
           WHERE entity_id = ?`,
        ).run(finalTargetId, pe.name, pe.id);

        let secretPropId: string | null = null;
        if (dec.aliasIsSecret) {
          secretPropId = ids.next();
          const pCode = allocateShortCode(db, ch.book_id, 'P');
          db.prepare(
            `INSERT INTO propositions (id, book_id, code, text, truth, is_secret, topic_entity_ids_json, is_provisional, created_seq)
             VALUES (?, ?, ?, ?, 'true', 1, ?, 0, ?)`,
          ).run(secretPropId, ch.book_id, pCode, `${pe.name}就是${targetEnt.name}`, JSON.stringify([finalTargetId]), ch.seq);
        }

        db.prepare(
          `INSERT OR IGNORE INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
           VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        ).run(
          ids.next(),
          ch.book_id,
          finalTargetId,
          pe.name,
          dec.aliasIsSecret ? 'disguise' : 'name',
          dec.aliasIsSecret ? 1 : 0,
          secretPropId,
        );
        rejectedEntityIds.push(pe.id);
      } else {
        // reject：以它为主语或宾语的变化一并驳回；仅作参与者时移除该参与者
        const cascadeRows = db
          .prepare(
            `SELECT id FROM ledger_events
             WHERE chapter_id = ? AND status = 'pending' AND (subject_id = ? OR object_id = ?)`,
          )
          .all(ch.id, pe.id, pe.id) as Array<{ id: string }>;
        for (const r of cascadeRows) {
          confirmedIds.delete(r.id);
          rejectedIds.add(r.id);
        }
        db.prepare(
          `DELETE FROM event_participants
           WHERE entity_id = ? AND event_id IN (SELECT id FROM ledger_events WHERE chapter_id = ? AND status = 'pending')`,
        ).run(pe.id, ch.id);
        rejectedEntityIds.push(pe.id);
      }
    }
    maybeFault(4);

    // 5. 确认/驳回状态写入，转正被引用的暂存名录，删除其余暂存行（先删引用它们的 rejected 变化防外键报错）
    for (const id of confirmedIds) {
      db.prepare(`UPDATE ledger_events SET status = 'confirmed', decided_at = ? WHERE id = ?`).run(now, id);
    }
    for (const id of rejectedIds) {
      db.prepare(`UPDATE ledger_events SET status = 'rejected', decided_at = ? WHERE id = ?`).run(now, id);
    }

    // 转正被已确认变化引用的暂存名录行
    for (const eid of confirmedEntityIds) {
      db.prepare(`UPDATE entities SET is_provisional = 0, updated_at = ? WHERE id = ?`).run(now, eid);
    }
    db.prepare(
      `UPDATE propositions SET is_provisional = 0
       WHERE book_id = ? AND is_provisional = 1
         AND (id IN (SELECT proposition_id FROM ledger_events WHERE status = 'confirmed' AND proposition_id IS NOT NULL)
              OR id IN (SELECT proposition_id FROM entity_aliases WHERE proposition_id IS NOT NULL))`,
    ).run(ch.book_id);
    db.prepare(
      `UPDATE threads SET is_provisional = 0
       WHERE book_id = ? AND is_provisional = 1
         AND id IN (SELECT thread_id FROM ledger_events WHERE status = 'confirmed' AND thread_id IS NOT NULL)`,
    ).run(ch.book_id);
    db.prepare(
      `UPDATE world_rules SET is_provisional = 0
       WHERE book_id = ? AND is_provisional = 1
         AND id IN (SELECT rule_id FROM ledger_events WHERE status = 'confirmed' AND rule_id IS NOT NULL)`,
    ).run(ch.book_id);

    // 删除引用未转正暂存行的 rejected 变化，再清理暂存行
    const staleEntIds = new Set(rejectedEntityIds);
    for (const pe of provisionalEntities) {
      if (!confirmedEntityIds.has(pe.id)) staleEntIds.add(pe.id);
    }
    if (staleEntIds.size > 0) {
      const ph = Array.from(staleEntIds).map(() => '?').join(',');
      db.prepare(
        `DELETE FROM ledger_events
         WHERE chapter_id = ? AND status = 'rejected'
           AND (subject_id IN (${ph}) OR object_id IN (${ph}))`,
      ).run(ch.id, ...staleEntIds, ...staleEntIds);
    }
    db.prepare(
      `DELETE FROM ledger_events
       WHERE chapter_id = ? AND status = 'rejected'
         AND (proposition_id IN (SELECT id FROM propositions WHERE book_id = ? AND is_provisional = 1)
              OR thread_id IN (SELECT id FROM threads WHERE book_id = ? AND is_provisional = 1)
              OR rule_id IN (SELECT id FROM world_rules WHERE book_id = ? AND is_provisional = 1))`,
    ).run(ch.id, ch.book_id, ch.book_id, ch.book_id);
    cleanupOrphanProvisionalRows(db, ch.book_id);
    maybeFault(5);

    // 6. 写入 chapter_digests；先按 rowid 清 chunk_fts，再替换本章 text_chunks 和 chunk_fts
    const digestJson = opts.digestJson ?? extractedDigest(db, ch.id, ch.final_revision_id);
    if (digestJson) {
      db.prepare(
        `INSERT INTO chapter_digests (chapter_id, revision_id, seq, digest_json, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(chapter_id) DO UPDATE SET
           revision_id = excluded.revision_id,
           seq = excluded.seq,
           digest_json = excluded.digest_json,
           created_at = excluded.created_at`,
      ).run(ch.id, ch.final_revision_id, ch.seq, digestJson, now);
    }

    db.prepare(
      `DELETE FROM chunk_fts WHERE rowid IN (SELECT id FROM text_chunks WHERE chapter_id = ?)`,
    ).run(ch.id);
    db.prepare(`DELETE FROM chunk_embeddings WHERE chunk_id IN (SELECT id FROM text_chunks WHERE chapter_id = ?)`).run(ch.id);
    db.prepare(`DELETE FROM text_chunks WHERE chapter_id = ?`).run(ch.id);

    const chunks = chunkNormalizedBody(finalRev.body);
    const insChunk = db.prepare(
      `INSERT INTO text_chunks (book_id, chapter_id, revision_id, seq, para_start, para_end, body)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const insFts = db.prepare(`INSERT INTO chunk_fts (rowid, tokens) VALUES (?, ?)`);
    for (const slice of chunks) {
      const r = insChunk.run(ch.book_id, ch.id, ch.final_revision_id, ch.seq, slice.paraStart, slice.paraEnd, slice.body);
      insFts.run(Number(r.lastInsertRowid), toBigramText(slice.body));
    }
    maybeFault(6);

    // 7. 更新 entities.first_seq；重新执行 queries.sql 的 recompute_revealed
    recomputeFirstSeq(db, ch.book_id);
    runRecomputeRevealed(db, ch.book_id);
    maybeFault(7);

    // 8. 重新入库时，由本章建立但已没有任何有效变化引用的名录行设回 is_provisional=1
    if (isRecommit) {
      db.prepare(
        `UPDATE entities SET is_provisional = 1
         WHERE book_id = ? AND created_seq = ? AND is_provisional = 0 AND merged_into IS NULL
           AND id NOT IN (SELECT subject_id FROM ledger_events WHERE status = 'confirmed' AND subject_id IS NOT NULL)
           AND id NOT IN (SELECT object_id FROM ledger_events WHERE status = 'confirmed' AND object_id IS NOT NULL)
           AND id NOT IN (SELECT entity_id FROM event_participants ep JOIN ledger_events l ON l.id = ep.event_id WHERE l.status = 'confirmed')`,
      ).run(ch.book_id, ch.seq);
      db.prepare(
        `UPDATE propositions SET is_provisional = 1
         WHERE book_id = ? AND created_seq = ? AND is_provisional = 0
           AND id NOT IN (SELECT proposition_id FROM ledger_events WHERE status = 'confirmed' AND proposition_id IS NOT NULL)
           AND id NOT IN (SELECT proposition_id FROM entity_aliases WHERE proposition_id IS NOT NULL)`,
      ).run(ch.book_id, ch.seq);
      db.prepare(
        `UPDATE threads SET is_provisional = 1
         WHERE book_id = ? AND created_seq = ? AND is_provisional = 0
           AND id NOT IN (SELECT thread_id FROM ledger_events WHERE status = 'confirmed' AND thread_id IS NOT NULL)`,
      ).run(ch.book_id, ch.seq);
      db.prepare(
        `UPDATE world_rules SET is_provisional = 1
         WHERE book_id = ? AND created_seq = ? AND is_provisional = 0
           AND id NOT IN (SELECT rule_id FROM ledger_events WHERE status = 'confirmed' AND rule_id IS NOT NULL)`,
      ).run(ch.book_id, ch.seq);
    }
    maybeFault(8);

    // 9. 标记受影响的 Wiki 节 is_stale = 1；若隐藏身份揭开状态发生改变，该实体的全部写作版都标 stale
    const newRevealed = db
      .prepare(`SELECT id, revealed_seq, entity_id FROM entity_aliases WHERE book_id = ? AND is_secret = 1`)
      .all(ch.book_id) as Array<{ id: string; revealed_seq: number | null; entity_id: string }>;
    const oldRevMap = new Map(oldRevealed.map((a) => [a.id, a.revealed_seq]));
    const changedRevealEntities = new Set<string>();
    for (const nr of newRevealed) {
      if (oldRevMap.get(nr.id) !== nr.revealed_seq) {
        changedRevealEntities.add(nr.entity_id);
      }
    }

    const touchedEntityIds = new Set<string>();
    const touchedPlotlineIds = new Set<string>();
    const newConfirmed = db
      .prepare(`SELECT * FROM ledger_events WHERE chapter_id = ? AND status = 'confirmed' ORDER BY ordinal ASC`)
      .all(ch.id) as LedgerRow[];

    for (const ev of [...oldConfirmed, ...newConfirmed]) {
      if (ev.subject_id) touchedEntityIds.add(ev.subject_id);
      if (ev.object_id) touchedEntityIds.add(ev.object_id);
      const pls = db
        .prepare(`SELECT plotline_id FROM event_plotlines WHERE event_id = ?`)
        .all(ev.id) as Array<{ plotline_id: string }>;
      for (const p of pls) touchedPlotlineIds.add(p.plotline_id);
    }

    let staleWikiCount = 0;
    for (const eid of touchedEntityIds) {
      const r1 = db
        .prepare(
          `UPDATE wiki_sections SET is_stale = 1
           WHERE book_id = ? AND seq_from <= ? AND seq_to >= ? AND page_kind = 'entity' AND page_key = ?`,
        )
        .run(ch.book_id, ch.seq, ch.seq, eid);
      staleWikiCount += r1.changes;
      const r2 = db
        .prepare(
          `UPDATE wiki_sections SET is_stale = 1
           WHERE book_id = ? AND seq_from <= ? AND seq_to >= ? AND page_kind = 'relationship'
             AND (page_key LIKE ? OR page_key LIKE ?)`,
        )
        .run(ch.book_id, ch.seq, ch.seq, `${eid}|%`, `%|${eid}`);
      staleWikiCount += r2.changes;
    }
    for (const plid of touchedPlotlineIds) {
      const r = db
        .prepare(
          `UPDATE wiki_sections SET is_stale = 1
           WHERE book_id = ? AND seq_from <= ? AND seq_to >= ? AND page_kind = 'plotline' AND page_key = ?`,
        )
        .run(ch.book_id, ch.seq, ch.seq, plid);
      staleWikiCount += r.changes;
    }
    for (const eid of changedRevealEntities) {
      const r = db
        .prepare(
          `UPDATE wiki_sections SET is_stale = 1
           WHERE book_id = ? AND view = 'writer'
             AND ((page_kind = 'entity' AND page_key = ?)
                  OR (page_kind = 'relationship' AND (page_key LIKE ? OR page_key LIKE ?)))`,
        )
        .run(ch.book_id, eid, `${eid}|%`, `%|${eid}`);
      staleWikiCount += r.changes;
    }
    maybeFault(9);

    // 生成影响报告（仅重入库时计算实质变更与受影响后文）
    const impactReport = isRecommit
      ? computeRecommitImpactReport(db, ch.book_id, ch.seq, oldConfirmed, newConfirmed)
      : [];

    // 10. 章节状态改为 committed，并在同事务内排队 rebuild_wiki 与 post_commit
    db.prepare(`UPDATE chapters SET status = 'committed', committed_at = ?, updated_at = ? WHERE id = ?`).run(
      now,
      now,
      ch.id,
    );

    const followUps = opts.enqueueFollowUpJobs
      ? opts.enqueueFollowUpJobs({ bookId: ch.book_id, chapterId: ch.id, staleWikiCount })
      : { wikiJobId: null, postCommitJobId: null };
    maybeFault(10);

    return {
      chapterId: ch.id,
      seq: ch.seq,
      confirmedCount: confirmedIds.size,
      rejectedCount: rejectedIds.size,
      supersededCount,
      impactReport,
      queuedWikiJobId: followUps.wikiJobId,
      queuedPostCommitJobId: followUps.postCommitJobId,
    };
  });
}

function eventContentFingerprint(ev: LedgerRow): string {
  return JSON.stringify([
    ev.kind,
    ev.subject_id ?? '',
    ev.object_id ?? '',
    ev.attribute ?? '',
    ev.slot,
    ev.op,
    ev.value_text ?? '',
    ev.value_num ?? '',
    ev.proposition_id ?? '',
    ev.holder_kind ?? '',
    ev.stance ?? '',
    ev.thread_id ?? '',
    ev.thread_action ?? '',
    ev.rule_id ?? '',
    ev.rule_action ?? '',
    ev.truth_status,
    ev.time_mode,
  ]);
}

function computeRecommitImpactReport(
  db: SqliteDb,
  bookId: string,
  seq: number,
  oldEvents: LedgerRow[],
  newEvents: LedgerRow[],
): ImpactReportItem[] {
  const oldByFp = new Map<string, LedgerRow[]>();
  const newByFp = new Map<string, LedgerRow[]>();

  for (const e of oldEvents) {
    if (e.origin !== 'extracted') continue;
    const fp = eventContentFingerprint(e);
    const list = oldByFp.get(fp) ?? [];
    list.push(e);
    oldByFp.set(fp, list);
  }
  for (const e of newEvents) {
    if (e.origin !== 'extracted') continue;
    const fp = eventContentFingerprint(e);
    const list = newByFp.get(fp) ?? [];
    list.push(e);
    newByFp.set(fp, list);
  }

  const items: ImpactReportItem[] = [];

  for (const [fp, oldList] of oldByFp.entries()) {
    if (!newByFp.has(fp)) {
      for (const oe of oldList) {
        const usedChapters = (
          db
            .prepare(
              `SELECT DISTINCT c.seq FROM context_items ci
               JOIN context_packets cp ON cp.id = ci.packet_id
               JOIN chapters c ON c.id = cp.chapter_id
               WHERE ci.source_type = 'event' AND ci.source_id = ? AND c.seq > ?
               ORDER BY c.seq ASC`,
            )
            .all(oe.id, seq) as Array<{ seq: number }>
        ).map((r) => r.seq);

        const laterEvents = oe.subject_id && oe.attribute
          ? (
              db
                .prepare(
                  `SELECT id, seq FROM v_ledger
                   WHERE book_id = ? AND seq > ? AND subject_key = ? AND attribute = ? AND slot = ?
                   ORDER BY seq ASC`,
                )
                .all(bookId, seq, oe.subject_id, oe.attribute, oe.slot) as Array<{ id: string; seq: number }>
            )
          : [];

        const chSet = new Set<number>([...usedChapters, ...laterEvents.map((l) => l.seq)]);
        items.push({
          eventId: oe.id,
          changeType: 'removed',
          summary: oe.summary,
          affectedChapters: Array.from(chSet).sort((a, b) => a - b),
          affectedLaterEventIds: laterEvents.map((l) => l.id),
        });
      }
    }
  }

  for (const [fp, newList] of newByFp.entries()) {
    if (!oldByFp.has(fp)) {
      for (const ne of newList) {
        const laterEvents = ne.subject_id && ne.attribute
          ? (
              db
                .prepare(
                  `SELECT id, seq FROM v_ledger
                   WHERE book_id = ? AND seq > ? AND subject_key = ? AND attribute = ? AND slot = ?
                   ORDER BY seq ASC`,
                )
                .all(bookId, seq, ne.subject_id, ne.attribute, ne.slot) as Array<{ id: string; seq: number }>
            )
          : [];
        items.push({
          eventId: ne.id,
          changeType: 'added',
          summary: ne.summary,
          affectedChapters: Array.from(new Set(laterEvents.map((l) => l.seq))).sort((a, b) => a - b),
          affectedLaterEventIds: laterEvents.map((l) => l.id),
        });
      }
    }
  }

  return items;
}

/**
 * 已入库实体合并（POST /entities/:id/merge，设计文档 6.8 节）：
 * 设置 merged_into 不改动账本（v_ledger 自动归并）；压缩多级指向；转移名称与别名并可选保密。
 */
export function mergeCommittedEntities(
  db: SqliteDb,
  sourceEntityId: string,
  targetEntityId: string,
  aliasIsSecret: boolean,
  clock: Clock = systemClock,
  ids: IdGenerator = defaultUlid,
): { sourceId: string; finalTargetId: string; secretPropositionId: string | null } {
  if (sourceEntityId === targetEntityId) {
    throw new AppError('VALIDATION', '不能把实体合并到它自己。');
  }
  const now = clock.nowIso();

  return writeTx(db, () => {
    const src = db.prepare(`SELECT id, book_id, name, merged_into FROM entities WHERE id = ?`).get(sourceEntityId) as
      | { id: string; book_id: string; name: string; merged_into: string | null }
      | undefined;
    if (!src) throw new AppError('NOT_FOUND', `找不到待合并实体 ${sourceEntityId}。`);

    const finalTargetId = resolveFinalEntityTarget(db, targetEntityId);
    if (finalTargetId === src.id) {
      throw new AppError('VALIDATION', '目标实体已被合并回源实体，不能循环合并。');
    }

    const target = db.prepare(`SELECT id, book_id, name FROM entities WHERE id = ?`).get(finalTargetId) as {
      id: string;
      book_id: string;
      name: string;
    };
    if (target.book_id !== src.book_id) {
      throw new AppError('VALIDATION', '不能跨书合并实体。');
    }

    // 压平之前指向 src 的所有行
    db.prepare(`UPDATE entities SET merged_into = ?, updated_at = ? WHERE merged_into = ?`).run(
      finalTargetId,
      now,
      src.id,
    );
    db.prepare(`UPDATE entities SET merged_into = ?, updated_at = ? WHERE id = ?`).run(
      finalTargetId,
      now,
      src.id,
    );

    let secretPropositionId: string | null = null;
    if (aliasIsSecret) {
      secretPropositionId = ids.next();
      const pCode = allocateShortCode(db, src.book_id, 'P');
      db.prepare(
        `INSERT INTO propositions (id, book_id, code, text, truth, is_secret, topic_entity_ids_json, is_provisional, created_seq)
         VALUES (?, ?, ?, ?, 'true', 1, ?, 0, 0)`,
      ).run(secretPropositionId, src.book_id, pCode, `${src.name}就是${target.name}`, JSON.stringify([finalTargetId]));
    }

    // 将源实体名称转给目标实体作为别名
    db.prepare(
      `INSERT OR IGNORE INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
    ).run(
      ids.next(),
      src.book_id,
      finalTargetId,
      src.name,
      aliasIsSecret ? 'disguise' : 'name',
      aliasIsSecret ? 1 : 0,
      secretPropositionId,
    );

    // 转移源实体其余别名到目标实体
    const oldAliases = db
      .prepare(`SELECT alias, kind, is_secret, proposition_id, revealed_seq FROM entity_aliases WHERE entity_id = ?`)
      .all(src.id) as Array<{
      alias: string;
      kind: string;
      is_secret: number;
      proposition_id: string | null;
      revealed_seq: number | null;
    }>;
    for (const a of oldAliases) {
      db.prepare(
        `INSERT OR IGNORE INTO entity_aliases (id, book_id, entity_id, alias, kind, is_secret, proposition_id, revealed_seq)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(ids.next(), src.book_id, finalTargetId, a.alias, a.kind, a.is_secret, a.proposition_id, a.revealed_seq);
    }

    runRecomputeRevealed(db, src.book_id);
    db.prepare(`UPDATE wiki_sections SET is_stale = 1 WHERE book_id = ? AND (page_key = ? OR page_key = ?)`).run(
      src.book_id,
      src.id,
      finalTargetId,
    );

    return { sourceId: src.id, finalTargetId, secretPropositionId };
  });
}

/**
 * 计算按段号插入的中间 ordinal（设计文档 6.3 节）。
 */
function computeInsertOrdinal(db: SqliteDb, bookId: string, seq: number, para: number | null): number {
  const existing = db
    .prepare(`SELECT ordinal, evidence_para FROM ledger_events WHERE book_id = ? AND seq = ? ORDER BY ordinal ASC`)
    .all(bookId, seq) as Array<{ ordinal: number; evidence_para: number | null }>;
  if (existing.length === 0) return 1000;
  if (para === null) {
    return existing[existing.length - 1]!.ordinal + 1000;
  }

  let prevOrd = 0;
  for (const row of existing) {
    const rPara = row.evidence_para ?? 0;
    if (rPara > para) {
      return prevOrd === 0 ? Math.floor(row.ordinal / 2) : Math.floor((prevOrd + row.ordinal) / 2);
    }
    prevOrd = row.ordinal;
  }
  return prevOrd + 1000;
}

/**
 * 手动增加变化或核对时补录（直接写入 confirmed，origin='author'|'backfill'）。
 */
export function insertManualLedgerEvent(
  db: SqliteDb,
  bookId: string,
  body: ManualLedgerBodyType,
  origin: 'author' | 'backfill',
  options: { clock?: Clock; ids?: IdGenerator } = {},
): { id: string } {
  const clock = options.clock ?? systemClock;
  const ids = options.ids ?? defaultUlid;
  const now = clock.nowIso();

  return writeTx(db, () => {
    const ev = body.event;
    // 禁止引用 new: 编号
    const checkNoNew = (val: string | null | undefined, label: string) => {
      if (val && val.startsWith('new:')) {
        throw new AppError('VALIDATION', `手动记录不能引用未建档的「${val}」（${label}），请先在名录中创建。`);
      }
    };
    if (ev.kind === 'state' || ev.kind === 'resource') checkNoNew(ev.subject, '主语');
    if (ev.kind === 'state') checkNoNew(ev.object, '宾语');
    if (ev.kind === 'relation') {
      checkNoNew(ev.subject, '主语');
      checkNoNew(ev.object, '宾语');
    }
    if (ev.kind === 'knowledge') {
      checkNoNew(ev.holder, '知情者');
      checkNoNew(ev.proposition, '命题');
    }
    if (ev.kind === 'thread') checkNoNew(ev.thread, '线索');
    if (ev.kind === 'rule') checkNoNew(ev.rule, '规则');

    let chId: string | null = null;
    let revId: string | null = null;
    let chBody = '';
    if (body.seq > 0) {
      const ch = db
        .prepare(`SELECT id, final_revision_id FROM chapters WHERE book_id = ? AND seq = ?`)
        .get(bookId, body.seq) as { id: string; final_revision_id: string | null } | undefined;
      if (!ch) throw new AppError('NOT_FOUND', `找不到第 ${body.seq} 章。`);
      chId = ch.id;
      revId = ch.final_revision_id;
      if (revId) {
        chBody = (db.prepare(`SELECT body FROM chapter_revisions WHERE id = ?`).get(revId) as { body: string }).body;
      }
    }

    const catalog = buildValidationCatalog(
      db,
      bookId,
      Math.max(0, body.seq - 1),
      chBody,
      origin === 'author',
    );
    const valRes = validateExtractedBatch(
      { newEntities: [], newPropositions: [], newThreads: [], events: [ev] },
      catalog,
    );
    if (valRes.dropped.length > 0) {
      throw new AppError('VALIDATION', `校验未通过：${valRes.dropped[0]!.reason}`);
    }
    const checked = valRes.events[0]!;
    if (checked.hardErrors.length > 0) {
      throw new AppError('VALIDATION', checked.hardErrors.join('；'));
    }

    const entMap = new Map(catalog.entities.map((e) => [e.code, e.id]));
    const propMap = new Map(catalog.propositions.map((p) => [p.code, p.id]));
    const thMap = new Map(catalog.threads.map((t) => [t.code, t.id]));
    const ruleMap = new Map(catalog.rules.map((r) => [r.code, r.id]));

    const ce = checked.event;
    const id = ids.next();
    const ordinal = computeInsertOrdinal(db, bookId, body.seq, ce.evidence.para);

    let subjectId: string | null = null;
    let objectId: string | null = null;
    let attribute: string | null = null;
    let slot = '';
    let op: 'set' | 'clear' | 'delta' = 'set';
    let valueText: string | null = null;
    let valueNum: number | null = null;
    let propId: string | null = null;
    let holderKind: string | null = null;
    let stance: string | null = null;
    let learnedBy: string | null = null;
    let threadId: string | null = null;
    let threadAction: string | null = null;
    let ruleId: string | null = null;
    let ruleAction: string | null = null;

    if (ce.kind === 'state') {
      subjectId = entMap.get(ce.subject) ?? null;
      objectId = ce.object ? entMap.get(ce.object) ?? null : null;
      attribute = ce.attribute;
      slot = ce.slot;
      op = ce.op;
      valueText = ce.value;
      valueNum = ce.valueNum;
    } else if (ce.kind === 'resource') {
      subjectId = entMap.get(ce.subject) ?? null;
      attribute = 'amount';
      slot = ce.resource;
      op = ce.op;
      valueNum = ce.amount;
    } else if (ce.kind === 'relation') {
      subjectId = entMap.get(ce.subject) ?? null;
      objectId = entMap.get(ce.object) ?? null;
      attribute = ce.attribute;
      op = ce.op;
      valueText = ce.value;
      valueNum = ce.score;
    } else if (ce.kind === 'knowledge') {
      holderKind = ce.holderKind;
      subjectId = ce.holderKind === 'character' && ce.holder ? entMap.get(ce.holder) ?? null : null;
      propId = propMap.get(ce.proposition) ?? null;
      stance = ce.stance;
      learnedBy = ce.learnedBy;
    } else if (ce.kind === 'thread') {
      threadId = thMap.get(ce.thread) ?? null;
      threadAction = ce.action;
    } else if (ce.kind === 'rule') {
      ruleId = ruleMap.get(ce.rule) ?? null;
      ruleAction = ce.action;
      valueText = ce.ruleText;
    }

    db.prepare(
      `INSERT INTO ledger_events (
        id, book_id, chapter_id, revision_id, seq, ordinal, kind,
        subject_id, object_id, attribute, slot, op, value_text, value_num,
        proposition_id, holder_kind, stance, learned_by,
        thread_id, thread_action, rule_id, rule_action,
        truth_status, time_mode, story_day, story_time_text, expires_text,
        author_only, reader_knows_truth, subject_surface, object_surface,
        summary, author_note, evidence_quote, evidence_para,
        risk, risk_reasons_json, status, origin, created_at, decided_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?, '',
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, 'confirmed', ?, ?, ?
      )`,
    ).run(
      id,
      bookId,
      chId,
      revId,
      body.seq,
      ordinal,
      ce.kind,
      subjectId,
      objectId,
      attribute,
      slot,
      op,
      valueText,
      valueNum,
      propId,
      holderKind,
      stance,
      learnedBy,
      threadId,
      threadAction,
      ruleId,
      ruleAction,
      ce.truthStatus,
      ce.timeMode,
      ce.storyDay,
      ce.storyTimeText,
      body.authorOnly ? 1 : 0,
      ce.readerKnowsTruth ? 1 : 0,
      checked.subjectSurface,
      checked.objectSurface,
      ce.summary,
      ce.authorNote,
      ce.evidence.quote,
      ce.evidence.para,
      checked.risk,
      JSON.stringify(checked.riskReasons),
      origin,
      now,
      now,
    );

    if (ce.kind === 'event') {
      const insPart = db.prepare(
        `INSERT OR IGNORE INTO event_participants (event_id, entity_id, role, surface_name) VALUES (?, ?, ?, ?)`,
      );
      for (const p of ce.participants) {
        const eid = entMap.get(p);
        if (eid) insPart.run(id, eid, 'participant', checked.participantSurfaces[p] ?? '');
      }
      for (const w of ce.witnesses) {
        const eid = entMap.get(w);
        if (eid) insPart.run(id, eid, 'witness', checked.participantSurfaces[w] ?? '');
      }
      if (ce.location) {
        const eid = entMap.get(ce.location);
        if (eid) insPart.run(id, eid, 'location', checked.participantSurfaces[ce.location] ?? '');
      }
    }

    runRecomputeRevealed(db, bookId);
    recomputeFirstSeq(db, bookId);
    return { id };
  });
}

/**
 * 更正已确认变化（只改 status 为 superseded，可选写入替代条目）。
 */
export function supersedeLedgerEvent(
  db: SqliteDb,
  eventId: string,
  replacement?: ManualLedgerBodyType,
  options: { clock?: Clock; ids?: IdGenerator } = {},
): { supersededId: string; newEventId: string | null } {
  const clock = options.clock ?? systemClock;
  const ids = options.ids ?? defaultUlid;
  const now = clock.nowIso();

  return writeTx(db, () => {
    const old = db.prepare(`SELECT id, book_id, status FROM ledger_events WHERE id = ?`).get(eventId) as
      | { id: string; book_id: string; status: string }
      | undefined;
    if (!old) throw new AppError('NOT_FOUND', `找不到账本条目 ${eventId}。`);
    if (old.status !== 'confirmed') {
      throw new AppError('INVALID_STATE', '只能更正已确认的账本变化。');
    }

    let newEventId: string | null = null;
    if (replacement) {
      const inserted = insertManualLedgerEvent(db, old.book_id, replacement, 'author', { clock, ids });
      newEventId = inserted.id;
    }

    db.prepare(`UPDATE ledger_events SET status = 'superseded', supersedes_id = ?, decided_at = ? WHERE id = ?`).run(
      newEventId,
      now,
      eventId,
    );

    runRecomputeRevealed(db, old.book_id);
    return { supersededId: eventId, newEventId };
  });
}

/**
 * 重开已入库章节（6.9 节）：旧变化仍有效直到重新入库。
 */
export function reopenChapter(
  db: SqliteDb,
  chapterId: string,
  unlock = false,
  clock: Clock = systemClock,
): { chapterId: string; seq: number; version: number } {
  const now = clock.nowIso();
  return writeTx(db, () => {
    const ch = db
      .prepare(`SELECT id, seq, status, final_revision_id, published_at FROM chapters WHERE id = ?`)
      .get(chapterId) as
      | { id: string; seq: number; status: ChapterStatusType; final_revision_id: string | null; published_at: string | null }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', `找不到章节 ${chapterId}。`);
    if (ch.published_at && !unlock) {
      throw new AppError('PUBLISHED_LOCKED', `第 ${ch.seq} 章已标为发布，重开修改需要明确解锁确认。`);
    }
    if (ch.status !== 'committed') {
      throw new AppError('INVALID_STATE', `第 ${ch.seq} 章当前状态为「${ch.status}」，只有已入库章节可以重开。`);
    }
    if (!ch.final_revision_id) {
      throw new AppError('INVALID_STATE', `第 ${ch.seq} 章缺少定稿版本。`);
    }

    const rev = db.prepare(`SELECT body FROM chapter_revisions WHERE id = ?`).get(ch.final_revision_id) as {
      body: string;
    };
    db.prepare(
      `INSERT INTO chapter_workspaces (chapter_id, base_revision_id, body, version, updated_at)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT(chapter_id) DO UPDATE SET
         base_revision_id = excluded.base_revision_id,
         body = excluded.body,
         version = chapter_workspaces.version + 1,
         updated_at = excluded.updated_at`,
    ).run(ch.id, ch.final_revision_id, rev.body, now);

    transitionChapter(db, ch.id, ['committed'], 'in_review', clock);
    const ws = db.prepare(`SELECT version FROM chapter_workspaces WHERE chapter_id = ?`).get(ch.id) as {
      version: number;
    };
    return { chapterId: ch.id, seq: ch.seq, version: ws.version };
  });
}

/**
 * 乐观锁保存工作区（8.6 节）。
 */
export function saveChapterWorkspace(
  db: SqliteDb,
  chapterId: string,
  body: string,
  expectedVersion: number,
  clock: Clock = systemClock,
): { version: number; charCount: number } {
  const now = clock.nowIso();
  const normalized = normalizeBody(body);
  return writeTx(db, () => {
    const ws = db
      .prepare(`SELECT w.version,c.status,c.published_at,b.trashed_at FROM chapter_workspaces w
        JOIN chapters c ON c.id=w.chapter_id JOIN books b ON b.id=c.book_id WHERE w.chapter_id = ?`)
      .get(chapterId) as { version: number;status:string;published_at:string|null;trashed_at:string|null } | undefined;
    if (!ws) throw new AppError('NOT_FOUND', '该章节当前没有打开的工作区。');
    if(ws.status!=='in_review'||ws.published_at||ws.trashed_at)
      throw new AppError('INVALID_STATE','该章节已锁定或作品已移至回收站，请重新打开后再编辑。');
    if (ws.version !== expectedVersion) {
      throw new AppError(
        'VERSION_CONFLICT',
        '该章节在另一个标签页或窗口中已被修改，为防覆盖你的文字，本次保存已拦下，请对比后再保存。',
        { currentVersion: ws.version, expectedVersion },
      );
    }
    const nextVersion = ws.version + 1;
    db.prepare(`UPDATE chapter_workspaces SET body = ?, version = ?, updated_at = ? WHERE chapter_id = ?`).run(
      normalized,
      nextVersion,
      now,
      chapterId,
    );
    return { version: nextVersion, charCount: countChars(normalized) };
  });
}

/**
 * 定稿：创建 final 版本并进入 finalized（供阶段 2 重开→定稿→重新提取完整闭环）。
 */
export function finalizeChapter(
  db: SqliteDb,
  chapterId: string,
  options: { clock?: Clock; ids?: IdGenerator } = {},
): { revisionId: string; seq: number; charCount: number } {
  const clock = options.clock ?? systemClock;
  const ids = options.ids ?? defaultUlid;
  const now = clock.nowIso();

  return writeTx(db, () => {
    const ch = db.prepare(`SELECT id, seq, status FROM chapters WHERE id = ?`).get(chapterId) as
      | { id: string; seq: number; status: ChapterStatusType }
      | undefined;
    if (!ch) throw new AppError('NOT_FOUND', `找不到章节 ${chapterId}。`);
    if (ch.status !== 'in_review') {
      throw new AppError('INVALID_STATE', `第 ${ch.seq} 章当前状态为「${ch.status}」，只有审稿中才能定稿。`);
    }
    const ws = db
      .prepare(`SELECT body, base_revision_id FROM chapter_workspaces WHERE chapter_id = ?`)
      .get(ch.id) as { body: string; base_revision_id: string } | undefined;
    if (!ws) throw new AppError('INVALID_STATE', '缺少可定稿的工作区内容。');

    const body = normalizeBody(ws.body);
    if(!body)throw new AppError('INVALID_STATE','本章还是空白草稿，写入正文后才能定稿。');
    if (/【待确认[：:]/.test(body)) {
      throw new AppError('UNRESOLVED_BLOCKERS', '正文中仍有未处理的【待确认：】标记，请先处理后再定稿。');
    }

    const openBlockers = (
      db
        .prepare(`SELECT COUNT(*) AS cnt FROM findings WHERE chapter_id = ? AND status = 'open' AND severity = 'blocker'`)
        .get(ch.id) as { cnt: number }
    ).cnt;
    if (openBlockers > 0) {
      throw new AppError(
        'UNRESOLVED_BLOCKERS',
        `还有 ${openBlockers} 处「必须先处理」的问题没有解决，请先修改或标记为有意为之/已修改后再定稿。`,
      );
    }

    const maxRev = (
      db.prepare(`SELECT COALESCE(MAX(rev_no), 0) AS m FROM chapter_revisions WHERE chapter_id = ?`).get(ch.id) as {
        m: number;
      }
    ).m;
    const revId = ids.next();
    const sha = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
    const charCount = countChars(body);

    db.prepare(
      `INSERT INTO chapter_revisions (id, chapter_id, rev_no, kind, variant, parent_id, body, char_count, body_sha256, meta_json, created_at)
       VALUES (?, ?, ?, 'final', 1, ?, ?, ?, ?, '{}', ?)`,
    ).run(revId, ch.id, maxRev + 1, ws.base_revision_id, body, charCount, sha, now);

    db.prepare(`UPDATE chapters SET final_revision_id = ?, updated_at = ? WHERE id = ?`).run(revId, now, ch.id);
    transitionChapter(db, ch.id, ['in_review'], 'finalized', clock);
    return { revisionId: revId, seq: ch.seq, charCount };
  });
}
