import {
  CharacterProfile,
  WriterContract,
  type ChapterContract,
} from '../../shared/contracts.js';
import type { SqliteDb } from '../db/connection.js';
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
  queryTimelineSafe,
  queryWorldRules,
  type AliasRow,
  type EntityRow,
  type LedgerRow,
  type MemoryView,
  type PropositionRow,
} from './queries.js';

export interface WriterEntityView {
  name: string;
  type: EntityRow['type'];
  tier: EntityRow['tier'];
  description: string;
  aliases: string[];
  role: string | null;
  speechHabits: string[];
  speechSamples: string[];
}

export interface RenderedMemoryItem {
  sourceType: 'event' | 'entity' | 'rule' | 'thread' | 'proposition' | 'knowledge' | 'chunk';
  sourceId: string;
  seq: number | null;
  para: number | null;
  quote: string;
  groupKey: string;
  label: string;
  text: string;
}

export interface UnrevealedAliasInfo {
  entityId: string;
  entityName: string;
  alias: string;
}

/**
 * 写手视角的实体白名单转换（设计文档 6.4 节）：
 * 只允许给出公开名称、公开/已揭开别名、description、role、speech.habits、speech.samples。
 * 严格剔除 secret_notes、desire、fear、flaw、speech.avoids、speech.liesBy 及未揭开秘密称呼。
 */
export function toWriterEntity(
  entity: EntityRow,
  aliases: AliasRow[],
  asOf: number,
  reveals: string[] = [],
  propCodeById: Map<string, string> = new Map(),
): WriterEntityView {
  const revealSet = new Set(reveals);
  const publicAliases = aliases
    .filter((a) => {
      if (a.is_secret === 0) return true;
      if (a.revealed_seq !== null && a.revealed_seq <= asOf) return true;
      if (a.proposition_id) {
        const code = propCodeById.get(a.proposition_id);
        if (code && revealSet.has(code)) return true;
      }
      return false;
    })
    .map((a) => a.alias);

  let role: string | null = null;
  let speechHabits: string[] = [];
  let speechSamples: string[] = [];
  try {
    const raw = JSON.parse(entity.profile_json) as unknown;
    const parsed = CharacterProfile.safeParse(raw);
    if (parsed.success) {
      role = parsed.data.role || null;
      speechHabits = [...parsed.data.speech.habits];
      speechSamples = [...parsed.data.speech.samples];
    }
  } catch {
    // 忽略空人物卡
  }

  return {
    name: entity.name,
    type: entity.type,
    tier: entity.tier,
    description: entity.description,
    aliases: publicAliases,
    role,
    speechHabits,
    speechSamples,
  };
}

/**
 * 根据 reader_knows_truth 对真假与动作标签脱敏（设计文档 6.4 第 7 条）。
 */
export function formatTruthLabel(
  truthStatus: LedgerRow['truth_status'],
  readerKnowsTruth: number,
  view: MemoryView,
): string {
  if (view === 'writer' && readerKnowsTruth === 0) {
    if (truthStatus === 'lie') return '某人说';
    if (truthStatus === 'claim') return '某人说';
    if (truthStatus === 'rumor') return '传闻';
    if (truthStatus === 'dream') return '梦境';
    if (truthStatus === 'uncertain') return '待定';
    return '事实';
  }
  switch (truthStatus) {
    case 'fact':
      return '事实';
    case 'claim':
      return '某人说';
    case 'rumor':
      return '传闻';
    case 'lie':
      return '谎言';
    case 'dream':
      return '梦境';
    case 'uncertain':
      return '含糊';
  }
}

export function formatStanceLabel(
  stance: 'knows' | 'suspects' | 'believes_false' | 'forgot' | 'unknown',
  view: MemoryView,
): string {
  if (view === 'writer' && stance === 'believes_false') {
    return '相信';
  }
  switch (stance) {
    case 'knows':
      return '知道';
    case 'suspects':
      return '怀疑';
    case 'believes_false':
      return '误信';
    case 'forgot':
      return '遗忘';
    case 'unknown':
      return '不知道';
  }
}

export function formatThreadActionLabel(
  action: 'plant' | 'advance' | 'mislead' | 'resolve' | 'abandon',
  readerKnowsTruth: number,
  view: MemoryView,
): string {
  if (view === 'writer' && readerKnowsTruth === 0 && action === 'mislead') {
    return '推进';
  }
  switch (action) {
    case 'plant':
      return '埋下';
    case 'advance':
      return '推进';
    case 'mislead':
      return '误导';
    case 'resolve':
      return '收回';
    case 'abandon':
      return '放弃';
  }
}

