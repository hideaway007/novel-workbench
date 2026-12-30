import crypto from 'node:crypto';
import {
  ChapterContract,
  LlmContinuityIssues,
  LlmMarkerResolution,
  LlmPatches,
  LlmReaderReport,
  LlmSegmentRead,
} from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import {
  computeFullreadSegmentBudget,
  countChars,
  estimateTokens,
  numberParagraphs,
  packChapterSegments,
} from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { parseBookSettings } from '../db/planning-repo.js';
import { getModelsSettings, listStoredProviders } from '../db/settings.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import {
  queryEntities,
  queryKnowledgeMatrix,
  queryPowerLevels,
  queryRelationsAuthor,
  queryStatesAuthor,
  queryWorldRules,
} from '../memory/queries.js';
import { formatStanceLabel } from '../memory/visibility.js';
import { searchBookMemory } from '../retrieval/hybrid.js';
import { insertRevision, upsertWorkspace } from '../writing/draft-job.js';
import { locateQuote, nonAssertion, reviewClaims, type CheckedClaim } from './claim-review.js';
import { runOhStoryScript } from './oh-story.js';
import { runForbiddenAndFatigueChecks } from './rules-words.js';
import { computeStyleStats } from './stylestat.js';

export interface CheckFindingInput {
  checkId: string;
  category: string;
  severity: 'blocker' | 'warning' | 'info';
  message: string;
  quote: string;
  para: number | null;
  evidence: Array<{
    sourceType: 'event' | 'chunk' | 'rule' | 'proposition' | 'revision';
    sourceId: string;
    seq: number | null;
    para: number | null;
    quote: string;
  }>;
  suggestion: string;
  autofixable: boolean;
  claimId?: string | null;
}

const MARKER_RE = /【待确认[：:][^】]*】/g;

function normalizeForMatch(s: string): string {
  return s.replace(/\s+/g, '');
}

function quoteExistsInText(quote: string, text: string): boolean {
  const q = normalizeForMatch(quote);
  if (!q) return false;
  return normalizeForMatch(text).includes(q);
}

/**
 * 写入单次检查的运行记录，并在成功时把旧 open 问题标为 stale、沿用作者对同 (check_id, quote) 的处理决定。
 * 若检查失败，绝不改动原有 findings！
 */
