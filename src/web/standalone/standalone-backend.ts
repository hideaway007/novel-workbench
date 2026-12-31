import { localLab, type LocalLab } from './standalone-lab';
import { handleStudio } from './standalone-studio';
import type { Asset, ShelfEntry } from '../../shared/studio';
import { handleStandaloneAssist, rememberDemoDraft, type LocalRecord } from './standalone-assist';
import type { AssistCatalog, AssistInput, AssistPreview } from '../../shared/writing-assist';
import miniBookFixture from '../../../fixtures/mini-book.json';
import {
  resolveSparkPack,
  type BookOutlineData,
  type ChapterBeatsData,
  type ConceptCard,
  type StyleTrialsData,
  type UnitPlansData,
  type WorldSetupData,
} from '../../shared/starter-sparks';
import { countChars, formatForPlatform, normalizeBody } from '../../shared/text';
import { ApiClientError } from '../api/client';
import { chapterPlanLocks, planTextConflict } from '../../shared/chapter-plan';

const STORAGE_KEY = 'novel-workbench:standalone-v1';

interface StandaloneEntity {
  id: string;
  code: string;
  type: string;
  name: string;
  tier: string;
  description: string;
  profile_json: string;
  secret_notes: string;
  first_seq: number | null;
  created_seq: number;
  is_provisional: number;
  aliases: Array<{
    id: string;
    alias: string;
    kind: string;
    is_secret: number;
    proposition_id: string | null;
    revealed_seq: number | null;
  }>;
  speechHabits?: string[];
  speechSamples?: string[];
}

interface StandaloneLedgerEvent {
  id: string;
  chapter_id: string | null;
  seq: number;
  ordinal: number;
  kind: string;
  subject_id: string | null;
  object_id: string | null;
  attribute: string | null;
  slot: string;
  op: 'set' | 'clear' | 'delta';
  value_text: string | null;
  value_num: number | null;
  proposition_id: string | null;
  holder_kind: 'character' | 'reader' | null;
  stance: string | null;
  learned_by: string | null;
  thread_id: string | null;
  thread_action: string | null;
  truth_status: string;
  time_mode: string;
  story_day: number | null;
  expires_text: string;
  author_only: number;
  reader_knows_truth: number;
  subject_surface: string;
  object_surface: string;
  summary: string;
  author_note: string;
  evidence_quote: string;
  evidence_para: number | null;
  risk: 'low' | 'medium' | 'high';
  status: 'pending' | 'confirmed' | 'rejected' | 'superseded';
  origin: string;
}

export interface StandaloneChapter {
  origin?:boolean;note?:string;flag?:string;color?:string;summary?:string;digestAnchor?:string|null;
  id: string;
  book_id: string;
  unit_id: string;
  seq: number;
  title: string;
  beat: string;
  is_key: number;
  target_chars: number;
  status: string;
  published_at: string | null;
  confirmed_outline_id: string | null;
  final_revision_id: string | null;
  revisions: Array<{
    id: string;
    revNo: number;
    kind: string;
    variant: number;
    body: string;
    charCount: number;
    createdAt: string;
    demoPreview?: boolean;
    name?:string;starred?:number;
  }>;
  workspace: {
    chapter_id: string;
    base_revision_id: string;
    body: string;
    version: number;
  } | null;
  proposals: Array<{
    id: string;
    angle: string;
    pitch: string;
    cliches: Array<{ text: string; why: string }>;
    contract: Record<string, unknown>;
    review: Record<string, unknown>;
    source: string;
    status: string;
  }>;
  findings: Array<{
    id: string;
    checkId: string;
    category: string;
    severity: 'blocker' | 'warning' | 'info';
    message: string;
    quote: string;
    para: number | null;
    evidence: Array<{ seq: number | null; para: number | null; quote: string }>;
    suggestion: string;
    status: string;
  }>;
  checkRuns: Array<{ checkId: string; status: string; errorMessage: string | null }>;
}

export interface StandaloneBook extends LocalLab {
  shelf?:Partial<Pick<ShelfEntry,'folder'|'pinned'|'archived'|'opened'|'trashed'>>;
  lastChapter?:string;assets?:Asset[];volumeSummaries?:Record<string,string>;
  batches?:Array<{id:string;first:number;amount:number}>;
  assists?: LocalRecord[];
  assistNotes?: AssistCatalog['notes'];
  id: string;
  title: string;
  genre: string;
  audience: string;
  synopsis: string;
  premise: string;
  protagonistGoal: string;
  endingDirection: string;
  styleGuide: string;
  setupStep: 'concept' | 'world' | 'style' | 'outline' | 'done';
  concept: ConceptCard | null;
  settings: {
    targetChars: number;
    keyChapterVariants?: number;
    sceneCountMin?: number;
    sceneCountMax?: number;
    forbiddenPhrases: string[];
    budgetLimit: number | null;
    writerPacketTokens: number;
  };
  powerLevels: Array<{ id: string; system: string; rank: number; name: string; meaning: string }>;
  rules: Array<{ id: string; code: string; category: string; text: string; current_text: string; boundary: string; cost: string; author_only: number }>;
  entities: StandaloneEntity[];
  propositions: Array<{ id: string; code: string; text: string; truth: string; is_secret: number; created_seq: number }>;
  threads: Array<{ id: string; code: string; type: string; title: string; description: string; secret_answer: string; importance: number; due_from_seq: number | null; due_to_seq: number | null }>;
  plotlines: Array<{ id: string; code: string; kind: string; title: string; description: string }>;
  volumes: Array<{ id: string; idx: number; title: string; goal: string; gainLoss: string; endState: string; status: string; units: Array<{ id: string; idx: number; title: string; goal: string; obstacle: string; climax: string; outcome: string; estChapters: number; status: string }> }>;
  chapters: StandaloneChapter[];
  events: StandaloneLedgerEvent[];
  samples: Array<{ id: string; kind: string; body: string; source: string }>;
  preferences: Array<{ id: string; rule: string; category: string; status: string; supportCount: number; readyToPrompt: boolean }>;
  healthReports?: Array<Record<string, unknown>>;
  latestDrafts: {
    concepts: ConceptCard[] | null;
    world: WorldSetupData | null;
    style: StyleTrialsData | null;
    outline: BookOutlineData | null;
    beats: ChapterBeatsData | null;
  };
  updatedAt: string;
  createdAt: string;
}

interface StandaloneProvider {
  id: string;
  label: string;
  type: 'openai' | 'openai-compatible' | 'anthropic' | 'google' | 'local-cli' | 'agent-bridge';
  baseURL: string | null;
  apiKey: string;
  model: string;
}

export interface StandaloneState extends LocalLab {
  folders?:string[];
  books: StandaloneBook[];
  providers: StandaloneProvider[];
  coreRolesConfigured: boolean;
  uiPrefs?: Record<string, unknown>;
  seqCounter: number;
}

interface RuntimeJob {
  id: string;
  type: string;
  chapterId: string | null;
  status: 'running' | 'succeeded' | 'failed';
  progress: Record<string, unknown>;
  chunks: string[];
  listeners: Set<{ onText: (delta: string) => void; onFinished: () => void }>;
  done: boolean;
}

const activeJobs = new Map<string, RuntimeJob>();
let state: StandaloneState = loadState();

