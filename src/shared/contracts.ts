/**
 * AI 长篇网文工作台 · 数据契约（zod 4）
 *
 * 开发时复制到 src/shared/contracts.ts，作为前后端和模型输出的唯一类型来源。
 *
 * 规则：
 * 1. 名称以 Llm 开头的 schema 是“模型输出”。所有字段必填，可空用 .nullable()，不用 .optional()
 *    （部分模型的严格 JSON Schema 模式要求全字段必填）。
 * 2. 模型只能用短编号引用已有对象：实体 E1、命题 P1、线索 F1、剧情线 L1、规则 R1；
 *    材料来源用 S1、S2…（对应 context_items.ord）。
 * 3. schema 只校验结构。“编号是否存在、原文是否真的在正文里”等业务校验写在各模块的 validate 函数里。
 */
import { z } from 'zod';

const text = z.string().min(1);
const code = (prefix: string) => z.string().regex(new RegExp(`^${prefix}[1-9]\\d*$`));
export const EntityCode = code('E');
export const PropositionCode = code('P');
export const ThreadCode = code('F');
export const PlotlineCode = code('L');
export const RuleCode = code('R');
export const SourceLabel = code('S');

/** 引用已有对象用编号；本章新出现的用 new:名字，且必须在对应的 new… 列表中声明 */
export const EntityRef = z.string().regex(/^(E[1-9]\d*|new:.+)$/);
export const PropositionRef = z.string().regex(/^(P[1-9]\d*|new:.+)$/);
export const ThreadRef = z.string().regex(/^(F[1-9]\d*|new:.+)$/);

/** 段号，从 1 开始，对应正文按行切分后的非空段落 */
export const ParaNo = z.number().int().min(1);
/** 正文逐字片段 */
export const Quote = z.object({ para: ParaNo, quote: text });
export type Quote = z.infer<typeof Quote>;

// ───────────────────────────── 一、书的设置与人物卡 ─────────────────────────────

export const BookSettings = z.object({
  targetChars: z.number().int().min(500).max(20000).default(3000),
  charTolerance: z.number().min(0.05).max(0.5).default(0.2),
  sceneCountMin: z.number().int().min(1).max(6).default(1),
  sceneCountMax: z.number().int().min(1).max(6).default(3),
  writerPacketTokens: z.number().int().default(24000),
  plannerPacketTokens: z.number().int().default(40000),
  autofixMaxRounds: z.number().int().min(0).max(3).default(2),
  keyChapterVariants: z.number().int().min(1).max(3).default(1),
  fullReadOnKeyChapters: z.boolean().default(true),
  budgetLimit: z.number().positive().nullable().default(null),   // 单书费用上限，单位与模型单价一致；null = 不限
  forbiddenPhrases: z.array(z.string()).default([]),
  fatigueWords: z.record(z.string(), z.number().int()).default({}),
});
export type BookSettings = z.infer<typeof BookSettings>;

export const CharacterProfile = z.object({
  role: z.string(),            // 主角 / 对手 / 导师 …
  desire: z.string(),          // 想要什么
  fear: z.string(),
  flaw: z.string(),            // 会让他付出代价的缺点
  speech: z.object({
    habits: z.array(z.string()),       // 句长、口头禅、称呼习惯
    avoids: z.array(z.string()),       // 回避的话题
    liesBy: z.string(),                // 撒谎或搪塞的方式
    samples: z.array(z.string()),      // 对白样例，3～6 句
  }),
});
export type CharacterProfile = z.infer<typeof CharacterProfile>;

// ───────────────────────────── 二、章节细纲 ─────────────────────────────

export const HookType = z.enum(['reveal', 'crisis', 'interrupted_action', 'choice', 'mystery_object', 'arrival', 'countdown', 'emotional_aftershock', 'goal_shift', 'quiet_unease']);
export const PayoffType = z.enum(['victory', 'recognition', 'reveal', 'gain', 'breakthrough', 'revenge', 'rescue', 'romance', 'humor', 'none']);

/** 出场者。as = 他在本章以什么称呼出现；用本名时填空串。隐藏身份必须填，如 { entity: 'E2', as: '黑袍人' } */
export const Cast = z.object({ entity: EntityRef, as: z.string() });
export type Cast = z.infer<typeof Cast>;

