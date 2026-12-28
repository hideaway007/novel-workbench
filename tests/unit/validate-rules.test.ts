import { describe, expect, it } from 'vitest';
import type { LlmExtractedEvent } from '../../src/shared/contracts.js';
import type {
  AttributeDefRow,
  EntityRow,
  LedgerRow,
  PlotlineRow,
  PowerLevelRow,
  PropositionRow,
  ThreadRow,
  WorldRuleRow,
} from '../../src/server/memory/queries.js';
import { validateExtractedBatch, type ValidationCatalog } from '../../src/server/memory/validate.js';

function baseEvent(override: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    evidence: { para: 1, quote: '林凡推开门。' },
    summary: '林凡推开门',
    authorNote: '',
    readerKnowsTruth: true,
    surfaceNames: [],
    truthStatus: 'fact',
    timeMode: 'present',
    storyTimeText: '',
    storyDay: null,
    plotlines: [],
    ...override,
  };
}

function asEv(obj: Record<string, unknown>): LlmExtractedEvent {
  return obj as unknown as LlmExtractedEvent;
}

function makeCatalog(partial: Partial<ValidationCatalog> = {}): ValidationCatalog {
  const e1: EntityRow = {
    id: 'id-e1', book_id: 'b', code: 'E1', type: 'character', name: '林凡', tier: 'core',
    description: '', profile_json: '{}', secret_notes: '', first_seq: 1, created_seq: 0,
    merged_into: null, is_provisional: 0, created_at: '', updated_at: '',
    aliases: [{ id: 'a1', book_id: 'b', entity_id: 'id-e1', alias: '林师兄', kind: 'name', is_secret: 0, proposition_id: null, revealed_seq: null }],
  };
  const e2: EntityRow = {
    id: 'id-e2', book_id: 'b', code: 'E2', type: 'character', name: '沈岳', tier: 'core',
    description: '', profile_json: '{}', secret_notes: '', first_seq: 1, created_seq: 0,
    merged_into: null, is_provisional: 0, created_at: '', updated_at: '',
    aliases: [{ id: 'a2', book_id: 'b', entity_id: 'id-e2', alias: '黑袍人', kind: 'disguise', is_secret: 1, proposition_id: 'id-p1', revealed_seq: null }],
  };
  const e3: EntityRow = {
    id: 'id-e3', book_id: 'b', code: 'E3', type: 'item', name: '玉佩', tier: 'important',
    description: '', profile_json: '{}', secret_notes: '', first_seq: 1, created_seq: 0,
    merged_into: null, is_provisional: 0, created_at: '', updated_at: '', aliases: [],
  };
  const e4: EntityRow = {
    id: 'id-e4', book_id: 'b', code: 'E4', type: 'character', name: '林师兄', tier: 'minor',
    description: '', profile_json: '{}', secret_notes: '', first_seq: null, created_seq: 0,
    merged_into: null, is_provisional: 0, created_at: '', updated_at: '', aliases: [],
  };
  const attrs: AttributeDefRow[] = [
    { id: '1', book_id: null, key: 'alive', label: '生死', applies_to_json: '["character"]', uses_slot: 0, default_risk: 'high', guidance: '' },
    { id: '2', book_id: null, key: 'realm', label: '境界', applies_to_json: '["character"]', uses_slot: 0, default_risk: 'medium', guidance: '' },
    { id: '3', book_id: null, key: 'injury', label: '伤病', applies_to_json: '["character"]', uses_slot: 1, default_risk: 'medium', guidance: '' },
    { id: '4', book_id: null, key: 'holder', label: '持有者', applies_to_json: '["item"]', uses_slot: 0, default_risk: 'medium', guidance: '' },
    { id: '5', book_id: null, key: 'item_state', label: '物品状态', applies_to_json: '["item"]', uses_slot: 0, default_risk: 'medium', guidance: '' },
  ];
  const powers: PowerLevelRow[] = [
    { id: 'pw1', book_id: 'b', system: 'default', rank: 1, name: '炼气九层', meaning: '', aliases_json: '[]' },
    { id: 'pw2', book_id: 'b', system: 'default', rank: 2, name: '筑基初期', meaning: '', aliases_json: '[]' },
    { id: 'pw3', book_id: 'b', system: 'default', rank: 3, name: '筑基中期', meaning: '', aliases_json: '[]' },
  ];
  const props: PropositionRow[] = [
    { id: 'id-p1', book_id: 'b', code: 'P1', text: '沈岳就是黑袍人', truth: 'true', is_secret: 1, topic_entity_ids_json: '[]', is_provisional: 0, created_seq: 0 },
    { id: 'id-p2', book_id: 'b', code: 'P2', text: '今日下雨', truth: 'true', is_secret: 0, topic_entity_ids_json: '[]', is_provisional: 0, created_seq: 0 },
  ];
  const threads: ThreadRow[] = [
    { id: 'id-f1', book_id: 'b', code: 'F1', type: 'foreshadow', title: '已收线索', description: '', secret_answer: '', importance: 2, plant_volume_idx: null, resolve_volume_idx: null, due_from_seq: null, due_to_seq: null, plotline_id: null, is_provisional: 0, created_seq: 0, state: 'resolved', last_action: 'resolve', last_seq: 2, is_overdue: false, is_stale_long: false },
    { id: 'id-f2', book_id: 'b', code: 'F2', type: 'foreshadow', title: '进行中线索', description: '', secret_answer: '', importance: 2, plant_volume_idx: null, resolve_volume_idx: null, due_from_seq: null, due_to_seq: null, plotline_id: null, is_provisional: 0, created_seq: 0, state: 'open', last_action: 'plant', last_seq: 1, is_overdue: false, is_stale_long: false },
  ];
  const rules: WorldRuleRow[] = [
    { id: 'id-r1', book_id: 'b', code: 'R1', category: 'magic', text: '禁飞', current_text: '禁飞', boundary: '', cost: '', author_only: 0, is_provisional: 0, created_seq: 0, exceptions: [] },
  ];
  const plotlines: PlotlineRow[] = [
    { id: 'id-l1', book_id: 'b', code: 'L1', title: '主线', kind: 'goal', description: '', secret_notes: '', status: 'active', created_seq: 0 },
  ];
  void e4;
  return {
    chapterBody: '林凡推开门。\n黑袍人夺走玉佩。\n林凡突破到筑基初期。\n沈岳已死。\n林凡左臂受伤。\n林凡左臂痊愈。',
    entities: [e1, e2, e3],
    propositions: props,
    threads,
    plotlines,
    rules,
    powerLevels: powers,
    attributeDefs: attrs,
    currentStates: [],
    currentRelations: [],
    latestStoryDay: 5,
    asOf: 5,
    ...partial,
  };
}