function uid(prefix = 'id'): string {
  state.seqCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${state.seqCounter}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function buildDemoMiniBook(): StandaloneBook {
  const f = miniBookFixture;
  const bookId = 'demo_yupei';
  const codeToId = new Map<string, string>();
  const propCodeToId = new Map<string, string>();
  const threadCodeToId = new Map<string, string>();

  const propositions = f.propositions.map((p, idx) => {
    const id = `prop_${idx + 1}`;
    propCodeToId.set(p.code, id);
    return {
      id,
      code: p.code,
      text: p.text,
      truth: p.truth,
      is_secret: p.is_secret ? 1 : 0,
      created_seq: p.created_seq ?? 0,
    };
  });

  const entities: StandaloneEntity[] = f.entities.map((e, idx) => {
    const id = `ent_${idx + 1}`;
    codeToId.set(e.code, id);
    const aliases: StandaloneEntity['aliases'] = [];
    for (const a of e.aliases ?? []) {
      aliases.push({ id: `al_${idx}_${aliases.length}`, alias: a, kind: 'name', is_secret: 0, proposition_id: null, revealed_seq: null });
    }
    for (const sa of e.secret_aliases ?? []) {
      aliases.push({
        id: `al_${idx}_${aliases.length}`,
        alias: sa.alias,
        kind: 'disguise',
        is_secret: 1,
        proposition_id: propCodeToId.get(sa.proposition) ?? null,
        revealed_seq: null,
      });
    }
    return {
      id,
      code: e.code,
      type: e.type,
      name: e.name,
      tier: e.tier,
      description: e.type === 'character' ? (e.name === '沈岳' ? '林凡的师父，宗门长老。' : e.name === '林凡' ? '宗门年轻弟子。' : '宗门同门。') : '',
      profile_json: '{}',
      secret_notes: e.secret_notes ?? '',
      first_seq: e.type === 'location' && e.name === '沈岳书房' ? 5 : 1,
      created_seq: 0,
      is_provisional: 0,
      aliases,
    };
  });

  const threads = f.threads.map((t, idx) => {
    const id = `thr_${idx + 1}`;
    threadCodeToId.set(t.code, id);
    return {
      id,
      code: t.code,
      type: t.type,
      title: t.title,
      description: '林凡在后山捡到的玉佩背面刻着一个“岳”字。',
      secret_answer: t.secret_answer ?? '',
      importance: t.importance,
      due_from_seq: t.due_from_seq ?? null,
      due_to_seq: t.due_to_seq ?? null,
    };
  });

  const volId = 'vol_yupei_1';
  const unitId = 'unit_yupei_1';
  const chapters: StandaloneChapter[] = f.chapters.map((ch) => {
    const revId = `rev_yupei_${ch.seq}`;
    const body = normalizeBody(ch.body);
    return {
      id: `ch_yupei_${ch.seq}`,
      book_id: bookId,
      unit_id: unitId,
      seq: ch.seq,
      title: ch.title,
      beat: '',
      is_key: ch.seq === 5 ? 1 : 0,
      target_chars: 3000,
      status: 'committed',
      published_at: null,
      confirmed_outline_id: null,
      final_revision_id: revId,
      revisions: [
        {
          id: revId,
          revNo: 1,
          kind: 'final',
          variant: 1,
          body,
          charCount: countChars(body),
          createdAt: '2026-12-20T08:00:00.000Z',
        },
      ],
      workspace: { chapter_id: `ch_yupei_${ch.seq}`, base_revision_id: revId, body, version: 1 },
      proposals: [],
      findings: [],
      checkRuns: [{ checkId: 'C01', status: 'succeeded', errorMessage: null }],
    };
  });

  const events: StandaloneLedgerEvent[] = f.events.map((ev, idx) => ({
    id: `ev_${idx + 1}`,
    chapter_id: ev.seq > 0 ? `ch_yupei_${ev.seq}` : null,
    seq: ev.seq,
    ordinal: idx + 1,
    kind: ev.kind,
    subject_id: ev.subject ? (codeToId.get(ev.subject) ?? null) : null,
    object_id: ev.object ? (codeToId.get(ev.object) ?? null) : null,
    attribute: ev.attribute ?? null,
    slot: ev.slot ?? '',
    op: (ev.op as 'set' | 'clear' | 'delta') ?? 'set',
    value_text: ev.value_text ?? null,
    value_num: ev.value_num ?? null,
    proposition_id: ev.proposition ? (propCodeToId.get(ev.proposition) ?? null) : null,
    holder_kind: (ev.holder_kind as 'character' | 'reader') ?? null,
    stance: ev.stance ?? null,
    learned_by: ev.learned_by ?? null,
    thread_id: ev.thread ? (threadCodeToId.get(ev.thread) ?? null) : null,
    thread_action: ev.thread_action ?? null,
    truth_status: ev.truth_status ?? 'fact',
    time_mode: ev.time_mode ?? 'present',
    story_day: ev.story_day ?? null,
    expires_text: ev.expires_text ?? '',
    author_only: ev.author_only ? 1 : 0,
    reader_knows_truth: ev.reader_knows_truth === false ? 0 : 1,
    subject_surface: ev.subject_surface ?? '',
    object_surface: ev.object_surface ?? '',
    summary: ev.summary,
    author_note: ev.author_note ?? '',
    evidence_quote: ev.quote ?? '',
    evidence_para: ev.para ?? null,
    risk: 'low',
    status: 'confirmed',
    origin: ev.origin ?? 'extracted',
  }));

  return {
    id: bookId,
    title: '玉佩疑云（示例书）',
    genre: '东方玄幻',
    audience: '',
    synopsis: '宗门年轻弟子林凡在后山捡到一枚刻着“岳”字的玉佩，随后卷入师门夜袭与黑袍人谜案。',
    premise: '沈岳正是当年夜袭林凡的黑袍人。',
    protagonistGoal: '查清夜袭真相与玉佩来历',
    endingDirection: '揭穿内奸沈岳',
    styleGuide: '冷冽悬疑、短句克制',
    setupStep: 'done',
    concept: null,
    settings: { targetChars: 3000, keyChapterVariants: 1, sceneCountMin: 1, sceneCountMax: 3, forbiddenPhrases: [], budgetLimit: null, writerPacketTokens: 24000 },
    powerLevels: f.power_levels.map((name, idx) => ({ id: `pl_${idx}`, system: 'default', rank: idx + 1, name, meaning: '' })),
    rules: [],
    entities,
    propositions,
    threads,
    plotlines: f.plotlines.map((pl, idx) => ({ id: `plline_${idx}`, code: pl.code, kind: pl.kind, title: pl.title, description: pl.description ?? '' })),
    volumes: [
      {
        id: volId,
        idx: 1,
        title: '第一卷 玉佩谜踪',
        goal: '林凡从后山玉佩查起，逼近夜袭真相',
        gainLoss: '境界突破筑基，却发现信任的师父另有可疑之处',
        endState: '玉佩出现在沈岳书房',
        status: 'active',
        units: [
          { id: unitId, idx: 1, title: '后山夜袭', goal: '查清黑袍人来历', obstacle: '伤臂与信息不对称', climax: '书房撞见玉佩', outcome: '埋下对峙悬念', estChapters: 6, status: 'active' },
        ],
      },
    ],
    chapters,
    events,
    samples: [],
    preferences: [],
    latestDrafts: { concepts: null, world: null, style: null, outline: null, beats: null },
    updatedAt: '2026-12-20T10:00:00.000Z',
    createdAt: '2026-12-20T08:00:00.000Z',
  };
}

function createInitialState(): StandaloneState {
  return {
    books: [buildDemoMiniBook()],
    providers: [],
    coreRolesConfigured: false,
    seqCounter: 100,
  };
}

function loadState(): StandaloneState {
  if (typeof window === 'undefined') return createInitialState();
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createInitialState();
    const parsed = JSON.parse(raw) as StandaloneState;
    if (!parsed || !Array.isArray(parsed.books)) return createInitialState();
    return parsed;
  } catch {
    return createInitialState();
  }
}

function persistState(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 忽略浏览器本地配额受限
  }
}

function maxCommittedSeq(book: StandaloneBook): number {
  let max = 0;
  for (const ch of book.chapters) {
    if (ch.status === 'committed' && ch.seq > max) max = ch.seq;
  }
  return max;
}

// 和服务端 who_knows 一致，只使用截至指定章节最近一条已经生效的知情记录。
function readerKnowledge(book: StandaloneBook, asOf: number): Map<string, StandaloneLedgerEvent> {
  const latest = new Map<string, StandaloneLedgerEvent>();
  for (const ev of book.events) {
    if (ev.status !== 'confirmed' || ev.seq > asOf || ev.kind !== 'knowledge') continue;
    if (ev.holder_kind !== 'reader' || !ev.proposition_id || ev.truth_status !== 'fact' || ev.time_mode !== 'present') continue;
    const prev = latest.get(ev.proposition_id);
    if (!prev || ev.seq > prev.seq || (ev.seq === prev.seq && ev.ordinal > prev.ordinal)) {
      latest.set(ev.proposition_id, ev);
    }
  }
  return latest;
}

function entityNameById(book: StandaloneBook, id: string | null): string {
  if (!id) return '';
  return book.entities.find((e) => e.id === id)?.name ?? '';
}

function buildBookSummary(book: StandaloneBook) {
  const committed = book.chapters.filter((c) => c.status === 'committed');
  const latest = book.chapters.length > 0 ? book.chapters[book.chapters.length - 1] : null;
  return {
    id: book.id,
    title: book.title,
    genre: book.genre,
    synopsis: book.synopsis,
    setupStep: book.setupStep,
    chapterCount: book.chapters.length,
    committedCount: committed.length,
    latestSeq: latest?.seq ?? null,
    latestTitle: latest?.title ?? null,
    updatedAt: book.updatedAt,
  };
}

function buildChapterDesk(book: StandaloneBook, ch: StandaloneChapter) {
  const ws = ch.workspace;
  const finalRev = ch.final_revision_id ? ch.revisions.find((r) => r.id === ch.final_revision_id) ?? null : null;
  const jobsForCh: Array<{ id: string; type: string; status: string; progress: Record<string, unknown> }> = [];
  for (const j of activeJobs.values()) {
    if (j.chapterId === ch.id && j.status === 'running') {
      jobsForCh.push({ id: j.id, type: j.type, status: j.status, progress: j.progress });
    }
  }
  const confirmedProposal = ch.confirmed_outline_id
    ? ch.proposals.find((p) => p.id === ch.confirmed_outline_id) ?? null
    : null;

  return {
    book: { id: book.id, title: book.title, genre: book.genre },
    chapter: {
      id: ch.id,
      seq: ch.seq,
      title: ch.title,
      beat: ch.beat,
      isKey: Boolean(ch.is_key),
      targetChars: ch.target_chars,
      status: ch.status,
      publishedAt: ch.published_at,
      planningNotes: { debts: [] },
      extractionReport: { expectedButAbsent: [] },
    },
    chaptersNav: book.chapters.map((c) => ({ id: c.id, seq: c.seq, title: c.title, status: c.status, isKey: c.is_key })),
    castPreview: book.entities
      .filter((e) => e.type === 'character' && e.is_provisional === 0)
      .slice(0, 8)
      .map((e) => ({ id: e.id, name: e.name, description: e.description })),
    workspace: ws,
    revisions: [...ch.revisions].sort((a, b) => b.revNo - a.revNo),
    finalRevision: finalRev ? { id: finalRev.id, body: finalRev.body, charCount: finalRev.charCount } : null,
    confirmedOutline: confirmedProposal
      ? { id: confirmedProposal.id, angle: confirmedProposal.angle, pitch: confirmedProposal.pitch, contract: confirmedProposal.contract }
      : null,
    proposals: ch.proposals.filter((p) => p.status === 'proposed'),
    questions: [],
    checkRuns: ch.checkRuns,
    findings: ch.findings.filter((f) => f.status !== 'stale'),
    activeJobs: jobsForCh,
    isDemoDraft: Boolean(
      (ws ? ch.revisions.find((r) => r.id === ws.base_revision_id) : ch.revisions[0])?.demoPreview ?? true,
    ),
    awaitingVariantChoice: !ws && ch.revisions.filter((r) => r.kind === 'draft').length > 1,
    autofixAvailable: null,
  };
}

function getBookOrThrow(bookId: string): StandaloneBook {
  const b = state.books.find((x) => x.id === bookId);
  if (!b) throw new Error(`找不到书籍（${bookId}）。`);
  return b;
}

function findChapterById(chId: string): { book: StandaloneBook; ch: StandaloneChapter } {
  for (const book of state.books) {
    const ch = book.chapters.find((c) => c.id === chId);
    if (ch) return { book, ch };
  }
  throw new Error('找不到这一章。');
}