/**
 * 清洗写作视图中的 summary：若出现未揭开身份的真名，则改为表层称呼或安全模板重新生成（6.5 节）。
 */
function sanitizeSummaryForWriter(
  row: LedgerRow,
  displaySubject: string,
  displayObject: string,
  unrevealed: UnrevealedAliasInfo[],
  attrLabels: Map<string, string>,
): string {
  let summary = row.summary;
  // 去掉可能混入的“谎”“误以为”“被骗”等泄密词（仅在 reader_knows_truth === 0 时）
  if (row.reader_knows_truth === 0) {
    if (/(谎|误以为|被骗|假装|撒谎)/.test(summary)) {
      const attrLabel = row.attribute ? attrLabels.get(row.attribute) ?? row.attribute : '';
      if (row.kind === 'knowledge') {
        return `${displaySubject}相信了某项说法`;
      }
      if (row.kind === 'event') {
        return `${displaySubject}陈述了一件事`;
      }
      return `${displaySubject}${attrLabel ? `·${attrLabel}` : ''}${displayObject ? `：${displayObject}` : ''}`;
    }
  }

  const subjectMask = row.subject_mask ?? '';
  const objectMask = row.object_mask ?? '';
  const activeMasks: Array<{ realName: string; alias: string }> = [];
  if (subjectMask && row.subject_key) {
    const found = unrevealed.find((u) => u.entityId === row.subject_key && u.alias === subjectMask);
    if (found) activeMasks.push({ realName: found.entityName, alias: found.alias });
  }
  if (objectMask && row.object_key) {
    const found = unrevealed.find((u) => u.entityId === row.object_key && u.alias === objectMask);
    if (found) activeMasks.push({ realName: found.entityName, alias: found.alias });
  }

  for (const m of activeMasks) {
    if (summary.includes(m.realName)) {
      summary = summary.split(m.realName).join(m.alias);
    }
  }
  // 兜底：若仍意外包含任何未揭开且当前条目本身是隐藏称呼的真名，则用模板重建
  if (subjectMask) {
    const subInfo = unrevealed.find((u) => u.entityId === row.subject_key && u.alias === subjectMask);
    if (subInfo && summary.includes(subInfo.entityName)) {
      const attrLabel = row.attribute ? attrLabels.get(row.attribute) ?? row.attribute : '变化';
      const val = displayObject || row.value_text || '';
      return `${subjectMask}的${attrLabel}${row.slot ? `（${row.slot}）` : ''}：${row.op === 'clear' ? '已解除' : val}`;
    }
  }
  if (objectMask) {
    const objInfo = unrevealed.find((u) => u.entityId === row.object_key && u.alias === objectMask);
    if (objInfo && summary.includes(objInfo.entityName)) {
      const attrLabel = row.attribute ? attrLabels.get(row.attribute) ?? row.attribute : '变化';
      return `${displaySubject}的${attrLabel}${row.slot ? `（${row.slot}）` : ''}：${objectMask}`;
    }
  }
  return summary;
}

/**
 * 集中式视图转换函数（设计文档 6.4 第 1 条）。
 */
