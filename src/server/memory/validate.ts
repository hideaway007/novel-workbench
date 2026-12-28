import type { LlmExtractedEvent, LlmExtraction } from '../../shared/contracts.js';
import type {
  AttributeDefRow,
  EntityRow,
  LedgerRow,
  PlotlineRow,
  PowerLevelRow,
  PropositionRow,
  ThreadRow,
  WorldRuleRow,
} from './queries.js';

export type RiskLevel = 'low' | 'medium' | 'high';

const RISK_ORDER: Record<RiskLevel, number> = { low: 1, medium: 2, high: 3 };
const DESTROYED_ITEM_RE = /(损毁|耗尽|毁坏|碎裂|销毁|报废|用尽|碎了|毁了)/;

export interface RiskReason {
  rule: string;
  level: RiskLevel;
  message: string;
}

export interface DroppedExtractionItem {
  rule: string;
  summary: string;
  quote: string;
  reason: string;
}

export interface ValidationCatalog {
  chapterBody: string;
  entities: EntityRow[];
  propositions: PropositionRow[];
  threads: ThreadRow[];
  plotlines: PlotlineRow[];
  rules: WorldRuleRow[];
  powerLevels: PowerLevelRow[];
  attributeDefs: AttributeDefRow[];
  /** 截至 asOf 的已确认作者视图状态 */
  currentStates: LedgerRow[];
  /** 截至 asOf 的已确认作者视图关系 */
  currentRelations: LedgerRow[];
  /** 截至 asOf 的最近故事天数 */
  latestStoryDay: number | null;
  /** 本章 asOf，用于判断隐藏身份是否尚未揭开 */
  asOf: number;
  /** 跳过 V01 检查（如 origin='setup' 或手动不附引文） */
  allowMissingQuote?: boolean;
}

export interface NormalizedNewEntity {
  originalRef: string;
  name: string;
  type: LlmExtraction['newEntities'][number]['type'];
  aliases: string[];
  brief: string;
  likelyRecurring: boolean;
  maybeSameAs: string | null;
  evidence: { para: number; quote: string };
  risk: RiskLevel;
  riskReasons: RiskReason[];
  remappedToExistingCode: string | null;
  ambiguousCandidateCodes: string[];
}

export interface NormalizedEvent {
  event: LlmExtractedEvent;
  /** 原始输出顺序（同段内排序） */
  orderIndex: number;
  /** 自动计算好的 ordinal（按段号升序、同段按输出顺序，步长 1000） */
  ordinal: number;
  risk: RiskLevel;
  riskReasons: RiskReason[];
  /** 自动补全后的表层称呼（subject_surface / object_surface） */
  subjectSurface: string;
  objectSurface: string;
  /** 事件参与者表层称呼 */
  participantSurfaces: Record<string, string>;
  /** 触发了 V01 或 V02 等硬错误（不可用 acknowledgedWarnings 忽略） */
  hardErrors: string[];
}

export interface ValidationResult {
  newEntities: NormalizedNewEntity[];
  newPropositions: LlmExtraction['newPropositions'];
  newThreads: LlmExtraction['newThreads'];
  events: NormalizedEvent[];
  dropped: DroppedExtractionItem[];
  repairErrors: string[];
  /** 触发过哪些规则编号（方便测试断言） */
  triggeredRules: string[];
}

function bumpRisk(current: RiskLevel, next: RiskLevel): RiskLevel {
  return RISK_ORDER[next] > RISK_ORDER[current] ? next : current;
}

function addReason(reasons: RiskReason[], rule: string, level: RiskLevel, message: string, ruleSet: Set<string>) {
  ruleSet.add(rule);
  reasons.push({ rule, level, message });
}

function normalizeAttrKey(attr: string): string {
  return attr.trim();
}

function stateMapKey(subjectRef: string, attr: string, slot: string): string {
  return `${subjectRef}\0${attr}\0${slot}`;
}

function relMapKey(subjectRef: string, objectRef: string, attr: string): string {
  return `${subjectRef}\0${objectRef}\0${attr}`;
}