function startDemoStreamingJob(book: StandaloneBook, ch: StandaloneChapter,context?:{input:AssistInput;preview:AssistPreview}) {
  const spark = resolveSparkPack(book.genre, book.title);
  const lead = book.entities.find((e) => e.type === 'character')?.name || spark.concepts[0]?.protagonist || '主角';
  const ally = book.entities.filter((e) => e.type === 'character')[1]?.name || '同伴';
  let fullText: string;
  let altText: string;
  if (ch.seq === 1) {
    fullText = spark.sampleDraft.variants[0];
    altText = spark.sampleDraft.variants[1];
  } else {
    const beatHint = ch.beat?.trim() || `承接上一章悬念，${lead}与${ally}迎面撞上新的试探。`;
    fullText = [
      `第 ${ch.seq} 章《${ch.title || '新章'}》风声来得比预想更快。`,
      `${lead}收起前一回留下的线索，盯着窗外渐沉的天色——${beatHint}`,
      `门外脚步声刚落，${ally}低声推门进来，把一封无名急件拍在桌上：“暗处的人已经动了，我们最多只剩半个时辰。”`,
      `${lead}盯着折痕熟悉的信封，心里不禁泛起一阵五味杂陈，指节慢慢收紧。`,
      `“那就别等他们先出招。”${lead}把灯火挑亮一分，“今晚换我们来定规矩。”`,
    ].join('\n');
    altText = [
      `天还没亮透，${ally}就带着变故推开了门。`,
      `${beatHint}`,
      `${lead}听完一言不发，只把旧物翻过背面：“这一局，才刚开牌。”`,
    ].join('\n');
  }
  const jobId = uid('job');
  const chunkCount = 14;
  const chunkSize = Math.max(1, Math.ceil(fullText.length / chunkCount));
  const chunks: string[] = [];
  for (let i = 0; i < chunkCount; i++) {
    const slice = fullText.slice(i * chunkSize, (i + 1) * chunkSize);
    if (slice) chunks.push(slice);
  }
  const job: RuntimeJob = {
    id: jobId,
    type: 'demo_draft_chapter',
    chapterId: ch.id,
    status: 'running',
    progress: { label: '正在流式生成示例体验稿…' },
    chunks,
    listeners: new Set(),
    done: false,
  };
  activeJobs.set(jobId, job);

  let idx = 0;
  const timer = window.setInterval(() => {
    if (idx < chunks.length) {
      const delta = chunks[idx++]!;
      for (const l of job.listeners) l.onText(delta);
    } else {
      window.clearInterval(timer);
      const revNoBase = ch.revisions.length;
      const revA = {
        id: uid('rev'),
        revNo: revNoBase + 1,
        kind: 'draft',
        variant: 1,
        body: fullText,
        charCount: countChars(fullText),
        createdAt: nowIso(),
        demoPreview: true,
      };
      const revB = {
        id: uid('rev'),
        revNo: revNoBase + 2,
        kind: 'draft',
        variant: 2,
        body: altText,
        charCount: countChars(altText),
        createdAt: nowIso(),
        demoPreview: true,
      };
      ch.revisions.push(revA, revB);
      rememberDemoDraft(book,ch,jobId,revA,context);
      rememberDemoDraft(book,ch,jobId,revB,context);
      ch.workspace = { chapter_id: ch.id, base_revision_id: revA.id, body: revA.body, version: 1 };
      ch.status = 'in_review';
      // 诚实记录：仅标记纯程序检查，不伪造未执行的 AI 核对
      ch.checkRuns = [
        { checkId: 'C01', status: 'succeeded', errorMessage: null },
        { checkId: 'C05', status: 'succeeded', errorMessage: null },
      ];
      ch.findings =
        ch.seq === 1
          ? spark.sampleDraft.findings.map((fd) => ({
              id: uid('fd'),
              checkId: fd.checkId === 'C05' ? 'C05' : 'DEMO',
              category: fd.checkId === 'C05' ? fd.category : `示例修改演示·${fd.category}`,
              severity: fd.severity,
              message: fd.message,
              quote: fd.quote,
              para: fd.para,
              evidence: fd.evidence,
              suggestion: fd.suggestion,
              status: 'open',
            }))
          : [
              {
                id: uid('fd'),
                checkId: 'C05',
                category: '高频套话',
                severity: 'warning',
                message: '检测到“不禁”“五味杂陈”等偏虚心理套话，改成具体动作更有张力。',
                quote: `${lead}盯着折痕熟悉的信封，心里不禁泛起一阵五味杂陈，指节慢慢收紧。`,
                para: 4,
                evidence: [],
                suggestion: '用克制动作替代抽象心理总结。',
                status: 'open',
              },
            ];
      book.updatedAt = nowIso();
      persistState();

      job.status = 'succeeded';
      job.done = true;
      for (const l of job.listeners) l.onFinished();
      activeJobs.delete(jobId);
    }
  }, 85);

  return jobId;
}

function createLocalBook(body:Record<string,unknown>):StandaloneBook{
    const bookId = uid('book');
    const now = nowIso();
    const book: StandaloneBook = {
      id: bookId,
      title: String(body.title ?? '新小说'),
      genre: String(body.genre ?? '武侠江湖'),
      audience: '',
      synopsis: String(body.synopsis ?? ''),
      premise: '',
      protagonistGoal: '',
      endingDirection: '',
      styleGuide: '',
      setupStep: 'concept',
      concept: null,
      settings: { targetChars: 3000, keyChapterVariants: 1, sceneCountMin: 1, sceneCountMax: 3, forbiddenPhrases: [], budgetLimit: null, writerPacketTokens: 24000 },
      powerLevels: [],
      rules: [],
      entities: [],
      propositions: [],
      threads: [],
      plotlines: [],
      volumes: [],
      chapters: [],
      events: [],
      samples: [],
      preferences: [],
      latestDrafts: { concepts: null, world: null, style: null, outline: null, beats: null },
      createdAt: now,
      updatedAt: now,
    };
    return book;
}