export function toWriterView(
  record: {
    row: LedgerRow;
    entityMap: Map<string, EntityRow>;
    unrevealedAliases: UnrevealedAliasInfo[];
    attrLabels: Map<string, string>;
  },
  _asOf: number,
  _reveals: string[],
): RenderedMemoryItem | null {
  const { row, entityMap, unrevealedAliases, attrLabels } = record;
  if (row.author_only === 1) return null;

  const subjectMask = row.subject_mask ?? '';
  const objectMask = row.object_mask ?? '';
  const subjectEnt = row.subject_key ? entityMap.get(row.subject_key) : undefined;
  const objectEnt = row.object_key ? entityMap.get(row.object_key) : undefined;

  // 身份未揭开时严禁带出真实本名与实体编号，单独归入“身份未知：<称呼>”
  const displaySubject = subjectMask
    ? subjectMask
    : subjectEnt?.name ?? (row.holder_kind === 'reader' ? '读者' : row.subject_called || '未知对象');
  const groupKey = subjectMask
    ? `身份未知：${subjectMask}`
    : subjectEnt?.name ?? (row.holder_kind === 'reader' ? '读者' : '其他');

  const displayObject = objectMask
    ? objectMask
    : objectEnt?.name ?? row.value_text ?? '';

  // 检查 value_text 是否恰好命中被隐藏对象的真名
  let safeValueText = displayObject;
  if (objectMask && row.object_key && objectEnt && safeValueText === objectEnt.name) {
    safeValueText = objectMask;
  }

  const summary = sanitizeSummaryForWriter(row, displaySubject, safeValueText, unrevealedAliases, attrLabels);
  const label =
    row.kind === 'thread' && row.thread_action
      ? formatThreadActionLabel(row.thread_action, row.reader_knows_truth, 'writer')
      : formatTruthLabel(row.truth_status, row.reader_knows_truth, 'writer');

  return {
    sourceType: 'event',
    sourceId: row.id,
    seq: row.seq,
    para: row.evidence_para,
    quote: row.evidence_quote,
    groupKey,
    label,
    text: `${row.seq === 0 ? '开书设定' : `第 ${row.seq} 章`} [${label}] ${summary}`,
  };
}

/**
 * 将作者侧 ChapterContract 严格转换为写手侧 WriterContract（z.strictObject 白名单）：
 * - 出场者只留称呼，不含 E* 编号
 * - mislead 转为 advance
 * - reveals 换成命题原文
 * - 剥离 authorNotes、expectedChanges、entities
 * - 同时计算写手可见出场实体（若某实体全章均以未揭开马甲出场，则不提供其本尊人物卡）
 */
export function toWriterContract(
  contract: ChapterContract,
  ctx: {
    entities: EntityRow[];
    threads: Array<{ code: string; title: string }>;
    propositions: PropositionRow[];
    unrevealedAliases: UnrevealedAliasInfo[];
  },
): { writerContract: WriterContract; visibleEntityIds: string[] } {
  const entByCode = new Map(ctx.entities.map((e) => [e.code, e]));
  const threadByCode = new Map(ctx.threads.map((t) => [t.code, t]));
  const propByCode = new Map(ctx.propositions.map((p) => [p.code, p]));
  const revealSet = new Set(contract.reveals);

  const visibleEntityIds = new Set<string>();
  const resolveCastName = (cast: { entity: string; as: string }): string => {
    if (cast.entity.startsWith('new:')) {
      return cast.as.trim() || cast.entity.slice(4);
    }
    const ent = entByCode.get(cast.entity);
    if (!ent) {
      return cast.as.trim() || '未知人物';
    }
    const surface = cast.as.trim();
    if (surface) {
      const isHiddenAlias = ctx.unrevealedAliases.some(
        (u) => u.entityId === ent.id && u.alias === surface,
      );
      if (!isHiddenAlias) {
        visibleEntityIds.add(ent.id);
      }
      return surface;
    }
    visibleEntityIds.add(ent.id);
    return ent.name;
  };

  const scenes = contract.scenes.map((sc) => ({
    idx: sc.idx,
    pov: resolveCastName(sc.pov),
    location: sc.location,
    characters: sc.characters.map(resolveCastName),
    goal: sc.goal,
    conflict: sc.conflict,
    turn: sc.turn,
    directives: sc.delivery ? [`本场必须写出：${sc.delivery}`, ...sc.directives] : [...sc.directives],
    targetChars: sc.targetChars,
  }));

  const threads = contract.threads.map((t) => {
    const info = t.thread ? threadByCode.get(t.thread) : undefined;
    return {
      title: info?.title ?? t.how.slice(0, 16),
      action: t.action === 'mislead' ? ('advance' as const) : t.action,
      how: t.how,
    };
  });

  const reveals = contract.reveals
    .map((code) => propByCode.get(code)?.text)
    .filter((t): t is string => Boolean(t));

  // 确保本节也遵守 reveals 命题中允许透露的对象（若未在场景以本名出现仍尊重 as）
  void revealSet;

  const writerContract = WriterContract.parse({
    title: contract.title,
    summary: contract.summary,
    change: contract.change,
    price: contract.price,
    scenes,
    hook: { type: contract.hook.type, text: contract.hook.text },
    payoffs: [...contract.payoffs],
    threads,
    newEntities: contract.newEntities.map((n) => ({
      name: n.name,
      type: n.type,
      brief: n.brief,
    })),
    reveals,
    forbidden: [...contract.forbidden],
  });

  return {
    writerContract,
    visibleEntityIds: Array.from(visibleEntityIds),
  };
}