export const Scene = z.object({
  idx: z.number().int().min(1),
  pov: Cast,
  location: text,
  characters: z.array(Cast),   // 含视角人物
  goal: text,                  // 视角人物这场想要什么
  conflict: text,              // 谁/什么在阻拦
  turn: text,                  // 场景结束时什么变了
  delivery: text.optional(),   // 可由读者从正文验证的具体事件。兼容旧细纲和作者手写稿。
  directives: z.array(text),   // 给写手的具体指令；不得包含真相
  targetChars: z.number().int().min(200),
});
export type Scene = z.infer<typeof Scene>;

export const ExpectedChange = z.object({
  kind: z.enum(['state', 'resource', 'relation', 'knowledge', 'thread', 'rule', 'event']),
  subject: EntityCode.nullable(),
  thread: ThreadCode.nullable(),
  description: text,
});

/** 细纲合同。带 author 前缀的字段只有作者视图能看，写作时必须剥离。 */
export const ChapterContract = z.object({
  title: text,
  summary: text,               // 100～200 字，这一章讲什么
  change: text,                // 本章之后什么不一样了
  price: text,                 // 谁付出了什么代价
  scenes: z.array(Scene).min(1),
  hook: z.object({ type: HookType, text }),
  payoffs: z.array(PayoffType),
  threads: z.array(z.object({
    thread: ThreadCode.nullable(),       // null = 新线索
    action: z.enum(['plant', 'advance', 'mislead', 'resolve', 'abandon']),
    how: text,                           // 写手看得到，不得写谜底
  })),
  entities: z.array(EntityCode),         // 本章涉及的全部已有实体；仅供检索，不给写手
  newEntities: z.array(z.object({ name: text, type: z.enum(['character', 'location', 'item', 'faction', 'skill', 'other']), brief: text })),
  expectedChanges: z.array(ExpectedChange),
  reveals: z.array(PropositionCode),     // 本章明确要向读者揭开的秘密；只有列在这里的才会交给写手
  forbidden: z.array(text),              // 本章不许发生的事，用不泄密的话写
  authorNotes: z.string(),               // 作者视图专用：真相、铺垫意图
});
export type ChapterContract = z.infer<typeof ChapterContract>;

/**
 * 写手能看到的合同，由程序从 ChapterContract 转换（toWriterContract），不是直接删字段：
 * 出场者只给称呼，不给编号；mislead 显示为 advance；reveals 换成命题原文。
 * 逐项列出字段，以后 ChapterContract 新增字段默认不会泄露。
 */
export const WriterContract = z.strictObject({
  title: text, summary: text, change: text, price: text,
  scenes: z.array(z.strictObject({
    idx: z.number().int(), pov: text, location: text, characters: z.array(text),
    goal: text, conflict: text, turn: text, directives: z.array(text), targetChars: z.number().int(),
  })),
  hook: z.object({ type: HookType, text }),
  payoffs: z.array(PayoffType),
  threads: z.array(z.strictObject({ title: text, action: z.enum(['plant', 'advance', 'resolve', 'abandon']), how: text })),
  newEntities: z.array(z.object({ name: text, type: z.string(), brief: text })),
  reveals: z.array(text),
  forbidden: z.array(text),
});
export type WriterContract = z.infer<typeof WriterContract>;

export const LlmCliches = z.object({
  cliches: z.array(z.object({ text, why: text })).min(3).max(5),
});
export const LlmProposals = z.object({
  proposals: z.array(z.object({
    angle: z.enum(['desire', 'cost', 'information_gap']),
    pitch: text,                         // 一句话说明与另外两个有何不同
    // 只在接收模型候选时容错非剧情性的收益标签。保存、手写和正文合同仍使用严格枚举。
    contract: ChapterContract.extend({ payoffs:z.array(PayoffType.catch('none')) }),
  })).length(3),
});
export const LlmProposalReview = z.object({
  missing: z.array(z.object({ proposal: z.number().int().min(0).max(2), reason: text })).optional(),
  sameAs: z.array(z.object({ a: z.number().int(), b: z.number().int(), why: text })),
  leaks: z.array(z.object({ proposal: z.number().int(), field: text, quote: text, secret: PropositionCode.nullable(), why: text })),
  clicheHits: z.array(z.object({ proposal: z.number().int(), cliche: text })),
});