function makeStateRow(subjectKey: string, attr: string, slot: string, valueText: string, objectKey: string | null = null): LedgerRow {
  return {
    id: 'ev', book_id: 'b', chapter_id: 'c', revision_id: 'r', seq: 1, ordinal: 1000, kind: 'state',
    subject_id: subjectKey, object_id: objectKey, subject_key: subjectKey, object_key: objectKey,
    subject_called: '', object_called: '', attribute: attr, slot, op: 'set', value_text: valueText, value_num: null,
    proposition_id: null, holder_kind: null, stance: null, learned_by: null, thread_id: null, thread_action: null,
    rule_id: null, rule_action: null, truth_status: 'fact', time_mode: 'present', story_day: null, story_time_text: '',
    expires_text: '', expires_story_day: null, author_only: 0, reader_knows_truth: 1, subject_surface: '', object_surface: '',
    summary: '', author_note: '', evidence_quote: '', evidence_para: 1, risk: 'medium', risk_reasons_json: '[]',
    status: 'confirmed', origin: 'extracted', supersedes_id: null, created_at: '', decided_at: '',
  };
}

describe('6.7 校验规则 V01～V17 正反测试', () => {
  it('V01: 错段号自动修正；不存在引文丢弃并报修复错误', () => {
    const cat = makeCatalog();
    const ok = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent({ evidence: { para: 1, quote: '黑袍人夺走玉佩。' } }), kind: 'event', participants: ['E2'], witnesses: [], location: null })],
    }, cat);
    expect(ok.events).toHaveLength(1);
    expect(ok.events[0]!.event.evidence.para).toBe(2);

    const bad = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent({ evidence: { para: 1, quote: '根本不存在的话' } }), kind: 'event', participants: ['E1'], witnesses: [], location: null })],
    }, cat);
    expect(bad.events).toHaveLength(0);
    expect(bad.dropped[0]?.rule).toBe('V01');
    expect(bad.repairErrors.length).toBeGreaterThan(0);
  });

  it('V02: 不存在编号触发硬错误；kind=rule 允许 new: 直接登记', () => {
    const cat = makeCatalog();
    const bad = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent(), kind: 'event', participants: ['E99'], witnesses: [], location: null })],
    }, cat);
    expect(bad.events[0]!.hardErrors.length).toBeGreaterThan(0);
    expect(bad.triggeredRules).toContain('V02');

    const ruleOk = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'rule', rule: 'new:夜间宵禁', action: 'add', ruleText: '夜间不得出门' } as LlmExtractedEvent],
    }, cat);
    expect(ruleOk.events[0]!.hardErrors).toHaveLength(0);
    expect(ruleOk.events[0]!.risk).toBe('high');
    expect(ruleOk.triggeredRules).toContain('V17');
  });

  it('V03: 同名唯一自动改指；多同名标高风险', () => {
    const cat = makeCatalog();
    const unique = validateExtractedBatch({
      newEntities: [{ name: '林师兄', type: 'character', aliases: [], brief: '弟子', likelyRecurring: false, maybeSameAs: null, evidence: { para: 1, quote: '林凡推开门。' } }],
      newPropositions: [], newThreads: [], events: [],
    }, cat);
    expect(unique.newEntities[0]!.remappedToExistingCode).toBe('E1');

    const dupEntity: EntityRow = { ...cat.entities[0]!, id: 'id-e4', code: 'E4', name: '林师兄', aliases: [] };
    const multi = validateExtractedBatch({
      newEntities: [{ name: '林师兄', type: 'character', aliases: [], brief: '弟子', likelyRecurring: false, maybeSameAs: null, evidence: { para: 1, quote: '林凡推开门。' } }],
      newPropositions: [], newThreads: [], events: [],
    }, makeCatalog({ entities: [...cat.entities, dupEntity] }));
    expect(multi.newEntities[0]!.remappedToExistingCode).toBeNull();
    expect(multi.newEntities[0]!.risk).toBe('high');
    expect(multi.newEntities[0]!.ambiguousCandidateCodes).toEqual(['E1', 'E4']);
  });

  it('V04: maybeSameAs 非空标高风险；为空不触发 V04', () => {
    const cat = makeCatalog();
    const hit = validateExtractedBatch({
      newEntities: [{ name: '阿凡', type: 'character', aliases: [], brief: '', likelyRecurring: true, maybeSameAs: 'E1', evidence: { para: 1, quote: '林凡推开门。' } }],
      newPropositions: [], newThreads: [], events: [],
    }, cat);
    expect(hit.triggeredRules).toContain('V04');
    expect(hit.newEntities[0]!.risk).toBe('high');

    const clean = validateExtractedBatch({
      newEntities: [{ name: '周衡', type: 'character', aliases: [], brief: '', likelyRecurring: true, maybeSameAs: null, evidence: { para: 1, quote: '林凡推开门。' } }],
      newPropositions: [], newThreads: [], events: [],
    }, cat);
    expect(clean.triggeredRules).not.toContain('V04');
  });

  it('V05: 未登记或不适用字段转为 event；合法字段保留 state', () => {
    const cat = makeCatalog();
    const bad = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E3', attribute: 'realm', slot: '', op: 'set', value: '筑基初期', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(bad.events[0]!.event.kind).toBe('event');
    expect(bad.triggeredRules).toContain('V05');

    const ok = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E1', attribute: 'realm', slot: '', op: 'set', value: '筑基初期', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(ok.events[0]!.event.kind).toBe('state');
    expect(ok.triggeredRules).not.toContain('V05');
  });

  it('V06 与 V07: 未知境界高风险；境界倒退高风险；正常突破非高风险', () => {
    const cat = makeCatalog({ currentStates: [makeStateRow('id-e1', 'realm', '', '筑基初期')] });
    const unknown = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E1', attribute: 'realm', slot: '', op: 'set', value: '金丹大圆满', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(unknown.triggeredRules).toContain('V06');
    expect(unknown.events[0]!.risk).toBe('high');

    const regress = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E1', attribute: 'realm', slot: '', op: 'set', value: '炼气九层', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(regress.triggeredRules).toContain('V07');
    expect(regress.events[0]!.risk).toBe('high');

    const up = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E1', attribute: 'realm', slot: '', op: 'set', value: '筑基中期', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(up.triggeredRules).not.toContain('V06');
    expect(up.triggeredRules).not.toContain('V07');
    expect(up.events[0]!.risk).toBe('medium');
  });

  it('V08 与 V09: alive 变化高风险；已死人物在 present+fact 行动高风险，梦中不算', () => {
    const cat = makeCatalog({ currentStates: [makeStateRow('id-e2', 'alive', '', 'dead')] });
    const revive = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E2', attribute: 'alive', slot: '', op: 'set', value: 'alive', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(revive.triggeredRules).toContain('V08');
    expect(revive.events[0]!.risk).toBe('high');

    const deadAct = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent(), kind: 'event', participants: ['E2'], witnesses: [], location: null })],
    }, cat);
    expect(deadAct.triggeredRules).toContain('V09');

    const deadDream = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent({ truthStatus: 'dream', timeMode: 'unreal' }), kind: 'event', participants: ['E2'], witnesses: [], location: null })],
    }, cat);
    expect(deadDream.triggeredRules).not.toContain('V09');
  });

  it('V10: 损毁物品再次被持有高风险；完好物品正常', () => {
    const broken = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E3', attribute: 'holder', slot: '', op: 'set', value: '林凡', valueNum: null, object: 'E1', expiresText: '' } as LlmExtractedEvent],
    }, makeCatalog({ currentStates: [makeStateRow('id-e3', 'item_state', '', '损毁')] }));
    expect(broken.triggeredRules).toContain('V10');

    const fine = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E3', attribute: 'holder', slot: '', op: 'set', value: '林凡', valueNum: null, object: 'E1', expiresText: '' } as LlmExtractedEvent],
    }, makeCatalog({ currentStates: [makeStateRow('id-e3', 'item_state', '', '完好')] }));
    expect(fine.triggeredRules).not.toContain('V10');
  });

  it('V11 与 V12: clear 不存在丢弃、同值丢弃；查漏补出的早段变化不会盖过后段', () => {
    const cat = makeCatalog({ currentStates: [makeStateRow('id-e1', 'realm', '', '筑基初期')] });
    const v11 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E1', attribute: 'injury', slot: '右腿', op: 'clear', value: null, valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(v11.events).toHaveLength(0);
    expect(v11.dropped[0]?.rule).toBe('V11');

    const v12 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'state', subject: 'E1', attribute: 'realm', slot: '', op: 'set', value: '筑基初期', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent],
    }, cat);
    expect(v12.events).toHaveLength(0);
    expect(v12.dropped[0]?.rule).toBe('V12');

    // 验收 16：故意把第 6 段“痊愈”放在数组前面、第 5 段“受伤”放在数组后面（模拟查漏追加在末尾）
    const ordered = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [
        { ...baseEvent({ evidence: { para: 6, quote: '林凡左臂痊愈。' }, summary: '痊愈' }), kind: 'state', subject: 'E1', attribute: 'injury', slot: '左臂', op: 'clear', value: null, valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent,
        { ...baseEvent({ evidence: { para: 5, quote: '林凡左臂受伤。' }, summary: '受伤' }), kind: 'state', subject: 'E1', attribute: 'injury', slot: '左臂', op: 'set', value: '骨裂', valueNum: null, object: null, expiresText: '' } as LlmExtractedEvent,
      ],
    }, makeCatalog());
    expect(ordered.events).toHaveLength(2);
    expect(ordered.events[0]!.event.summary).toBe('受伤');
    expect(ordered.events[1]!.event.summary).toBe('痊愈');
    expect(ordered.events[0]!.ordinal).toBeLessThan(ordered.events[1]!.ordinal);
  });

  it('V13 与 V14: 已收线索再动作高风险；时间倒退中风险', () => {
    const cat = makeCatalog();
    const v13 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'thread', thread: 'F1', action: 'advance' } as LlmExtractedEvent],
    }, cat);
    expect(v13.triggeredRules).toContain('V13');
    expect(v13.events[0]!.risk).toBe('high');

    const v13Ok = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'thread', thread: 'F2', action: 'advance' } as LlmExtractedEvent],
    }, cat);
    expect(v13Ok.triggeredRules).not.toContain('V13');

    const v14 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent({ storyDay: 3 }), kind: 'event', participants: ['E1'], witnesses: [], location: null })],
    }, cat);
    expect(v14.triggeredRules).toContain('V14');
    expect(v14.events[0]!.risk).toBe('medium');

    const v14Ok = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent({ storyDay: 6 }), kind: 'event', participants: ['E1'], witnesses: [], location: null })],
    }, cat);
    expect(v14Ok.triggeredRules).not.toContain('V14');
  });

  it('V15、V16、V17: 自动补隐藏称呼并洗真名；揭开秘密高风险；规则修改高风险', () => {
    const cat = makeCatalog();
    const v15 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [asEv({ ...baseEvent({ evidence: { para: 2, quote: '黑袍人夺走玉佩。' }, summary: '沈岳夺走玉佩' }), kind: 'event', participants: ['E2', 'E3'], witnesses: [], location: null })],
    }, cat);
    expect(v15.triggeredRules).toContain('V15');
    expect(v15.events[0]!.participantSurfaces['E2']).toBe('黑袍人');
    expect(v15.events[0]!.event.summary).toBe('黑袍人夺走玉佩');

    const v16 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'knowledge', holderKind: 'reader', holder: null, proposition: 'P1', stance: 'knows', learnedBy: 'witnessed' } as LlmExtractedEvent],
    }, cat);
    expect(v16.triggeredRules).toContain('V16');
    expect(v16.events[0]!.risk).toBe('high');

    const v16Ok = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'knowledge', holderKind: 'reader', holder: null, proposition: 'P2', stance: 'knows', learnedBy: 'witnessed' } as LlmExtractedEvent],
    }, cat);
    expect(v16Ok.triggeredRules).not.toContain('V16');

    const v17 = validateExtractedBatch({
      newEntities: [], newPropositions: [], newThreads: [],
      events: [{ ...baseEvent(), kind: 'rule', rule: 'R1', action: 'exception', ruleText: '雷雨夜除外' } as LlmExtractedEvent],
    }, cat);
    expect(v17.triggeredRules).toContain('V17');
    expect(v17.events[0]!.risk).toBe('high');
  });
});