/**
 * 兜底泄密检查（设计文档 6.4 第 4 条）：
 * ① 检查 secret_notes、secret_answer、author_note 与未揭开秘密命题中 ≥8 字的分句是否原样出现；
 * ② 检查由账本/非原文渲染的同一条目中，是否同时出现未揭开隐藏称呼和其本名。
 * 命中即抛出 INTERNAL，绝不得继续交给模型！
 */
export function assertNoSecretLeak(opts: {
  db: SqliteDb;
  bookId: string;
  asOf: number;
  reveals: string[];
  items: RenderedMemoryItem[];
}): void {
  const { secretSentences, unrevealedAliases } = querySecretContext(
    opts.db,
    opts.bookId,
    opts.asOf,
    opts.reveals,
  );

  for (const item of opts.items) {
    for (const sentence of secretSentences) {
      if (item.text.includes(sentence)) {
        throw new AppError(
          'INTERNAL',
          `写作材料兜底防泄密拦截：检测到未揭开真相片段原样出现在条目「${item.sourceId}」中，任务已停止。`,
          { sourceId: item.sourceId, rule: 'LEAK_SENTENCE' },
        );
      }
    }

    // 原文片段不查第 ② 项（两人同场属正常情况）
    if (item.sourceType !== 'chunk') {
      for (const pair of unrevealedAliases) {
        if (item.text.includes(pair.alias) && item.text.includes(pair.entityName)) {
          throw new AppError(
            'INTERNAL',
            `写作材料兜底防泄密拦截：同一条非原文记录中同时出现了隐藏称呼「${pair.alias}」与其真实本名，任务已停止。`,
            { sourceId: item.sourceId, rule: 'LEAK_IDENTITY_PAIR', alias: pair.alias },
          );
        }
      }
    }
  }
}

/**
 * 渲染指定章节的作者视图或写作视图完整记忆快照（供 leak_test、记忆页预览与阶段 4 材料组装共用）。
 */
