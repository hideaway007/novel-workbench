import type { SqliteDb } from '../db/connection.js';
import type { LlmGateway } from '../llm/gateway.js';
import {
  queryAttributeDefs,
  queryEntities,
  querySecretContext,
  type MemoryView,
} from '../memory/queries.js';
import { toWriterView } from '../memory/visibility.js';
import { expandChunkContext, searchChunksFts, type TextChunkRow } from './fts.js';
import { searchChunksVector } from './vector.js';

export interface HybridChunkHit {
  chunkId: number;
  chapterId: string;
  seq: number;
  paraStart: number;
  paraEnd: number;
  body: string;
  expandedBody: string;
  score: number;
  matchedBy: Array<'fts' | 'vector'>;
}

export interface SearchEventHit {
  eventId: string;
  seq: number;
  para: number | null;
  quote: string;
  summary: string;
  label: string;
}

export interface HybridSearchResult {
  chunks: HybridChunkHit[];
  events: SearchEventHit[];
  usedVector: boolean;
}

const RRF_K = 60;

/**
 * RRF 混合排序（设计文档 7.5 节）：`score = Σ 1 / (60 + rank)`（rank 从 1 开始）。
 */
export function rrfMerge(
  rankings: Array<Array<{ id: number; source: 'fts' | 'vector' }>>,
): Array<{ id: number; score: number; matchedBy: Array<'fts' | 'vector'> }> {
  const scores = new Map<number, number>();
  const sources = new Map<number, Set<'fts' | 'vector'>>();

  for (const list of rankings) {
    list.forEach((item, idx) => {
      const rank = idx + 1;
      scores.set(item.id, (scores.get(item.id) ?? 0) + 1 / (RRF_K + rank));
      const set = sources.get(item.id) ?? new Set<'fts' | 'vector'>();
      set.add(item.source);
      sources.set(item.id, set);
    });
  }

  return Array.from(scores.entries())
    .map(([id, score]) => ({
      id,
      score,
      matchedBy: Array.from(sources.get(id) ?? []),
    }))
    .sort((a, b) => b.score - a.score);
}

/**
 * 混合检索多个查询词并按 RRF 二次合并（供阶段 4 材料组装与阶段 5 C07 复用）。
 * 严格遵守 6.4 第 8 条：写作视图下只按用户传入的字面词检索，绝不把隐藏马甲扩写成真实人物的查询词。
 */