function defaultRiskForEvent(ev: LlmExtractedEvent, attrDefs: Map<string, AttributeDefRow>): RiskLevel {
  let base: RiskLevel;
  switch (ev.kind) {
    case 'state':
      base = attrDefs.get(ev.attribute)?.default_risk ?? 'medium';
      break;
    case 'resource':
      base = 'low';
      break;
    case 'relation':
      base = 'medium';
      break;
    case 'knowledge':
      base = 'medium';
      break;
    case 'thread':
      base = ev.action === 'resolve' || ev.action === 'abandon' ? 'high' : 'medium';
      break;
    case 'rule':
      base = 'high';
      break;
    case 'event':
      base = 'low';
      break;
  }
  if (ev.truthStatus !== 'fact') {
    base = bumpRisk(base, 'medium');
  }
  return base;
}

/**
 * 在章节正文中核对 V01：先查指定段号，找不到再扫全章自动修正段号。
 */
export function verifyQuoteInParagraphs(
  paragraphs: string[],
  para: number,
  quote: string,
): { ok: true; correctedPara: number } | { ok: false } {
  const target = paragraphs[para - 1];
  if (target && target.includes(quote)) {
    return { ok: true, correctedPara: para };
  }
  for (let i = 0; i < paragraphs.length; i++) {
    if (paragraphs[i]!.includes(quote)) {
      return { ok: true, correctedPara: i + 1 };
    }
  }
  return { ok: false };
}

/**
 * 完整执行设计文档 6.7 节全部 17 条校验规则（V01～V17），并按段号升序推进同章“当前状态”与重新编号。
 */
