import { buildSearchPlan } from '../../shared/bigram.js';
import type { SqliteDb } from '../db/connection.js';
import { loadNamedQueries } from '../memory/queries.js';

export interface TextChunkRow {
  id: number;
  book_id: string;
  chapter_id: string;
  revision_id: string;
  seq: number;
  para_start: number;
  para_end: number;
  body: string;
  score?: number;
}

/**
 * 全文检索（严格使用 `queries.sql` 中的 `fts` 与 `single_char`）。
 * 必须传入 `asOf` 且不允许默认值。
 */
export function searchChunksFts(
  db: SqliteDb,
  bookId: string,
  query: string,
  asOf: number,
  limit = 50,
): TextChunkRow[] {
  const plan = buildSearchPlan(query);
  if (plan.mode === 'empty') return [];

  const q = loadNamedQueries();
  if (plan.mode === 'single_char') {
    const rows = db.prepare(q.single_char).all({
      book: bookId,
      seq: asOf,
      char: plan.char,
    }) as TextChunkRow[];
    return rows.slice(0, limit);
  }

  const rows = db.prepare(q.fts).all({
    book: bookId,
    seq: asOf,
    match: plan.match,
  }) as TextChunkRow[];
  return rows.slice(0, limit);
}

/**
 * 命中块后前后各带一段（设计文档 7.3 节）。
 */
export function expandChunkContext(
  db: SqliteDb,
  chunk: TextChunkRow,
): { expandedBody: string; paraStart: number; paraEnd: number } {
  const rev = db
    .prepare(`SELECT body FROM chapter_revisions WHERE id = ?`)
    .get(chunk.revision_id) as { body: string } | undefined;
  if (!rev) {
    return {
      expandedBody: chunk.body,
      paraStart: chunk.para_start,
      paraEnd: chunk.para_end,
    };
  }
  const paras = rev.body.split('\n');
  const startIdx = Math.max(0, chunk.para_start - 2);
  const endIdx = Math.min(paras.length, chunk.para_end + 1);
  return {
    expandedBody: paras.slice(startIdx, endIdx).join('\n'),
    paraStart: startIdx + 1,
    paraEnd: endIdx,
  };
}