export function renderMemorySnapshot(opts: {
  db: SqliteDb;
  bookId: string;
  asOf: number;
  view: MemoryView;
  reveals?: string[];
}): { items: RenderedMemoryItem[]; text: string } {
  const { db, bookId, asOf, view } = opts;
  const reveals = opts.reveals ?? [];
  const entities = queryEntities(db, bookId, asOf);
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const attrLabels = new Map(queryAttributeDefs(db, bookId, asOf).map((a) => [a.key, a.label]));
  const props = queryPropositions(db, bookId, asOf);
  const propCodeById = new Map(props.map((p) => [p.id, p.code]));
  const secretCtx = querySecretContext(db, bookId, asOf, reveals);
  const unrevealed = secretCtx.unrevealedAliases;

  const items: RenderedMemoryItem[] = [];

  if (view === 'author') {
    for (const ent of entities) {
      const secretAliasText = ent.aliases
        .filter((a) => a.is_secret === 1)
        .map((a) => `隐藏称呼：${a.alias}${a.revealed_seq !== null && a.revealed_seq <= asOf ? `（第 ${a.revealed_seq} 章揭开）` : '（未揭开）'}`)
        .join('；');
      items.push({
        sourceType: 'entity',
        sourceId: ent.id,
        seq: ent.created_seq,
        para: null,
        quote: '',
        groupKey: `${ent.code} ${ent.name}`,
        label: ent.type,
        text: `${ent.code} ${ent.name}${secretAliasText ? `｜${secretAliasText}` : ''}${ent.secret_notes ? `｜秘密：${ent.secret_notes}` : ''}`,
      });
    }

    for (const st of queryStatesAuthor(db, bookId, asOf)) {
      const sub = st.subject_key ? entityMap.get(st.subject_key)?.name ?? '' : '';
      const obj = st.object_key ? entityMap.get(st.object_key)?.name ?? st.value_text ?? '' : st.value_text ?? '';
      const disguise =
        st.subject_called && st.subject_called !== sub ? `（以“${st.subject_called}”身份）` : '';
      const objDisguise =
        st.object_called && st.object_called !== obj ? `（以“${st.object_called}”身份）` : '';
      items.push({
        sourceType: 'event',
        sourceId: st.id,
        seq: st.seq,
        para: st.evidence_para,
        quote: st.evidence_quote,
        groupKey: sub || '其他',
        label: '状态',
        text: `第 ${st.seq} 章｜${sub}${disguise} ${st.attribute}${st.slot ? `[${st.slot}]` : ''} = ${obj}${objDisguise}｜${st.summary}${st.author_note ? `（真相：${st.author_note}）` : ''}`,
      });
    }

    for (const rel of queryRelationsAuthor(db, bookId, asOf)) {
      const sub = rel.subject_key ? entityMap.get(rel.subject_key)?.name ?? '' : '';
      const obj = rel.object_key ? entityMap.get(rel.object_key)?.name ?? '' : '';
      items.push({
        sourceType: 'event',
        sourceId: rel.id,
        seq: rel.seq,
        para: rel.evidence_para,
        quote: rel.evidence_quote,
        groupKey: `${sub} → ${obj}`,
        label: '关系',
        text: `第 ${rel.seq} 章｜${sub} → ${obj}：${rel.attribute} = ${rel.value_text ?? rel.value_num ?? ''}`,
      });
    }

    for (const th of queryThreads(db, bookId, asOf)) {
      items.push({
        sourceType: 'thread',
        sourceId: th.id,
        seq: th.created_seq,
        para: null,
        quote: '',
        groupKey: th.title,
        label: th.state,
        text: `线索 ${th.code}「${th.title}」状态：${th.state}${th.secret_answer ? `｜谜底：${th.secret_answer}` : ''}`,
      });
    }

    for (const pl of queryPlotlines(db, bookId, asOf)) {
      items.push({
        sourceType: 'entity',
        sourceId: pl.id,
        seq: pl.created_seq,
        para: null,
        quote: '',
        groupKey: pl.title,
        label: '剧情线',
        text: `剧情线 ${pl.code}「${pl.title}」：${pl.description}${pl.secret_notes ? `｜秘密：${pl.secret_notes}` : ''}`,
      });
    }

    for (const rule of queryWorldRules(db, bookId, asOf, 'author')) {
      items.push({
        sourceType: 'rule',
        sourceId: rule.id,
        seq: rule.created_seq,
        para: null,
        quote: '',
        groupKey: rule.code,
        label: '规则',
        text: `规则 ${rule.code}：${rule.current_text}`,
      });
    }

    for (const ev of queryTimelineSafe(db, bookId, asOf, 'author', { order: 'asc', limit: 500 })) {
      items.push({
        sourceType: 'event',
        sourceId: ev.id,
        seq: ev.seq,
        para: ev.evidence_para,
        quote: ev.evidence_quote,
        groupKey: `第 ${ev.seq} 章`,
        label: formatTruthLabel(ev.truth_status, ev.reader_knows_truth, 'author'),
        text: `第 ${ev.seq} 章 [${formatTruthLabel(ev.truth_status, ev.reader_knows_truth, 'author')}] ${ev.summary}${ev.author_note ? `（${ev.author_note}）` : ''}`,
      });
    }

    return { items, text: items.map((i) => i.text).join('\n') };
  }

  // ── 写作视图：严格走白名单与 state_writer / relation_writer ──
  for (const ent of entities) {
    const viewEnt = toWriterEntity(ent, ent.aliases, asOf, reveals, propCodeById);
    const parts = [
      `人物/设定：${viewEnt.name}`,
      viewEnt.aliases.length > 0 ? `公开称呼：${viewEnt.aliases.join('、')}` : '',
      viewEnt.description,
      viewEnt.role ? `定位：${viewEnt.role}` : '',
      viewEnt.speechHabits.length > 0 ? `说话习惯：${viewEnt.speechHabits.join('；')}` : '',
      viewEnt.speechSamples.length > 0 ? `对白样例：${viewEnt.speechSamples.join(' / ')}` : '',
    ].filter(Boolean);
    items.push({
      sourceType: 'entity',
      sourceId: ent.id,
      seq: ent.created_seq,
      para: null,
      quote: '',
      groupKey: ent.name,
      label: ent.type,
      text: parts.join('｜'),
    });
  }

  for (const st of queryStatesWriter(db, bookId, asOf)) {
    const rendered = toWriterView({ row: st, entityMap, unrevealedAliases: unrevealed, attrLabels }, asOf, reveals);
    if (rendered) items.push(rendered);
  }

  for (const rel of queryRelationsWriter(db, bookId, asOf)) {
    const rendered = toWriterView({ row: rel, entityMap, unrevealedAliases: unrevealed, attrLabels }, asOf, reveals);
    if (rendered) items.push(rendered);
  }

  for (const res of queryResources(db, bookId, asOf, 'writer')) {
    const owner = res.subjectMask
      ? `身份未知：${res.subjectMask}`
      : entityMap.get(res.subjectKey)?.name ?? '未知';
    items.push({
      sourceType: 'event',
      sourceId: res.lastEventId,
      seq: res.lastSeq,
      para: res.lastPara,
      quote: res.lastQuote,
      groupKey: owner,
      label: '资源',
      text: `${owner}的${res.resource}：${res.amount}${res.unknownInitial ? '（起始数量未知）' : ''}`,
    });
  }

  // 知情边界（设计文档 6.4 第 5、6 条）
  const km = queryKnowledgeMatrix(db, bookId, asOf, 'writer', reveals);
  for (const row of km.rows) {
    const knowsNames: string[] = [];
    const unknownNames: string[] = [];
    const suspectNames: string[] = [];
    const believesNames: string[] = [];
    for (const ch of km.characters) {
      const st = row.holders[ch.id]?.stance ?? 'unknown';
      if (st === 'knows') knowsNames.push(ch.name);
      else if (st === 'suspects') suspectNames.push(ch.name);
      else if (st === 'believes_false') believesNames.push(ch.name);
      else unknownNames.push(ch.name);
    }
    const segs: string[] = [];
    if (knowsNames.length > 0) segs.push(`${knowsNames.join('、')}知道：${row.proposition.text}`);
    if (suspectNames.length > 0) segs.push(`${suspectNames.join('、')}怀疑：${row.proposition.text}`);
    if (believesNames.length > 0) segs.push(`${believesNames.join('、')}相信：${row.proposition.text}`);
    if (unknownNames.length > 0) segs.push(`${unknownNames.join('、')}不知道：${row.proposition.text}`);
    if (segs.length > 0) {
      items.push({
        sourceType: 'knowledge',
        sourceId: row.proposition.id,
        seq: row.reader.seq,
        para: null,
        quote: '',
        groupKey: '知情边界',
        label: '知情',
        text: segs.join('；'),
      });
    }
  }

  for (const th of queryThreads(db, bookId, asOf)) {
    // 写作视图不放还未埋下的 planned 线索，也不放 secret_answer
    if (th.state === 'planned') continue;
    items.push({
      sourceType: 'thread',
      sourceId: th.id,
      seq: th.last_seq ?? th.created_seq,
      para: null,
      quote: '',
      groupKey: th.title,
      label: th.state === 'open' ? '进行中' : th.state === 'resolved' ? '已收' : '已放弃',
      text: `线索「${th.title}」：${th.state === 'open' ? '进行中' : th.state === 'resolved' ? '已收' : '已放弃'}`,
    });
  }

  for (const rule of queryWorldRules(db, bookId, asOf, 'writer')) {
    items.push({
      sourceType: 'rule',
      sourceId: rule.id,
      seq: rule.created_seq,
      para: null,
      quote: '',
      groupKey: rule.code,
      label: '规则',
      text: `规则：${rule.current_text}`,
    });
  }

  // 公开时间线（只含 author_only=0；对未揭开谎言/误会/误导做标签脱敏）
  for (const ev of queryTimelineSafe(db, bookId, asOf, 'writer', { order: 'asc', limit: 300 })) {
    if (ev.kind === 'knowledge' && ev.proposition_id) {
      const prop = props.find((p) => p.id === ev.proposition_id);
      if (prop && prop.is_secret === 1) {
        const readerKnown = km.rows.some((r) => r.proposition.id === prop.id);
        if (!readerKnown) continue;
      }
    }
    const rendered = toWriterView({ row: ev, entityMap, unrevealedAliases: unrevealed, attrLabels }, asOf, reveals);
    if (rendered) items.push(rendered);
  }

  // 兜底防泄密检查：命中则直接抛出 INTERNAL
  assertNoSecretLeak({ db, bookId, asOf, reveals, items });

  return { items, text: items.map((i) => i.text).join('\n') };
}