// ───────────────────────────── 三、备料 ─────────────────────────────

/** 依赖规划：根据细纲推断“写这章还需要查什么”。 */
export const LlmDependencyPlan = z.object({
  extraEntities: z.array(z.object({ entity: EntityCode, why: text })),
  extraThreads: z.array(z.object({ thread: ThreadCode, why: text })),
  propositions: z.array(z.object({ proposition: PropositionCode, why: text })),
  queries: z.array(z.object({ query: text, why: text })).max(8),   // 去原文里搜的短语或问题
  sceneTypes: z.array(z.enum(['narration', 'dialogue', 'action', 'emotion', 'humor'])),
});

/** 材料备好后，检查还缺什么。 */
export const LlmGapAnalysis = z.object({
  gaps: z.array(z.object({
    question: text,
    why: text,
    blocking: z.boolean(),               // 不回答就会编错前文 → true
    options: z.array(z.string()),
  })).max(5),
});

/** 对一个缺口再检索后，判断是否已经解决 */
export const LlmGapCheck = z.object({ resolved: z.boolean(), sources: z.array(z.object({ source: SourceLabel, quote: text })), why: text });

/** 全书精读找回的片段，放进写作材料前判断是否会暴露秘密 */
export const LlmFragmentSafety = z.object({
  fragments: z.array(z.object({ source: SourceLabel, verdict: z.enum(['safe', 'reveals', 'unsure']), why: text })),
});

/** 旧账提醒：细纲没提到、但这章可以用的旧事 */
export const LlmOldDebts = z.object({
  debts: z.array(z.object({ sources: z.array(SourceLabel).min(1), text, suggestion: text })).max(5),
});
/** 存入 chapters.planning_notes_json；sourceIds 是把 S 编号换算后的 ledger_events / threads id */
export const PlanningNotes = z.object({
  debts: z.array(z.object({ text, suggestion: text, seqs: z.array(z.number().int()), sourceIds: z.array(z.string()) })).default([]),
});

/** 写手留下的【待确认：…】标记，查证后的处理 */
export const LlmMarkerResolution = z.object({
  resolved: z.boolean(),
  sources: z.array(z.object({ source: SourceLabel, quote: text })),   // resolved=false 时为空
  newParagraph: z.string(),              // resolved=true 时：去掉标记、写入正确内容后的整段
  question: z.string(),                  // resolved=false 时：问作者的话
  options: z.array(z.string()),
});

/** 作者选中一段文字后请求改写 */
export const LlmRewrite = z.object({
  options: z.array(z.object({ text, note: text })).min(1).max(3),
});

// ───────────────────────────── 四、提取 ─────────────────────────────

const eventBase = {
  evidence: Quote,
  summary: text,                         // 一句话，能单独读懂；只写读者此时能看到的样子，不点破谎言、误会和身份
  authorNote: z.string(),                // 真相说明，如“这是谎话”；没有则空串
  readerKnowsTruth: z.boolean(),         // 谎言、误会、误导：读者此时是否已知真相。其他情况填 true
  surfaceNames: z.array(z.object({ entity: EntityRef, name: text })),   // 正文没有用本名称呼的人或物
  truthStatus: z.enum(['fact', 'claim', 'rumor', 'lie', 'dream', 'uncertain']),
  timeMode: z.enum(['present', 'past', 'future', 'unreal']),
  storyTimeText: z.string(),
  storyDay: z.number().int().nullable(),
  plotlines: z.array(PlotlineCode),
};

