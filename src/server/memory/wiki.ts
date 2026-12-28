import crypto from 'node:crypto';
import { LlmWikiSection } from '../../shared/contracts.js';
import { defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { AppError } from '../errors.js';
import type { JobExecutor } from '../jobs/executor.js';
import type { LlmGateway } from '../llm/gateway.js';
import { loadPrompt } from '../llm/prompts.js';
import {
  queryAttributeDefs,
  queryEntities,
  queryEventPlotlines,
  queryLatestCommittedSeq,
  queryPlotlines,
  querySecretContext,
  queryTimelineSafe,
  type EntityRow,
  type LedgerRow,
  type MemoryView,
} from './queries.js';
import { formatTruthLabel, toWriterView } from './visibility.js';

export interface WikiPageMeta {
  pageKind: 'entity' | 'relationship' | 'plotline';
  pageKey: string;
  title: string;
  view: MemoryView;
  sectionCount: number;
  latestSeqTo: number | null;
  hasStale: boolean;
}

export interface WikiSectionView {
  id: string;
  volumeId: string;
  volumeIdx: number;
  volumeTitle: string;
  seqFrom: number;
  seqTo: number;
  sentences: Array<{ text: string; seqs: number[] }>;
  bodyMd: string;
  isStale: boolean;
  builtAt: string;
}

interface VolumeRange {
  id: string;
  idx: number;
  title: string;
  seqFrom: number;
  seqTo: number;
}

function getVolumeRanges(db: SqliteDb, bookId: string, maxCommittedSeq: number): VolumeRange[] {
  const vols = db
    .prepare(
      `SELECT v.id, v.idx, v.title, MIN(c.seq) AS seq_from, MAX(c.seq) AS seq_to
       FROM volumes v
       JOIN units u ON u.volume_id = v.id
       JOIN chapters c ON c.unit_id = u.id
       WHERE v.book_id = ? AND c.status = 'committed' AND c.seq <= ?
       GROUP BY v.id
       ORDER BY v.idx ASC`,
    )
    .all(bookId, maxCommittedSeq) as Array<{
    id: string;
    idx: number;
    title: string;
    seq_from: number;
    seq_to: number;
  }>;
  return vols.map((v) => ({
    id: v.id,
    idx: v.idx,
    title: v.title,
    seqFrom: v.seq_from,
    seqTo: v.seq_to,
  }));
}

/**
 * 超过 150 条事件时，优先保留高/中风险、带剧情线标记的和最近 40 条（设计文档 6.10 节）。
 */
function capWikiEvents(
  events: LedgerRow[],
  plotlineMap: Map<string, string[]>,
  maxCount = 150,
): LedgerRow[] {
  if (events.length <= maxCount) return events;
  const recent40 = new Set(events.slice(-40).map((e) => e.id));
  const priority = events.filter(
    (e) =>
      recent40.has(e.id) ||
      e.risk === 'high' ||
      e.risk === 'medium' ||
      (plotlineMap.get(e.id)?.length ?? 0) > 0,
  );
  if (priority.length <= maxCount) {
    return priority;
  }
  const mustKeep = new Set(events.slice(-40).map((e) => e.id));
  const kept: LedgerRow[] = [];
  for (const e of priority) {
    if (mustKeep.has(e.id)) continue;
    if (kept.length < maxCount - 40) kept.push(e);
  }
  return [...kept, ...events.slice(-40)];
}

/**
 * 生成单页单卷的 Wiki（作者版与写作版完全分离，各自从 filtered records 调用模型生成，严禁删改作者版）。
 */
export async function rebuildWikiForBook(opts: {
  db: SqliteDb;
  gateway: LlmGateway;
  bookId: string;
  asOf: number;
  signal?: AbortSignal;
  jobId?: string | null;
  clock?: Clock;
  ids?: IdGenerator;
  onProgress?: (label: string, done: number, total: number) => void;
}): Promise<{ rebuilt: number; skipped: number }> {
  const { db, gateway, bookId, asOf } = opts;
  const clock = opts.clock ?? systemClock;
  const ids = opts.ids ?? defaultUlid;
  const promptVersion = loadPrompt('wiki_section').version;

  const volumes = getVolumeRanges(db, bookId, asOf);
  if (volumes.length === 0) return { rebuilt: 0, skipped: 0 };

  const entities = queryEntities(db, bookId, asOf);
  const entityMap = new Map<string, EntityRow>(entities.map((e) => [e.id, e]));
  const attrLabels = new Map(queryAttributeDefs(db, bookId, asOf).map((a) => [a.key, a.label]));
  const plotlines = queryPlotlines(db, bookId, asOf);
  const secretCtx = querySecretContext(db, bookId, asOf, []);

  // 收集要生成的页面：core/important 实体、core-core 关系、剧情线
  const targets: Array<{ pageKind: 'entity' | 'relationship' | 'plotline'; pageKey: string; subject: string }> = [];
  const wikiEntities = entities.filter((e) => e.tier === 'core' || e.tier === 'important');
  for (const e of wikiEntities) {
    targets.push({ pageKind: 'entity', pageKey: e.id, subject: e.name });
  }
  const coreChars = entities.filter((e) => e.type === 'character' && e.tier === 'core');
  for (let i = 0; i < coreChars.length; i++) {
    for (let j = i + 1; j < coreChars.length; j++) {
      const pair = [coreChars[i]!, coreChars[j]!].sort((a, b) => a.id.localeCompare(b.id));
      targets.push({
        pageKind: 'relationship',
        pageKey: `${pair[0]!.id}|${pair[1]!.id}`,
        subject: `${pair[0]!.name}与${pair[1]!.name}的关系`,
      });
    }
  }
  for (const pl of plotlines) {
    targets.push({ pageKind: 'plotline', pageKey: pl.id, subject: `剧情线：${pl.title}` });
  }

  let rebuilt = 0;
  let skipped = 0;
  const views: MemoryView[] = ['author', 'writer'];
  const totalTasks = targets.length * volumes.length * views.length;
  let doneTasks = 0;

  for (const vol of volumes) {
    for (const target of targets) {
      for (const view of views) {
        doneTasks += 1;
        opts.onProgress?.(`正在更新百科：${target.subject}（${vol.title}·${view === 'author' ? '作者版' : '写作版'}）`, doneTasks, totalTasks);

        const existing = db
          .prepare(
            `SELECT id, input_hash, is_stale FROM wiki_sections
             WHERE page_kind = ? AND page_key = ? AND view = ? AND volume_id = ?`,
          )
          .get(target.pageKind, target.pageKey, view, vol.id) as
          | { id: string; input_hash: string; is_stale: number }
          | undefined;

        const rawEvents = queryTimelineSafe(db, bookId, vol.seqTo, view, {
          seqFrom: vol.seqFrom,
          order: 'asc',
          limit: 500,
        });
        const plotlineMap = queryEventPlotlines(
          db,
          rawEvents.map((e) => e.id),
          vol.seqTo,
        );

        const relevant = rawEvents.filter((ev) => {
          if (target.pageKind === 'entity') {
            if (view === 'writer' && ev.subject_mask && ev.subject_key === target.pageKey) {
              return false; // 未揭开隐藏身份的行踪绝不归入真身 Wiki
            }
            if (view === 'writer' && ev.object_mask && ev.object_key === target.pageKey) {
              return false;
            }
            return ev.subject_key === target.pageKey || ev.object_key === target.pageKey;
          }
          if (target.pageKind === 'relationship') {
            const [a, b] = target.pageKey.split('|');
            if (view === 'writer' && ((ev.subject_mask && (ev.subject_key === a || ev.subject_key === b)) || (ev.object_mask && (ev.object_key === a || ev.object_key === b)))) {
              return false;
            }
            return (
              (ev.subject_key === a && ev.object_key === b) ||
              (ev.subject_key === b && ev.object_key === a)
            );
          }
          return (plotlineMap.get(ev.id) ?? []).includes(target.pageKey);
        });

        const capped = capWikiEvents(relevant, plotlineMap, 150);
        if (capped.length === 0) {
          skipped += 1;
          continue;
        }

        const sourceMap = new Map<string, number>(); // S1 -> seq
        const lines: string[] = [];
        for (let i = 0; i < capped.length; i++) {
          const ev = capped[i]!;
          const label = `S${i + 1}`;
          sourceMap.set(label, ev.seq);
          if (view === 'writer') {
            const rendered = toWriterView(
              {
                row: ev,
                entityMap,
                unrevealedAliases: secretCtx.unrevealedAliases,
                attrLabels,
              },
              vol.seqTo,
              [],
            );
            if (rendered) {
              lines.push(`[${label}] ${rendered.text}`);
            }
          } else {
            const truth = formatTruthLabel(ev.truth_status, ev.reader_knows_truth, 'author');
            lines.push(
              `[${label}] 第 ${ev.seq} 章 [${truth}] ${ev.summary}${ev.author_note ? `（${ev.author_note}）` : ''}`,
            );
          }
        }

        if (lines.length === 0) {
          skipped += 1;
          continue;
        }

        const inputText = lines.join('\n');
        const inputHash = crypto
          .createHash('sha256')
          .update(`${promptVersion}\n${target.subject}\n${view}\n${inputText}`, 'utf8')
          .digest('hex');

        // 哈希一致且未标 stale => 直接跳过（设计文档 6.10 节）
        if (existing && existing.input_hash === inputHash && existing.is_stale === 0) {
          skipped += 1;
          continue;
        }

        const llmRes = await gateway.callObject({
          role: 'wiki',
          promptId: 'wiki_section',
          vars: {
            subject: target.subject,
            max_chars: '450',
            events: inputText,
            previous_state: vol.idx === 1 ? '（这是第一卷，无前卷记录）' : '（请以本卷记录为准）',
          },
          schema: LlmWikiSection,
          signal: opts.signal,
          jobId: opts.jobId,
          bookId,
        });

        // 核对每句的来源编号有效；无效句子丢弃，剩余不足 1 句则任务失败
        const validSentences = llmRes.sentences
          .map((s) => {
            const validLabels = s.sources.filter((lbl) => sourceMap.has(lbl));
            if (validLabels.length === 0) return null;
            const seqs = Array.from(new Set(validLabels.map((lbl) => sourceMap.get(lbl)!))).sort((a, b) => a - b);
            return { text: s.text.trim(), seqs };
          })
          .filter((x): x is { text: string; seqs: number[] } => x !== null && x.text.length > 0);

        if (validSentences.length < 1) {
          throw new AppError(
            'MODEL_BAD_OUTPUT',
            `百科「${target.subject}」生成的句子均未包含有效来源编号，已停止写入。`,
          );
        }

        const bodyMd = JSON.stringify(validSentences);
        const now = clock.nowIso();

        writeTx(db, () => {
          db.prepare(
            `INSERT INTO wiki_sections (id, book_id, page_kind, page_key, view, volume_id, seq_from, seq_to, body_md, input_hash, is_stale, built_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
             ON CONFLICT(page_kind, page_key, view, volume_id) DO UPDATE SET
               seq_from = excluded.seq_from,
               seq_to = excluded.seq_to,
               body_md = excluded.body_md,
               input_hash = excluded.input_hash,
               is_stale = 0,
               built_at = excluded.built_at`,
          ).run(
            existing?.id ?? ids.next(),
            bookId,
            target.pageKind,
            target.pageKey,
            view,
            vol.id,
            vol.seqFrom,
            vol.seqTo,
            bodyMd,
            inputHash,
            now,
          );
        });
        rebuilt += 1;
      }
    }
  }

  return { rebuilt, skipped };
}

export function registerWikiJob(
  jobs: JobExecutor,
  gateway: LlmGateway,
  getDb: () => SqliteDb,
): void {
  jobs.register('rebuild_wiki', async (ctx) => {
    const db = getDb();
    const asOf =
      typeof ctx.job.params.asOf === 'number'
        ? ctx.job.params.asOf
        : queryLatestCommittedSeq(db, ctx.job.bookId);

    await rebuildWikiForBook({
      db,
      gateway,
      bookId: ctx.job.bookId,
      asOf,
      signal: ctx.signal,
      jobId: ctx.job.id,
      onProgress: (label, done, total) => ctx.emitProgress('wiki', label, done, total),
    });
  });
}

/**
 * 读取 Wiki 目录（强制必传 `asOf` 和 `view`，严禁漏出 `seq_to > asOf` 的节）。
 */
export function getWikiPages(
  db: SqliteDb,
  bookId: string,
  asOf: number,
  view: MemoryView,
): WikiPageMeta[] {
  const entities = queryEntities(db, bookId, asOf);
  const entMap = new Map(entities.map((e) => [e.id, e]));
  const plotlines = queryPlotlines(db, bookId, asOf);
  const plMap = new Map(plotlines.map((p) => [p.id, p]));

  const rows = db
    .prepare(
      `SELECT page_kind, page_key, COUNT(*) AS cnt, MAX(seq_to) AS max_seq, MAX(is_stale) AS any_stale
       FROM wiki_sections
       WHERE book_id = ? AND view = ? AND seq_to <= ?
       GROUP BY page_kind, page_key
       ORDER BY page_kind ASC, page_key ASC`,
    )
    .all(bookId, view, asOf) as Array<{
    page_kind: 'entity' | 'relationship' | 'plotline';
    page_key: string;
    cnt: number;
    max_seq: number | null;
    any_stale: number;
  }>;

  return rows.map((r) => {
    let title = r.page_key;
    if (r.page_kind === 'entity') {
      title = entMap.get(r.page_key)?.name ?? r.page_key;
    } else if (r.page_kind === 'relationship') {
      const [a, b] = r.page_key.split('|');
      title = `${entMap.get(a ?? '')?.name ?? a} ↔ ${entMap.get(b ?? '')?.name ?? b}`;
    } else {
      title = plMap.get(r.page_key)?.title ?? r.page_key;
    }
    return {
      pageKind: r.page_kind,
      pageKey: r.page_key,
      title,
      view,
      sectionCount: r.cnt,
      latestSeqTo: r.max_seq,
      hasStale: r.any_stale === 1,
    };
  });
}

export function getWikiPageDetail(
  db: SqliteDb,
  bookId: string,
  pageKind: 'entity' | 'relationship' | 'plotline',
  pageKey: string,
  asOf: number,
  view: MemoryView,
): { sections: WikiSectionView[]; notice: string | null } {
  const rows = db
    .prepare(
      `SELECT ws.*, v.idx AS vol_idx, v.title AS vol_title
       FROM wiki_sections ws
       JOIN volumes v ON v.id = ws.volume_id
       WHERE ws.book_id = ? AND ws.page_kind = ? AND ws.page_key = ? AND ws.view = ? AND ws.seq_to <= ?
       ORDER BY v.idx ASC`,
    )
    .all(bookId, pageKind, pageKey, view, asOf) as Array<{
    id: string;
    volume_id: string;
    vol_idx: number;
    vol_title: string;
    seq_from: number;
    seq_to: number;
    body_md: string;
    is_stale: number;
    built_at: string;
  }>;

  const futureCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM wiki_sections
         WHERE book_id = ? AND page_kind = ? AND page_key = ? AND view = ? AND seq_to > ?`,
      )
      .get(bookId, pageKind, pageKey, view, asOf) as { c: number }
  ).c;

  const sections: WikiSectionView[] = rows.map((r) => {
    let sentences: Array<{ text: string; seqs: number[] }> = [];
    try {
      sentences = JSON.parse(r.body_md) as Array<{ text: string; seqs: number[] }>;
    } catch {
      sentences = [{ text: r.body_md, seqs: [r.seq_from] }];
    }
    return {
      id: r.id,
      volumeId: r.volume_id,
      volumeIdx: r.vol_idx,
      volumeTitle: r.vol_title,
      seqFrom: r.seq_from,
      seqTo: r.seq_to,
      sentences,
      bodyMd: r.body_md,
      isStale: r.is_stale === 1,
      builtAt: r.built_at,
    };
  });

  return {
    sections,
    notice: futureCount > 0 ? '本卷说明尚未生成到这一章' : sections.length === 0 ? '本卷说明尚未生成到这一章' : null,
  };
}
