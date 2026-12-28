import fs from 'node:fs';
import { resolveQueriesSqlPath } from '../db/paths.js';
import type { SqliteDb } from '../db/connection.js';

export type MemoryView = 'author' | 'writer';

export interface NamedQueries {
  state_author: string;
  state_writer: string;
  relation_author: string;
  relation_writer: string;
  who_knows: string;
  thread_state: string;
  rules: string;
  recompute_revealed: string;
  fts: string;
  single_char: string;
}

let cachedQueries: NamedQueries | null = null;

/**
 * 直接从 `queries.sql` 解析全部标准查询，严禁在业务代码里另写第二套状态推算逻辑。
 */
export function loadNamedQueries(sqlPath = resolveQueriesSqlPath()): NamedQueries {
  if (cachedQueries && sqlPath === resolveQueriesSqlPath()) {
    return cachedQueries;
  }

  const raw = fs.readFileSync(sqlPath, 'utf8');
  const sections = new Map<string, string>();
  let currentKey: string | null = null;
  let currentLines: string[] = [];

  const flush = () => {
    if (!currentKey) return;
    const sql = currentLines
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n')
      .trim()
      .replace(/;+$/, '');
    if (sql) sections.set(currentKey, sql);
  };

  for (const line of raw.split(/\r?\n/)) {
    const m = /^--\s*name:\s*([a-z0-9_]+)\s*$/.exec(line);
    if (m) {
      flush();
      currentKey = m[1]!;
      currentLines = [];
    } else if (currentKey) {
      currentLines.push(line);
    }
  }
  flush();

  const get = (key: string): string => {
    const sql = sections.get(key);
    if (!sql) {
      throw new Error(`queries.sql 中缺少标准查询：${key}`);
    }
    return sql;
  };

  const stateAuthor = get('state_author');
  const stateWriter = get('state_writer');

  // 严格按 queries.sql 内注释由 state_author / state_writer 派生关系查询
  const relationAuthor = stateAuthor
    .replace("kind = 'state'", "kind = 'relation'")
    .replace('PARTITION BY subject_key, attribute, slot', 'PARTITION BY subject_key, object_key, attribute');
  const relationWriter = stateWriter
    .replace("kind = 'state'", "kind = 'relation'")
    .replace(
      'PARTITION BY subject_key, subject_mask, attribute, slot',
      'PARTITION BY subject_key, subject_mask, object_key, object_mask, attribute',
    );

  const parsed: NamedQueries = {
    state_author: stateAuthor,
    state_writer: stateWriter,
    relation_author: relationAuthor,
    relation_writer: relationWriter,
    who_knows: get('who_knows'),
    thread_state: get('thread_state'),
    rules: get('rules'),
    recompute_revealed: get('recompute_revealed'),
    fts: get('fts'),
    single_char: get('single_char'),
  };

  if (sqlPath === resolveQueriesSqlPath()) {
    cachedQueries = parsed;
  }
  return parsed;
}

export interface AliasRow {
  id: string;
  book_id: string;
  entity_id: string;
  alias: string;
  kind: 'name' | 'title' | 'nickname' | 'disguise';
  is_secret: number;
  proposition_id: string | null;
  revealed_seq: number | null;
}

export interface EntityRow {
  id: string;
  book_id: string;
  code: string;
  type: 'character' | 'location' | 'item' | 'faction' | 'skill' | 'other';
  name: string;
  tier: 'core' | 'important' | 'secondary' | 'minor';
  description: string;
  profile_json: string;
  secret_notes: string;
  first_seq: number | null;
  created_seq: number;
  merged_into: string | null;
  is_provisional: number;
  created_at: string;
  updated_at: string;
  aliases: AliasRow[];
}