export const LlmExtractedEvent = z.discriminatedUnion('kind', [
  z.object({ ...eventBase, kind: z.literal('state'),
    subject: EntityRef, attribute: text, slot: z.string(), op: z.enum(['set', 'clear']),
    value: z.string().nullable(), valueNum: z.number().nullable(), object: EntityRef.nullable(),
    expiresText: z.string() }),
  z.object({ ...eventBase, kind: z.literal('resource'),
    subject: EntityRef, resource: text, op: z.enum(['set', 'delta']), amount: z.number() }),
  z.object({ ...eventBase, kind: z.literal('relation'),
    subject: EntityRef, object: EntityRef, attribute: z.enum(['role', 'trust', 'affection', 'hostility', 'debt', 'attitude']),
    op: z.enum(['set', 'clear']), value: z.string().nullable(), score: z.number().int().min(-3).max(3).nullable() }),
  z.object({ ...eventBase, kind: z.literal('knowledge'),
    holderKind: z.enum(['character', 'reader']), holder: EntityRef.nullable(), proposition: PropositionRef,
    stance: z.enum(['knows', 'suspects', 'believes_false', 'forgot']),
    learnedBy: z.enum(['witnessed', 'told', 'inferred', 'other']) }),
  z.object({ ...eventBase, kind: z.literal('thread'),
    thread: ThreadRef, action: z.enum(['plant', 'advance', 'mislead', 'resolve', 'abandon']) }),
  z.object({ ...eventBase, kind: z.literal('rule'),
    rule: z.string().regex(/^(R[1-9]\d*|new:.+)$/), action: z.enum(['add', 'amend', 'exception']), ruleText: text }),
  z.object({ ...eventBase, kind: z.literal('event'),
    participants: z.array(EntityRef), witnesses: z.array(EntityRef), location: EntityRef.nullable() }),
]);
export type LlmExtractedEvent = z.infer<typeof LlmExtractedEvent>;

export const LlmExtraction = z.object({
  newEntities: z.array(z.object({
    name: text, type: z.enum(['character', 'location', 'item', 'faction', 'skill', 'other']),
    aliases: z.array(z.string()), brief: text, likelyRecurring: z.boolean(),
    maybeSameAs: EntityCode.nullable(), evidence: Quote,
  })),
  newPropositions: z.array(z.object({ key: text, text, truth: z.enum(['true', 'false', 'unknown']), isSecret: z.boolean(), topics: z.array(EntityRef) })),
  newThreads: z.array(z.object({ key: text, type: z.enum(['foreshadow', 'promise', 'question', 'appointment', 'debt', 'subplot']), title: text, description: text, importance: z.number().int().min(1).max(3) })),
  events: z.array(LlmExtractedEvent),
});
export type LlmExtraction = z.infer<typeof LlmExtraction>;

/** 查漏：对比细纲预期、正文和已提取内容 */
export const LlmCompleteness = z.object({
  missingEvents: LlmExtraction,
  expectedButAbsent: z.array(z.object({ expected: text, why: text })),   // 细纲写了、正文没写到
});

export const ChapterDigest = z.object({
  summary: text,                          // 150～300 字，只写读者已知的内容
  keyEvents: z.array(text).max(8),
  presentEntities: z.array(EntityRef),
  storyTimeText: z.string(),
  storyDayStart: z.number().int().nullable(),
  storyDayEnd: z.number().int().nullable(),
  hookType: HookType,
  payoffs: z.array(PayoffType),
  conflictType: z.enum(['combat', 'intrigue', 'verbal', 'survival', 'emotional', 'internal', 'puzzle', 'none']),
  openingType: z.enum(['action', 'dialogue', 'description', 'thought', 'time_marker', 'continuation']),
  endingType: z.enum(['cliffhanger', 'dialogue', 'image', 'decision', 'reflection', 'reveal']),
  pace: z.enum(['slow', 'medium', 'fast']),
  dominantEmotion: text,
  trope: z.string(),                      // 用一句话概括套路，用于查重复，如“被看轻后当众打脸”
});
export type ChapterDigest = z.infer<typeof ChapterDigest>;

// ───────────────────────────── 五、检查 ─────────────────────────────

export const EvidenceRef = z.object({
  sourceType: z.enum(['event', 'chunk', 'rule', 'proposition', 'revision']),
  sourceId: z.string(),
  seq: z.number().int().nullable(),
  para: z.number().int().nullable(),
  quote: z.string(),
});
export type EvidenceRef = z.infer<typeof EvidenceRef>;