function recordCheckResult(
  db: SqliteDb,
  opts: {
    chapterId: string;
    revisionId: string;
    jobId: string | null;
    checkId: string;
    status: 'succeeded' | 'failed' | 'skipped';
    findings?: CheckFindingInput[];
    claims?: CheckedClaim[];
    errorCode?: string | null;
    errorMessage?: string | null;
  },
): void {
  const now = systemClock.nowIso();
  writeTx(db, () => {
    db.prepare(
      `INSERT INTO check_runs (id, chapter_id, revision_id, job_id, check_id, status, error_code, error_message, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      defaultUlid.next(),
      opts.chapterId,
      opts.revisionId,
      opts.jobId,
      opts.checkId,
      opts.status,
      opts.errorCode ?? null,
      opts.errorMessage ?? null,
      now,
    );

    if (opts.status !== 'succeeded') return;

    // 同一引文的“新设定”决定不能放行后来发现的明确冲突。
    const resolvedRows = db
      .prepare(
        `SELECT category, quote, status, resolution_note FROM findings
         WHERE chapter_id = ? AND check_id = ? AND status IN ('ignored', 'accepted_new', 'intentional')
         ORDER BY created_at ASC, rowid ASC`,
      )
      .all(opts.chapterId, opts.checkId) as Array<{ category: string; quote: string; status: string; resolution_note: string }>;
    const carryKey = (f: { category: string; quote: string }) => JSON.stringify([f.category, f.quote]);
    const carryMap = new Map(resolvedRows.map((r) => [carryKey(r), r]));

    db.prepare(
      `UPDATE findings SET status = 'stale' WHERE chapter_id = ? AND check_id = ? AND status = 'open'`,
    ).run(opts.chapterId, opts.checkId);

    if (opts.claims) {
      // 先完成所有远端核查，再原子替换本版本。失败时旧说法、作者决定和可回溯的引文不受影响。
      const stale = db.prepare(
        `UPDATE findings SET status = 'stale'
         WHERE chapter_id = ? AND check_id = ? AND category = ? AND quote = ?
           AND status IN ('ignored', 'accepted_new', 'intentional')`,
      );
      for (const f of opts.findings ?? []) {
        if (carryMap.has(carryKey(f))) stale.run(opts.chapterId, opts.checkId, f.category, f.quote);
      }
      db.prepare(
        `UPDATE findings SET claim_id = NULL WHERE chapter_id = ? AND revision_id = ?
         AND check_id = 'C07' AND status = 'stale'`,
      ).run(opts.chapterId, opts.revisionId);
      db.prepare(
        `DELETE FROM claims WHERE chapter_id = ? AND revision_id = ?
         AND id NOT IN (SELECT claim_id FROM findings WHERE chapter_id = ? AND claim_id IS NOT NULL)`,
      ).run(opts.chapterId, opts.revisionId, opts.chapterId);
      const insertClaim = db.prepare(
        `INSERT INTO claims (id, chapter_id, revision_id, text, quote, para, verdict, explanation, evidence_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const c of opts.claims) {
        insertClaim.run(c.id, opts.chapterId, opts.revisionId, c.claim.text, c.claim.at.quote, c.claim.at.para,
          c.verdict, c.explanation, JSON.stringify(c.evidence), now);
      }
    }

    const insertF = db.prepare(
      `INSERT INTO findings (
        id, chapter_id, revision_id, check_id, category, severity, message, quote, para,
        evidence_json, suggestion, autofixable, claim_id, status, resolution_note, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const seen = new Set<string>();
    for (const f of opts.findings ?? []) {
      if (f.evidence.length && ['C07', 'C08', 'C09', 'C10', 'C13'].includes(f.checkId)) {
        const key = JSON.stringify([f.category, f.para, f.quote, f.severity,
          f.evidence.map(e => [e.seq, e.para, e.quote]).sort()]);
        if (seen.has(key)) continue;
        seen.add(key);
      }
      const carried = f.quote ? carryMap.get(carryKey(f)) : undefined;
      insertF.run(
        defaultUlid.next(),
        opts.chapterId,
        opts.revisionId,
        f.checkId,
        f.category,
        f.severity,
        f.message,
        f.quote,
        f.para,
        JSON.stringify(f.evidence),
        f.suggestion,
        f.autofixable ? 1 : 0,
        f.claimId ?? null,
        carried ? carried.status : 'open',
        carried ? carried.resolution_note : '',
        now,
      );
    }
  });
}

/**
 * 估算 C13 全书分段精读的 token 用量，供界面在手动启动前向作者展示。
 */
export function estimateC13Tokens(db: SqliteDb, chapterId: string): {
  chapterCount: number;
  segmentCount: number;
  estInputTokens: number;
} {
  const ch = db.prepare(`SELECT book_id, seq FROM chapters WHERE id = ?`).get(chapterId) as
    | { book_id: string; seq: number }
    | undefined;
  if (!ch) return { chapterCount: 0, segmentCount: 0, estInputTokens: 0 };
  const rows = db
    .prepare(
      `SELECT c.seq, c.title, r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
       WHERE c.book_id = ? AND c.seq < ? AND c.status = 'committed' ORDER BY c.seq ASC`,
    )
    .all(ch.book_id, ch.seq) as Array<{ seq: number; title: string; body: string }>;
  const est = rows.reduce((s, r) => s + estimateTokens(r.body), 0);
  const checkerCfg = getModelsSettings(db).roles.checker;
  const segBudget = computeFullreadSegmentBudget({
    contextWindow: checkerCfg?.contextWindow ?? 64000,
    maxOutputTokens: checkerCfg?.maxOutputTokens ?? 8192,
    targetTokens: 5000,
  });
  const packed = packChapterSegments(rows, segBudget, 20);
  return {
    chapterCount: rows.length,
    segmentCount: packed.length,
    estInputTokens: est,
  };
}

/**
 * 准备检查所用的不可变快照版本：若工作区已有未快照的修改，则先建一份 author revision。
 */
function ensureSnapshotRevision(db: SqliteDb, chapterId: string): { id: string; body: string } {
  const ws = db
    .prepare(`SELECT base_revision_id, body FROM chapter_workspaces WHERE chapter_id = ?`)
    .get(chapterId) as { base_revision_id: string; body: string } | undefined;
  if (!ws) {
    const rev = db
      .prepare(`SELECT id, body FROM chapter_revisions WHERE chapter_id = ? ORDER BY rev_no DESC LIMIT 1`)
      .get(chapterId) as { id: string; body: string } | undefined;
    if (!rev) throw new AppError('INVALID_STATE', '本章还没有正文，无法运行检查。');
    return rev;
  }
  const baseRev = db
    .prepare(`SELECT id, body FROM chapter_revisions WHERE id = ?`)
    .get(ws.base_revision_id) as { id: string; body: string } | undefined;
  if (baseRev && baseRev.body === ws.body) {
    return baseRev;
  }
  return writeTx(db, () => {
    const saved = insertRevision(db, {
      chapterId, kind: 'author', rawBody: ws.body, parentId: ws.base_revision_id, meta: { checkSnapshot: true },
    });
    upsertWorkspace(db, chapterId, saved.id, saved.body);
    return { id: saved.id, body: saved.body };
  });
}

/**
 * 执行一项独立检查并写入 check_runs + findings。
 */
async function executeSingleCheck(opts: {
  db: SqliteDb;
  gateway: LlmGateway;
  bookId: string;
  chapterId: string;
  seq: number;
  targetChars: number;
  revisionId: string;
  body: string;
  checkId: string;
  jobId: string | null;
  signal: AbortSignal;
}): Promise<void> {
  const { db, gateway, bookId, chapterId, seq, targetChars, revisionId, body, checkId, jobId, signal } = opts;
  const asOf = Math.max(0, seq - 1);
  const lines = body ? body.split('\n') : [];
  const book = db
    .prepare(`SELECT settings_json, style_guide FROM books WHERE id = ?`)
    .get(bookId) as { settings_json: string; style_guide: string };
  const settings = parseBookSettings(book.settings_json);

  try {
    // ── C01 字数容差 ──
    if (checkId === 'C01') {
      const actual = countChars(body);
      const min = Math.floor(targetChars * (1 - settings.charTolerance));
      const max = Math.ceil(targetChars * (1 + settings.charTolerance));
      const findings: CheckFindingInput[] = [];
      if (actual < min || actual > max) {
        findings.push({
          checkId: 'C01',
          category: 'char_count',
          severity: 'info',
          message: `本章当前 ${actual} 字，与目标 ${targetChars} 字（允许 ${min}～${max} 字）有偏差。`,
          quote: '',
          para: null,
          evidence: [],
          suggestion: actual < min ? '如需扩写，可补充关键场景动作或对话。' : '如需精简，可删去重复交代的段落。',
          autofixable: false,
        });
      }
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C02 未处理【待确认：标记 ──
    if (checkId === 'C02') {
      const findings: CheckFindingInput[] = [];
      lines.forEach((line, i) => {
        const matches = line.match(MARKER_RE);
        if (matches) {
          for (const m of matches) {
            findings.push({
              checkId: 'C02',
              category: 'unresolved_marker',
              severity: 'blocker',
              message: `正文中还留有待确认标记「${m}」，定稿前必须处理掉。`,
              quote: m,
              para: i + 1,
              evidence: [],
              suggestion: '在右侧回答该问题，或直接在正文里删掉标记并填入确定内容。',
              autofixable: false,
            });
          }
        }
      });
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C03 退化检查（oh-story 子进程） ──
    if (checkId === 'C03') {
      const res = await runOhStoryScript({ checkId: 'C03', scriptName: 'check-degeneration.js', body });
      if (res.status === 'failed') {
        recordCheckResult(db, {
          chapterId,
          revisionId,
          jobId,
          checkId,
          status: 'failed',
          errorCode: res.errorCode,
          errorMessage: res.errorMessage,
        });
        return;
      }
      recordCheckResult(db, {
        chapterId,
        revisionId,
        jobId,
        checkId,
        status: 'succeeded',
        findings: res.findings.map((f) => ({ ...f, evidence: [] })),
      });
      return;
    }

    // ── C04 AI 句式检查（oh-story 子进程） ──
    if (checkId === 'C04') {
      const res = await runOhStoryScript({ checkId: 'C04', scriptName: 'check-ai-patterns.js', body });
      if (res.status === 'failed') {
        recordCheckResult(db, {
          chapterId,
          revisionId,
          jobId,
          checkId,
          status: 'failed',
          errorCode: res.errorCode,
          errorMessage: res.errorMessage,
        });
        return;
      }
      recordCheckResult(db, {
        chapterId,
        revisionId,
        jobId,
        checkId,
        status: 'succeeded',
        findings: res.findings.map((f) => ({ ...f, evidence: [] })),
      });
      return;
    }

    // ── C05 禁用词与疲劳词 ──
    if (checkId === 'C05') {
      const issues = runForbiddenAndFatigueChecks(body, settings);
      recordCheckResult(db, {
        chapterId,
        revisionId,
        jobId,
        checkId,
        status: 'succeeded',
        findings: issues.map((iss) => ({
          checkId: 'C05',
          ...iss,
          evidence: [],
        })),
      });
      return;
    }

    // ── C06 跨章重复（ainovel-cli stylestat） ──
    if (checkId === 'C06') {
      const prevChapters = db
        .prepare(
          `SELECT r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
           WHERE c.book_id = ? AND c.seq <= ? AND c.status = 'committed' ORDER BY c.seq DESC LIMIT 20`,
        )
        .all(bookId, asOf) as Array<{ body: string }>;
      if (prevChapters.length < 5) {
        recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'skipped' });
        return;
      }
      const stopEntities = queryEntities(db, bookId, asOf).map((e) => e.name);
      const stats = computeStyleStats(
        [...prevChapters.reverse().map((r) => r.body), body],
        stopEntities,
      );
      const findings: CheckFindingInput[] = [];
      if (stats) {
        for (const rs of stats.repeatedSentences) {
          findings.push({
            checkId: 'C06',
            category: 'repeated_sentence',
            severity: 'warning',
            message: `这句话已在 ${rs.chapters} 章中逐字重复出现：「${rs.text}」`,
            quote: rs.text.replace(/…$/, ''),
            para: null,
            evidence: [],
            suggestion: '换一种表达方式，避免跨章复读。',
            autofixable: false,
          });
        }
        if (stats.topPhrases.length > 0) {
          findings.push({
            checkId: 'C06',
            category: 'high_freq_phrase',
            severity: 'info',
            message: `近 20 章高频短语：${stats.topPhrases.slice(0, 5).map((p) => `「${p.text}」${p.count}次`).join('、')}`,
            quote: '',
            para: null,
            evidence: [],
            suggestion: '写后续章节时留意减少这些口头禅。',
            autofixable: false,
          });
        }
      }
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C07 前文说法核对（防幻觉核心，9.3） ──
    if (checkId === 'C07') {
      const claims = await reviewClaims(opts);
      const findings: CheckFindingInput[] = [];
      for (const { claim, verdict, explanation, fix, evidence, id } of claims) {
        if (verdict === 'supported') continue;
        const conflict = verdict === 'contradicted';
        findings.push({
          checkId, claimId: id, category: conflict ? 'claim_contradicted' : 'claim_not_found',
          severity: conflict ? 'blocker' : 'warning',
          message: (conflict ? '与前文冲突：' : '前文待核实：') + explanation,
          quote: claim.at.quote, para: claim.at.para, evidence,
          suggestion: conflict ? (fix || '修改本段以与前文一致，或点击「有意为之」说明理由。') : '请确认这是新设定还是写错了。',
          autofixable: conflict,
        });
      }
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings, claims });
      return;
    }

    // ── C08 状态 / 时间 / 空间 / 物品 / 数量 / 关系 ──
    if (checkId === 'C08') {
      const entities = queryEntities(db, bookId, asOf);
      const entMap = new Map(entities.map((e) => [e.id, e]));
      const states = queryStatesAuthor(db, bookId, asOf);
      const rels = queryRelationsAuthor(db, bookId, asOf);
      const sources = new Map<string, { sourceType: 'event' | 'revision'; sourceId: string; seq: number; para: number | null; text: string }>();
      const packetLines: string[] = [];
      // 同稿 S1 对应第 1 段。账本编号从全文之后开始，避免两种编号错位。
      let sIdx = lines.length + 1;
      for (const s of states) {
        const label = `S${sIdx++}`;
        const sub = s.subject_key ? entMap.get(s.subject_key)?.name ?? '' : '';
        const text = `第 ${s.seq} 章状态：${sub} ${s.attribute ?? ''}${s.slot ? `（${s.slot}）` : ''} = ${s.value_text ?? s.value_num ?? ''}（${s.summary}；原文：${s.evidence_quote}）`;
        sources.set(label, { sourceType: 'event', sourceId: s.id, seq: s.seq, para: s.evidence_para, text });
        packetLines.push(`[${label}] ${text}`);
      }
      for (const r of rels) {
        const label = `S${sIdx++}`;
        const text = `第 ${r.seq} 章关系：${r.summary}（原文：${r.evidence_quote}）`;
        sources.set(label, { sourceType: 'event', sourceId: r.id, seq: r.seq, para: r.evidence_para, text });
        packetLines.push(`[${label}] ${text}`);
      }
      // 同章两处明确冲突也要能给出两份逐字引文，不需靠牵强的前文记录凑证据。
      const draft = lines.map((line, i) => {
        const label = `S${i+1}`;
        sources.set(label, { sourceType: 'revision', sourceId: revisionId, seq, para: i + 1, text: line });
        return `[${i + 1}][${label}] ${line}`;
      }).join('\n');
      const out = await gateway.callObject({
        role: 'checker',
        promptId: 'check_state',
        vars: { checker_packet: packetLines.join('\n') || '暂无前文状态。', draft },
        schema: LlmContinuityIssues,
        signal,
        jobId,
        bookId,
      });
      const findings = verifyAndMapContinuityIssues('C08', out, body, sources);
      // 明确互斥却只引了自己时，单独要求从更早段落找证据。不能用同一段自证冲突。
      const unresolved = out.issues.filter(issue => issue.certainty === 'certain' && issue.source &&
        issue.at.para > 1 && issue.at.para <= lines.length &&
        issue.source.source === 'S' + issue.at.para &&
        !findings.some(f => f.para === issue.at.para && f.category === issue.category) &&
        !nonAssertion(lines[issue.at.para-1]!, issue.at.quote));
      if (unresolved.length) {
        const targets = new Set(unresolved.map(issue => issue.at.para));
        const focus = unresolved.map(i => '第' + i.at.para + '段：' + i.at.quote).join('\n');
        const retried = await gateway.callObject({
          role: 'checker', promptId: 'check_state', schema: LlmContinuityIssues, signal, jobId, bookId,
          vars: {
            checker_packet: '只检查这些段落的同章矛盾。只引用目标之前的另一段；不能引用自己。没有反例就不报。\n' + focus,
            draft,
          },
        });
        findings.push(...verifyAndMapContinuityIssues('C08', retried, body, sources)
          .filter(f => f.para && targets.has(f.para) && f.evidence[0]?.sourceType === 'revision'));
      }
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C09 知情范围与泄密 ──
    if (checkId === 'C09') {
      const chRow = db.prepare(`SELECT confirmed_outline_id FROM chapters WHERE id = ?`).get(chapterId) as { confirmed_outline_id: string | null };
      let reveals: string[] = [];
      let povs = '按正文判断';
      if (chRow.confirmed_outline_id) {
        const p = db.prepare(`SELECT contract_json FROM outline_proposals WHERE id = ?`).get(chRow.confirmed_outline_id) as { contract_json: string } | undefined;
        if (p) {
          const parsed = ChapterContract.safeParse(JSON.parse(p.contract_json));
          if (parsed.success) {
            reveals = parsed.data.reveals;
            povs = parsed.data.scenes.map((s) => `${s.idx}: ${s.pov.as || s.pov.entity}`).join('；');
          }
        }
      }
      const km = queryKnowledgeMatrix(db, bookId, asOf, 'author', reveals);
      const sources = new Map<string, { sourceType: 'proposition'; sourceId: string; seq: number | null; para: number | null; text: string }>();
      let sIdx = 1;
      const knowledgeLines = km.rows.map((row) => {
        const label = `S${sIdx++}`;
        const parts = km.characters.map((ch) => `${ch.name}：${formatStanceLabel(row.holders[ch.id]?.stance ?? 'unknown', 'author')}`);
        const text = `${row.proposition.code}「${row.proposition.text}」— ${parts.join('，')}，读者：${formatStanceLabel(row.reader.stance, 'author')}`;
        sources.set(label, { sourceType: 'proposition', sourceId: row.proposition.id, seq: row.proposition.created_seq, para: null, text });
        return `[${label}] ${text}`;
      });
      const secretsText = km.rows
        .filter((r) => r.proposition.is_secret === 1)
        .map((r) => `${r.proposition.code}：${r.proposition.text}`)
        .join('\n');

      const out = await gateway.callObject({
        role: 'checker',
        promptId: 'check_knowledge',
        vars: {
          knowledge: knowledgeLines.join('\n') || '暂无知情记录',
          secrets: secretsText || '无',
          reveals: reveals.join('、') || '本章无揭秘计划',
          povs,
          draft: numberParagraphs(body),
        },
        schema: LlmContinuityIssues,
        signal,
        jobId,
        bookId,
      });
      const findings = verifyAndMapContinuityIssues('C09', out, body, sources);
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C10 世界规则与境界 ──
    if (checkId === 'C10') {
      const rules = queryWorldRules(db, bookId, asOf, 'author');
      const powers = queryPowerLevels(db, bookId, asOf);
      const sources = new Map<string, { sourceType: 'rule'; sourceId: string; seq: number | null; para: number | null; text: string }>();
      let sIdx = 1;
      const ruleLines = rules.map((r) => {
        const label = `S${sIdx++}`;
        const text = `${r.code}：${r.current_text}${r.boundary ? `（边界：${r.boundary}）` : ''}${r.cost ? `（代价：${r.cost}）` : ''}`;
        sources.set(label, { sourceType: 'rule', sourceId: r.id, seq: r.created_seq, para: null, text });
        return `[${label}] ${text}`;
      });
      const out = await gateway.callObject({
        role: 'checker',
        promptId: 'check_rules',
        vars: {
          rules: ruleLines.join('\n') || '暂无规则',
          powers: powers.map((p) => `${p.rank}. ${p.name}（${p.meaning}）`).join('\n') || '暂无境界表',
          draft: numberParagraphs(body),
        },
        schema: LlmContinuityIssues,
        signal,
        jobId,
        bookId,
      });
      const findings = verifyAndMapContinuityIssues('C10', out, body, sources);
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C11 细纲完成度 ──
    if (checkId === 'C11') {
      const chRow = db.prepare(`SELECT confirmed_outline_id FROM chapters WHERE id = ?`).get(chapterId) as { confirmed_outline_id: string | null };
      if (!chRow.confirmed_outline_id) {
        recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'skipped' });
        return;
      }
      const pRow = db.prepare(`SELECT contract_json FROM outline_proposals WHERE id = ?`).get(chRow.confirmed_outline_id) as { contract_json: string };
      const out = await gateway.callObject({
        role: 'checker',
        promptId: 'check_contract',
        vars: { contract: pRow.contract_json, draft: numberParagraphs(body) },
        schema: LlmContinuityIssues,
        signal,
        jobId,
        bookId,
      });
      const findings: CheckFindingInput[] = out.issues
        .filter((i) => !i.at.quote || quoteExistsInText(i.at.quote, body))
        .map((i) => ({
          checkId: 'C11',
          category: 'contract',
          severity: 'warning',
          message: i.message,
          quote: i.at.quote,
          para: i.at.para,
          evidence: [],
          suggestion: i.fix || '由你决定是否补写这段情节。',
          autofixable: false,
        }));
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C12 陌生读者（仅看近 2 章摘要与草稿，不参加自动修改） ──
    if (checkId === 'C12') {
      const digests = db
        .prepare(`SELECT d.seq, d.digest_json FROM chapter_digests d JOIN chapters c ON c.id = d.chapter_id WHERE c.book_id = ? AND d.seq <= ? ORDER BY d.seq DESC LIMIT 2`)
        .all(bookId, asOf) as Array<{ seq: number; digest_json: string }>;
      const recap = digests
        .reverse()
        .map((d) => {
          try {
            return `第 ${d.seq} 章：${(JSON.parse(d.digest_json) as { summary?: string }).summary ?? ''}`;
          } catch {
            return '';
          }
        })
        .filter(Boolean)
        .join('\n');
      const out = await gateway.callObject({
        role: 'reader',
        promptId: 'blind_reader',
        vars: { reader_recap: recap || '这是故事开篇。', draft: numberParagraphs(body) },
        schema: LlmReaderReport,
        signal,
        jobId,
        bookId,
      });
      const findings: CheckFindingInput[] = [];
      for (const item of out.confused) {
        if (!quoteExistsInText(item.at.quote, body)) continue;
        findings.push({
          checkId: 'C12',
          category: 'reader_confused',
          severity: 'info',
          message: `陌生读者反馈·看不懂：${item.note}`,
          quote: item.at.quote,
          para: item.at.para,
          evidence: [],
          suggestion: '如确实影响理解，可补半句交代。',
          autofixable: false,
        });
      }
      for (const item of out.skimmed) {
        if (!quoteExistsInText(item.at.quote, body)) continue;
        findings.push({
          checkId: 'C12',
          category: 'reader_skimmed',
          severity: 'info',
          message: `陌生读者反馈·想跳过：${item.note}`,
          quote: item.at.quote,
          para: item.at.para,
          evidence: [],
          suggestion: '',
          autofixable: false,
        });
      }
      for (const item of out.guessed) {
        if (!quoteExistsInText(item.at.quote, body)) continue;
        findings.push({
          checkId: 'C12',
          category: 'reader_guessed',
          severity: 'info',
          message: `陌生读者反馈·猜到了：${item.note}`,
          quote: item.at.quote,
          para: item.at.para,
          evidence: [],
          suggestion: '',
          autofixable: false,
        });
      }
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    // ── C13 全书分段精读核对 ──
    if (checkId === 'C13') {
      const priorChapters = db
        .prepare(
          `SELECT c.seq, c.title, r.body FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
           WHERE c.book_id = ? AND c.seq < ? AND c.status = 'committed' ORDER BY c.seq ASC`,
        )
        .all(bookId, seq) as Array<{ seq: number; title: string; body: string }>;
      if (priorChapters.length === 0) {
        recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'skipped' });
        return;
      }
      const targetStr = numberParagraphs(body);
      const checkerCfg = getModelsSettings(db).roles.checker;
      const segBudget = computeFullreadSegmentBudget({
        contextWindow: checkerCfg?.contextWindow ?? 64000,
        maxOutputTokens: checkerCfg?.maxOutputTokens ?? 8192,
        targetTokens: estimateTokens(targetStr),
      });
      const packedSegments = packChapterSegments(priorChapters, segBudget, 20);
      const findings: CheckFindingInput[] = [];
      for (const packed of packedSegments) {
        const seg = packed.chapters;
        const segFrom = seg[0]!.seq;
        const segTo = seg[seg.length - 1]!.seq;
        const out = await gateway.callObject({
          role: 'checker',
          promptId: 'segment_read',
          vars: {
            target: targetStr,
            seq_from: String(segFrom),
            seq_to: String(segTo),
            segment: packed.rendered,
          },
          schema: LlmSegmentRead,
          signal,
          jobId,
          bookId,
        });
        for (const cf of out.conflicts) {
          const targetCh = seg.find((c) => c.seq === cf.seq);
          if (!targetCh) continue;
          const oldPara = locateQuote(targetCh.body.split('\n'), cf.at.quote, cf.at.para);
          const para = locateQuote(lines, cf.withText);
          if (!oldPara || !para) continue;
          const sev = cf.certainty === 'certain' ? 'blocker' : cf.certainty === 'likely' ? 'warning' : 'info';
          findings.push({
            checkId: 'C13',
            category: 'fullread_conflict',
            severity: sev,
            message: `全书精读发现与第 ${cf.seq} 章冲突：${cf.why}`,
            quote: cf.withText,
            para,
            evidence: [{ sourceType: 'revision', sourceId: `seq:${cf.seq}`, seq: cf.seq, para: oldPara, quote: cf.at.quote }],
            suggestion: '请对照前文确认是否需要修改。',
            autofixable: false,
          });
        }
      }
      recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'succeeded', findings });
      return;
    }

    recordCheckResult(db, { chapterId, revisionId, jobId, checkId, status: 'skipped' });
  } catch (err) {
    recordCheckResult(db, {
      chapterId,
      revisionId,
      jobId,
      checkId,
      status: 'failed',
      errorCode: err instanceof AppError ? err.code : 'INTERNAL',
      errorMessage: err instanceof Error ? err.message : '检查未完成，请稍后重试。',
    });
  }
}

/**
 * C08～C10 程序硬校验：草稿引文与材料引文必须两处都逐字存在，任一不存在直接丢弃！
 */
function verifyAndMapContinuityIssues(
  checkId: 'C08' | 'C09' | 'C10',
  out: { issues: Array<{ category: string; at: { para: number; quote: string }; source: { source: string; quote: string } | null; message: string; certainty: 'certain' | 'likely' | 'unsure'; fix: string }> },
  draftBody: string,
  sources: Map<string, { sourceType: 'event' | 'revision' | 'proposition' | 'rule'; sourceId: string; seq: number | null; para: number | null; text: string }>,
): CheckFindingInput[] {
  const results: CheckFindingInput[] = [];
  const lines = draftBody.split('\n');
  for (const iss of out.issues) {
    const para = locateQuote(lines, iss.at.quote, iss.at.para);
    if (!para) continue;
    if (!iss.source) {
      continue; // C08~C10 必须带前文依据
    }
    let src = sources.get(iss.source.source);
    if (checkId === 'C08' && iss.source.quote.trim().length >= 6 &&
        (!src || !src.text.includes(iss.source.quote))) {
      // 部分模型把段号当成了来源号。只有同稿唯一且更早的逐字原句才能校正。
      const quote = iss.source.quote;
      const matches = [...sources.values()].filter(x => x.sourceType === 'revision' && x.text.includes(quote));
      if (matches.length === 1 && (matches[0]!.para ?? Infinity) < para) src = matches[0];
    }
    if (!src || !iss.source.quote.trim() || !src.text.includes(iss.source.quote)) continue;
    // 问句不能证明状态，却可能暴露秘密。C09 不走状态过滤。
    if (checkId === 'C08') {
      if (nonAssertion(lines[para - 1]!, iss.at.quote)) continue;
      if (iss.certainty !== 'certain' && /(?:没有说明|未说明|未提及|并不矛盾|与.{1,18}一致[，；。]|无(?:法|从)判[定断])/u.test(iss.message)
          && !/(?:缺少交接|交接不明|下落不明|无法同时|互斥|同一时刻)/u.test(iss.message)) continue;
      if (src.sourceType === 'revision' &&
          (src.para! >= para || nonAssertion(src.text, iss.source.quote))) continue;
    }
    const severity = iss.certainty === 'certain' ? 'blocker' : iss.certainty === 'likely' ? 'warning' : 'info';
    results.push({
      checkId,
      category: iss.category,
      severity,
      message: iss.message,
      quote: iss.at.quote,
      para,
      evidence: [
        {
          sourceType: src.sourceType,
          sourceId: src.sourceId,
          seq: src.seq,
          para: src.para,
          quote: iss.source.quote,
        },
      ],
      suggestion: iss.fix,
      autofixable: iss.certainty === 'certain',
    });
  }
  return results;
}

/**
 * 查证正文中的【待确认：…】标记（8.5 第 9 步）：
 * 能查到就改写该段存 autofix 版本；查不到就保留标记并建立 draft_marker 问题。
 */
async function resolveDraftMarkers(
  db: SqliteDb,
  gateway: LlmGateway,
  bookId: string,
  chapterId: string,
  seq: number,
  revision: { id: string; body: string },
  jobId: string,
  signal: AbortSignal,
): Promise<{ id: string; body: string }> {
  const asOf = Math.max(0, seq - 1);
  const lines = revision.body.split('\n');
  let changed = false;

  // 自动关闭已不存在于工作区的旧标记问题
  const openMarkerQs = db
    .prepare(`SELECT id, marker_text FROM questions WHERE chapter_id = ? AND source = 'draft_marker' AND status = 'open'`)
    .all(chapterId) as Array<{ id: string; marker_text: string }>;
  for (const mq of openMarkerQs) {
    if (mq.marker_text && !revision.body.includes(mq.marker_text)) {
      writeTx(db, () => {
        db.prepare(`UPDATE questions SET status = 'answered', answer = '正文中已移除该标记' WHERE id = ?`).run(mq.id);
      });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const matches = line.match(MARKER_RE);
    if (!matches) continue;
    for (const marker of matches) {
      const term = marker.replace(/^【待确认[：:]/, '').replace(/】$/, '').trim();
      const hits = await searchBookMemory({ db, bookId, queries: [term], asOf, view: 'author', limit: 4 });
      const evLines = [
        ...hits.events.map((e, idx) => `[S${idx + 1}] ${e.summary}`),
        ...hits.chunks.map((c, idx) => `[S${hits.events.length + idx + 1}] 第 ${c.seq} 章：${c.expandedBody || c.body}`),
      ];
      if (evLines.length === 0) {
        insertMarkerQuestion(db, chapterId, revision.id, i + 1, marker, `正文里需要确认：${term}`);
        continue;
      }
      const res = await gateway.callObject({
        role: 'checker',
        promptId: 'resolve_marker',
        vars: { paragraph: line, evidence: evLines.join('\n') },
        schema: LlmMarkerResolution,
        signal,
        jobId,
        bookId,
      });
      if (res.resolved && res.newParagraph.trim() && !res.newParagraph.includes('【待确认')) {
        lines[i] = res.newParagraph.trim();
        changed = true;
      } else {
        insertMarkerQuestion(db, chapterId, revision.id, i + 1, marker, res.question || `请确认：${term}`, res.options);
      }
    }
  }

  if (!changed) return revision;
  const newBody = lines.join('\n');
  return writeTx(db, () => {
    const saved = insertRevision(db, { chapterId, kind: 'autofix', parentId: revision.id, rawBody: newBody, meta: { markerResolved: true } });
    const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(chapterId) as { body: string } | undefined;
    if (ws && ws.body === revision.body) {
      upsertWorkspace(db, chapterId, saved.id, saved.body);
    }
    return { id: saved.id, body: saved.body };
  });
}

function insertMarkerQuestion(
  db: SqliteDb,
  chapterId: string,
  revisionId: string,
  para: number,
  markerText: string,
  question: string,
  options: string[] = [],
): void {
  const exists = db
    .prepare(`SELECT 1 AS hit FROM questions WHERE chapter_id = ? AND source = 'draft_marker' AND marker_text = ? AND status = 'open'`)
    .get(chapterId, markerText);
  if (exists) return;
  writeTx(db, () => {
    db.prepare(
      `INSERT INTO questions (id, chapter_id, source, revision_id, para, marker_text, question, why, options_json, is_blocking, status, answer, created_at)
       VALUES (?, ?, 'draft_marker', ?, ?, ?, ?, '写作时不确定前文，留了待确认标记', ?, 1, 'open', '', ?)`,
    ).run(defaultUlid.next(), chapterId, revisionId, para, markerText, question, JSON.stringify(options), systemClock.nowIso());
  });
}

/**
 * 注册 `check_chapter` 与 `autofix_chapter` 任务。
 */
export function registerCheckAndAutofixJobs(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  // ── check_chapter ──
  jobs.register('check_chapter', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, target_chars, is_key FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number; target_chars: number; is_key: number };

    let snap = ensureSnapshotRevision(db, chId);
    const autoAfterDraft = Boolean(ctx.job.params.autoAfterDraft);

    const modelRoles = getModelsSettings(db).roles;
    const storedProviders = listStoredProviders(db);
    const checkerProvider = modelRoles.checker
      ? storedProviders.find((p) => p.id === modelRoles.checker?.providerId) ?? null
      : null;
    const writerProvider = modelRoles.writer
      ? storedProviders.find((p) => p.id === modelRoles.writer?.providerId) ?? null
      : null;
    const isBridgeAutoCheck = autoAfterDraft && checkerProvider?.type === 'agent-bridge';
    const isBridgeWriter = writerProvider?.type === 'agent-bridge';

    // 第 0 步：处理待确认标记（桌面 Agent 接力写后自动检查不触发额外 AI 接力单，交由 C02 提示作者）
    if (!isBridgeAutoCheck) {
      ctx.emitProgress('resolve_marker', '核对正文里的待确认标记', 0, 1);
      snap = await resolveDraftMarkers(db, gateway, ch.book_id, chId, ch.seq, snap, ctx.job.id, ctx.signal);
    }

    const requested = Array.isArray(ctx.job.params.checks)
      ? (ctx.job.params.checks as string[])
      : isBridgeAutoCheck
        ? ['C01', 'C02', 'C03', 'C04', 'C05']
        : [
            'C01',
            'C02',
            'C03',
            'C04',
            'C05',
            'C06',
            'C07',
            'C08',
            'C09',
            'C10',
            'C11',
            'C12',
            ...(ch.is_key === 1 ? ['C13'] : []),
          ];

    for (let i = 0; i < requested.length; i++) {
      if (ctx.signal.aborted) throw new AppError('INTERNAL', '检查已取消。');
      const cid = requested[i]!;
      ctx.emitProgress(cid, `正在执行检查 ${cid}（${i + 1}/${requested.length}）`, i, requested.length);
      await executeSingleCheck({
        db,
        gateway,
        bookId: ch.book_id,
        chapterId: chId,
        seq: ch.seq,
        targetChars: ch.target_chars,
        revisionId: snap.id,
        body: snap.body,
        checkId: cid,
        jobId: ctx.job.id,
        signal: ctx.signal,
      });
    }

    // 仅紧接 AI 写作之后的那次检查才自动运行 autofix_chapter（桌面 Agent 接力模式下避免自动弹出修补接力单）
    if (autoAfterDraft && !isBridgeAutoCheck && !isBridgeWriter) {
      const fixableCount = (
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM findings WHERE chapter_id = ? AND status = 'open' AND autofixable = 1`)
          .get(chId) as { cnt: number }
      ).cnt;
      if (fixableCount > 0) {
        ctx.scheduleAfterSuccess(() => {
          try {
            jobs.enqueue({
              bookId: ch.book_id,
              chapterId: chId,
              type: 'autofix_chapter',
              params: { baseRevisionId: snap.id },
              autoStart: true,
            });
          } catch {
            // 忽略调度冲突
          }
        });
      }
    }
  });

  // ── autofix_chapter (9.6 局部自动修改与防覆盖护栏) ──
  jobs.register('autofix_chapter', async (ctx) => {
    const db = getDb();
    const chId = ctx.job.chapterId;
    if (!chId) throw new AppError('VALIDATION', '缺少章节 ID。');

    const ch = db
      .prepare(`SELECT id, book_id, seq, target_chars FROM chapters WHERE id = ?`)
      .get(chId) as { id: string; book_id: string; seq: number; target_chars: number };
    const book = db
      .prepare(`SELECT settings_json, style_guide FROM books WHERE id = ?`)
      .get(ch.book_id) as { settings_json: string; style_guide: string };
    const settings = parseBookSettings(book.settings_json);
    const maxRounds = settings.autofixMaxRounds;
    if (maxRounds <= 0) return;

    const initialBaseId = String(ctx.job.params.baseRevisionId ?? '');
    let baseRev = (
      initialBaseId
        ? db.prepare(`SELECT id, body FROM chapter_revisions WHERE id = ? AND chapter_id = ?`).get(initialBaseId, chId)
        : db.prepare(`SELECT id, body FROM chapter_revisions WHERE chapter_id = ? ORDER BY rev_no DESC LIMIT 1`).get(chId)
    ) as { id: string; body: string } | undefined;
    if (!baseRev) return;

    for (let round = 1; round <= maxRounds; round++) {
      if (ctx.signal.aborted) break;
      const openFixable = db
        .prepare(
          `SELECT * FROM findings WHERE chapter_id = ? AND status = 'open' AND autofixable = 1 AND para IS NOT NULL`,
        )
        .all(chId) as Array<{
        id: string;
        check_id: string;
        category: string;
        message: string;
        quote: string;
        para: number;
        evidence_json: string;
      }>;
      if (openFixable.length === 0) break;

      ctx.emitProgress('autofix', `第 ${round} 轮自动修复（共 ${openFixable.length} 处）`, round - 1, maxRounds);

      const allowedParas = Array.from(new Set(openFixable.map((f) => f.para)));
      const allowedSet = new Set(allowedParas);
      const lines = baseRev.body.split('\n');
      const dupParas = new Set(
        openFixable.filter((f) => f.check_id === 'C03' && f.category === 'verbatim-repeat').map((f) => f.para),
      );

      const contextParas = new Set<number>();
      for (const p of allowedParas) {
        for (let k = Math.max(1, p - 2); k <= Math.min(lines.length, p + 2); k++) {
          contextParas.add(k);
        }
      }

      const patchOut = await gateway.callObject({
        role: 'writer',
        promptId: 'patch',
        vars: {
          findings: openFixable
            .map((f, i) => `[${i}] 第 ${f.para} 段（${f.check_id}）：${f.message} 引文「${f.quote}」`)
            .join('\n'),
          evidence: openFixable.map((f, i) => `[${i}] ${f.evidence_json}`).join('\n'),
          allowed_paras: allowedParas.join(', '),
          context_paras: Array.from(contextParas)
            .sort((a, b) => a - b)
            .map((p) => `[${p}] ${lines[p - 1] ?? ''}`)
            .join('\n'),
          style: book.style_guide || '自然流畅',
        },
        schema: LlmPatches,
        signal: ctx.signal,
        jobId: ctx.job.id,
        bookId: ch.book_id,
      });

      const nextLines = [...lines];
      let totalChangedChars = 0;
      let appliedAny = false;

      for (const patch of patchOut.patches) {
        // 铁律：非目标段落的修改一律忽略！
        if (!allowedSet.has(patch.para)) continue;
        const idx = patch.para - 1;
        if (idx < 0 || idx >= nextLines.length) continue;
        const oldText = nextLines[idx]!;
        const newText = patch.newText.trim();
        const oldLen = Math.max(1, Array.from(oldText).length);
        const newLen = Array.from(newText).length;
        const diffRatio = Math.abs(newLen - oldLen) / oldLen;
        // 铁律：单段长度变化超 60% 拒绝（C03 删除重复段除外）
        if (diffRatio > 0.6 && !(dupParas.has(patch.para) && newText === '')) continue;

        totalChangedChars += Math.abs(newLen - oldLen) + (oldText === newText ? 0 : Math.min(oldLen, newLen));
        nextLines[idx] = newText;
        appliedAny = true;
      }

      if (!appliedAny) break;
      const totalChars = Math.max(1, Array.from(baseRev.body).length);
      // 铁律：全章改动总量超 25% 拒绝整次修改
      if (totalChangedChars / totalChars > 0.25) break;

      const candidateBody = nextLines.filter((l) => l !== '').join('\n');
      const prevBody = baseRev.body;
      const saved = writeTx(db, () => {
        const rev = insertRevision(db, {
          chapterId: chId,
          kind: 'autofix',
          parentId: baseRev!.id,
          rawBody: candidateBody,
          meta: { round, jobId: ctx.job.id },
        });
        // 铁律：只有工作区仍与底稿完全一致才写入工作区，绝不覆盖作者修改！
        const ws = db.prepare(`SELECT body FROM chapter_workspaces WHERE chapter_id = ?`).get(chId) as { body: string } | undefined;
        if (ws && ws.body === prevBody) {
          upsertWorkspace(db, chId, rev.id, rev.body);
        }
        return rev;
      });
      baseRev = { id: saved.id, body: saved.body };

      // 仅重查涉及到的检查项
      const affectedChecks = Array.from(new Set(openFixable.map((f) => f.check_id)));
      for (const cid of affectedChecks) {
        await executeSingleCheck({
          db,
          gateway,
          bookId: ch.book_id,
          chapterId: chId,
          seq: ch.seq,
          targetChars: ch.target_chars,
          revisionId: saved.id,
          body: saved.body,
          checkId: cid,
          jobId: ctx.job.id,
          signal: ctx.signal,
        });
      }

      const afterCount = (
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM findings WHERE chapter_id = ? AND status = 'open' AND autofixable = 1`)
          .get(chId) as { cnt: number }
      ).cnt;
      if (afterCount >= openFixable.length) {
        break; // 问题数未减少，提前停止
      }
    }

    // 防止未使用的 crypto 警告
    void crypto;
  });
}