export interface LedgerRow {
  id: string;
  book_id: string;
  chapter_id: string | null;
  revision_id: string | null;
  seq: number;
  ordinal: number;
  kind: 'state' | 'resource' | 'relation' | 'knowledge' | 'thread' | 'rule' | 'event';
  subject_id: string | null;
  object_id: string | null;
  subject_key: string | null;
  object_key: string | null;
  subject_called: string;
  object_called: string;
  subject_mask?: string;
  object_mask?: string;
  attribute: string | null;
  slot: string;
  op: 'set' | 'clear' | 'delta';
  value_text: string | null;
  value_num: number | null;
  proposition_id: string | null;
  holder_kind: 'character' | 'reader' | null;
  stance: 'knows' | 'suspects' | 'believes_false' | 'forgot' | null;
  learned_by: 'witnessed' | 'told' | 'inferred' | 'other' | null;
  thread_id: string | null;
  thread_action: 'plant' | 'advance' | 'mislead' | 'resolve' | 'abandon' | null;
  rule_id: string | null;
  rule_action: 'add' | 'amend' | 'exception' | null;
  truth_status: 'fact' | 'claim' | 'rumor' | 'lie' | 'dream' | 'uncertain';
  time_mode: 'present' | 'past' | 'future' | 'unreal';
  story_day: number | null;
  story_time_text: string;
  expires_text: string;
  expires_story_day: number | null;
  author_only: number;
  reader_knows_truth: number;
  subject_surface: string;
  object_surface: string;
  summary: string;
  author_note: string;
  evidence_quote: string;
  evidence_para: number | null;
  risk: 'low' | 'medium' | 'high';
  risk_reasons_json: string;
  status: 'pending' | 'confirmed' | 'rejected' | 'superseded';
  origin: 'setup' | 'extracted' | 'author' | 'backfill';
  supersedes_id: string | null;
  created_at: string;
  decided_at: string | null;
}

export interface PropositionRow {
  id: string;
  book_id: string;
  code: string;
  text: string;
  truth: 'true' | 'false' | 'unknown';
  is_secret: number;
  topic_entity_ids_json: string;
  is_provisional: number;
  created_seq: number;
}

export interface ThreadRow {
  id: string;
  book_id: string;
  code: string;
  type: 'foreshadow' | 'promise' | 'question' | 'appointment' | 'debt' | 'subplot';
  title: string;
  description: string;
  secret_answer: string;
  importance: number;
  plant_volume_idx: number | null;
  resolve_volume_idx: number | null;
  due_from_seq: number | null;
  due_to_seq: number | null;
  plotline_id: string | null;
  is_provisional: number;
  created_seq: number;
  state: 'planned' | 'open' | 'resolved' | 'abandoned';
  last_action: 'plant' | 'advance' | 'mislead' | 'resolve' | 'abandon' | null;
  last_seq: number | null;
  is_overdue: boolean;
  is_stale_long: boolean;
}

export interface PlotlineRow {
  id: string;
  book_id: string;
  code: string;
  title: string;
  kind: 'goal' | 'conflict' | 'relationship' | 'mystery' | 'growth';
  description: string;
  secret_notes: string;
  status: 'active' | 'paused' | 'done';
  created_seq: number;
}

export interface WorldRuleRow {
  id: string;
  book_id: string;
  code: string;
  category: string;
  text: string;
  current_text: string;
  boundary: string;
  cost: string;
  author_only: number;
  is_provisional: number;
  created_seq: number;
  exceptions: Array<{
    eventId: string;
    seq: number;
    para: number | null;
    valueText: string;
    quote: string;
    summary: string;
  }>;
}

export interface PowerLevelRow {
  id: string;
  book_id: string;
  system: string;
  rank: number;
  name: string;
  meaning: string;
  aliases_json: string;
}

export interface AttributeDefRow {
  id: string;
  book_id: string | null;
  key: string;
  label: string;
  applies_to_json: string;
  uses_slot: number;
  default_risk: 'low' | 'medium' | 'high';
  guidance: string;
}

export interface ResourceBalance {
  subjectKey: string;
  subjectMask: string;
  resource: string;
  amount: number;
  unknownInitial: boolean;
  lastSeq: number;
  lastEventId: string;
  lastQuote: string;
  lastPara: number | null;
}

export interface WhoKnowsEntry {
  holder_kind: 'character' | 'reader';
  subject_key: string | null;
  stance: 'knows' | 'suspects' | 'believes_false' | 'forgot';
  seq: number;
}