export const LlmClaims = z.object({
  claims: z.array(z.object({
    text,                                 // 改写成可独立核对的陈述句
    at: Quote,
    about: z.array(EntityRef),
    kind: z.enum(['past_event', 'time_or_number', 'state', 'relationship', 'identity', 'rule', 'existence']),
    searchHints: z.array(z.string()).max(4),
  })),
});

export const LlmClaimVerdicts = z.object({
  verdicts: z.array(z.object({
    claimIndex: z.number().int().min(0),
    verdict: z.enum(['supported', 'contradicted', 'not_found']),
    sources: z.array(z.object({ source: SourceLabel, quote: text })),   // not_found 时为空
    explanation: text,
    fix: z.string(),
  })),
});

export const LlmContinuityIssues = z.object({
  issues: z.array(z.object({
    category: z.enum(['state', 'time', 'space', 'item', 'number', 'relationship', 'knowledge', 'secret_leak', 'rule', 'contract']),
    at: Quote,
    source: z.object({ source: SourceLabel, quote: text }).nullable(),  // contract 类可为空
    message: text,
    certainty: z.enum(['certain', 'likely', 'unsure']),
    fix: z.string(),
  })),
});

export const LlmReaderReport = z.object({
  guessed: z.array(z.object({ at: Quote, note: text })),      // 早就猜到了
  skimmed: z.array(z.object({ at: Quote, note: text })),      // 想跳过
  confused: z.array(z.object({ at: Quote, note: text })),
  hooked: z.array(z.object({ at: Quote, note: text })),       // 想继续看
  wouldContinue: z.enum(['yes', 'maybe', 'no']),
  reason: text,
});

export const LlmPatches = z.object({
  patches: z.array(z.object({ para: ParaNo, newText: z.string(), fixes: z.array(z.number().int()) })),  // newText 为空串 = 删除该段
  declined: z.array(z.object({ finding: z.number().int(), why: text })),
});

/** 全书分段精读：一段约 20 章 */
export const LlmSegmentRead = z.object({
  relevant: z.array(z.object({ seq: z.number().int(), at: Quote, why: text })).max(12),
  conflicts: z.array(z.object({ seq: z.number().int(), at: Quote, withText: text, why: text, certainty: z.enum(['certain', 'likely', 'unsure']) })).max(12),
});

// ───────────────────────────── 六、Wiki、偏好、体检 ─────────────────────────────

/** 每句都要带来源编号，程序校验编号是否在输入中 */
export const LlmWikiSection = z.object({
  sentences: z.array(z.object({ text, sources: z.array(SourceLabel).min(1) })).min(1),
});

export const LlmPreferenceCandidates = z.object({
  candidates: z.array(z.object({
    category: z.enum(['wording', 'sentence', 'dialogue', 'pacing', 'description', 'content', 'other']),
    rule: text,                                               // 可执行的规则，不超过 50 字
    editIndexes: z.array(z.number().int()).min(1),
    matchesExisting: z.string().nullable(),                   // 已有规则的 id
  })),
});

/** 对白辨识度测试：先标出说话人，再遮住名字让另一次调用去猜 */
export const LlmDialogueLines = z.object({ lines: z.array(z.object({ at: Quote, speaker: EntityCode })) });
export const LlmVoiceGuess = z.object({ guesses: z.array(z.object({ line: z.number().int(), speaker: EntityCode.nullable(), why: text })) });

export const LlmHealthAudit = z.object({
  repeatedTropes: z.array(z.object({ trope: text, seqs: z.array(z.number().int()).min(2), note: text })),
  stalledPlotlines: z.array(z.object({ plotline: PlotlineCode, lastSeq: z.number().int(), note: text })),
  powerConcerns: z.array(z.object({ entity: EntityCode, note: text, seqs: z.array(z.number().int()) })),
  pacing: z.array(z.object({ seqFrom: z.number().int(), seqTo: z.number().int(), note: text })),
  suggestions: z.array(z.object({ text, target: z.enum(['next_unit', 'current_volume', 'threads', 'style']) })).max(8),
});

// ───────────────────────────── 七、开书 ─────────────────────────────

