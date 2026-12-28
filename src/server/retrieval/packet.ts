import type { ChapterContract } from '../../shared/contracts.js';
import { defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { estimateTokens } from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { parseBookSettings } from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import {
  queryAttributeDefs,
  queryEntities,
  queryKnowledgeMatrix,
  queryPlotlines,
  queryPropositions,
  queryRelationsAuthor,
  queryRelationsWriter,
  queryResources,
  querySecretContext,
  queryStatesAuthor,
  queryStatesWriter,
  queryThreads,
  queryWorldRules,
  type MemoryView,
} from '../memory/queries.js';
import {
  assertNoSecretLeak,
  formatStanceLabel,
  formatTruthLabel,
  toWriterEntity,
  toWriterView,
} from '../memory/visibility.js';
import { searchBookMemory } from './hybrid.js';

export interface PacketItemInput {
  section: string;
  sourceType:
    | 'event'
    | 'chunk'
    | 'digest'
    | 'wiki'
    | 'thread'
    | 'rule'
    | 'proposition'
    | 'entity'
    | 'outline'
    | 'sample'
    | 'preference'
    | 'answer'
    | 'revision';
  sourceId: string;
  body: string;
  reason: string;
  essential?: boolean;
  manual?: boolean;
}

export interface PacketAdjustments {
  excludeSourceIds?: string[];
  addEntityIds?: string[];
  addQueries?: string[];
}

export interface BuildPacketOptions {
  chapterId: string;
  purpose: 'planner' | 'writer' | 'checker';
  view: MemoryView;
  asOf: number;
  contract?: ChapterContract | null;
  extraEntityIds?: string[];
  extraThreadCodes?: string[];
  extraPropCodes?: string[];
  extraQueries?: string[];
  extraSafeFragments?: Array<{ sourceId: string; seq: number; body: string; reason: string }>;
  adjustments?: PacketAdjustments;
  /** 仅本次替换书风，仍按作者在本次面板里的选择保留写作习惯。 */
  omitBookStyle?: boolean;
  budgetTokensOverride?: number;
  /** 预览和局部写作不得污染稍后整章起草使用的材料。 */
  persist?: boolean;
  manualItems?: Array<PacketItemInput & { seq?: number }>;
  clock?: Clock;
  ids?: IdGenerator;
}

export interface BuiltPacket {
  packetId: string;
  rendered: string;
  estTokens: number;
  budgetTokens: number;
  items: Array<PacketItemInput & { ord: number; tokens: number }>;
  dropped: Array<{ section: string; sourceType: string; sourceId: string; reason: string; preview: string }>;
}

/**
 * 组装上下文材料包（严格遵循设计文档 7.6 & 7.7 节）：
 * - 按 9 个固定顺序分段装填，前缀稳定以利提示词缓存
 * - 第 5（种子事实）、第 8（作者补充问答）、第 9（上章结尾约 1,200 字）为必选内容：
 *   放不下总预算时抛 VALIDATION 并明确提示调高预算，绝不静默丢弃
 * - 非必选溢出条目全部写入 context_packets.dropped_json
 * - writer 视图落库前执行 assertNoSecretLeak 兜底防泄密校验
 */
export async function buildPacket(
  db: SqliteDb,
  opts: BuildPacketOptions,
): Promise<BuiltPacket> {
  const clock = opts.clock ?? systemClock;
  const ids = opts.ids ?? defaultUlid;

  const chRow = db
    .prepare(`SELECT id, book_id, seq, unit_id, title, beat FROM chapters WHERE id = ?`)
    .get(opts.chapterId) as
    | { id: string; book_id: string; seq: number; unit_id: string; title: string; beat: string }
    | undefined;
  if (!chRow) throw new AppError('NOT_FOUND', '找不到这一章。');

  const bookRow = db
    .prepare(`SELECT id, title, premise, synopsis, ending_direction, style_guide, settings_json FROM books WHERE id = ?`)
    .get(chRow.book_id) as {
    id: string;
    title: string;
    premise: string;
    synopsis: string;
    ending_direction: string;
    style_guide: string;
    settings_json: string;
  };
  const settings = parseBookSettings(bookRow.settings_json);
  const totalBudget =
    opts.budgetTokensOverride ??
    (opts.purpose === 'writer' ? settings.writerPacketTokens : settings.plannerPacketTokens);

  const excludeSet = new Set(opts.adjustments?.excludeSourceIds ?? []);
  const reveals = opts.contract?.reveals ?? [];
  const asOf = opts.asOf;

  const entities = queryEntities(db, chRow.book_id, asOf);
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const entityByCode = new Map(entities.map((e) => [e.code, e]));
  const props = queryPropositions(db, chRow.book_id, asOf);
  const propCodeById = new Map(props.map((p) => [p.id, p.code]));
  const attrDefs = queryAttributeDefs(db, chRow.book_id, asOf);
  const attrLabels = new Map(attrDefs.map((a) => [a.key, a.label]));
  const secretCtx = querySecretContext(db, chRow.book_id, asOf, reveals);
  const allThreads = queryThreads(db, chRow.book_id, asOf);
  const threadByCode = new Map(allThreads.map((t) => [t.code, t]));
  const plotlines = queryPlotlines(db, chRow.book_id, asOf);

  // ── 1. 收集种子实体与隐藏马甲映射 ──
  const seedEntityIds = new Set<string>(opts.extraEntityIds ?? []);
  const hiddenOnlyEntityIds = new Set<string>();
  for (const id of opts.adjustments?.addEntityIds ?? []) {
    if (entityMap.has(id)) seedEntityIds.add(id);
  }
  if (opts.contract) {
    for (const code of opts.contract.entities) {
      const e = entityByCode.get(code);
      if (e) seedEntityIds.add(e.id);
    }
    const namedNormally = new Set<string>();
    const namedMasked = new Set<string>();
    for (const sc of opts.contract.scenes) {
      for (const cast of [sc.pov, ...sc.characters]) {
        if (cast.entity.startsWith('new:')) continue;
        const e = entityByCode.get(cast.entity);
        if (!e) continue;
        seedEntityIds.add(e.id);
        const surf = cast.as.trim();
        if (surf && secretCtx.unrevealedAliases.some((u) => u.entityId === e.id && u.alias === surf)) {
          namedMasked.add(e.id);
        } else {
          namedNormally.add(e.id);
        }
      }
    }
    if (opts.view === 'writer') {
      for (const id of namedMasked) {
        if (!namedNormally.has(id)) hiddenOnlyEntityIds.add(id);
      }
    }
  } else {
    // 无合同时默认把核心与重要人物作为种子
    for (const e of entities) {
      if (e.tier === 'core' || e.tier === 'important') seedEntityIds.add(e.id);
    }
  }

  // ── 2. 构造 9 个固定顺序分区 ──
  const sections: Array<{
    name: string;
    cap: number;
    items: PacketItemInput[];
  }> = [
    { name: '1. 文风、偏好与样例', cap: 3500, items: [] },
    { name: '2. 出场人物与设定', cap: 4000, items: [] },
    { name: '3. 相关世界规则', cap: 1500, items: [] },
    { name: '4. 背景理解（可能有误，细节以‘事实’部分为准）', cap: 3000, items: [] },
    { name: '5. 事实', cap: opts.purpose === 'writer' ? 5000 : 10000, items: [] },
    { name: '6. 相关原文片段', cap: opts.purpose === 'writer' ? 3500 : 6000, items: [] },
    { name: '7. 近章摘要与规划背景', cap: opts.purpose === 'writer' ? 1500 : 8000, items: [] },
    { name: '8. 作者补充', cap: Number.POSITIVE_INFINITY, items: [] },
    { name: '9. 上一章结尾原文', cap: 1800, items: [] },
  ];

  const pushIfAllowed = (secIdx: number, item: PacketItemInput) => {
    if (excludeSet.has(item.sourceId) && !item.essential) return;
    if (!item.body.trim()) return;
    sections[secIdx]!.items.push(item);
  };

  const picked = new Set<number>();
  const pickedFull = new Set<number>();
  for (const item of opts.manualItems ?? []) {
    if (item.seq !== undefined) {
      picked.add(item.seq);
      if (item.sourceType === 'chunk') pickedFull.add(item.seq);
    }
    if (opts.view === 'writer' && secretCtx.unrevealedAliases.some(u =>
      hiddenOnlyEntityIds.has(u.entityId) && item.body.includes(u.entityName))) {
      throw new AppError('VALIDATION', '选中的材料含有当前视角不能使用的真实身份，请改用其他章节或概要。');
    }
    const section = item.sourceType === 'digest' ? 6 : item.sourceType === 'chunk' ? 5 : 7;
    pushIfAllowed(section, { ...item, section: sections[section]!.name, manual: true, essential: true });
  }

  // 第 1 部分：文风说明、生效偏好（最多 20 条）、文风样例（2~3 段）
  if (!opts.omitBookStyle && bookRow.style_guide.trim()) {
    pushIfAllowed(0, {
      section: sections[0]!.name,
      sourceType: 'outline',
      sourceId: `style:${bookRow.id}`,
      body: `文风说明：${bookRow.style_guide.trim()}`,
      reason: '本书文风要求',
    });
  }
  const prefs = db
    .prepare(
      `SELECT id, category, rule FROM preferences
       WHERE book_id = ? AND status = 'active' ORDER BY updated_at DESC LIMIT 20`,
    )
    .all(chRow.book_id) as Array<{ id: string; category: string; rule: string }>;
  for (const p of prefs) {
    pushIfAllowed(0, {
      section: sections[0]!.name,
      sourceType: 'preference',
      sourceId: p.id,
      body: `写作习惯：${p.rule}`,
      reason: '作者已确认的偏好',
    });
  }
  const samples = opts.omitBookStyle ? [] : db
    .prepare(
      `SELECT id, kind, body FROM style_samples
       WHERE book_id = ? AND is_active = 1 ORDER BY created_at DESC LIMIT 3`,
    )
    .all(chRow.book_id) as Array<{ id: string; kind: string; body: string }>;
  for (const s of samples) {
    pushIfAllowed(0, {
      section: sections[0]!.name,
      sourceType: 'sample',
      sourceId: s.id,
      body: `参考文风片段：${s.body}`,
      reason: '本书文风样例',
    });
  }

  // 第 2 部分：出场人物卡
  for (const e of entities) {
    if (!seedEntityIds.has(e.id)) continue;
    if (opts.view === 'writer' && hiddenOnlyEntityIds.has(e.id)) continue;
    if (opts.view === 'writer') {
      const we = toWriterEntity(e, e.aliases, asOf, reveals, propCodeById);
      const parts = [
        `${we.name}（${we.role ?? we.type}）`,
        we.aliases.length > 0 ? `常用称呼：${we.aliases.join('、')}` : '',
        we.description ? `公开描述：${we.description}` : '',
        we.speechHabits.length > 0 ? `说话习惯：${we.speechHabits.join('；')}` : '',
        we.speechSamples.length > 0 ? `对白样例：${we.speechSamples.slice(0, 3).join(' / ')}` : '',
      ].filter(Boolean);
      pushIfAllowed(1, {
        section: sections[1]!.name,
        sourceType: 'entity',
        sourceId: e.id,
        body: parts.join('\n'),
        reason: opts.adjustments?.addEntityIds?.includes(e.id) ? '手选人物或设定 · 仅限写手可见内容' : '本章出场人物/设定（已按写手可见范围过滤）',
        manual: opts.adjustments?.addEntityIds?.includes(e.id),
        essential: opts.adjustments?.addEntityIds?.includes(e.id),
      });
    } else {
      const parts = [
        `${e.code} ${e.name}（${e.tier}）`,
        e.description ? `描述：${e.description}` : '',
        e.secret_notes ? `作者秘密备注：${e.secret_notes}` : '',
      ].filter(Boolean);
      pushIfAllowed(1, {
        section: sections[1]!.name,
        sourceType: 'entity',
        sourceId: e.id,
        body: parts.join('\n'),
        reason: '本章出场人物/设定（作者视图）',
      });
    }
  }

  // 第 3 部分：世界规则
  const rules = queryWorldRules(db, chRow.book_id, asOf, opts.view);
  for (const r of rules) {
    const label = opts.view === 'writer' ? `规则：${r.current_text}` : `${r.code} 规则：${r.current_text}`;
    pushIfAllowed(2, {
      section: sections[2]!.name,
      sourceType: 'rule',
      sourceId: r.id,
      body: `${label}${r.boundary ? `（边界：${r.boundary}）` : ''}${r.cost ? `（代价：${r.cost}）` : ''}`,
      reason: '生效中的世界规则',
    });
  }

  // 第 4 部分：Wiki 背景理解（每个实体取最新卷一节）
  const wikiRows = db
    .prepare(
      `SELECT id, page_key, body_md, seq_to FROM wiki_sections
       WHERE book_id = ? AND view = ? AND seq_to <= ? ORDER BY seq_to DESC`,
    )
    .all(chRow.book_id, opts.view, asOf) as Array<{ id: string; page_key: string; body_md: string; seq_to: number }>;
  const seenWikiKeys = new Set<string>();
  for (const w of wikiRows) {
    if (seenWikiKeys.has(w.page_key)) continue;
    if (opts.view === 'writer' && hiddenOnlyEntityIds.has(w.page_key)) continue;
    if (seedEntityIds.size > 0 && !seedEntityIds.has(w.page_key) && !w.page_key.includes('|')) continue;
    seenWikiKeys.add(w.page_key);
    pushIfAllowed(3, {
      section: sections[3]!.name,
      sourceType: 'wiki',
      sourceId: w.id,
      body: w.body_md,
      reason: `截至第 ${w.seq_to} 章的背景归纳`,
    });
  }

  // 第 5 部分：事实（当前状态、关系、资源、知情边界、伏笔）
  const quotedEvidenceSet = new Set<string>();
  const rawStates =
    opts.view === 'writer'
      ? queryStatesWriter(db, chRow.book_id, asOf)
      : queryStatesAuthor(db, chRow.book_id, asOf);
  const expandedEntityIds = new Set(seedEntityIds);
  for (const s of rawStates) {
    const involvesSeed =
      (s.subject_key && seedEntityIds.has(s.subject_key)) ||
      (s.object_key && seedEntityIds.has(s.object_key));
    if (!involvesSeed) continue;
    if (s.object_key) expandedEntityIds.add(s.object_key);
    if (opts.view === 'writer') {
      const rendered = toWriterView(
        { row: s, entityMap, unrevealedAliases: secretCtx.unrevealedAliases, attrLabels },
        asOf,
        reveals,
      );
      if (!rendered) continue;
      if (s.evidence_quote) quotedEvidenceSet.add(s.evidence_quote);
      pushIfAllowed(4, {
        section: sections[4]!.name,
        sourceType: 'event',
        sourceId: s.id,
        body: rendered.text,
        reason: '与本章出场者直接相关的当前状态',
        essential: true,
      });
    } else {
      const subName = s.subject_key ? entityMap.get(s.subject_key)?.name ?? '' : '';
      const attrLabel = s.attribute ? attrLabels.get(s.attribute) ?? s.attribute : '';
      const val = s.object_key ? entityMap.get(s.object_key)?.name ?? s.value_text ?? '' : s.value_text ?? '';
      if (s.evidence_quote) quotedEvidenceSet.add(s.evidence_quote);
      pushIfAllowed(4, {
        section: sections[4]!.name,
        sourceType: 'event',
        sourceId: s.id,
        body: `第 ${s.seq} 章 [${formatTruthLabel(s.truth_status, s.reader_knows_truth, 'author')}] ${subName}·${attrLabel}${s.slot ? `（${s.slot}）` : ''}：${val}${s.author_note ? `（作者备注：${s.author_note}）` : ''}`,
        reason: '与本章出场者直接相关的当前状态（作者视图）',
        essential: true,
      });
    }
  }

  const rawRelations =
    opts.view === 'writer'
      ? queryRelationsWriter(db, chRow.book_id, asOf)
      : queryRelationsAuthor(db, chRow.book_id, asOf);
  for (const r of rawRelations) {
    const involvesSeed =
      (r.subject_key && seedEntityIds.has(r.subject_key)) ||
      (r.object_key && seedEntityIds.has(r.object_key));
    if (!involvesSeed) continue;
    if (opts.view === 'writer') {
      const rendered = toWriterView(
        { row: r, entityMap, unrevealedAliases: secretCtx.unrevealedAliases, attrLabels },
        asOf,
        reveals,
      );
      if (!rendered) continue;
      if (r.evidence_quote) quotedEvidenceSet.add(r.evidence_quote);
      pushIfAllowed(4, {
        section: sections[4]!.name,
        sourceType: 'event',
        sourceId: r.id,
        body: rendered.text,
        reason: '人物关系',
      });
    } else {
      if (r.evidence_quote) quotedEvidenceSet.add(r.evidence_quote);
      pushIfAllowed(4, {
        section: sections[4]!.name,
        sourceType: 'event',
        sourceId: r.id,
        body: `第 ${r.seq} 章 关系：${r.summary}${r.author_note ? `（备注：${r.author_note}）` : ''}`,
        reason: '人物关系（作者视图）',
      });
    }
  }

  const resources = queryResources(db, chRow.book_id, asOf, opts.view);
  for (const res of resources) {
    if (!res.subjectKey || !seedEntityIds.has(res.subjectKey)) continue;
    const label = res.subjectMask || entityMap.get(res.subjectKey)?.name || '';
    pushIfAllowed(4, {
      section: sections[4]!.name,
      sourceType: 'event',
      sourceId: res.lastEventId,
      body: `第 ${res.lastSeq} 章 资源：${label}持有「${res.resource}」数量 ${res.amount}`,
      reason: '角色资源余额',
    });
  }

  // 知情边界
  const km = queryKnowledgeMatrix(db, chRow.book_id, asOf, opts.view, reveals);
  for (const row of km.rows) {
    const holderParts: string[] = [];
    for (const ch of km.characters) {
      if (!seedEntityIds.has(ch.id)) continue;
      if (opts.view === 'writer' && hiddenOnlyEntityIds.has(ch.id)) continue;
      const cell = row.holders[ch.id];
      if (!cell || cell.stance === 'unknown') continue;
      holderParts.push(`${ch.name}${formatStanceLabel(cell.stance, opts.view)}`);
    }
    const readerLabel = `读者${formatStanceLabel(row.reader.stance, opts.view)}`;
    if (opts.view === 'writer' && holderParts.length === 0 && row.reader.stance !== 'knows' && !reveals.includes(row.proposition.code)) {
      continue;
    }
    pushIfAllowed(4, {
      section: sections[4]!.name,
      sourceType: 'proposition',
      sourceId: row.proposition.id,
      body: `${opts.view === 'writer' ? '知情' : `${row.proposition.code} 知情`}：「${row.proposition.text}」— ${[...holderParts, readerLabel].join('，')}`,
      reason: '知情边界提醒',
      essential: opts.view === 'writer' && reveals.includes(row.proposition.code),
    });
  }

  // 线索（作者视图附谜底与全部进行中线索；写手视图仅带相关公开线索）
  const activeThreadCodes = new Set([
    ...(opts.contract?.threads.map((t) => t.thread).filter((x): x is string => Boolean(x)) ?? []),
    ...(opts.extraThreadCodes ?? []),
  ]);
  for (const th of allThreads) {
    const isSeed = activeThreadCodes.has(th.code);
    const shouldInclude = opts.purpose === 'planner' ? th.state === 'open' || th.state === 'planned' || isSeed : isSeed;
    if (!shouldInclude) continue;
    const body =
      opts.view === 'writer'
        ? `线索：${th.title}（${th.description}）`
        : `${th.code} 线索：${th.title}（${th.description}）${th.secret_answer ? `｜谜底：${th.secret_answer}` : ''}`;
    pushIfAllowed(4, {
      section: sections[4]!.name,
      sourceType: 'thread',
      sourceId: th.id,
      body,
      reason: isSeed ? '本章涉及线索' : '进行中线索',
    });
  }

  // 同一剧情线最近 5 条变化（外扩一层）
  const plotRows = db
    .prepare(
      `SELECT DISTINCT l.id, l.seq, l.summary, l.author_note, l.author_only, l.reader_knows_truth, l.evidence_quote
       FROM v_ledger l
       JOIN event_plotlines ep ON ep.event_id = l.id
       WHERE l.book_id = ? AND l.seq <= ? ${opts.view === 'writer' ? 'AND l.author_only = 0' : ''}
       ORDER BY l.seq DESC, l.ordinal DESC LIMIT 5`,
    )
    .all(chRow.book_id, asOf) as Array<{
    id: string;
    seq: number;
    summary: string;
    author_note: string;
    author_only: number;
    reader_knows_truth: number;
    evidence_quote: string;
  }>;
  for (const pr of plotRows) {
    if (quotedEvidenceSet.has(pr.evidence_quote) && pr.evidence_quote) continue;
    if (opts.view === 'writer' && /(谎|误以为|被骗|假装|撒谎)/.test(pr.summary)) continue;
    pushIfAllowed(4, {
      section: sections[4]!.name,
      sourceType: 'event',
      sourceId: pr.id,
      body: `第 ${pr.seq} 章（剧情线近况）：${pr.summary}`,
      reason: '同剧情线最近进展',
    });
  }

  // 第 6 部分：相关原文片段（RRF 检索 + 精读安全片段）
  const searchTerms = Array.from(
    new Set([
      ...(opts.adjustments?.addQueries ?? []),
      ...(opts.extraQueries ?? []),
      ...Array.from(expandedEntityIds)
        .filter((id) => !(opts.view === 'writer' && hiddenOnlyEntityIds.has(id)))
        .slice(0, 4)
        .map((id) => entityMap.get(id)?.name ?? '')
        .filter(Boolean),
    ]),
  );
  const seenChunkIds = new Set<number>();
  for (const q of searchTerms.slice(0, 8)) {
    const res = await searchBookMemory({
      db,
      bookId: chRow.book_id,
      queries: [q],
      asOf,
      view: opts.view,
      reveals,
      limit: 3,
    });
    for (const hit of res.chunks) {
      if (picked.has(hit.seq) || seenChunkIds.has(hit.chunkId)) continue;
      const chunkText = hit.expandedBody || hit.body;
      // 已在“事实”中逐字引用过的短句不重复塞入
      if (hit.body.length < 60 && quotedEvidenceSet.has(hit.body)) continue;
      // 写手视图：隐藏马甲的真实姓名不得出现
      if (opts.view === 'writer') {
        const hitHiddenReal = secretCtx.unrevealedAliases.some(
          (u) => hiddenOnlyEntityIds.has(u.entityId) && chunkText.includes(u.entityName),
        );
        if (hitHiddenReal) continue;
      }
      seenChunkIds.add(hit.chunkId);
      pushIfAllowed(5, {
        section: sections[5]!.name,
        sourceType: 'chunk',
        sourceId: String(hit.chunkId),
        body: `第 ${hit.seq} 章原文：${chunkText}`,
        reason: `检索词「${q}」命中`,
      });
    }
  }
  for (const frag of opts.extraSafeFragments ?? []) {
    if (pickedFull.has(frag.seq) || frag.seq > asOf) continue;
    pushIfAllowed(5, {
      section: sections[5]!.name,
      sourceType: 'chunk',
      sourceId: frag.sourceId,
      body: `第 ${frag.seq} 章原文：${frag.body}`,
      reason: frag.reason,
    });
  }

  // 第 7 部分：近章摘要 +（planner 额外附加全书方向、当前卷/单元、近 20 章套路）
  const recentDigests = db
    .prepare(
      `SELECT d.chapter_id, d.seq, d.digest_json, c.title
       FROM chapter_digests d JOIN chapters c ON c.id = d.chapter_id
       WHERE c.book_id = ? AND d.seq <= ?
       ORDER BY d.seq DESC LIMIT ?`,
    )
    .all(chRow.book_id, asOf, opts.purpose === 'planner' ? 20 : 5) as Array<{
    chapter_id: string;
    seq: number;
    digest_json: string;
    title: string;
  }>;
  if (opts.purpose === 'planner') {
    const unitRow = db
      .prepare(`SELECT u.title, u.goal, u.obstacle, u.climax, v.title AS vol_title, v.goal AS vol_goal FROM units u JOIN volumes v ON v.id = u.volume_id WHERE u.id = ?`)
      .get(chRow.unit_id) as Record<string, string> | undefined;
    pushIfAllowed(6, {
      section: sections[6]!.name,
      sourceType: 'outline',
      sourceId: `plan:${chRow.id}`,
      body: [
        `全书方向（仅作者/规划可见）：${bookRow.premise || bookRow.synopsis}`,
        bookRow.ending_direction ? `结局方向：${bookRow.ending_direction}` : '',
        unitRow ? `当前卷：${unitRow.vol_title}（${unitRow.vol_goal}）` : '',
        unitRow ? `当前单元：${unitRow.title}（${unitRow.goal}）` : '',
        plotlines.length > 0 ? `进行中剧情线：${plotlines.map((p) => `${p.code} ${p.title}`).join('、')}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
      reason: '规划专用背景',
    });
  }
  for (const d of recentDigests.reverse()) {
    if (picked.has(d.seq)) continue;
    let summary = '';
    let trope = '';
    try {
      const parsed = JSON.parse(d.digest_json) as { summary?: string; trope?: string };
      summary = parsed.summary ?? '';
      trope = parsed.trope ?? '';
    } catch {
      continue;
    }
    const line =
      opts.purpose === 'planner' && trope
        ? `第 ${d.seq} 章《${d.title}》：${summary}（套路：${trope}）`
        : `第 ${d.seq} 章《${d.title}》：${summary}`;
    pushIfAllowed(6, {
      section: sections[6]!.name,
      sourceType: 'digest',
      sourceId: d.chapter_id,
      body: line,
      reason: '近期章节衔接摘要',
    });
  }

  // 第 8 部分：作者补充（问题答案，永不截断）
  const answers = db
    .prepare(
      `SELECT id, question, answer FROM questions
       WHERE chapter_id = ? AND status = 'answered' AND answer <> ''
       ORDER BY created_at ASC`,
    )
    .all(opts.chapterId) as Array<{ id: string; question: string; answer: string }>;
  for (const a of answers) {
    pushIfAllowed(7, {
      section: sections[7]!.name,
      sourceType: 'answer',
      sourceId: a.id,
      body: `问：${a.question}\n作者答：${a.answer}`,
      reason: '作者对本章问题的回答',
      essential: true,
    });
  }

  // 第 9 部分：上一章结尾原文（最后约 1,200 字，永不截断）
  if (chRow.seq > 1) {
    const prevCh = db
      .prepare(
        `SELECT c.id, c.seq, c.title, r.body
         FROM chapters c JOIN chapter_revisions r ON r.id = c.final_revision_id
         WHERE c.book_id = ? AND c.seq = ?`,
      )
      .get(chRow.book_id, chRow.seq - 1) as { id: string; seq: number; title: string; body: string } | undefined;
    if (prevCh?.body && !pickedFull.has(prevCh.seq)) {
      const tail = prevCh.body.length > 1200 ? prevCh.body.slice(-1200) : prevCh.body;
      pushIfAllowed(8, {
        section: sections[8]!.name,
        sourceType: 'revision',
        sourceId: prevCh.id,
        body: `上一章（第 ${prevCh.seq} 章《${prevCh.title}》）结尾：\n${tail}`,
        reason: '衔接上一章末尾语气与场景',
        essential: true,
      });
    }
  }

  // ── 3. 先装必选种子条目（5/8/9），超出总预算直接报错，绝不静默丢弃 ──
  let essentialTokens = 0;
  for (const sec of sections) {
    for (const item of sec.items) {
      if (item.essential) {
        essentialTokens += estimateTokens(item.body) + 12;
      }
    }
  }
  if (essentialTokens > totalBudget) {
    throw new AppError(
      'VALIDATION',
      `本章必选材料（含手选资料与衔接原文）已达约 ${essentialTokens} token，超过当前预算上限 ${totalBudget} token。请减少引用、改选概要或调高材料预算。`,
      { essentialTokens, totalBudget },
    );
  }

  // ── 4. 按 9 部分顺序装填并记录被舍弃条目 ──
  const packedItems: Array<PacketItemInput & { ord: number; tokens: number }> = [];
  const dropped: BuiltPacket['dropped'] = [];
  let usedTokens = 0;
  let reserved = essentialTokens;
  let ord = 1;
  const renderedBlocks: string[] = [];

  for (const sec of sections) {
    if (sec.items.length === 0) continue;
    let secUsed = 0;
    const secLines: string[] = [];

    for (const item of sec.items) {
      const t = estimateTokens(item.body) + 12;
      if (item.essential) reserved -= t;
      const fitsTotal = usedTokens + t + reserved <= totalBudget;
      const fitsSection = secUsed + t <= sec.cap || item.essential;

      if (item.essential || (fitsTotal && fitsSection)) {
        const myOrd = ord++;
        packedItems.push({ ...item, ord: myOrd, tokens: t });
        usedTokens += t;
        secUsed += t;
        secLines.push(`[S${myOrd}] ${item.body}`);
      } else {
        dropped.push({
          section: sec.name,
          sourceType: item.sourceType,
          sourceId: item.sourceId,
          reason: !fitsTotal ? `超出总预算（${totalBudget} token）` : `超出本部分上限（${sec.cap} token）`,
          preview: item.body.slice(0, 60),
        });
      }
    }

    if (secLines.length > 0) {
      renderedBlocks.push(`### ${sec.name}\n${secLines.join('\n')}`);
    }
  }

  const rendered = renderedBlocks.join('\n\n');

  // 写手视图防泄密最后一道代码防线
  if (opts.view === 'writer') {
    assertNoSecretLeak({
      db,
      bookId: chRow.book_id,
      asOf,
      reveals,
      items: packedItems.map((it) => ({
        sourceType:
          it.sourceType === 'chunk'
            ? 'chunk'
            : it.sourceType === 'rule'
              ? 'rule'
              : it.sourceType === 'thread'
                ? 'thread'
                : it.sourceType === 'proposition'
                  ? 'proposition'
                  : it.sourceType === 'entity'
                    ? 'entity'
                    : 'event',
        sourceId: it.sourceId,
        seq: null,
        para: null,
        quote: '',
        groupKey: it.section,
        label: it.section,
        text: it.body,
      })),
    });
  }

  // ── 5. 留档落库 ──
  const packetId = ids.next();
  const result = { packetId, rendered, estTokens: usedTokens, budgetTokens: totalBudget, items: packedItems, dropped };
  if (opts.persist !== false) storePacket(db,opts,result,clock.nowIso());
  void threadByCode;
  return result;
}

/** 先验证作者看到的材料版本，再固定到对应写作任务。 */
export function storePacket(db: SqliteDb, opts: Pick<BuildPacketOptions,'chapterId'|'purpose'|'asOf'>, packet: BuiltPacket, now: string) {
  const { packetId, rendered, estTokens:usedTokens, items:packedItems, dropped } = packet;
  const { asOf } = opts;
  writeTx(db, () => {
    db.prepare(
      `INSERT INTO context_packets (id, chapter_id, purpose, as_of_seq, rendered, est_tokens, dropped_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(packetId, opts.chapterId, opts.purpose, asOf, rendered, usedTokens, JSON.stringify(dropped), now);

    const insertItem = db.prepare(
      `INSERT INTO context_items (packet_id, ord, section, source_type, source_id, body, reason)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const item of packedItems) {
      insertItem.run(packetId, item.ord, item.section, item.sourceType, item.sourceId, item.body, item.reason);
    }
  });

}

export function getLatestPacketForChapter(db: SqliteDb, chapterId: string, purpose?: 'planner' | 'writer' | 'checker', packetId?: string) {
  const row = packetId
    ? db.prepare('SELECT * FROM context_packets WHERE chapter_id = ? AND purpose = ? AND id = ?').get(chapterId, purpose, packetId)
    : purpose
    ? db
        .prepare(`SELECT * FROM context_packets WHERE chapter_id = ? AND purpose = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .get(chapterId, purpose)
    : db
        .prepare(`SELECT * FROM context_packets WHERE chapter_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1`)
        .get(chapterId);
  const packet = row as Record<string, unknown> | undefined;
  if (!packet) return null;
  const items = db
    .prepare(`SELECT * FROM context_items WHERE packet_id = ? ORDER BY ord ASC`)
    .all(packet.id) as Array<Record<string, unknown>>;
  let dropped: unknown[] = [];
  try {
    dropped = JSON.parse((packet.dropped_json as string) || '[]') as unknown[];
  } catch {
    dropped = [];
  }
  return { packet, items, dropped };
}