export function validateExtractedBatch(
  extraction: LlmExtraction,
  catalog: ValidationCatalog,
): ValidationResult {
  const paragraphs = catalog.chapterBody ? catalog.chapterBody.split('\n') : [];
  const entByCode = new Map(catalog.entities.map((e) => [e.code, e]));
  const entById = new Map(catalog.entities.map((e) => [e.id, e]));
  const propByCode = new Map(catalog.propositions.map((p) => [p.code, p]));
  const threadByCode = new Map(catalog.threads.map((t) => [t.code, t]));
  const plotlineCodes = new Set(catalog.plotlines.map((l) => l.code));
  const ruleByCode = new Map(catalog.rules.map((r) => [r.code, r]));
  const attrDefs = new Map(catalog.attributeDefs.map((a) => [a.key, a]));
  const powerRankByName = new Map(catalog.powerLevels.map((p) => [p.name, p.rank]));

  // 构建“名字/别名 → 已有实体列表”用于 V03 精确匹配
  const matchesByName = new Map<string, EntityRow[]>();
  const registerMatch = (name: string, ent: EntityRow) => {
    const key = name.trim();
    if (!key) return;
    const list = matchesByName.get(key) ?? [];
    if (!list.some((x) => x.id === ent.id)) list.push(ent);
    matchesByName.set(key, list);
  };
  for (const ent of catalog.entities) {
    registerMatch(ent.name, ent);
    for (const a of ent.aliases) {
      registerMatch(a.alias, ent);
    }
  }

  // 未揭开的秘密称呼映射（用于 V15）
  const unrevealedAliasesByCode = new Map<
    string,
    Array<{ alias: string; realName: string; propositionId: string | null }>
  >();
  const secretPropIds = new Set<string>();
  const hiddenAliasPropIds = new Set<string>();
  for (const p of catalog.propositions) {
    if (p.is_secret === 1) secretPropIds.add(p.id);
  }
  for (const ent of catalog.entities) {
    const list: Array<{ alias: string; realName: string; propositionId: string | null }> = [];
    for (const a of ent.aliases) {
      if (a.is_secret === 1) {
        if (a.proposition_id) hiddenAliasPropIds.add(a.proposition_id);
        if (a.revealed_seq === null || a.revealed_seq > catalog.asOf) {
          list.push({ alias: a.alias, realName: ent.name, propositionId: a.proposition_id });
        }
      }
    }
    if (list.length > 0) unrevealedAliasesByCode.set(ent.code, list);
  }

  const repairErrors: string[] = [];
  const dropped: DroppedExtractionItem[] = [];
  const triggeredRules = new Set<string>();

  // ── 1. 校验并规范化新实体（V01, V03, V04） ──
  const normalizedNewEntities: NormalizedNewEntity[] = [];
  const remappedNewRef = new Map<string, string>(); // "new:名字" -> "E1"
  const declaredNewEntityNames = new Set<string>();

  for (const ne of extraction.newEntities) {
    const newRef = `new:${ne.name}`;
    declaredNewEntityNames.add(ne.name);
    let risk: RiskLevel = 'high'; // 所有新实体均需作者确认（6.8）
    const riskReasons: RiskReason[] = [];
    let evidence = { ...ne.evidence };

    if (!catalog.allowMissingQuote) {
      const qCheck = verifyQuoteInParagraphs(paragraphs, ne.evidence.para, ne.evidence.quote);
      if (!qCheck.ok) {
        triggeredRules.add('V01');
        repairErrors.push(`V01: 新实体「${ne.name}」的引文「${ne.evidence.quote}」在正文中找不到。`);
        dropped.push({
          rule: 'V01',
          summary: `新实体「${ne.name}」`,
          quote: ne.evidence.quote,
          reason: '引文未在定稿中找到，无法核实。',
        });
        continue;
      }
      evidence = { para: qCheck.correctedPara, quote: ne.evidence.quote };
    }

    // V03：名称或别名与已有实体完全相同
    const candidateEntities = new Map<string, EntityRow>();
    for (const key of [ne.name, ...ne.aliases]) {
      for (const hit of matchesByName.get(key.trim()) ?? []) {
        candidateEntities.set(hit.code, hit);
      }
    }

    let remappedToExistingCode: string | null = null;
    let ambiguousCandidateCodes: string[] = [];
    if (candidateEntities.size === 1) {
      const only = Array.from(candidateEntities.values())[0]!;
      remappedToExistingCode = only.code;
      remappedNewRef.set(newRef, only.code);
      addReason(riskReasons, 'V03', 'low', `与已有实体 ${only.code}「${only.name}」完全同名，已自动改用已有编号。`, triggeredRules);
    } else if (candidateEntities.size > 1) {
      ambiguousCandidateCodes = Array.from(candidateEntities.keys());
      risk = bumpRisk(risk, 'high');
      addReason(
        riskReasons,
        'V03',
        'high',
        `名称与多个已有实体（${ambiguousCandidateCodes.join('、')}）相同，请手动选择合并目标。`,
        triggeredRules,
      );
    }

    // V04：maybeSameAs 非空
    if (ne.maybeSameAs && ne.maybeSameAs.trim().length > 0) {
      risk = bumpRisk(risk, 'high');
      addReason(
        riskReasons,
        'V04',
        'high',
        `可能与已有实体 ${ne.maybeSameAs} 是同一对象，请确认合并还是新建。`,
        triggeredRules,
      );
    }

    // 初次提取与查漏可能分别声明同一条 new: 引用。只向作者展示一张候选卡。
    const seen = normalizedNewEntities.find(row => row.originalRef === newRef && row.type === ne.type &&
      row.remappedToExistingCode === remappedToExistingCode && row.maybeSameAs === ne.maybeSameAs);
    if (seen) {
      seen.aliases = Array.from(new Set([...seen.aliases, ...ne.aliases]));
      seen.likelyRecurring ||= ne.likelyRecurring;
      continue;
    }
    normalizedNewEntities.push({
      originalRef: newRef,
      name: ne.name,
      type: ne.type,
      aliases: [...ne.aliases],
      brief: ne.brief,
      likelyRecurring: ne.likelyRecurring,
      maybeSameAs: ne.maybeSameAs,
      evidence,
      risk,
      riskReasons,
      remappedToExistingCode,
      ambiguousCandidateCodes,
    });
  }

  const declaredNewProps = new Map(extraction.newPropositions.map((p) => [`new:${p.key}`, p]));
  const declaredNewThreads = new Map(extraction.newThreads.map((t) => [`new:${t.key}`, t]));

  // ── 2. 构建可变“当前状态快照”，按段号升序演进以精确支持 V07/V09/V10/V11/V12/V13/V14 ──
  const stateValues = new Map<string, string>(); // key: subjectCode\0attr\0slot -> value
  const relationValues = new Map<string, string>(); // key: subjectCode\0objectCode\0attr -> value
  const threadStates = new Map<string, ThreadRow['state']>();
  let latestStoryDay: number | null = catalog.latestStoryDay;

  for (const st of catalog.currentStates) {
    const subCode = st.subject_key ? entById.get(st.subject_key)?.code : undefined;
    if (!subCode || !st.attribute) continue;
    const val = st.object_key ? entById.get(st.object_key)?.code ?? st.value_text ?? '' : st.value_text ?? '';
    stateValues.set(stateMapKey(subCode, st.attribute, st.slot), val);
  }
  for (const rel of catalog.currentRelations) {
    const subCode = rel.subject_key ? entById.get(rel.subject_key)?.code : undefined;
    const objCode = rel.object_key ? entById.get(rel.object_key)?.code : undefined;
    if (!subCode || !objCode || !rel.attribute) continue;
    relationValues.set(relMapKey(subCode, objCode, rel.attribute), rel.value_text ?? String(rel.value_num ?? ''));
  }
  for (const th of catalog.threads) {
    threadStates.set(th.code, th.state);
  }

  const resolveEntityRef = (rawRef: string): { ref: string; ok: boolean; type?: EntityRow['type']; entity?: EntityRow } => {
    const mapped = remappedNewRef.get(rawRef) ?? rawRef;
    if (mapped.startsWith('new:')) {
      const name = mapped.slice(4);
      const decl = normalizedNewEntities.find((n) => n.name === name);
      if (decl && !decl.remappedToExistingCode) {
        return { ref: mapped, ok: true, type: decl.type };
      }
      if (declaredNewEntityNames.has(name) && !decl) {
        // 新实体自身因 V01 被丢弃时，引用它的条目也报 V02
        return { ref: mapped, ok: false };
      }
      return { ref: mapped, ok: false };
    }
    const existing = entByCode.get(mapped);
    if (existing) return { ref: existing.code, ok: true, type: existing.type, entity: existing };
    return { ref: mapped, ok: false };
  };

  // 先做 V01 段号修复，再按 evidence.para 升序 + 原输出顺序排序（设计文档 6.3 节）
  const orderedInputs: Array<{ raw: LlmExtractedEvent; orderIndex: number; correctedPara: number; quoteOk: boolean }> = [];
  extraction.events.forEach((raw, orderIndex) => {
    if (catalog.allowMissingQuote) {
      orderedInputs.push({ raw, orderIndex, correctedPara: raw.evidence.para, quoteOk: true });
      return;
    }
    const qCheck = verifyQuoteInParagraphs(paragraphs, raw.evidence.para, raw.evidence.quote);
    if (!qCheck.ok) {
      triggeredRules.add('V01');
      repairErrors.push(`V01: 变化「${raw.summary}」的引文「${raw.evidence.quote}」在定稿中找不到。`);
      dropped.push({
        rule: 'V01',
        summary: raw.summary,
        quote: raw.evidence.quote,
        reason: '引文未逐字出现在定稿中，无法核实，未采用。',
      });
      return;
    }
    orderedInputs.push({ raw, orderIndex, correctedPara: qCheck.correctedPara, quoteOk: true });
  });

  orderedInputs.sort((a, b) => a.correctedPara - b.correctedPara || a.orderIndex - b.orderIndex);

  const normalizedEvents: NormalizedEvent[] = [];

  for (let idx = 0; idx < orderedInputs.length; idx++) {
    const item = orderedInputs[idx]!;
    let ev: LlmExtractedEvent = {
      ...item.raw,
      evidence: { para: item.correctedPara, quote: item.raw.evidence.quote },
      surfaceNames: item.raw.surfaceNames.map((s) => ({ ...s })),
    };

    const riskReasons: RiskReason[] = [];
    const hardErrors: string[] = [];
    let risk: RiskLevel = defaultRiskForEvent(ev, attrDefs);
    let droppedThis = false;

    const surfaceMap = new Map<string, string>();
    for (const s of ev.surfaceNames) {
      const resolved = resolveEntityRef(s.entity);
      surfaceMap.set(resolved.ref, s.name.trim());
    }

    // ── V02：检查全部编号存在与 new: 声明 ──
    const checkEntityRef = (rawRef: string, roleLabel: string): string | null => {
      const res = resolveEntityRef(rawRef);
      if (!res.ok) {
        addReason(riskReasons, 'V02', 'high', `${roleLabel}引用的对象「${rawRef}」不存在或未在 newEntities 中声明。`, triggeredRules);
        hardErrors.push(`V02: ${roleLabel}引用的对象「${rawRef}」不存在或未声明。`);
        repairErrors.push(`V02: 变化「${ev.summary}」中 ${roleLabel}「${rawRef}」不存在或未声明。`);
        return null;
      }
      return res.ref;
    };

    for (const pl of ev.plotlines) {
      if (!plotlineCodes.has(pl)) {
        addReason(riskReasons, 'V02', 'high', `剧情线编号「${pl}」不存在。`, triggeredRules);
        hardErrors.push(`V02: 剧情线编号「${pl}」不存在。`);
        repairErrors.push(`V02: 变化「${ev.summary}」引用的剧情线「${pl}」不存在。`);
      }
    }

    // V15：引文出现未揭开隐藏称呼且无本名时自动补 surfaceNames，并清洗 summary
    const ensureSurface = (entityRef: string): string => {
      const explicit = surfaceMap.get(entityRef);
      if (explicit) return explicit;
      const hiddenList = unrevealedAliasesByCode.get(entityRef);
      if (!hiddenList) return '';
      const ent = entByCode.get(entityRef);
      if (!ent) return '';
      const quote = ev.evidence.quote;
      if (quote.includes(ent.name)) return '';
      for (const h of hiddenList) {
        if (quote.includes(h.alias)) {
          surfaceMap.set(entityRef, h.alias);
          ev.surfaceNames.push({ entity: entityRef, name: h.alias });
          if (ev.summary.includes(ent.name)) {
            ev = { ...ev, summary: ev.summary.split(ent.name).join(h.alias) };
          }
          addReason(riskReasons, 'V15', 'low', `已自动补全隐藏称呼「${h.alias}」。`, triggeredRules);
          return h.alias;
        }
      }
      return '';
    };

    // V14：present 变化的 storyDay 早于已知最近一天
    if (ev.timeMode === 'present' && ev.storyDay !== null) {
      if (latestStoryDay !== null && ev.storyDay < latestStoryDay) {
        risk = bumpRisk(risk, 'medium');
        addReason(
          riskReasons,
          'V14',
          'medium',
          `时间倒退：当前已知至少为第 ${latestStoryDay} 天，本条标为第 ${ev.storyDay} 天。`,
          triggeredRules,
        );
      } else if (ev.truthStatus === 'fact') {
        latestStoryDay = ev.storyDay;
      }
    }

    let subjectSurface = '';
    let objectSurface = '';
    const participantSurfaces: Record<string, string> = {};

    // ── 按类型执行 V02、V05～V13、V16、V17 ──
    if (ev.kind === 'state') {
      const subRef = checkEntityRef(ev.subject, '主语');
      const objRef = ev.object ? checkEntityRef(ev.object, '宾语') : null;
      if (subRef) {
        ev = { ...ev, subject: subRef };
        subjectSurface = ensureSurface(subRef);
      }
      if (objRef) {
        ev = { ...ev, object: objRef };
        objectSurface = ensureSurface(objRef);
      }

      if (subRef) {
        const subInfo = resolveEntityRef(subRef);
        const attrKey = normalizeAttrKey(ev.attribute);
        const attrDef = attrDefs.get(attrKey);
        let appliesOk = false;
        if (attrDef && subInfo.type) {
          try {
            const applies = JSON.parse(attrDef.applies_to_json) as string[];
            appliesOk = applies.includes(subInfo.type);
          } catch {
            appliesOk = false;
          }
        }

        // V05：未登记或不适用该类实体 => 转为 kind='event' 保留文字
        if (!attrDef || !appliesOk) {
          addReason(
            riskReasons,
            'V05',
            'low',
            `字段「${attrKey}」未登记或不适用于 ${subInfo.type ?? '未知类型'}，已转为普通事件保留文字。`,
            triggeredRules,
          );
          ev = {
            kind: 'event',
            evidence: ev.evidence,
            summary: ev.summary,
            authorNote: ev.authorNote,
            readerKnowsTruth: ev.readerKnowsTruth,
            surfaceNames: ev.surfaceNames,
            truthStatus: ev.truthStatus,
            timeMode: ev.timeMode,
            storyTimeText: ev.storyTimeText,
            storyDay: ev.storyDay,
            plotlines: ev.plotlines,
            participants: [subRef, ...(objRef ? [objRef] : [])],
            witnesses: [],
            location: null,
          };
          risk = bumpRisk(risk, defaultRiskForEvent(ev, attrDefs));
        } else {
          const isEffective = ev.truthStatus === 'fact' && ev.timeMode === 'present';
          const key = stateMapKey(subRef, attrKey, ev.slot);
          const curVal = stateValues.get(key);
          const nextVal = objRef ?? ev.value ?? (ev.valueNum !== null ? String(ev.valueNum) : '');

          // V11：clear 的目标当前不存在
          if (ev.op === 'clear' && isEffective && curVal === undefined) {
            triggeredRules.add('V11');
            dropped.push({
              rule: 'V11',
              summary: ev.summary,
              quote: ev.evidence.quote,
              reason: `试图解除「${attrDef.label}${ev.slot ? `·${ev.slot}` : ''}」，但该对象当前并无此状态。`,
            });
            droppedThis = true;
          }

          // V12：新值与当前值完全相同
          if (!droppedThis && ev.op === 'set' && isEffective && curVal !== undefined && curVal === nextVal) {
            triggeredRules.add('V12');
            dropped.push({
              rule: 'V12',
              summary: ev.summary,
              quote: ev.evidence.quote,
              reason: `「${attrDef.label}${ev.slot ? `·${ev.slot}` : ''}」当前已是「${nextVal}」，未发生变化。`,
            });
            droppedThis = true;
          }

          if (!droppedThis) {
            // V06 & V07：境界取值与倒退
            if (attrKey === 'realm' && ev.op === 'set' && ev.value) {
              const nextRank = powerRankByName.get(ev.value);
              if (nextRank === undefined) {
                risk = bumpRisk(risk, 'high');
                addReason(riskReasons, 'V06', 'high', `境界「${ev.value}」不在本书境界表中。`, triggeredRules);
              } else if (curVal !== undefined) {
                const curRank = powerRankByName.get(curVal);
                if (curRank !== undefined && nextRank < curRank) {
                  risk = bumpRisk(risk, 'high');
                  addReason(
                    riskReasons,
                    'V07',
                    'high',
                    `境界倒退：从「${curVal}」降至「${ev.value}」。`,
                    triggeredRules,
                  );
                }
              }
            }

            // V08：alive 发生变化
            if (attrKey === 'alive' && (ev.op === 'clear' || curVal !== nextVal)) {
              risk = bumpRisk(risk, 'high');
              addReason(riskReasons, 'V08', 'high', `生死状态发生变化（${curVal ?? '未知'} → ${ev.op === 'clear' ? '解除' : nextVal}）。`, triggeredRules);
            }

            // V10：损毁/耗尽物品又被持有
            if (attrKey === 'holder' && ev.op === 'set' && isEffective) {
              const itemState = stateValues.get(stateMapKey(subRef, 'item_state', ''));
              if (itemState && DESTROYED_ITEM_RE.test(itemState)) {
                risk = bumpRisk(risk, 'high');
                addReason(riskReasons, 'V10', 'high', `物品当前状态为「${itemState}」，却再次变更持有者。`, triggeredRules);
              }
            }

            // V09：已死亡人物在 present + fact 中发生主动状态动作
            if (isEffective && attrKey !== 'alive') {
              const aliveVal = stateValues.get(stateMapKey(subRef, 'alive', ''));
              if (aliveVal === 'dead') {
                risk = bumpRisk(risk, 'high');
                addReason(riskReasons, 'V09', 'high', '已死亡人物在当前事实中产生新变化。', triggeredRules);
              }
            }

            // 推进章内“当前状态”
            if (isEffective) {
              if (ev.op === 'clear') {
                stateValues.delete(key);
              } else {
                stateValues.set(key, nextVal);
              }
            }
          }
        }
      }
    } else if (ev.kind === 'resource') {
      const subRef = checkEntityRef(ev.subject, '主语');
      if (subRef) {
        ev = { ...ev, subject: subRef };
        subjectSurface = ensureSurface(subRef);
      }
    } else if (ev.kind === 'relation') {
      const subRef = checkEntityRef(ev.subject, '主语');
      const objRef = checkEntityRef(ev.object, '宾语');
      if (subRef) {
        ev = { ...ev, subject: subRef };
        subjectSurface = ensureSurface(subRef);
      }
      if (objRef) {
        ev = { ...ev, object: objRef };
        objectSurface = ensureSurface(objRef);
      }
      if (subRef && objRef) {
        const isEffective = ev.truthStatus === 'fact' && ev.timeMode === 'present';
        const key = relMapKey(subRef, objRef, ev.attribute);
        const curVal = relationValues.get(key);
        const nextVal = ev.value ?? String(ev.score ?? '');
        if (ev.op === 'clear' && isEffective && curVal === undefined) {
          triggeredRules.add('V11');
          dropped.push({
            rule: 'V11',
            summary: ev.summary,
            quote: ev.evidence.quote,
            reason: '试图解除的关系当前不存在。',
          });
          droppedThis = true;
        } else if (ev.op === 'set' && isEffective && curVal !== undefined && curVal === nextVal) {
          triggeredRules.add('V12');
          dropped.push({
            rule: 'V12',
            summary: ev.summary,
            quote: ev.evidence.quote,
            reason: '关系取值与当前完全相同，未发生变化。',
          });
          droppedThis = true;
        } else if (isEffective) {
          if (ev.op === 'clear') relationValues.delete(key);
          else relationValues.set(key, nextVal);
        }
      }
    } else if (ev.kind === 'knowledge') {
      let subRef: string | null = null;
      if (ev.holderKind === 'character') {
        if (!ev.holder) {
          addReason(riskReasons, 'V02', 'high', '知情者类型为 character 时必须填写 holder。', triggeredRules);
          hardErrors.push('V02: holder 缺失。');
          repairErrors.push(`V02: 变化「${ev.summary}」缺少 holder。`);
        } else {
          subRef = checkEntityRef(ev.holder, '知情者');
          if (subRef) {
            ev = { ...ev, holder: subRef };
            subjectSurface = ensureSurface(subRef);
          }
        }
      }

      if (ev.proposition.startsWith('new:')) {
        if (!declaredNewProps.has(ev.proposition)) {
          addReason(riskReasons, 'V02', 'high', `命题「${ev.proposition}」未在 newPropositions 中声明。`, triggeredRules);
          hardErrors.push(`V02: 命题「${ev.proposition}」未声明。`);
          repairErrors.push(`V02: 变化「${ev.summary}」引用的命题「${ev.proposition}」未声明。`);
        } else {
          const np = declaredNewProps.get(ev.proposition)!;
          if (ev.holderKind === 'reader' && ev.stance === 'knows' && np.isSecret) {
            risk = bumpRisk(risk, 'high');
            addReason(riskReasons, 'V16', 'high', '读者得知秘密命题，请作者逐条核实。', triggeredRules);
          }
        }
      } else {
        const prop = propByCode.get(ev.proposition);
        if (!prop) {
          addReason(riskReasons, 'V02', 'high', `命题编号「${ev.proposition}」不存在。`, triggeredRules);
          hardErrors.push(`V02: 命题编号「${ev.proposition}」不存在。`);
          repairErrors.push(`V02: 变化「${ev.summary}」引用的命题「${ev.proposition}」不存在。`);
        } else if (
          ev.holderKind === 'reader' &&
          ev.stance === 'knows' &&
          (secretPropIds.has(prop.id) || hiddenAliasPropIds.has(prop.id))
        ) {
          risk = bumpRisk(risk, 'high');
          addReason(
            riskReasons,
            'V16',
            'high',
            hiddenAliasPropIds.has(prop.id)
              ? `本条将向读者揭开隐藏身份（命题 ${prop.code}）。`
              : `本条将向读者揭开秘密命题 ${prop.code}。`,
            triggeredRules,
          );
        }
      }
    } else if (ev.kind === 'thread') {
      if (ev.thread.startsWith('new:')) {
        if (!declaredNewThreads.has(ev.thread)) {
          addReason(riskReasons, 'V02', 'high', `线索「${ev.thread}」未在 newThreads 中声明。`, triggeredRules);
          hardErrors.push(`V02: 线索「${ev.thread}」未声明。`);
          repairErrors.push(`V02: 变化「${ev.summary}」引用的线索「${ev.thread}」未声明。`);
        } else if (ev.action === 'resolve' || ev.action === 'abandon') {
          threadStates.set(ev.thread, ev.action === 'resolve' ? 'resolved' : 'abandoned');
        } else {
          threadStates.set(ev.thread, 'open');
        }
      } else {
        const th = threadByCode.get(ev.thread);
        if (!th) {
          addReason(riskReasons, 'V02', 'high', `线索编号「${ev.thread}」不存在。`, triggeredRules);
          hardErrors.push(`V02: 线索编号「${ev.thread}」不存在。`);
          repairErrors.push(`V02: 变化「${ev.summary}」引用的线索「${ev.thread}」不存在。`);
        } else {
          const curState = threadStates.get(th.code) ?? th.state;
          // V13：已收或已放弃线索再次发生动作
          if (curState === 'resolved' || curState === 'abandoned') {
            risk = bumpRisk(risk, 'high');
            addReason(
              riskReasons,
              'V13',
              'high',
              `线索 ${th.code}「${th.title}」已处于${curState === 'resolved' ? '已收' : '已放弃'}状态，却再次出现动作「${ev.action}」。`,
              triggeredRules,
            );
          }
          if (ev.truthStatus !== 'dream') {
            threadStates.set(
              th.code,
              ev.action === 'resolve' ? 'resolved' : ev.action === 'abandon' ? 'abandoned' : 'open',
            );
          }
        }
      }
    } else if (ev.kind === 'rule') {
      // V02 例外（已更新进设计文档 6.7）：kind='rule' 允许 new: 直接随条目登记新规则
      if (!ev.rule.startsWith('new:') && !ruleByCode.has(ev.rule)) {
        addReason(riskReasons, 'V02', 'high', `规则编号「${ev.rule}」不存在。`, triggeredRules);
        hardErrors.push(`V02: 规则编号「${ev.rule}」不存在。`);
        repairErrors.push(`V02: 变化「${ev.summary}」引用的规则「${ev.rule}」不存在。`);
      }
      // V17：规则新增、修改、例外一律高风险
      risk = bumpRisk(risk, 'high');
      addReason(riskReasons, 'V17', 'high', `涉及世界规则${ev.action === 'add' ? '新增' : ev.action === 'amend' ? '修改' : '例外'}，必须由作者确认。`, triggeredRules);
    } else if (ev.kind === 'event') {
      const nextParticipants: string[] = [];
      for (const p of ev.participants) {
        const ref = checkEntityRef(p, '参与者');
        if (ref) {
          nextParticipants.push(ref);
          const sName = ensureSurface(ref);
          if (sName) participantSurfaces[ref] = sName;

          if (ev.truthStatus === 'fact' && ev.timeMode === 'present') {
            // V09：已死亡人物出现在 present + fact 情节参与者中
            if (stateValues.get(stateMapKey(ref, 'alive', '')) === 'dead') {
              risk = bumpRisk(risk, 'high');
              addReason(riskReasons, 'V09', 'high', `已死亡人物（${ref}）作为参与者出现在当前事实事件中。`, triggeredRules);
            }
            // V10：损毁/耗尽物品再次在事件中被使用
            const itemState = stateValues.get(stateMapKey(ref, 'item_state', ''));
            if (itemState && DESTROYED_ITEM_RE.test(itemState)) {
              risk = bumpRisk(risk, 'high');
              addReason(riskReasons, 'V10', 'high', `物品（${ref}）已处于「${itemState}」状态，却再次在事件中被使用。`, triggeredRules);
            }
          }
        }
      }
      const nextWitnesses: string[] = [];
      for (const w of ev.witnesses) {
        const ref = checkEntityRef(w, '在场者');
        if (ref) {
          nextWitnesses.push(ref);
          const sName = ensureSurface(ref);
          if (sName) participantSurfaces[ref] = sName;
        }
      }
      const locRef = ev.location ? checkEntityRef(ev.location, '地点') : null;
      ev = {
        ...ev,
        participants: nextParticipants,
        witnesses: nextWitnesses,
        location: locRef,
      };
    }

    if (droppedThis) continue;

    // 所有非 fact 且含未揭开身份的，再确认风险至少为 medium
    if (ev.truthStatus !== 'fact') {
      risk = bumpRisk(risk, 'medium');
    }

    normalizedEvents.push({
      event: ev,
      orderIndex: item.orderIndex,
      ordinal: (normalizedEvents.length + 1) * 1000,
      risk,
      riskReasons,
      subjectSurface,
      objectSurface,
      participantSurfaces,
      hardErrors,
    });
  }

  return {
    newEntities: normalizedNewEntities,
    newPropositions: extraction.newPropositions,
    newThreads: extraction.newThreads,
    events: normalizedEvents,
    dropped,
    repairErrors,
    triggeredRules: Array.from(triggeredRules).sort(),
  };
}

/**
 * 构建用于 ValidationCatalog 的辅助工具（供校验单条手动录入/编辑项）。
 */
export function isUnwaivableRule(ruleCode: string): boolean {
  return ruleCode === 'V01' || ruleCode === 'V02';
}