export const LlmConcepts = z.object({
  concepts: z.array(z.object({
    title: text, logline: text, protagonist: text, desire: text, coreConflict: text,
    engine: text,                                             // 为什么能写很长
    differentiators: z.array(text).min(2), risks: z.array(text).min(1),
  })).min(3).max(4),
});

export const LlmWorldSetup = z.object({
  premise: text,
  endingDirection: text,
  powerSystem: z.object({ name: text, levels: z.array(z.object({ name: text, meaning: text })) }),
  rules: z.array(z.object({ category: text, text, boundary: text, cost: z.string(), authorOnly: z.boolean() })),
  entities: z.array(z.object({
    key: text, type: z.enum(['character', 'location', 'item', 'faction', 'skill', 'other']), name: text,
    tier: z.enum(['core', 'important', 'secondary', 'minor']), aliases: z.array(z.string()), secretAliases: z.array(z.string()),
    profile: CharacterProfile.nullable(), description: z.string(), secretNotes: z.string(),
  })),
  initialStates: z.array(z.object({ entityKey: text, attribute: text, slot: z.string(), value: text, valueNum: z.number().nullable(), objectKey: z.string().nullable(), authorOnly: z.boolean() })),
  relations: z.array(z.object({ fromKey: text, toKey: text, attribute: z.enum(['role', 'trust', 'affection', 'hostility', 'debt', 'attitude']), value: text, score: z.number().int().min(-3).max(3).nullable(), authorOnly: z.boolean() })),
  // 每个 secretAliases 都必须有一条 secret 的 revealsAlias 指向它；其他秘密填 null
  secrets: z.array(z.object({ text, truth: z.enum(['true', 'false', 'unknown']), topicKeys: z.array(text), knownByKeys: z.array(text), revealsAlias: z.object({ entityKey: text, alias: text }).nullable() })),
});

export const LlmBookOutline = z.object({
  volumes: z.array(z.object({ title: text, goal: text, gainLoss: text, endState: text })).min(1),
  plotlines: z.array(z.object({ title: text, kind: z.enum(['goal', 'conflict', 'relationship', 'mystery', 'growth']), description: text, secretNotes: z.string() })),
  threads: z.array(z.object({ type: z.enum(['foreshadow', 'promise', 'question', 'appointment', 'debt', 'subplot']), title: text, description: text, secretAnswer: z.string(), importance: z.number().int().min(1).max(3), plantInVolume: z.number().int(), resolveInVolume: z.number().int() })),
});

export const LlmUnitPlans = z.object({
  units: z.array(z.object({
    title: text, goal: text, obstacle: text, climax: text, outcome: text, estChapters: z.number().int().min(3).max(30),
    payoffPlan: z.array(z.object({ position: text, type: PayoffType, text })),
    plantThreads: z.array(ThreadCode), resolveThreads: z.array(ThreadCode),
    newThreads: z.array(z.object({ type: z.enum(['foreshadow', 'promise', 'question', 'appointment', 'debt', 'subplot']), title: text, description: text, secretAnswer: z.string(), importance: z.number().int().min(1).max(3) })),
  })).min(1),
});

export const LlmChapterBeats = z.object({
  chapters: z.array(z.object({ title: text, beat: text, isKey: z.boolean() })).min(1),
});

export const LlmStyleTrials = z.object({
  trials: z.array(z.object({ name: text, traits: z.array(text), sample: text })).length(3),
});

// ───────────────────────────── 八、前后端共用 ─────────────────────────────

export const ChapterStatus = z.enum(['planned', 'outline_ready', 'outline_confirmed', 'questions_pending', 'ready_to_write', 'in_review', 'finalized', 'facts_review', 'committed']);
export type ChapterStatus = z.infer<typeof ChapterStatus>;

export const JobType = z.enum(['setup_concepts', 'setup_world', 'setup_style', 'setup_outline', 'plan_units', 'plan_beats', 'propose_outlines', 'prepare_chapter', 'draft_chapter', 'check_chapter', 'autofix_chapter', 'extract_facts', 'commit_facts', 'rebuild_wiki', 'health_check', 'post_commit']);
export type JobType = z.infer<typeof JobType>;