export interface KnowledgeMatrixRow {
  proposition: PropositionRow;
  holders: Record<string, { stance: 'knows' | 'suspects' | 'believes_false' | 'forgot' | 'unknown'; seq: number | null }>;
  reader: { stance: 'knows' | 'suspects' | 'believes_false' | 'forgot' | 'unknown'; seq: number | null };
}

export interface EventParticipantRow {
  event_id: string;
  entity_id: string;
  entity_key: string;
  role: 'participant' | 'witness' | 'location' | 'item';
  surface_name: string;
  entity_name: string;
  entity_code: string;
}

export function queryEntities(db: SqliteDb, bookId: string, asOf: number): EntityRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM entities
       WHERE book_id = ? AND created_seq <= ? AND is_provisional = 0 AND merged_into IS NULL
       ORDER BY CASE tier WHEN 'core' THEN 1 WHEN 'important' THEN 2 WHEN 'secondary' THEN 3 ELSE 4 END, created_seq ASC, code ASC`,
    )
    .all(bookId, asOf) as Array<Omit<EntityRow, 'aliases'>>;

  const aliases = db
    .prepare(`SELECT * FROM entity_aliases WHERE book_id = ? ORDER BY is_secret ASC, alias ASC`)
    .all(bookId) as AliasRow[];

  const byEntity = new Map<string, AliasRow[]>();
  for (const a of aliases) {
    const list = byEntity.get(a.entity_id) ?? [];
    list.push(a);
    byEntity.set(a.entity_id, list);
  }

  return rows.map((r) => ({ ...r, aliases: byEntity.get(r.id) ?? [] }));
}

export function queryAllAliases(db: SqliteDb, bookId: string, _asOf: number): AliasRow[] {
  return db
    .prepare(`SELECT * FROM entity_aliases WHERE book_id = ? ORDER BY is_secret ASC, alias ASC`)
    .all(bookId) as AliasRow[];
}

export function queryPropositions(db: SqliteDb, bookId: string, asOf: number): PropositionRow[] {
  return db
    .prepare(
      `SELECT * FROM propositions
       WHERE book_id = ? AND created_seq <= ? AND is_provisional = 0
       ORDER BY created_seq ASC, code ASC`,
    )
    .all(bookId, asOf) as PropositionRow[];
}

export function queryPlotlines(db: SqliteDb, bookId: string, asOf: number): PlotlineRow[] {
  return db
    .prepare(
      `SELECT * FROM plotlines
       WHERE book_id = ? AND created_seq <= ?
       ORDER BY created_seq ASC, code ASC`,
    )
    .all(bookId, asOf) as PlotlineRow[];
}

export function queryPowerLevels(db: SqliteDb, bookId: string, _asOf: number): PowerLevelRow[] {
  return db
    .prepare(`SELECT * FROM power_levels WHERE book_id = ? ORDER BY system ASC, rank ASC`)
    .all(bookId) as PowerLevelRow[];
}

export function queryAttributeDefs(db: SqliteDb, bookId: string, _asOf: number): AttributeDefRow[] {
  return db
    .prepare(
      `SELECT * FROM attribute_defs
       WHERE book_id IS NULL OR book_id = ?
       ORDER BY CASE WHEN book_id IS NULL THEN 0 ELSE 1 END, key ASC`,
    )
    .all(bookId) as AttributeDefRow[];
}

export function queryThreadState(
  db: SqliteDb,
  threadId: string,
  asOf: number,
): { state: ThreadRow['state']; lastAction: ThreadRow['last_action']; lastSeq: number | null } {
  const q = loadNamedQueries();
  const row = db.prepare(q.thread_state).get({ thread: threadId, seq: asOf }) as
    | { thread_action: ThreadRow['last_action']; seq: number }
    | undefined;
  if (!row) {
    return { state: 'planned', lastAction: null, lastSeq: null };
  }
  if (row.thread_action === 'resolve') {
    return { state: 'resolved', lastAction: 'resolve', lastSeq: row.seq };
  }
  if (row.thread_action === 'abandon') {
    return { state: 'abandoned', lastAction: 'abandon', lastSeq: row.seq };
  }
  return { state: 'open', lastAction: row.thread_action, lastSeq: row.seq };
}

export function queryThreads(db: SqliteDb, bookId: string, asOf: number): ThreadRow[] {
  const rows = db
    .prepare(
      `SELECT * FROM threads
       WHERE book_id = ? AND created_seq <= ? AND is_provisional = 0
       ORDER BY COALESCE(due_to_seq, 999999) ASC, importance DESC, created_seq ASC, code ASC`,
    )
    .all(bookId, asOf) as Array<Omit<ThreadRow, 'state' | 'last_action' | 'last_seq' | 'is_overdue' | 'is_stale_long'>>;

  return rows.map((r) => {
    const st = queryThreadState(db, r.id, asOf);
    const isActive = st.state === 'open' || st.state === 'planned';
    const isOverdue = isActive && r.due_to_seq !== null && asOf > r.due_to_seq;
    const isStaleLong = st.state === 'open' && st.lastSeq !== null && asOf - st.lastSeq >= 40;
    return {
      ...r,
      state: st.state,
      last_action: st.lastAction,
      last_seq: st.lastSeq,
      is_overdue: isOverdue,
      is_stale_long: isStaleLong,
    };
  });
}

export function queryWorldRules(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  view: MemoryView,
): WorldRuleRow[] {
  const q = loadNamedQueries();
  const rows = db.prepare(q.rules).all({ book: bookId, seq: asOf }) as Array<
    Omit<WorldRuleRow, 'exceptions'>
  >;
  const filtered = view === 'writer' ? rows.filter((r) => r.author_only === 0) : rows;

  const excStmt = db.prepare(
    `SELECT id, seq, evidence_para, value_text, evidence_quote, summary
     FROM v_ledger
     WHERE book_id = ? AND rule_id = ? AND kind = 'rule' AND rule_action = 'exception'
       AND seq <= ? AND truth_status = 'fact' ${view === 'writer' ? 'AND author_only = 0' : ''}
     ORDER BY seq ASC, ordinal ASC`,
  );

  return filtered.map((r) => {
    const excRows = excStmt.all(bookId, r.id, asOf) as Array<{
      id: string;
      seq: number;
      evidence_para: number | null;
      value_text: string | null;
      evidence_quote: string;
      summary: string;
    }>;
    return {
      ...r,
      exceptions: excRows.map((e) => ({
        eventId: e.id,
        seq: e.seq,
        para: e.evidence_para,
        valueText: e.value_text ?? e.summary,
        quote: e.evidence_quote,
        summary: e.summary,
      })),
    };
  });
}

export function queryStatesAuthor(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  entityId?: string,
): LedgerRow[] {
  const q = loadNamedQueries();
  const rows = db.prepare(q.state_author).all({ book: bookId, seq: asOf }) as LedgerRow[];
  return entityId ? rows.filter((r) => r.subject_key === entityId) : rows;
}

export function queryStatesWriter(db: SqliteDb, bookId: string, asOf: number): LedgerRow[] {
  const q = loadNamedQueries();
  return db.prepare(q.state_writer).all({ book: bookId, seq: asOf }) as LedgerRow[];
}

export function queryRelationsAuthor(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  entityId?: string,
): LedgerRow[] {
  const q = loadNamedQueries();
  const rows = db.prepare(q.relation_author).all({ book: bookId, seq: asOf }) as LedgerRow[];
  return entityId
    ? rows.filter((r) => r.subject_key === entityId || r.object_key === entityId)
    : rows;
}

export function queryRelationsWriter(db: SqliteDb, bookId: string, asOf: number): LedgerRow[] {
  const q = loadNamedQueries();
  return db.prepare(q.relation_writer).all({ book: bookId, seq: asOf }) as LedgerRow[];
}

/**
 * 资源数量推算（设计文档 6.3 节）：
 * 找到该 subject + 'amount' + slot 最近一条 op='set'，加上其后全部 delta。
 * 若没有 set 则从 0 累加，并标记 unknownInitial = true（“起始数量未知”）。
 */
export function queryResources(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  view: MemoryView,
): ResourceBalance[] {
  const rows = db
    .prepare(
      view === 'writer'
        ? `SELECT l.*,
             COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.subject_key AND a.alias = l.subject_called
                       AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS subject_mask
           FROM v_ledger l
           WHERE l.book_id = :book AND l.kind = 'resource' AND l.seq <= :seq
             AND l.truth_status = 'fact' AND l.time_mode = 'present' AND l.author_only = 0
           ORDER BY l.seq ASC, l.ordinal ASC`
        : `SELECT l.*, '' AS subject_mask
           FROM v_ledger l
           WHERE l.book_id = :book AND l.kind = 'resource' AND l.seq <= :seq
             AND l.truth_status = 'fact' AND l.time_mode = 'present'
           ORDER BY l.seq ASC, l.ordinal ASC`,
    )
    .all({ book: bookId, seq: asOf }) as LedgerRow[];

  const grouped = new Map<string, LedgerRow[]>();
  for (const r of rows) {
    if (!r.subject_key) continue;
    const mask = view === 'writer' ? r.subject_mask ?? '' : '';
    const resource = r.slot || r.attribute || 'amount';
    const key = `${r.subject_key}\0${mask}\0${resource}`;
    const list = grouped.get(key) ?? [];
    list.push(r);
    grouped.set(key, list);
  }

  const results: ResourceBalance[] = [];
  for (const [key, list] of grouped.entries()) {
    const [subjectKey, subjectMask, resource] = key.split('\0') as [string, string, string];
    let lastSetIdx = -1;
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.op === 'set') {
        lastSetIdx = i;
        break;
      }
    }

    let amount = 0;
    const unknownInitial = lastSetIdx === -1;
    const startIdx = lastSetIdx === -1 ? 0 : lastSetIdx;
    for (let i = startIdx; i < list.length; i++) {
      const ev = list[i]!;
      const num = ev.value_num ?? 0;
      if (ev.op === 'set') {
        amount = num;
      } else if (ev.op === 'delta') {
        amount += num;
      } else if (ev.op === 'clear') {
        amount = 0;
      }
    }
    const last = list[list.length - 1]!;
    results.push({
      subjectKey,
      subjectMask,
      resource,
      amount,
      unknownInitial,
      lastSeq: last.seq,
      lastEventId: last.id,
      lastQuote: last.evidence_quote,
      lastPara: last.evidence_para,
    });
  }
  return results;
}

export function queryWhoKnows(
  db: SqliteDb,
  bookId: string,
  propositionId: string,
  asOf: number,
): WhoKnowsEntry[] {
  const q = loadNamedQueries();
  return db.prepare(q.who_knows).all({ book: bookId, prop: propositionId, seq: asOf }) as WhoKnowsEntry[];
}

export function queryKnowledgeMatrix(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  view: MemoryView,
  reveals: string[] = [],
): { characters: EntityRow[]; rows: KnowledgeMatrixRow[] } {
  const entities = queryEntities(db, bookId, asOf);
  const characters = entities.filter(
    (e) => e.type === 'character' && (e.tier === 'core' || e.tier === 'important'),
  );
  const props = queryPropositions(db, bookId, asOf);
  const revealSet = new Set(reveals);

  const rows: KnowledgeMatrixRow[] = [];
  for (const prop of props) {
    const entries = queryWhoKnows(db, bookId, prop.id, asOf);
    const readerEntry = entries.find((e) => e.holder_kind === 'reader');
    const readerStance = readerEntry?.stance ?? 'unknown';

    // 写作视图：秘密命题只有读者已知或列在 reveals 中才可见
    if (view === 'writer' && prop.is_secret === 1 && readerStance !== 'knows' && !revealSet.has(prop.code)) {
      continue;
    }

    const holders: KnowledgeMatrixRow['holders'] = {};
    for (const ch of characters) {
      const hit = entries.find((e) => e.holder_kind === 'character' && e.subject_key === ch.id);
      holders[ch.id] = { stance: hit?.stance ?? 'unknown', seq: hit?.seq ?? null };
    }

    rows.push({
      proposition: prop,
      holders,
      reader: { stance: readerStance, seq: readerEntry?.seq ?? null },
    });
  }

  return { characters, rows };
}

export function queryStateHistory(
  db: SqliteDb,
  bookId: string,
  filter: {
    subjectId?: string;
    objectId?: string;
    kind?: LedgerRow['kind'];
    attribute?: string;
    slot?: string;
    threadId?: string;
    propositionId?: string;
    ruleId?: string;
  },
  asOf: number,
  view: MemoryView,
): LedgerRow[] {
  const clauses = ['book_id = ?', 'seq <= ?'];
  const params: unknown[] = [bookId, asOf];
  if (view === 'writer') clauses.push('author_only = 0');
  if (filter.kind) {
    clauses.push('kind = ?');
    params.push(filter.kind);
  }
  if (filter.subjectId) {
    clauses.push('subject_key = ?');
    params.push(filter.subjectId);
  }
  if (filter.objectId) {
    clauses.push('object_key = ?');
    params.push(filter.objectId);
  }
  if (filter.attribute) {
    clauses.push('attribute = ?');
    params.push(filter.attribute);
  }
  if (filter.slot !== undefined) {
    clauses.push('slot = ?');
    params.push(filter.slot);
  }
  if (filter.threadId) {
    clauses.push('thread_id = ?');
    params.push(filter.threadId);
  }
  if (filter.propositionId) {
    clauses.push('proposition_id = ?');
    params.push(filter.propositionId);
  }
  if (filter.ruleId) {
    clauses.push('rule_id = ?');
    params.push(filter.ruleId);
  }

  return db
    .prepare(`SELECT * FROM v_ledger WHERE ${clauses.join(' AND ')} ORDER BY seq DESC, ordinal DESC LIMIT 200`)
    .all(...params) as LedgerRow[];
}

export function queryTimelineSafe(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  view: MemoryView,
  options: { limit?: number; order?: 'asc' | 'desc'; seqFrom?: number } = {},
): LedgerRow[] {
  const clauses = ['l.book_id = :book', 'l.seq <= :seq'];
  const params: Record<string, unknown> = {
    book: bookId,
    seq: asOf,
    lim: options.limit ?? 300,
  };
  if (view === 'writer') {
    clauses.push('l.author_only = 0');
  }
  if (options.seqFrom !== undefined) {
    clauses.push('l.seq >= :seqFrom');
    params.seqFrom = options.seqFrom;
  }
  const dir = options.order === 'asc' ? 'ASC' : 'DESC';
  return db
    .prepare(
      `SELECT l.*,
         COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.subject_key AND a.alias = l.subject_called
                   AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS subject_mask,
         COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.object_key AND a.alias = l.object_called
                   AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS object_mask
       FROM v_ledger l
       WHERE ${clauses.join(' AND ')}
       ORDER BY l.seq ${dir}, l.ordinal ${dir}
       LIMIT :lim`,
    )
    .all(params) as LedgerRow[];
}

export function queryEventParticipants(
  db: SqliteDb,
  eventIds: string[],
  _asOf: number,
): Map<string, EventParticipantRow[]> {
  const map = new Map<string, EventParticipantRow[]>();
  if (eventIds.length === 0) return map;
  const placeholders = eventIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT ep.event_id, ep.entity_id, COALESCE(e.merged_into, ep.entity_id) AS entity_key,
              ep.role, ep.surface_name, e.name AS entity_name, e.code AS entity_code
       FROM event_participants ep
       JOIN entities e ON e.id = ep.entity_id
       WHERE ep.event_id IN (${placeholders})`,
    )
    .all(...eventIds) as EventParticipantRow[];
  for (const r of rows) {
    const list = map.get(r.event_id) ?? [];
    list.push(r);
    map.set(r.event_id, list);
  }
  return map;
}

