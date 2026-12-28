import { writeTx, type SqliteDb } from '../db/connection.js';
import type { LlmGateway } from '../llm/gateway.js';

interface CachedVectorIndex {
  dims: number;
  entries: Array<{ chunkId: number; seq: number; vector: Float32Array }>;
}

const vectorCache = new Map<string, CachedVectorIndex>();

function cacheKey(bookId: string, model: string): string {
  return `${bookId}\0${model}`;
}

export function invalidateVectorCache(bookId?: string): void {
  if (!bookId) {
    vectorCache.clear();
    return;
  }
  for (const key of vectorCache.keys()) {
    if (key.startsWith(`${bookId}\0`)) {
      vectorCache.delete(key);
    }
  }
}

function vectorToBlob(vec: Float32Array): Buffer {
  return Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength);
}

function blobToVector(buf: Buffer, dims: number): Float32Array {
  const out = new Float32Array(dims);
  for (let i = 0; i < dims; i++) {
    out[i] = buf.readFloatLE(i * 4);
  }
  return out;
}

function loadBookVectors(db: SqliteDb, bookId: string, model: string): CachedVectorIndex {
  const key = cacheKey(bookId, model);
  const hit = vectorCache.get(key);
  if (hit) return hit;

  const rows = db
    .prepare(
      `SELECT ce.chunk_id, ce.dims, ce.vector, tc.seq
       FROM chunk_embeddings ce
       JOIN text_chunks tc ON tc.id = ce.chunk_id
       WHERE tc.book_id = ? AND ce.model = ?`,
    )
    .all(bookId, model) as Array<{ chunk_id: number; dims: number; vector: Buffer; seq: number }>;

  const dims = rows[0]?.dims ?? 0;
  const entries = rows.map((r) => ({
    chunkId: r.chunk_id,
    seq: r.seq,
    vector: blobToVector(r.vector, r.dims),
  }));
  const index: CachedVectorIndex = { dims, entries };
  vectorCache.set(key, index);
  return index;
}

/**
 * 增量计算指定章节的语义向量并写入 `chunk_embeddings`（同时更新内存缓存）。
 */
export async function indexChapterEmbeddings(
  db: SqliteDb,
  gateway: LlmGateway,
  bookId: string,
  chapterId: string,
  opts: { signal?: AbortSignal; jobId?: string | null } = {},
): Promise<number> {
  const info = gateway.hasEmbedderConfigured();
  if (!info.configured || !info.modelKey) return 0;

  const chunks = db
    .prepare(
      `SELECT tc.id, tc.seq, tc.body FROM text_chunks tc
       WHERE tc.book_id = ? AND tc.chapter_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM chunk_embeddings ce WHERE ce.chunk_id = tc.id AND ce.model = ?
         )
       ORDER BY tc.para_start ASC`,
    )
    .all(bookId, chapterId, info.modelKey) as Array<{ id: number; seq: number; body: string }>;

  if (chunks.length === 0) return 0;

  const res = await gateway.embedTexts(
    chunks.map((c) => c.body),
    { signal: opts.signal, jobId: opts.jobId, bookId },
  );

  writeTx(db, () => {
    const ins = db.prepare(
      `INSERT OR REPLACE INTO chunk_embeddings (chunk_id, model, dims, vector) VALUES (?, ?, ?, ?)`,
    );
    chunks.forEach((c, idx) => {
      ins.run(c.id, res.model, res.dims, vectorToBlob(res.vectors[idx]!));
    });
  });

  // 使缓存同步刷新（最稳妥避免旧向量残留在重开后的章节）
  invalidateVectorCache(bookId);
  return chunks.length;
}

/**
 * 暴力点积检索（设计文档 7.4 节：8,000 块 × 1024 维约 9ms）。
 * 向量已 L2 归一化，点积即余弦相似度。
 */
export async function searchChunksVector(
  db: SqliteDb,
  gateway: LlmGateway,
  bookId: string,
  query: string,
  asOf: number,
  limit = 50,
): Promise<Array<{ chunkId: number; seq: number; score: number }>> {
  const info = gateway.hasEmbedderConfigured();
  if (!info.configured || !info.modelKey || !query.trim()) return [];

  const index = loadBookVectors(db, bookId, info.modelKey);
  if (index.entries.length === 0) return [];

  const qRes = await gateway.embedTexts([query], { bookId });
  const qVec = qRes.vectors[0];
  if (!qVec || qVec.length !== index.dims) return [];

  const scored: Array<{ chunkId: number; seq: number; score: number }> = [];
  for (const item of index.entries) {
    if (item.seq > asOf) continue;
    let dot = 0;
    const v = item.vector;
    for (let i = 0; i < qVec.length; i++) {
      dot += qVec[i]! * v[i]!;
    }
    scored.push({ chunkId: item.chunkId, seq: item.seq, score: dot });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}