async function handleApi(rawPath: string, init?: RequestInit): Promise<unknown> {
  const method = (init?.method ?? 'GET').toUpperCase();
  const qIdx = rawPath.indexOf('?');
  const path = qIdx >= 0 ? rawPath.slice(0, qIdx) : rawPath;
  const query = new URLSearchParams(qIdx >= 0 ? rawPath.slice(qIdx + 1) : '');
  const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};

  if(path.startsWith('/api/lab/')||path==='/api/library'||path.startsWith('/api/library/')||/^\/api\/(?:books\/[^/]+\/(?:manuscript|assets)(?:\/[^/]+)?|chapters\/[^/]+\/versions)$/.test(path)){
    const before=method==='GET'?null:JSON.stringify(state);
    try{
      const result=path.startsWith('/api/lab/')?localLab(path,method,body,state,getBookOrThrow):handleStudio(path,method,query,body,{state,uid,book:getBookOrThrow,find:findChapterById,summary:buildBookSummary,create:createLocalBook});
      if(before!==null){
        try{window.localStorage.setItem(STORAGE_KEY,JSON.stringify(state));}
        catch{throw new Error('浏览器离线空间不足，本次修改未保存。大部头作品请使用桌面版。');}
      }
      return result;
    }catch(e){if(before)state=JSON.parse(before) as StandaloneState;throw e;}
  }
  if (path.includes('/assist') || (path.endsWith('/rewrite') && body.input)) {
    const quick=path.endsWith('/rewrite');
    if(quick) body.stamp='demo-'+path.split('/')[3];
    return handleStandaloneAssist(quick?path.replace('/rewrite','/assist/generate'):path,query,method,body,{
      getBook:getBookOrThrow,findChapter:findChapterById,uid,draft:startDemoStreamingJob,memos:state.deskDocs?.['doc-notes']?.raw,
      save:()=>{try {window.localStorage.setItem(STORAGE_KEY,JSON.stringify(state));}
        catch {throw new Error('浏览器存储不足，内容未能持久保存，请先复制到本地文件。');}},
    });
  }

  // ── 系统与设置 ──
  if (path === '/api/system/status') {
    const serialized = JSON.stringify(state);
    return {
      appName: '叙事工坊',
      version: '0.1.0-demo',
      runtime: 'web',
      dataDir: '浏览器本地存储',
      dbPath: 'localStorage',
      dbSizeBytes: serialized.length,
      backupCount: 0,
      latestBackupAt: null,
      coreRolesConfigured: false,
      configuredRoleCount: 0,
      interruptedJobCount: 0,
      runningJobCount: activeJobs.size,
    };
  }
  if (path === '/api/settings/provider-presets') {
    return {
      presets: [
        {
          id: 'deepseek',
          label: 'DeepSeek',
          type: 'openai-compatible',
          baseURL: 'https://api.deepseek.com/v1',
          recommendedModel: 'deepseek-flash',
          contextWindow: 128000,
          maxOutputTokens: 8192,
          requiresKey: true,
          note: '填入密钥即可在当前浏览器体验实时生成',
        },
        {
          id: 'qwen',
          label: '通义千问',
          type: 'openai-compatible',
          baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
          recommendedModel: 'qwen-plus',
          contextWindow: 128000,
          maxOutputTokens: 8192,
          requiresKey: true,
          note: '填入密钥即可在当前浏览器体验实时生成',
        },
      ],
    };
  }
  // 单文件只保存浏览器工作区。真实模型经本机服务请求，不在网页中保存或读取密钥。
  if (path === '/api/settings/providers' && method === 'GET') return { providers: [] };
  if (path === '/api/settings/models' && method === 'GET') {
    return { roles:{planner:null,writer:null,extractor:null,checker:null,reader:null,wiki:null,embedder:null}, concurrency:4 };
  }
  if (path === '/api/settings/test' || path === '/api/settings/models' || path.startsWith('/api/settings/providers')) {
    throw new Error('离线演示无法接入模型。请打开本机网页版或桌面版连接真实模型。');
  }
  if (path === '/api/settings/ui-prefs') {
    if (method === 'PUT') {
      state.uiPrefs = { ...(state.uiPrefs ?? {}), ...body };
      persistState();
    }
    return { prefs: state.uiPrefs ?? null };
  }
  if (path === '/api/settings/backups') {
    return { backups: [], dataDir: '浏览器本地存储' };
  }
  if (path === '/api/jobs' && method === 'GET') {
    return { jobs: [] };
  }
  const jobMatch = /^\/api\/jobs\/([^/]+)$/.exec(path);
  if (jobMatch) {
    const j = activeJobs.get(decodeURIComponent(jobMatch[1]!));
    return { job: j ? { id: j.id, status: j.status, progress: j.progress, errorMessage: null } : { id: jobMatch[1], status: 'succeeded', progress: {}, errorMessage: null } };
  }

  // ── 书架与示例书 ──
  if (path === '/api/books' && method === 'GET') {
    return { books: state.books.filter(b=>!b.shelf?.trashed).map(buildBookSummary) };
  }
  if (path === '/api/books/demo-mini-book' && method === 'POST') {
    const existing = state.books.find((b) => b.id === 'demo_yupei');
    if (existing) return { bookId: existing.id, title: existing.title };
    const demo = buildDemoMiniBook();
    state.books.push(demo);
    persistState();
    return { bookId: demo.id, title: demo.title };
  }
  if (path === '/api/books' && method === 'POST') {
    const book=createLocalBook(body);
    state.books.unshift(book);
    persistState();
    return { bookId: book.id, title: book.title };
  }

  // ── 书籍详情与删除 ──
  const bookMatch = /^\/api\/books\/([^/]+)$/.exec(path);
  if (bookMatch && method === 'GET') {
    const book = getBookOrThrow(decodeURIComponent(bookMatch[1]!));
    return {
      book: { id: book.id, title: book.title, genre: book.genre },
      maxCommittedSeq: maxCommittedSeq(book),
      chapters: book.chapters.map((c) => ({
        id: c.id,
        seq: c.seq,
        title: c.title,
        status: c.status,
        isKey: c.is_key,
        targetChars: c.target_chars,
        committedAt: c.status === 'committed' ? book.updatedAt : null,
        publishedAt: c.published_at,
      })),
    };
  }
  if (bookMatch && method === 'PATCH') {
    const book = getBookOrThrow(decodeURIComponent(bookMatch[1]!));
    if (body.settings && typeof body.settings === 'object') {
      book.settings = { ...book.settings, ...(body.settings as Partial<StandaloneBook['settings']>) };
      persistState();
    }
    return { ok: true };
  }
  if (bookMatch && method === 'DELETE') {
    const id = decodeURIComponent(bookMatch[1]!);
    state.books = state.books.filter((b) => b.id !== id);
    persistState();
    return { ok: true };
  }

  // ── 开书向导（4 关点选） ──
  const setupGetMatch = /^\/api\/books\/([^/]+)\/setup$/.exec(path);
  if (setupGetMatch && method === 'GET') {
    const book = getBookOrThrow(decodeURIComponent(setupGetMatch[1]!));
    return {
      book: {
        id: book.id,
        title: book.title,
        genre: book.genre,
        audience: book.audience,
        synopsis: book.synopsis,
        premise: book.premise,
        protagonistGoal: book.protagonistGoal,
        endingDirection: book.endingDirection,
        styleGuide: book.styleGuide,
        setupStep: book.setupStep,
        concept: book.concept,
        settings: book.settings,
      },
      locked: book.chapters.some((c) => c.status === 'committed'),
      outline: book.volumes.map((v) => ({ id: v.id, title: v.title, units: v.units.map((u) => ({ id: u.id, title: u.title })) })),
      latestDrafts: {
        concepts: book.latestDrafts.concepts ? { output: { concepts: book.latestDrafts.concepts } } : null,
        world: book.latestDrafts.world ? { output: book.latestDrafts.world } : null,
        style: book.latestDrafts.style ? { output: book.latestDrafts.style } : null,
        outline: book.latestDrafts.outline ? { output: book.latestDrafts.outline } : null,
        units: null,
        beats: book.latestDrafts.beats ? { output: book.latestDrafts.beats } : null,
      },
    };
  }

  const setupAcceptConcept = /^\/api\/books\/([^/]+)\/setup\/concepts\/accept$/.exec(path);
  if (setupAcceptConcept) {
    const book = getBookOrThrow(decodeURIComponent(setupAcceptConcept[1]!));
    const concept = body.concept as ConceptCard;
    book.title = concept.title;
    book.concept = concept;
    book.synopsis = concept.logline;
    book.protagonistGoal = concept.desire;
    book.setupStep = 'world';
    book.updatedAt = nowIso();
    persistState();
    return { ok: true };
  }

  const setupAcceptWorld = /^\/api\/books\/([^/]+)\/setup\/world\/accept$/.exec(path);
  if (setupAcceptWorld) {
    const book = getBookOrThrow(decodeURIComponent(setupAcceptWorld[1]!));
    const world = body as unknown as WorldSetupData;
    book.premise = world.premise;
    book.endingDirection = world.endingDirection;
    book.powerLevels = world.powerSystem.levels.map((lv, idx) => ({ id: uid('pl'), system: world.powerSystem.name, rank: idx + 1, name: lv.name, meaning: lv.meaning }));
    book.rules = world.rules.map((r, idx) => ({ id: uid('rl'), code: `R${idx + 1}`, category: r.category, text: r.text, current_text: r.text, boundary: r.boundary, cost: r.cost, author_only: r.authorOnly ? 1 : 0 }));
    book.entities = world.entities.map((e, idx) => ({
      id: uid('ent'),
      code: `E${idx + 1}`,
      type: e.type,
      name: e.name,
      tier: e.tier,
      description: e.description,
      profile_json: JSON.stringify(e.profile ?? {}),
      secret_notes: e.secretNotes,
      first_seq: 1,
      created_seq: 0,
      is_provisional: 0,
      aliases: [
        ...e.aliases.map((a) => ({ id: uid('al'), alias: a, kind: 'name', is_secret: 0, proposition_id: null, revealed_seq: null })),
        ...e.secretAliases.map((a) => ({ id: uid('al'), alias: a, kind: 'disguise', is_secret: 1, proposition_id: 'secret_pending', revealed_seq: null })),
      ],
      speechHabits: e.profile?.speech?.habits ?? [],
      speechSamples: e.profile?.speech?.samples ?? [],
    }));
    book.setupStep = 'style';
    book.updatedAt = nowIso();
    persistState();
    return { ok: true };
  }

  const setupAcceptStyle = /^\/api\/books\/([^/]+)\/setup\/style\/accept$/.exec(path);
  if (setupAcceptStyle) {
    const book = getBookOrThrow(decodeURIComponent(setupAcceptStyle[1]!));
    book.styleGuide = String(body.styleGuide ?? '');
    if (Array.isArray(body.samples)) {
      for (const s of body.samples as Array<{ kind?: string; body?: string }>) {
        if (s.body) book.samples.push({ id: uid('smp'), kind: s.kind ?? 'narration', body: s.body, source: 'approved_ai' });
      }
    }
    book.setupStep = 'outline';
    book.updatedAt = nowIso();
    persistState();
    return { ok: true };
  }

  const setupAcceptOutline = /^\/api\/books\/([^/]+)\/setup\/outline\/accept$/.exec(path);
  if (setupAcceptOutline) {
    const book = getBookOrThrow(decodeURIComponent(setupAcceptOutline[1]!));
    const outline = body as unknown as BookOutlineData;
    const volIds: string[] = [];
    book.volumes = outline.volumes.map((v, idx) => {
      const id = uid('vol');
      volIds.push(id);
      return { id, idx: idx + 1, title: v.title, goal: v.goal, gainLoss: v.gainLoss, endState: v.endState, status: idx === 0 ? 'active' : 'planned', units: [] };
    });
    book.plotlines = outline.plotlines.map((pl, idx) => ({ id: uid('pl'), code: `L${idx + 1}`, kind: pl.kind, title: pl.title, description: pl.description }));
    book.threads = outline.threads.map((t, idx) => ({ id: uid('thr'), code: `F${idx + 1}`, type: t.type, title: t.title, description: t.description, secret_answer: t.secretAnswer, importance: t.importance, due_from_seq: null, due_to_seq: null }));
    persistState();
    return { volumeIds: volIds };
  }

  const volPlanUnitsAccept = /^\/api\/volumes\/([^/]+)\/plan-units\/accept$/.exec(path);
  if (volPlanUnitsAccept) {
    const volId = decodeURIComponent(volPlanUnitsAccept[1]!);
    const unitPlans = body as unknown as UnitPlansData;
    const unitIds: string[] = [];
    for (const book of state.books) {
      const v = book.volumes.find((x) => x.id === volId);
      if (v) {
        v.units = unitPlans.units.map((u, idx) => {
          const id = uid('unit');
          unitIds.push(id);
          return { id, idx: idx + 1, title: u.title, goal: u.goal, obstacle: u.obstacle, climax: u.climax, outcome: u.outcome, estChapters: u.estChapters, status: idx === 0 ? 'active' : 'planned' };
        });
        persistState();
        break;
      }
    }
    return { unitIds };
  }

  const unitPlanBeatsAccept = /^\/api\/units\/([^/]+)\/plan-beats\/accept$/.exec(path);
  if (unitPlanBeatsAccept) {
    const unitId = decodeURIComponent(unitPlanBeatsAccept[1]!);
    const beats = body as unknown as ChapterBeatsData;
    for (const book of state.books) {
      for (const v of book.volumes) {
        const u = v.units.find((x) => x.id === unitId);
        if (u) {
          if (book.chapters.length === 0) {
            book.chapters = beats.chapters.map((b, idx) => ({
              id: uid('ch'),
              book_id: book.id,
              unit_id: u.id,
              seq: idx + 1,
              title: b.title,
              beat: b.beat,
              is_key: b.isKey ? 1 : 0,
              target_chars: 3000,
              status: 'planned',
              published_at: null,
              confirmed_outline_id: null,
              final_revision_id: null,
              revisions: [],
              workspace: null,
              proposals: [],
              findings: [],
              checkRuns: [],
            }));
          }
          book.setupStep = 'done';
          book.updatedAt = nowIso();
          persistState();
          return { ok: true };
        }
      }
    }
    return { ok: true };
  }

  const setupGenMatch = /^\/api\/books\/([^/]+)\/setup\/(concepts|world|style|outline)$/.exec(path);
  if (setupGenMatch && method === 'POST') {
    getBookOrThrow(decodeURIComponent(setupGenMatch[1]!));
    const jobId = uid('job');
    return { jobId };
  }

  // ── 大纲查询与完整编辑（增删改、调序、撤销） ──
  const outlineMatch = /^\/api\/books\/([^/]+)\/outline$/.exec(path);
  if (outlineMatch) {
    const book = getBookOrThrow(decodeURIComponent(outlineMatch[1]!));
    return {
      book: {
        id: book.id,
        title: book.title,
        genre: book.genre,
        synopsis: book.synopsis,
        setupStep: book.setupStep,
        hasStartedWriting: book.chapters.some((c) => c.status !== 'planned'),
      },
      volumes: book.volumes.map((v) => ({
        ...v,
        units: v.units.map((u) => ({
          ...u,
          est_chapters: u.estChapters,
          chapters: book.chapters
            .filter((c) => c.unit_id === u.id)
            .sort((a, b) => a.seq - b.seq)
            .map((c) => ({
              id: c.id,
              seq: c.seq,
              title: c.title,
              beat: c.beat,
              status: c.status,
              isKey: Boolean(c.is_key),
              target_chars: c.target_chars,
              published_at: c.published_at,
              locked: c.status !== 'planned' || !!c.published_at,
              ...chapterPlanLocks(c.status, !!c.published_at, !!c.confirmed_outline_id),
            })),
        })),
      })),
      canUndo: false,
    };
  }

  if (path === '/api/volumes' && method === 'POST') {
    const book = getBookOrThrow(String(body.bookId ?? ''));
    const vol = {
      id: uid('vol'),
      idx: book.volumes.length + 1,
      title: String(body.title ?? `第${book.volumes.length + 1}卷`),
      goal: String(body.goal ?? ''),
      gainLoss: '',
      endState: '',
      status: 'planned',
      units: [],
    };
    book.volumes.push(vol);
    persistState();
    return { volume: vol };
  }
  const volPatchMatch = /^\/api\/volumes\/([^/]+)$/.exec(path);
  if (volPatchMatch && method === 'PATCH') {
    const vid = decodeURIComponent(volPatchMatch[1]!);
    for (const book of state.books) {
      const vol = book.volumes.find((v) => v.id === vid);
      if (vol) {
        if (typeof body.title === 'string') vol.title = body.title;
        if (typeof body.goal === 'string') vol.goal = body.goal;
        persistState();
        return { volume: vol };
      }
    }
    throw new Error('找不到这一卷。');
  }
  if (path === '/api/units' && method === 'POST') {
    const vid = String(body.volumeId ?? '');
    for (const book of state.books) {
      const vol = book.volumes.find((v) => v.id === vid);
      if (vol) {
        const unit = {
          id: uid('unit'),
          idx: vol.units.length + 1,
          title: String(body.title ?? '新单元'),
          goal: String(body.goal ?? ''),
          obstacle: '',
          climax: '',
          outcome: '',
          estChapters: 6,
          status: 'planned',
        };
        vol.units.push(unit);
        persistState();
        return { unit };
      }
    }
    throw new Error('找不到对应分卷。');
  }
  const unitPatchMatch = /^\/api\/units\/([^/]+)$/.exec(path);
  if (unitPatchMatch && method === 'PATCH') {
    const uidTarget = decodeURIComponent(unitPatchMatch[1]!);
    for (const book of state.books) {
      for (const vol of book.volumes) {
        const unit = vol.units.find((u) => u.id === uidTarget);
        if (unit) {
          if (typeof body.title === 'string') unit.title = body.title;
          if (typeof body.goal === 'string') unit.goal = body.goal;
          persistState();
          return { unit };
        }
      }
    }
    throw new Error('找不到该单元。');
  }
  if (path === '/api/chapters' && method === 'POST') {
    const unitId = String(body.unitId ?? '');
    for (const book of state.books) {
      const hasUnit = book.volumes.some((v) => v.units.some((u) => u.id === unitId));
      if (hasUnit) {
        const nextSeq = book.chapters.reduce((m, c) => Math.max(m, c.seq), 0) + 1;
        const ch: StandaloneChapter = {
          id: uid('ch'),
          book_id: book.id,
          unit_id: unitId,
          seq: nextSeq,
          title: String(body.title ?? `第${nextSeq}章`),
          beat: String(body.beat ?? ''),
          is_key: body.isKey ? 1 : 0,
          target_chars: Number(body.targetChars ?? book.settings.targetChars ?? 3000),
          status: 'planned',
          published_at: null,
          confirmed_outline_id: null,
          final_revision_id: null,
          revisions: [],
          workspace: null,
          proposals: [],
          findings: [],
          checkRuns: [],
        };
        book.chapters.push(ch);
        persistState();
        return { chapter: ch };
      }
    }
    throw new Error('找不到所属单元。');
  }
  const chCrudMatch = /^\/api\/chapters\/([^/]+)$/.exec(path);
  if (chCrudMatch && (method === 'PATCH' || method === 'DELETE')) {
    const { book, ch } = findChapterById(decodeURIComponent(chCrudMatch[1]!));
    if (method === 'DELETE') {
      if (ch.status !== 'planned') throw new Error('已开始写作的章节不可删除。');
      book.chapters = book.chapters
        .filter((c) => c.id !== ch.id)
        .sort((a, b) => a.seq - b.seq)
        .map((c, idx) => ({ ...c, seq: idx + 1 }));
      persistState();
      return { ok: true };
    }
    const conflict = planTextConflict(ch, {
      title: typeof body.title === 'string' ? body.title : undefined,
      beat: typeof body.beat === 'string' ? body.beat : undefined,
    });
    if (conflict) throw new Error(conflict);
    if (typeof body.title === 'string' && body.title !== ch.title) ch.title = body.title.trim();
    if (typeof body.beat === 'string' && body.beat !== ch.beat) ch.beat = body.beat.trim();
    if (typeof body.isKey === 'boolean') ch.is_key = body.isKey ? 1 : 0;
    if (typeof body.targetChars === 'number') ch.target_chars = Math.max(500, Math.round(body.targetChars));
    persistState();
    return { chapter: ch };
  }
  const reorderMatch = /^\/api\/books\/([^/]+)\/chapters\/reorder$/.exec(path);
  if (reorderMatch && method === 'POST') {
    const book = getBookOrThrow(decodeURIComponent(reorderMatch[1]!));
    const ids = Array.isArray(body.chapterIds) ? (body.chapterIds as string[]) : [];
    const byId = new Map(book.chapters.map((c) => [c.id, c]));
    const reordered = ids.map((id) => byId.get(id)).filter((c): c is StandaloneChapter => Boolean(c));
    if (reordered.length === book.chapters.length) {
      reordered.forEach((c, idx) => {
        c.seq = idx + 1;
      });
      book.chapters = reordered;
      persistState();
    }
    return { ok: true };
  }
  const undoMatch = /^\/api\/books\/([^/]+)\/undo$/.exec(path);
  if (undoMatch && method === 'POST') {
    return { ok: true };
  }

  // ── 章节材料包（供进阶查看） ──
  const packetMatch = /^\/api\/chapters\/([^/]+)\/packet(\/adjust)?$/.exec(path);
  if (packetMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(packetMatch[1]!));
    const exclude = new Set(Array.isArray(body.excludeSourceIds) ? (body.excludeSourceIds as string[]) : []);
    const items = book.entities
      .filter((e) => !exclude.has(e.id))
      .slice(0, 6)
      .map((e, i) => ({
        ord: i + 1,
        section: '人物与设定',
        source_id: e.id,
        body: `${e.name}：${e.description}`,
        reason: `第 ${ch.seq} 章关联设定`,
      }));
    return { packet: { items, dropped: [] } };
  }

  // ── 写作台 ──
  const chDetailMatch = /^\/api\/books\/([^/]+)\/chapters\/(\d+)\/detail$/.exec(path);
  if (chDetailMatch) {
    const book = getBookOrThrow(decodeURIComponent(chDetailMatch[1]!));
    const seq = Number(chDetailMatch[2]);
    const ch = book.chapters.find((c) => c.seq === seq);
    if (!ch) throw new Error(`找不到第 ${seq} 章。`);
    return buildChapterDesk(book, ch);
  }

  const chTextMatch = /^\/api\/books\/([^/]+)\/chapters\/(\d+)\/text$/.exec(path);
  if (chTextMatch) {
    const book = getBookOrThrow(decodeURIComponent(chTextMatch[1]!));
    const seq = Number(chTextMatch[2]);
    const ch = book.chapters.find((c) => c.seq === seq);
    if (!ch) throw new Error('找不到这一章。');
    const bodyText = ch.workspace?.body ?? ch.revisions[0]?.body ?? '';
    return {
      chapter: { id: ch.id, seq: ch.seq, title: ch.title, status: ch.status, revisionId: ch.final_revision_id },
      paragraphs: bodyText.split('\n'),
      charCount: countChars(bodyText),
    };
  }

  const demoDraftMatch = /^\/api\/chapters\/([^/]+)\/demo-draft$/.exec(path);
  if (demoDraftMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(demoDraftMatch[1]!));
    if (body.contract && !ch.confirmed_outline_id) {
      const propId = uid('prop');
      ch.proposals.push({
        id: propId,
        angle: 'desire',
        pitch: String((body.contract as { summary?: string }).summary ?? ''),
        cliches: [],
        contract: body.contract as Record<string, unknown>,
        review: {},
        source: 'author',
        status: 'chosen',
      });
      ch.confirmed_outline_id = propId;
    }
    const jobId = startDemoStreamingJob(book, ch);
    return { jobId, demoPreview: true };
  }

  const draftMatch = /^\/api\/chapters\/([^/]+)\/(draft|expand|propose-outlines|prepare)$/.exec(path);
  if (draftMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(draftMatch[1]!));
    const action = draftMatch[2]!;
    if (action === 'draft' || action === 'expand') {
      const jobId = startDemoStreamingJob(book, ch);
      return { jobId };
    }
    if (action === 'propose-outlines' && ch.proposals.length === 0) {
      const spark = resolveSparkPack(book.genre, book.title);
      ch.proposals = spark.firstChapterProposals.map((sp) => ({
        id: uid('prop'),
        angle: sp.angle,
        pitch: sp.pitch,
        cliches: sp.cliches,
        contract: sp.contract as unknown as Record<string, unknown>,
        review: {},
        source: 'ai',
        status: 'proposed',
      }));
      ch.status = 'outline_ready';
      persistState();
    }
    return { jobId: uid('job') };
  }

  const confirmOutMatch = /^\/api\/chapters\/([^/]+)\/confirm-outline$/.exec(path);
  if (confirmOutMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(confirmOutMatch[1]!));
    const propId = uid('prop');
    ch.proposals.push({
      id: propId,
      angle: 'desire',
      pitch: String((body.contract as { summary?: string })?.summary ?? ''),
      cliches: [],
      contract: body.contract as Record<string, unknown>,
      review: {},
      source: 'ai',
      status: 'chosen',
    });
    ch.confirmed_outline_id = propId;
    if(body.autoDraft===false){ch.status='ready_to_write';persistState();return {ok:true};}
    const jobId = startDemoStreamingJob(book, ch);
    persistState();
    return { ok: true, jobId };
  }

  const wsMatch = /^\/api\/chapters\/([^/]+)\/workspace$/.exec(path);
  if (wsMatch && method === 'PUT') {
    const { book, ch } = findChapterById(decodeURIComponent(wsMatch[1]!));
    if(ch.status!=='in_review'||ch.published_at)throw new Error('该章节已锁定，请重新打开后再编辑。');
    if(ch.workspace&&typeof body.version==='number'&&ch.workspace.version!==body.version)
      throw new ApiClientError('VERSION_CONFLICT', '该章节在另一个标签页或窗口中已被修改，请对比后再保存。', 409);
    if (!ch.workspace) {
      ch.workspace = { chapter_id: ch.id, base_revision_id: '', body: String(body.body ?? ''), version: 1 };
    } else {
      ch.workspace.body = String(body.body ?? '');
      ch.workspace.version += 1;
    }
    book.updatedAt = nowIso();
    persistState();
    return { version: ch.workspace.version };
  }

  const pasteMatch = /^\/api\/chapters\/([^/]+)\/paste-draft$/.exec(path);
  if (pasteMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(pasteMatch[1]!));
    const text = normalizeBody(String(body.body ?? ''));
    const rev = { id: uid('rev'), revNo: ch.revisions.length + 1, kind: 'author', variant: 1, body: text, charCount: countChars(text), createdAt: nowIso() };
    ch.revisions.push(rev);
    ch.workspace = { chapter_id: ch.id, base_revision_id: rev.id, body: text, version: 1 };
    ch.status = 'in_review';
    book.updatedAt = nowIso();
    persistState();
    return { revision: rev };
  }

  const revMatch = /^\/api\/chapters\/([^/]+)\/revisions$/.exec(path);
  if (revMatch && method === 'POST') {
    const { book, ch } = findChapterById(decodeURIComponent(revMatch[1]!));
    const text = normalizeBody(String(body.body ?? ch.workspace?.body ?? ''));
    const rev = { id: uid('rev'), revNo: ch.revisions.length + 1, kind: 'author', variant: 1, body: text, charCount: countChars(text), createdAt: nowIso() };
    ch.revisions.push(rev);
    ch.workspace = { chapter_id: ch.id, base_revision_id: rev.id, body: text, version: (ch.workspace?.version ?? 0) + 1 };
    book.updatedAt = nowIso();
    persistState();
    return { revision: rev };
  }

  const restoreMatch = /^\/api\/chapters\/([^/]+)\/revisions\/([^/]+)\/restore$/.exec(path);
  if (restoreMatch) {
    const { ch } = findChapterById(decodeURIComponent(restoreMatch[1]!));
    const target = ch.revisions.find((r) => r.id === decodeURIComponent(restoreMatch[2]!));
    let autoSavedSnapshot: { id: string; revNo: number } | null = null;
    if (target) {
      const latest = [...ch.revisions].sort((a, b) => b.revNo - a.revNo)[0];
      if (ch.workspace && ch.workspace.body.trim() && normalizeBody(ch.workspace.body) !== (latest?.body ?? '')) {
        const snap = {
          id: uid('rev'),
          revNo: ch.revisions.length + 1,
          kind: 'author',
          variant: 1,
          body: normalizeBody(ch.workspace.body),
          charCount: countChars(ch.workspace.body),
          createdAt: nowIso(),
        };
        ch.revisions.push(snap);
        autoSavedSnapshot = { id: snap.id, revNo: snap.revNo };
      }
      ch.workspace = { chapter_id: ch.id, base_revision_id: target.id, body: target.body, version: (ch.workspace?.version ?? 0) + 1 };
      persistState();
    }
    return { ok: true, autoSavedSnapshot };
  }

  const checkMatch = /^\/api\/chapters\/([^/]+)\/check$/.exec(path);
  if (checkMatch) {
    return { jobId: uid('job') };
  }

  const suggestFixMatch = /^\/api\/findings\/([^/]+)\/suggest-fix$/.exec(path);
  if (suggestFixMatch) {
    const fId = decodeURIComponent(suggestFixMatch[1]!);
    for (const book of state.books) {
      for (const ch of book.chapters) {
        const fd = ch.findings.find((x) => x.id === fId);
        if (fd) {
          const lines = (ch.workspace?.body ?? '').split('\n');
          const targetIdx = fd.para && fd.para >= 1 && fd.para <= lines.length ? fd.para - 1 : Math.max(0, lines.findIndex((l) => l.includes(fd.quote.slice(0, 8))));
          const original = lines[targetIdx] ?? '';
          const spark = resolveSparkPack(book.genre, book.title);
          const sf = spark.sampleDraft.findings.find((x) => x.para === targetIdx + 1 || x.quote === fd.quote);
          return {
            para: targetIdx + 1,
            original,
            options: sf?.fixOptions ?? [{ text: original.replace(/不禁|五味杂陈|不由自主地/g, ''), note: '精简套话版' }],
          };
        }
      }
    }
    throw new Error('找不到这条问题。');
  }

  const findingPatchMatch = /^\/api\/findings\/([^/]+)$/.exec(path);
  if (findingPatchMatch && method === 'PATCH') {
    const fId = decodeURIComponent(findingPatchMatch[1]!);
    for (const book of state.books) {
      for (const ch of book.chapters) {
        const fd = ch.findings.find((x) => x.id === fId);
        if (fd) {
          fd.status = String(body.status ?? 'fixed');
          persistState();
          return { ok: true };
        }
      }
    }
    return { ok: true };
  }

  const finalizeMatch = /^\/api\/chapters\/([^/]+)\/finalize$/.exec(path);
  if (finalizeMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(finalizeMatch[1]!));
    if(book.chapters.some(c=>c.seq<ch.seq&&c.status!=='committed'))throw new Error('请按顺序确认前章后再定稿。');
    if (ch.status !== 'in_review' || !ch.workspace || ch.published_at) throw new Error('请打开可编辑的草稿后再定稿。');
    if (typeof body.version === 'number' && body.version !== ch.workspace.version)
      throw new ApiClientError('VERSION_CONFLICT', '该章节在另一个标签页或窗口中已被修改，请对比后再保存。', 409);
    const failedChecks = ch.checkRuns.filter((run) => run.status === 'failed').map((run) => run.checkId);
    if (failedChecks.length && body.allowFailedChecks !== true)
      throw new ApiClientError('UNRESOLVED_BLOCKERS', '有检查未完成，先重查或确认仍然定稿。', 409, { failedChecks });
    const text = normalizeBody(typeof body.body === 'string' ? body.body : ch.workspace.body);
    if (!text) throw new Error('本章还是空白草稿，写入正文后才能定稿。');
    if (/【待确认[：:]/.test(text))
      throw new ApiClientError('UNRESOLVED_BLOCKERS', '正文中仍有待确认标记，请先处理后再定稿。', 409);
    const blockers = ch.findings.filter((f) => f.status === 'open' && f.severity === 'blocker');
    if (blockers.length)
      throw new ApiClientError('UNRESOLVED_BLOCKERS', `还有 ${blockers.length} 处「必须先处理」的问题没有解决，请先处理后再定稿。`, 409);
    if (text !== ch.workspace.body) {
      ch.workspace.body = text;
      ch.workspace.version += 1;
    }
    const finalRev = { id: uid('rev'), revNo: ch.revisions.length + 1, kind: 'final', variant: 1, body: text, charCount: countChars(text), createdAt: nowIso() };
    ch.revisions.push(finalRev);
    ch.final_revision_id = finalRev.id;
    ch.status = 'facts_review';
    const spark = resolveSparkPack(book.genre, book.title);
    book.events = book.events.filter((e) => !(e.chapter_id === ch.id && e.status === 'pending'));
    if (ch.seq === 1 && !ch.origin && ch.revisions.some(r=>r.demoPreview)) {
      spark.sampleDraft.facts.events.forEach((ev, idx) => {
        book.events.push({
          id: uid('ev'),
          chapter_id: ch.id,
          seq: ch.seq,
          ordinal: idx + 1,
          kind: 'event',
          subject_id: null,
          object_id: null,
          attribute: null,
          slot: '',
          op: 'set',
          value_text: null,
          value_num: null,
          proposition_id: null,
          holder_kind: null,
          stance: null,
          learned_by: null,
          thread_id: null,
          thread_action: null,
          truth_status: 'fact',
          time_mode: 'present',
          story_day: null,
          expires_text: '',
          author_only: 0,
          reader_knows_truth: 1,
          subject_surface: '',
          object_surface: '',
          summary: ev.summary,
          author_note: '',
          evidence_quote: ev.evidence_quote,
          evidence_para: ev.evidence_para,
          risk: ev.risk,
          status: 'pending',
          origin: 'extracted',
        });
      });
      for (const ne of spark.sampleDraft.facts.newEntities) {
        if (!book.entities.some((e) => e.name === ne.name)) {
          book.entities.push({
            id: uid('ent'),
            code: `E${book.entities.length + 1}`,
            type: ne.type,
            name: ne.name,
            tier: 'secondary',
            description: ne.description,
            profile_json: '{}',
            secret_notes: '',
            first_seq: ch.seq,
            created_seq: ch.seq,
            is_provisional: 1,
            aliases: [],
          });
        }
      }
    }
    book.updatedAt = nowIso();
    persistState();
    return { finalRevisionId: finalRev.id, jobId: null };
  }

  const skipExtractMatch = /^\/api\/chapters\/([^/]+)\/(skip-extract|retry-extract)$/.exec(path);
  if (skipExtractMatch) {
    const { ch } = findChapterById(decodeURIComponent(skipExtractMatch[1]!));
    ch.status = 'facts_review';
    persistState();
    return { ok: true, status: 'facts_review' };
  }

  const publishMatch = /^\/api\/chapters\/([^/]+)\/publish$/.exec(path);
  if (publishMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(publishMatch[1]!));
    ch.published_at = nowIso();
    book.updatedAt = nowIso();
    persistState();
    return { ok: true, publishedAt: ch.published_at };
  }

  const manualLedgerMatch = /^\/api\/books\/([^/]+)\/ledger$/.exec(path);
  if (manualLedgerMatch && method === 'POST') {
    const book = getBookOrThrow(decodeURIComponent(manualLedgerMatch[1]!));
    const evInput = body.event as { summary?: string; evidence?: { quote?: string; para?: number } } | undefined;
    book.events.push({
      id: uid('ev'),
      chapter_id: null,
      seq: Number(body.seq ?? 0),
      ordinal: book.events.length + 1,
      kind: 'event',
      subject_id: null,
      object_id: null,
      attribute: null,
      slot: '',
      op: 'set',
      value_text: null,
      value_num: null,
      proposition_id: null,
      holder_kind: null,
      stance: null,
      learned_by: null,
      thread_id: null,
      thread_action: null,
      truth_status: 'fact',
      time_mode: 'present',
      story_day: null,
      expires_text: '',
      author_only: body.authorOnly ? 1 : 0,
      reader_knows_truth: 1,
      subject_surface: '',
      object_surface: '',
      summary: evInput?.summary || '手工补录事实',
      author_note: '',
      evidence_quote: evInput?.evidence?.quote || '',
      evidence_para: evInput?.evidence?.para ?? 1,
      risk: 'low',
      status: 'confirmed',
      origin: 'author',
    });
    persistState();
    return { ok: true };
  }

  const factsMatch = /^\/api\/chapters\/([^/]+)\/facts$/.exec(path);
  if (factsMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(factsMatch[1]!));
    return {
      events: book.events.filter((e) => e.chapter_id === ch.id && e.status === 'pending'),
      newEntities: book.entities.filter((e) => e.created_seq === ch.seq && e.is_provisional === 1),
    };
  }

  const commitMatch = /^\/api\/chapters\/([^/]+)\/commit$/.exec(path);
  if (commitMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(commitMatch[1]!));
    const decisions = (body.decisions as Array<{ eventId: string; action: string }> | undefined) ?? [];
    const entDecs = (body.entities as Array<{ entityId: string; action: string }> | undefined) ?? [];
    if (ch.status !== 'facts_review' || !ch.final_revision_id) throw new Error('本章未进入确认变化阶段。');
    const pending = book.events.filter((ev) => ev.chapter_id === ch.id && ev.status === 'pending');
    const undecided = pending.some((ev) =>
      (ev.risk === 'high' || (ev.risk === 'medium' && body.confirmRemainingMedium !== true)) &&
      !decisions.some((d) => d.eventId === ev.id && (d.action === 'confirm' || d.action === 'reject')),
    );
    if (undecided) throw new Error('还有变化没有决定，请逐条选择后再入库。');
    if (book.entities.some((e) => e.created_seq === ch.seq && e.is_provisional === 1 &&
      !entDecs.some((d) => d.entityId === e.id && (d.action === 'confirm' || d.action === 'reject'))))
      throw new Error('还有新人物或物品没有决定，请逐条选择后再入库。');
    for (const ev of book.events) {
      if (ev.chapter_id === ch.id && ev.status === 'pending') {
        const d = decisions.find((x) => x.eventId === ev.id);
        ev.status = d?.action === 'reject' ? 'rejected' : 'confirmed';
      }
    }
    for (const ne of book.entities) {
      if (ne.created_seq === ch.seq && ne.is_provisional === 1) {
        const d = entDecs.find((x) => x.entityId === ne.id);
        if (d?.action === 'reject') {
          ne.is_provisional = 2;
        } else {
          ne.is_provisional = 0;
        }
      }
    }
    book.entities = book.entities.filter((e) => e.is_provisional !== 2);
    ch.status = 'committed';
    book.updatedAt = nowIso();
    persistState();
    return { ok: true };
  }

  const unfinMatch = /^\/api\/chapters\/([^/]+)\/(unfinalize|reopen)$/.exec(path);
  if (unfinMatch) {
    const { book, ch } = findChapterById(decodeURIComponent(unfinMatch[1]!));
    ch.status = 'in_review';
    book.updatedAt = nowIso();
    persistState();
    return { ok: true };
  }

  const rewriteMatch = /^\/api\/chapters\/([^/]+)\/rewrite$/.exec(path);
  if (rewriteMatch) {
    const sel = String(body.selection ?? '');
    const inst = String(body.instruction ?? '').trim();
    return {
      options: [
        { text: sel.replace(/不禁|五味杂陈|非常/g, '').trim() || sel, note: inst ? `按「${inst}」精简示例` : '更干脆利落' },
        { text: `${sel}（按「${inst || '增强画面感'}」改写示意）`, note: '接入真实密钥后可实时按你的要求重写' },
      ],
    };
  }

  // ── 故事记忆（严格作者/写作双视图防剧透 + 时光机 asOf） ──
  const memEntMatch = /^\/api\/books\/([^/]+)\/entities$/.exec(path);
  if (memEntMatch) {
    const book = getBookOrThrow(decodeURIComponent(memEntMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    const readerFacts = readerKnowledge(book, asOf);
    return {
      asOf,
      view,
      entities: book.entities
        .filter((e) => e.is_provisional === 0 && (e.created_seq <= asOf || e.created_seq === 0))
        .map((e) => ({
          ...e,
          secret_notes: view === 'author' ? e.secret_notes : '',
          aliases: e.aliases.filter((al) => {
            if (view === 'author') return true;
            if (!al.is_secret) return true;
            return al.proposition_id ? readerFacts.get(al.proposition_id)?.stance === 'knows' : false;
          }),
        })),
    };
  }

  const memStateMatch = /^\/api\/books\/([^/]+)\/state$/.exec(path);
  if (memStateMatch) {
    const book = getBookOrThrow(decodeURIComponent(memStateMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    const stateMap = new Map<string, StandaloneLedgerEvent>();
    for (const ev of book.events) {
      if (ev.status !== 'confirmed' || ev.seq > asOf || ev.kind !== 'state') continue;
      if (ev.truth_status === 'dream' || ev.time_mode === 'unreal') continue;
      if (view === 'writer' && ev.author_only) continue;
      const mask = view === 'writer' && ev.subject_surface ? ev.subject_surface : '';
      const key = `${ev.subject_id ?? ''}|${mask}|${ev.attribute ?? ''}|${ev.slot}`;
      if (ev.op === 'clear') stateMap.delete(key);
      else stateMap.set(key, ev);
    }
    const states = Array.from(stateMap.values()).map((ev) => {
      const subjectMask = view === 'writer' && ev.subject_surface ? ev.subject_surface : '';
      const valueStr =
        view === 'writer' && ev.object_surface
          ? ev.object_surface
          : ev.value_text ?? entityNameById(book, ev.object_id);
      return {
        id: ev.id,
        groupKey: subjectMask ? `身份未知：${subjectMask}` : ev.subject_id ?? '',
        subjectId: subjectMask ? null : ev.subject_id,
        subjectMask,
        attribute: ev.attribute ?? '',
        attributeLabel: ev.attribute === 'injury' ? '伤病' : ev.attribute === 'realm' ? '境界' : ev.attribute === 'holder' ? '持有者' : ev.attribute === 'location' ? '所在地' : ev.attribute === 'alive' ? '生死' : ev.attribute ?? '',
        slot: ev.slot,
        value: valueStr,
        seq: ev.seq,
        para: ev.evidence_para,
        quote: ev.evidence_quote,
        summary: ev.summary,
        expiresText: ev.expires_text,
        authorOnly: Boolean(ev.author_only),
      };
    });
    const rels = book.events
      .filter((ev) => ev.status === 'confirmed' && ev.seq <= asOf && ev.kind === 'relation' && (view === 'author' || !ev.author_only))
      .map((ev) => ({
        id: ev.id,
        from: entityNameById(book, ev.subject_id),
        to: entityNameById(book, ev.object_id),
        fromId: ev.subject_id,
        toId: ev.object_id,
        attribute: ev.attribute ?? '',
        value: ev.value_text ?? '',
        score: ev.value_num,
        seq: ev.seq,
        para: ev.evidence_para,
        quote: ev.evidence_quote,
        summary: ev.summary,
        authorOnly: Boolean(ev.author_only),
      }));
    return { asOf, view, states, relations: rels, resources: [] };
  }

  const memKnowMatch = /^\/api\/books\/([^/]+)\/knowledge$/.exec(path);
  if (memKnowMatch) {
    const book = getBookOrThrow(decodeURIComponent(memKnowMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    const readerFacts = readerKnowledge(book, asOf);
    const chars = book.entities.filter((e) => e.type === 'character' && e.is_provisional === 0 && e.created_seq <= asOf).slice(0, 6);
    const visibleProps = book.propositions.filter((p) => {
      if (p.created_seq > asOf) return false;
      if (view === 'author') return true;
      return !p.is_secret || readerFacts.get(p.id)?.stance === 'knows';
    });
    const rows = visibleProps.map((p) => {
      const holders: Record<string, { stance: string; label: string; seq: number | null }> = {};
      for (const ch of chars) {
        const hit = [...book.events]
          .reverse()
          .find((ev) => ev.status === 'confirmed' && ev.seq <= asOf && ev.kind === 'knowledge' && ev.proposition_id === p.id && ev.holder_kind === 'character' && ev.subject_id === ch.id && (view === 'author' || !ev.author_only));
        if (hit) {
          const label = hit.stance === 'knows' ? '知晓' : hit.stance === 'believes_false' ? (view === 'author' ? '误信假话' : '暂信') : hit.stance === 'suspects' ? '怀疑' : '遗忘';
          holders[ch.id] = { stance: hit.stance ?? 'knows', label, seq: hit.seq };
        } else {
          holders[ch.id] = { stance: 'unknown', label: '未知', seq: null };
        }
      }
      const rHit = readerFacts.get(p.id);
      const stance = rHit?.stance ?? 'unknown';
      const label = stance === 'knows' ? '知晓' : stance === 'believes_false' ? (view === 'author' ? '误信假话' : '暂信')
        : stance === 'suspects' ? '怀疑' : stance === 'forgot' ? '遗忘' : '未知';
      return {
        proposition: { id: p.id, code: p.code, text: p.text, truth: view === 'author' ? p.truth : undefined, isSecret: Boolean(p.is_secret), createdSeq: p.created_seq },
        holders,
        reader: { stance, label, seq: rHit?.seq ?? null },
      };
    });
    return { asOf, view, characters: chars.map((c) => ({ id: c.id, code: c.code, name: c.name })), rows };
  }

  const memThreadsMatch = /^\/api\/books\/([^/]+)\/threads$/.exec(path);
  if (memThreadsMatch) {
    const book = getBookOrThrow(decodeURIComponent(memThreadsMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    return {
      asOf,
      view,
      threads: book.threads.map((t) => {
        const lastEv = [...book.events].reverse().find((ev) => ev.status === 'confirmed' && ev.seq <= asOf && ev.kind === 'thread' && ev.thread_id === t.id);
        return {
          ...t,
          secret_answer: view === 'author' ? t.secret_answer : '',
          state: lastEv ? (lastEv.thread_action === 'resolve' ? 'resolved' : 'open') : 'planned',
          last_action: lastEv?.thread_action ?? null,
          lastActionLabel: lastEv?.thread_action === 'plant' ? '已埋下' : lastEv?.thread_action === 'advance' ? '推进中' : lastEv ? '已处理' : null,
          last_seq: lastEv?.seq ?? null,
          is_overdue: Boolean(t.due_to_seq && asOf > t.due_to_seq),
          is_stale_long: false,
        };
      }),
    };
  }

  const memRulesMatch = /^\/api\/books\/([^/]+)\/rules$/.exec(path);
  if (memRulesMatch) {
    const book = getBookOrThrow(decodeURIComponent(memRulesMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    return {
      asOf,
      view,
      powerLevels: book.powerLevels,
      rules: book.rules
        .filter((r) => view === 'author' || !r.author_only)
        .map((r) => ({ ...r, exceptions: [] })),
    };
  }

  const memTimelineMatch = /^\/api\/books\/([^/]+)\/timeline$/.exec(path);
  if (memTimelineMatch) {
    const book = getBookOrThrow(decodeURIComponent(memTimelineMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    return {
      asOf,
      view,
      events: book.events
        .filter((ev) => ev.status === 'confirmed' && ev.seq <= asOf && (view === 'author' || !ev.author_only))
        .map((ev) => ({
          id: ev.id,
          seq: ev.seq,
          ordinal: ev.ordinal,
          kind: ev.kind,
          truthLabel: ev.truth_status === 'lie' ? (view === 'author' ? '谎言' : '说法') : ev.truth_status === 'dream' ? '梦境' : '事实',
          timeMode: ev.time_mode,
          storyDay: ev.story_day,
          summary: ev.summary,
          authorNote: view === 'author' ? ev.author_note : '',
          authorOnly: Boolean(ev.author_only),
          quote: ev.evidence_quote,
          para: ev.evidence_para,
          origin: ev.origin,
        })),
    };
  }

  const memSearchMatch = /^\/api\/books\/([^/]+)\/search$/.exec(path);
  if (memSearchMatch) {
    const book = getBookOrThrow(decodeURIComponent(memSearchMatch[1]!));
    const q = (query.get('q') ?? '').trim();
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    const chunks: Array<{ chunkId: number; chapterId: string; seq: number; paraStart: number; paraEnd: number; body: string; expandedBody: string; score: number; matchedBy: Array<'fts' | 'vector'> }> = [];
    if (q) {
      let cid = 1;
      for (const ch of book.chapters) {
        if (ch.status !== 'committed' || ch.seq > asOf) continue;
        const lines = (ch.workspace?.body ?? ch.revisions[0]?.body ?? '').split('\n');
        lines.forEach((line, idx) => {
          if (line.includes(q)) {
            chunks.push({ chunkId: cid++, chapterId: ch.id, seq: ch.seq, paraStart: idx + 1, paraEnd: idx + 1, body: line, expandedBody: line, score: 1, matchedBy: ['fts'] });
          }
        });
      }
    }
    return { asOf, view, usedVector: false, chunks, events: [] };
  }

  const memWikiMatch = /^\/api\/books\/([^/]+)\/wiki$/.exec(path);
  if (memWikiMatch) {
    const book = getBookOrThrow(decodeURIComponent(memWikiMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    return {
      asOf,
      view,
      pages: book.entities
        .filter((e) => e.is_provisional === 0)
        .slice(0, 6)
        .map((e) => ({ pageKind: 'entity' as const, pageKey: e.id, title: e.name, view, sectionCount: 1, latestSeqTo: asOf, hasStale: false })),
    };
  }
  const memWikiDetailMatch = /^\/api\/books\/([^/]+)\/wiki\/([^/]+)\/([^/]+)$/.exec(path);
  if (memWikiDetailMatch) {
    const book = getBookOrThrow(decodeURIComponent(memWikiDetailMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    return {
      notice: null,
      sections: [
        {
          id: 'sec_1',
          volumeIdx: 1,
          volumeTitle: book.volumes[0]?.title ?? '第一卷',
          seqFrom: 1,
          seqTo: Math.max(1, asOf),
          sentences: [
            {
              text: '已按截至章节自动汇总该条目在当前视角下的公开轨迹（防剧透过滤已生效）。',
              seqs: [Math.max(1, asOf)],
            },
          ],
          isStale: false,
          builtAt: book.updatedAt,
        },
      ],
    };
  }

  // ── 体检 / 设置 / 偏好 / 用量 ──
  const healthMatch = /^\/api\/books\/([^/]+)\/health$/.exec(path);
  if (healthMatch) {
    const book = getBookOrThrow(decodeURIComponent(healthMatch[1]!));
    return { reports: book.healthReports ?? [] };
  }
  const unitHealthMatch = /^\/api\/units\/([^/]+)\/health$/.exec(path);
  if (unitHealthMatch && method === 'POST') {
    const unitId = decodeURIComponent(unitHealthMatch[1]!);
    for (const book of state.books) {
      if (book.volumes.some((v) => v.units.some((u) => u.id === unitId))) {
        const seqs = book.chapters.filter((ch) => ch.unit_id === unitId && ch.status === 'committed').map((ch) => ch.seq);
        if (!seqs.length) throw new Error('这个单元还没有已入库章节，暂时无法体检。');
        const inScope = new Set(seqs);
        const events = book.events.filter((e) => e.status === 'confirmed' && e.kind === 'thread' && inScope.has(e.seq));
        const rep = {
          id: uid('hr'),
          scope: 'unit',
          seqFrom: Math.min(...seqs),
          seqTo: Math.max(...seqs),
          metrics: {
            chapterCount: seqs.length,
            threadsPlanted: events.filter((e) => e.thread_action === 'plant').length,
            threadsResolved: events.filter((e) => e.thread_action === 'resolve').length,
          },
          audit: {
            notes: '离线版仅统计本单元已入库的伏笔变化，未运行模型审查。',
          },
          createdAt: nowIso(),
        };
        book.healthReports = [rep, ...(book.healthReports ?? [])];
        persistState();
        return { jobId: uid('job') };
      }
    }
    return { jobId: uid('job') };
  }
  const volSampleMatch = /^\/api\/volumes\/([^/]+)\/review-sample$/.exec(path);
  if (volSampleMatch) {
    const volId = decodeURIComponent(volSampleMatch[1]!);
    for (const book of state.books) {
      const volume = book.volumes.find((v) => v.id === volId);
      if (volume) {
        const units = new Set(volume.units.map((u) => u.id));
        const seqs = book.chapters.filter((ch) => units.has(ch.unit_id) && ch.status === 'committed').map((ch) => ch.seq);
        const inScope = new Set(seqs);
        const randomEvents = book.events
          .filter((e) => e.status === 'confirmed' && inScope.has(e.seq))
          .slice(0, 4)
          .map((e) => ({ id: e.id, seq: e.seq, summary: e.summary, para: e.evidence_para, quote: e.evidence_quote }));
        return {
          seqFrom: seqs.length ? Math.min(...seqs) : 0,
          seqTo: seqs.length ? Math.max(...seqs) : 0,
          randomEvents,
          coreStates: [],
        };
      }
    }
    return { seqFrom: 1, seqTo: 1, randomEvents: [], coreStates: [] };
  }
  const volSubmitMatch = /^\/api\/volumes\/([^/]+)\/review-submit$/.exec(path);
  if (volSubmitMatch && method === 'POST') {
    const volId = decodeURIComponent(volSubmitMatch[1]!);
    const total = Math.max(1, Number(body.totalChecked ?? 1));
    const okCnt = Math.max(0, Number(body.accurateCount ?? total));
    const accuracyPct = Math.round((okCnt / total) * 100);
    for (const book of state.books) {
      if (book.volumes.some((v) => v.id === volId)) {
        const rep = {
          id: uid('hr'),
          scope: 'volume',
          seqFrom: Number(body.seqFrom ?? 1),
          seqTo: Number(body.seqTo ?? Math.max(1, maxCommittedSeq(book))),
          metrics: { accuracyPct, totalChecked: total, accurateCount: okCnt },
          audit: { notes: String(body.notes ?? ''), samples: body.samples },
          createdAt: nowIso(),
        };
        book.healthReports = [rep, ...(book.healthReports ?? [])];
        persistState();
        return { accuracyPct };
      }
    }
    return { accuracyPct };
  }
  const bookPatchMatch = /^\/api\/books\/([^/]+)$/.exec(path);
  if (bookPatchMatch && method === 'PATCH') {
    const book = getBookOrThrow(decodeURIComponent(bookPatchMatch[1]!));
    if (typeof body.title === 'string' && body.title.trim()) book.title = body.title.trim();
    if (body.settings && typeof body.settings === 'object') {
      const s = body.settings as Partial<StandaloneBook['settings']>;
      book.settings = { ...book.settings, ...s };
    }
    book.updatedAt = nowIso();
    persistState();
    return { book };
  }

  const entMergeMatch = /^\/api\/entities\/([^/]+)\/merge$/.exec(path);
  if (entMergeMatch && method === 'POST') {
    const sourceId = decodeURIComponent(entMergeMatch[1]!);
    const targetId = String(body.targetEntityId ?? '');
    const aliasIsSecret = Boolean(body.aliasIsSecret);
    for (const book of state.books) {
      const src = book.entities.find((e) => e.id === sourceId);
      const dst = book.entities.find((e) => e.id === targetId);
      if (src && dst && src.id !== dst.id) {
        dst.aliases.push({
          id: uid('al'),
          alias: src.name,
          kind: 'alias',
          is_secret: aliasIsSecret ? 1 : 0,
          proposition_id: null,
          revealed_seq: null,
        });
        for (const ev of book.events) {
          if (ev.subject_id === src.id) ev.subject_id = dst.id;
          if (ev.object_id === src.id) ev.object_id = dst.id;
        }
        book.entities = book.entities.filter((e) => e.id !== src.id);
        persistState();
        return { sourceId, finalTargetId: dst.id, secretPropositionId: null };
      }
    }
    throw new Error('找不到要合并的对象。');
  }

  const supersedeMatch = /^\/api\/ledger\/([^/]+)\/supersede$/.exec(path);
  if (supersedeMatch && method === 'POST') {
    const evId = decodeURIComponent(supersedeMatch[1]!);
    for (const book of state.books) {
      const ev = book.events.find((e) => e.id === evId);
      if (ev) {
        ev.status = 'superseded';
        persistState();
        return { supersededId: ev.id };
      }
    }
    throw new Error('找不到该条记录。');
  }

  const historyMatch = /^\/api\/books\/([^/]+)\/history$/.exec(path);
  if (historyMatch) {
    const book = getBookOrThrow(decodeURIComponent(historyMatch[1]!));
    const asOf = Number(query.get('asOf') ?? maxCommittedSeq(book));
    const view = query.get('view') === 'writer' ? 'writer' : 'author';
    const subjectId = query.get('subjectId');
    const attribute = query.get('attribute');
    const propositionId = query.get('propositionId');
    const threadId = query.get('threadId');
    const list = book.events
      .filter((e) => e.status === 'confirmed' && e.seq <= asOf && (view === 'author' || e.author_only === 0))
      .filter((e) => {
        if (propositionId) return e.proposition_id === propositionId;
        if (threadId) return e.thread_id === threadId;
        if (subjectId && attribute) return e.subject_id === subjectId && e.attribute === attribute;
        if (subjectId) return e.subject_id === subjectId || e.object_id === subjectId;
        return true;
      })
      .map((e) => ({
        id: e.id,
        seq: e.seq,
        kind: e.kind,
        op: e.op,
        valueText: e.value_text,
        summary: e.summary,
        truthLabel: e.truth_status === 'lie' ? '谎言' : '事实',
        authorNote: view === 'author' ? e.author_note : '',
        authorOnly: e.author_only === 1,
        quote: e.evidence_quote,
        para: e.evidence_para,
        origin: e.origin,
      }));
    return { history: list };
  }

  const wikiRebuildMatch = /^\/api\/books\/([^/]+)\/wiki\/rebuild$/.exec(path);
  if (wikiRebuildMatch && method === 'POST') {
    const book = getBookOrThrow(decodeURIComponent(wikiRebuildMatch[1]!));
    book.updatedAt = nowIso();
    persistState();
    return { jobId: uid('job') };
  }

  const prefsMatch = /^\/api\/books\/([^/]+)\/preferences$/.exec(path);
  if (prefsMatch) {
    const book = getBookOrThrow(decodeURIComponent(prefsMatch[1]!));
    if (method === 'POST') {
      book.preferences.push({ id: uid('pf'), rule: String(body.rule ?? ''), category: 'wording', status: 'active', supportCount: 1, readyToPrompt: false });
      persistState();
    }
    return { preferences: book.preferences, activeCount: book.preferences.filter((p) => p.status === 'active').length };
  }
  const prefItemMatch = /^\/api\/books\/([^/]+)\/preferences\/([^/]+)$/.exec(path);
  if (prefItemMatch && method === 'PATCH') {
    const book = getBookOrThrow(decodeURIComponent(prefItemMatch[1]!));
    const pref = book.preferences.find((p) => p.id === decodeURIComponent(prefItemMatch[2]!));
    if (pref && typeof body.status === 'string') {
      pref.status = body.status;
      persistState();
    }
    return { ok: true };
  }
  const samplesMatch = /^\/api\/books\/([^/]+)\/samples$/.exec(path);
  if (samplesMatch) {
    const book = getBookOrThrow(decodeURIComponent(samplesMatch[1]!));
    if (method === 'POST' && body.body) {
      book.samples.push({ id: uid('smp'), kind: String(body.kind ?? 'narration'), body: String(body.body), source: 'final_chapter' });
      persistState();
    }
    return { samples: book.samples };
  }
  const sampleDelMatch = /^\/api\/books\/([^/]+)\/samples\/([^/]+)$/.exec(path);
  if (sampleDelMatch && method === 'DELETE') {
    const book = getBookOrThrow(decodeURIComponent(sampleDelMatch[1]!));
    const sid = decodeURIComponent(sampleDelMatch[2]!);
    book.samples = book.samples.filter((s) => s.id !== sid);
    persistState();
    return { ok: true };
  }
  const usageMatch = /^\/api\/books\/([^/]+)\/usage$/.exec(path);
  if (usageMatch) {
    return { total: { calls: 0, inputTokens: 0, cachedTokens:0, outputTokens: 0, unpriced:0,cost:null }, byChapter: [], byRole:[],calls:[] };
  }

  return { ok: true };
}

function downloadExport(bookId: string, format: 'txt' | 'md', titles: boolean, options?: {from:number;to:number;indent:boolean}): void {
  const book = state.books.find((b) => b.id === bookId);
  if (!book) return;
  const committed = book.chapters.filter((c) => c.status === 'committed' && (!options || (c.seq>=options.from && c.seq<=options.to))).sort((a, b) => a.seq - b.seq);
  const parts = committed.map((c) => {
    const body = c.revisions.find((r) => r.id === c.final_revision_id)?.body;
    if (body===undefined) throw new Error('部分定稿缺少正文，已停止导出。');
    const text = options?.indent ? formatForPlatform(body) : body;
    if (!titles) return text;
    return format === 'md' ? `## 第 ${c.seq} 章 ${c.title}\n\n${text}` : `第 ${c.seq} 章 ${c.title}\n\n${text}`;
  });
  const content = (format === 'md' ? `# ${book.title}\n\n` : '') + parts.join('\n\n\n');
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = options ? `${book.title}-第${options.from}至${options.to}章.${format}` : `${book.title}.${format}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function installStandaloneBackend(): void {
  window.__STANDALONE_HTML__ = true;
  window.__WORKBENCH_STANDALONE_API__ = handleApi;
  window.__WORKBENCH_STANDALONE_STREAM__ = (jobId, handlers) => {
    const job = activeJobs.get(jobId);
    if (!job) {
      handlers.onFinished();
      return () => {};
    }
    if (job.done) {
      handlers.onFinished();
      return () => {};
    }
    job.listeners.add(handlers);
    return () => {
      job.listeners.delete(handlers);
    };
  };
  window.__WORKBENCH_STANDALONE_EXPORT__ = downloadExport;
  window.__WORKBENCH_STANDALONE_RESET__ = () => {
    window.localStorage.removeItem(STORAGE_KEY);
    state = createInitialState();
    window.location.hash = '#/';
    window.location.reload();
  };
}