export function queryLatestStoryDay(db: SqliteDb, bookId: string, asOf: number): number | null {
  const row = db
    .prepare(
      `SELECT MAX(story_day) AS max_day FROM v_ledger
       WHERE book_id = ? AND seq <= ? AND truth_status = 'fact' AND time_mode = 'present' AND story_day IS NOT NULL`,
    )
    .get(bookId, asOf) as { max_day: number | null };
  return row?.max_day ?? null;
}

export function queryLatestCommittedSeq(db: SqliteDb, bookId: string): number {
  const row = db
    .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM chapters WHERE book_id = ? AND status = 'committed'`)
    .get(bookId) as { max_seq: number };
  return row?.max_seq ?? 0;
}

export function queryEventPlotlines(db: SqliteDb, eventIds: string[], _asOf: number): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (eventIds.length === 0) return map;
  const placeholders = eventIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT event_id, plotline_id FROM event_plotlines WHERE event_id IN (${placeholders})`)
    .all(...eventIds) as Array<{ event_id: string; plotline_id: string }>;
  for (const r of rows) {
    const list = map.get(r.event_id) ?? [];
    list.push(r.plotline_id);
    map.set(r.event_id, list);
  }
  return map;
}

export function querySecretContext(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  reveals: string[],
): {
  secretSentences: string[];
  unrevealedAliases: Array<{ entityId: string; entityName: string; entityCode: string; alias: string; propositionCode: string | null }>;
} {
  const revealSet = new Set(reveals);
  const rawSources: string[] = [];

  const entities = db
    .prepare(`SELECT id, code, name, secret_notes FROM entities WHERE book_id = ?`)
    .all(bookId) as Array<{ id: string; code: string; name: string; secret_notes: string }>;
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  for (const e of entities) {
    if (e.secret_notes) rawSources.push(e.secret_notes);
  }

  const plotlines = db
    .prepare(`SELECT secret_notes FROM plotlines WHERE book_id = ?`)
    .all(bookId) as Array<{ secret_notes: string }>;
  for (const p of plotlines) {
    if (p.secret_notes) rawSources.push(p.secret_notes);
  }

  const threads = db
    .prepare(`SELECT secret_answer FROM threads WHERE book_id = ?`)
    .all(bookId) as Array<{ secret_answer: string }>;
  for (const t of threads) {
    if (t.secret_answer) rawSources.push(t.secret_answer);
  }

  const authorNotes = db
    .prepare(`SELECT author_note FROM v_ledger WHERE book_id = ? AND seq <= ? AND author_note <> ''`)
    .all(bookId, asOf) as Array<{ author_note: string }>;
  for (const a of authorNotes) {
    if (a.author_note) rawSources.push(a.author_note);
  }

  const props = queryPropositions(db, bookId, asOf);
  const propCodeById = new Map(props.map((p) => [p.id, p.code]));
  for (const prop of props) {
    if (prop.is_secret === 1 && !revealSet.has(prop.code)) {
      const entries = queryWhoKnows(db, bookId, prop.id, asOf);
      const readerKnows = entries.some((e) => e.holder_kind === 'reader' && e.stance === 'knows');
      if (!readerKnows) {
        rawSources.push(prop.text);
      }
    }
  }

  const secretSentences: string[] = [];
  const seen = new Set<string>();
  for (const src of rawSources) {
    for (const part of src.split(/[。！？；\n]+/)) {
      const cleaned = part.trim();
      if (Array.from(cleaned).length >= 8 && !seen.has(cleaned)) {
        seen.add(cleaned);
        secretSentences.push(cleaned);
      }
    }
  }

  const aliases = db
    .prepare(`SELECT * FROM entity_aliases WHERE book_id = ? AND is_secret = 1`)
    .all(bookId) as AliasRow[];
  const unrevealedAliases: Array<{
    entityId: string;
    entityName: string;
    entityCode: string;
    alias: string;
    propositionCode: string | null;
  }> = [];

  for (const a of aliases) {
    const pCode = a.proposition_id ? propCodeById.get(a.proposition_id) ?? null : null;
    const isRevealed =
      (a.revealed_seq !== null && a.revealed_seq <= asOf) || (pCode !== null && revealSet.has(pCode));
    if (!isRevealed) {
      const ent = entityMap.get(a.entity_id);
      if (ent) {
        unrevealedAliases.push({
          entityId: ent.id,
          entityName: ent.name,
          entityCode: ent.code,
          alias: a.alias,
          propositionCode: pCode,
        });
      }
    }
  }

  return { secretSentences, unrevealedAliases };
}