export const JobEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('progress'), jobId: z.string(), step: z.string(), label: z.string(), done: z.number().int(), total: z.number().int() }),
  z.object({ type: z.literal('text'), jobId: z.string(), variant: z.number().int(), scene: z.number().int(), delta: z.string() }),
  z.object({ type: z.literal('finished'), jobId: z.string(), status: z.enum(['succeeded', 'failed', 'cancelled', 'interrupted']), errorCode: z.string().nullable(), errorMessage: z.string().nullable() }),
]);
export type JobEvent = z.infer<typeof JobEvent>;

export const FactDecision = z.object({
  eventId: z.string(),
  action: z.enum(['confirm', 'reject', 'edit']),
  edited: LlmExtractedEvent.nullable(),                       // action=edit 时必填
  acknowledgedWarnings: z.array(z.string()),                  // 作者明确坚持的规则编号，如 ["V07"]；V01、V02 不可坚持
});
export const NewEntityDecision = z.object({
  entityId: z.string(),
  action: z.enum(['confirm', 'merge', 'reject']),
  mergeInto: z.string().nullable(),                           // action=merge 时填已有实体 id
  aliasIsSecret: z.boolean(),                                 // action=merge 时：读者还不知道是同一个人 → true
  name: z.string().nullable(),                                // 需要改名时填
});
export const CommitFactsBody = z.object({
  entities: z.array(NewEntityDecision),                       // 本章新出现的实体，逐个决定
  decisions: z.array(FactDecision),                           // 高风险条目必须逐条出现
  confirmRemainingMedium: z.boolean(),                        // “一键确认其余”
});

/** 作者手动增加变化，或核对时补录。event 只能引用已有编号，不能用 new: */
export const ManualLedgerBody = z.object({ seq: z.number().int().min(0), event: LlmExtractedEvent, authorOnly: z.boolean(), acknowledgedWarnings: z.array(z.string()) });

/** 存入 chapters.extraction_report_json */
export const ExtractionReport = z.object({
  expectedButAbsent: z.array(z.object({ expected: z.string(), why: z.string() })).default([]),   // 细纲写了、正文没写
  dropped: z.array(z.object({ rule: z.string(), summary: z.string(), quote: z.string(), reason: z.string() })).default([]),   // 未采用的条目
});

/** 模型配置：每个角色一份。密钥单独存放，不在此结构中。 */
export const ModelRole = z.enum(['planner', 'writer', 'extractor', 'checker', 'reader', 'wiki', 'embedder']);
export type ModelRole = z.infer<typeof ModelRole>;
export const ModelConfig = z.object({
  providerId: text,                                           // 指向 ProviderConfig.id
  model: text,
  contextWindow: z.number().int().min(8000),
  maxOutputTokens: z.number().int().min(500),
  temperature: z.number().min(0).max(2).nullable(),           // null = 不传该参数
  structuredMode: z.enum(['native', 'prompt']),               // 见设计文档 11.3
  priceInputPerM: z.number().nullable(), priceOutputPerM: z.number().nullable(),
});
export const ProviderConfig = z.object({
  id: text,
  label: text,
  type: z.enum(['openai', 'anthropic', 'google', 'openai-compatible', 'local-cli', 'agent-bridge']),
  baseURL: z.string().nullable(),
  hasKey: z.boolean(),
});

export const ErrorCode = z.enum(['VALIDATION', 'NOT_FOUND', 'INVALID_STATE', 'VERSION_CONFLICT', 'JOB_RUNNING', 'PREVIOUS_CHAPTER_OPEN', 'PUBLISHED_LOCKED', 'UNRESOLVED_BLOCKERS', 'UNDECIDED_FACTS', 'MODEL_NOT_CONFIGURED', 'MODEL_AUTH', 'MODEL_RATE_LIMIT', 'MODEL_TIMEOUT', 'MODEL_REFUSED', 'MODEL_BAD_OUTPUT', 'MODEL_TRUNCATED', 'BUDGET_EXCEEDED', 'INTERNAL']);
export const ApiError = z.object({ error: z.object({ code: ErrorCode, message: z.string(), details: z.unknown().nullable() }) });
