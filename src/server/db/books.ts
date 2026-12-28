import type { BookSummary } from '../../shared/api-types.js';
import { AppError } from '../errors.js';
import { writeTx, type SqliteDb } from './connection.js';

export function listBooks(db: SqliteDb, includeTrash=false): BookSummary[] {
  const rows = db
    .prepare(
      `SELECT
        b.id,
        b.title,
        b.genre,
        b.synopsis,
        b.setup_step AS setupStep,
        b.updated_at AS updatedAt,
        COUNT(c.id) AS chapterCount,
        SUM(CASE WHEN c.status = 'committed' THEN 1 ELSE 0 END) AS committedCount,
        MAX(c.seq) AS latestSeq,
        (SELECT c2.title FROM chapters c2 WHERE c2.book_id = b.id ORDER BY c2.seq DESC LIMIT 1) AS latestTitle
      FROM books b
      LEFT JOIN chapters c ON c.book_id = b.id
      WHERE (${includeTrash?1:0}=1 OR b.trashed_at IS NULL)
      GROUP BY b.id
      ORDER BY b.updated_at DESC`,
    )
    .all() as Array<{
    id: string;
    title: string;
    genre: string;
    synopsis: string;
    setupStep: BookSummary['setupStep'];
    updatedAt: string;
    chapterCount: number;
    committedCount: number | null;
    latestSeq: number | null;
    latestTitle: string | null;
  }>;

  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    genre: r.genre,
    synopsis: r.synopsis,
    setupStep: r.setupStep,
    chapterCount: Number(r.chapterCount ?? 0),
    committedCount: Number(r.committedCount ?? 0),
    latestSeq: r.latestSeq === null ? null : Number(r.latestSeq),
    latestTitle: r.latestTitle ?? null,
    updatedAt: r.updatedAt,
  }));
}

/**
 * 彻底删除整本书（满足设计文档 6.8 节与验收项 10）：
 * - 先按 rowid 清理 virtual table `chunk_fts`（它不支持外键级联）
 * - 按依赖顺序解除非级联外键引用，再删除 `books`，确保所有表与 `chunk_fts` 零残留
 */
export function deleteBook(db: SqliteDb, bookId: string): void {
  writeTx(db, () => {
    const exists = db.prepare(`SELECT id FROM books WHERE id = ?`).get(bookId) as
      | { id: string }
      | undefined;
    if (!exists) {
      throw new AppError('NOT_FOUND', `找不到这本书（${bookId}）。`);
    }

    // 1. 先清理 chunk_fts（虚拟表无级联删除）
    db.prepare(
      `DELETE FROM chunk_fts WHERE rowid IN (SELECT id FROM text_chunks WHERE book_id = ?)`,
    ).run(bookId);

    // 2. 删除依赖 chapter_revisions / entities / claims / ledger_events 的记录
    db.prepare(`DELETE FROM chunk_embeddings WHERE chunk_id IN (SELECT id FROM text_chunks WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM text_chunks WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM findings WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM claims WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM questions WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM check_runs WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM chapter_digests WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM chapter_workspaces WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM scene_drafts WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);

    // 3. 账本：触发器仅拦截 UPDATE，不拦截 DELETE
    db.prepare(`DELETE FROM event_plotlines WHERE event_id IN (SELECT id FROM ledger_events WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM event_participants WHERE event_id IN (SELECT id FROM ledger_events WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM ledger_events WHERE book_id = ?`).run(bookId);

    // 4. 解除 chapters -> outline_proposals / chapter_revisions 的交叉引用
    db.prepare(`UPDATE chapters SET confirmed_outline_id = NULL, final_revision_id = NULL WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM outline_proposals WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);
    db.prepare(`DELETE FROM chapter_revisions WHERE chapter_id IN (SELECT id FROM chapters WHERE book_id = ?)`).run(bookId);

    // 5. 解除名录间引用
    db.prepare(`DELETE FROM style_samples WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM entity_aliases WHERE book_id = ?`).run(bookId);
    db.prepare(`UPDATE entities SET merged_into = NULL WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM threads WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM entities WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM propositions WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM plotlines WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM world_rules WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM power_levels WHERE book_id = ?`).run(bookId);

    // 6. 删除 chapters -> units -> volumes -> books（其余表由 ON DELETE CASCADE 清理）
    db.prepare(`DELETE FROM chapters WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM units WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM volumes WHERE book_id = ?`).run(bookId);
    db.prepare(`DELETE FROM books WHERE id = ?`).run(bookId);
  });
}