export async function searchBookMemory(opts: {
  db: SqliteDb;
  gateway?: LlmGateway;
  bookId: string;
  queries: string[];
  asOf: number;
  view: MemoryView;
  reveals?: string[];
  limit?: number;
}): Promise<HybridSearchResult> {
  const { db, gateway, bookId, asOf, view } = opts;
  const reveals = opts.reveals ?? [];
  const limit = opts.limit ?? 20;
  const cleanQueries = opts.queries.map((q) => q.trim()).filter(Boolean);

  if (cleanQueries.length === 0) {
    return { chunks: [], events: [], usedVector: false };
  }

  const useVector = Boolean(gateway && gateway.hasEmbedderConfigured().configured);
  const perQueryRankings: Array<Array<{ id: number; source: 'fts' | 'vector' }>> = [];
  const chunkById = new Map<number, TextChunkRow>();

  for (const q of cleanQueries) {
    const ftsHits = searchChunksFts(db, bookId, q, asOf, 50);
    for (const h of ftsHits) chunkById.set(h.id, h);

    const subRankings: Array<Array<{ id: number; source: 'fts' | 'vector' }>> = [
      ftsHits.map((h) => ({ id: h.id, source: 'fts' })),
    ];

    if (useVector && gateway) {
      try {
        const vecHits = await searchChunksVector(db, gateway, bookId, q, asOf, 50);
        subRankings.push(vecHits.map((h) => ({ id: h.chunkId, source: 'vector' })));
      } catch {
        // 向量检索失败时优雅降级为全文检索
      }
    }

    const mergedOne = rrfMerge(subRankings);
    perQueryRankings.push(
      mergedOne.map((m) => ({ id: m.id, source: m.matchedBy.includes('vector') ? 'vector' : 'fts' })),
    );
  }

  const finalMerged =
    perQueryRankings.length === 1
      ? rrfMerge(perQueryRankings)
      : rrfMerge(perQueryRankings);

  const missingIds = finalMerged
    .slice(0, limit)
    .map((m) => m.id)
    .filter((id) => !chunkById.has(id));
  if (missingIds.length > 0) {
    const ph = missingIds.map(() => '?').join(',');
    const rows = db
      .prepare(`SELECT * FROM text_chunks WHERE id IN (${ph}) AND book_id = ? AND seq <= ?`)
      .all(...missingIds, bookId, asOf) as TextChunkRow[];
    for (const r of rows) chunkById.set(r.id, r);
  }

  const chunks: HybridChunkHit[] = [];
  for (const item of finalMerged.slice(0, limit)) {
    const row = chunkById.get(item.id);
    if (!row) continue;
    const expanded = expandChunkContext(db, row);
    chunks.push({
      chunkId: row.id,
      chapterId: row.chapter_id,
      seq: row.seq,
      paraStart: row.para_start,
      paraEnd: row.para_end,
      body: row.body,
      expandedBody: expanded.expandedBody,
      score: item.score,
      matchedBy: item.matchedBy,
    });
  }

  // 同步搜索账本记录（按字面 summary 或 evidence_quote 匹配，严格遵守视图过滤）
  const entities = queryEntities(db, bookId, asOf);
  const entityMap = new Map(entities.map((e) => [e.id, e]));
  const attrLabels = new Map(queryAttributeDefs(db, bookId, asOf).map((a) => [a.key, a.label]));
  const secretCtx = querySecretContext(db, bookId, asOf, reveals);

  const allLedgerRows = db
    .prepare(
      view === 'writer'
        ? `SELECT l.*,
             COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.subject_key AND a.alias = l.subject_called
                       AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS subject_mask,
             COALESCE((SELECT a.alias FROM entity_aliases a WHERE a.entity_id = l.object_key AND a.alias = l.object_called
                       AND a.is_secret = 1 AND (a.revealed_seq IS NULL OR a.revealed_seq > :seq)), '') AS object_mask
           FROM v_ledger l
           WHERE l.book_id = :book AND l.seq <= :seq AND l.author_only = 0
           ORDER BY l.seq DESC, l.ordinal DESC LIMIT 500`
        : `SELECT l.*, '' AS subject_mask, '' AS object_mask
           FROM v_ledger l
           WHERE l.book_id = :book AND l.seq <= :seq
           ORDER BY l.seq DESC, l.ordinal DESC LIMIT 500`,
    )
    .all({ book: bookId, seq: asOf }) as Array<import('../memory/queries.js').LedgerRow>;

  const events: SearchEventHit[] = [];
  for (const row of allLedgerRows) {
    if (view === 'writer') {
      const rendered = toWriterView(
        { row, entityMap, unrevealedAliases: secretCtx.unrevealedAliases, attrLabels },
        asOf,
        reveals,
      );
      if (!rendered) continue;
      // 写作视图按渲染后的安全文本匹配，避免用真实名搜出隐藏马甲条目
      const matched = cleanQueries.some(
        (q) => rendered.text.includes(q) || rendered.quote.includes(q),
      );
      if (!matched) continue;
      events.push({
        eventId: row.id,
        seq: row.seq,
        para: row.evidence_para,
        quote: row.evidence_quote,
        summary: rendered.text,
        label: rendered.label,
      });
    } else {
      const matched = cleanQueries.some(
        (q) => row.summary.includes(q) || row.evidence_quote.includes(q) || (row.author_note && row.author_note.includes(q)),
      );
      if (!matched) continue;
      events.push({
        eventId: row.id,
        seq: row.seq,
        para: row.evidence_para,
        quote: row.evidence_quote,
        summary: row.summary,
        label: row.kind,
      });
    }
    if (events.length >= 25) break;
  }

  return { chunks, events, usedVector: useVector };
}
