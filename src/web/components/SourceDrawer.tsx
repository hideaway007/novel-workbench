import { useQuery } from '@tanstack/react-query';
import { BookOpen, History, X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api } from '../api/client';

export interface SourceInspectTarget {
  title: string;
  seq: number | null;
  para: number | null;
  quote: string;
  historyParams?: {
    subjectId?: string;
    attribute?: string;
    slot?: string;
    propositionId?: string;
    threadId?: string;
  };
}

interface SourceDrawerProps {
  bookId: string;
  asOf: number;
  view: 'author' | 'writer';
  target: SourceInspectTarget | null;
  onClose: () => void;
  onJumpSeq?: (seq: number, para: number | null, quote: string) => void;
}

export function SourceDrawer({
  bookId,
  asOf,
  view,
  target,
  onClose,
  onJumpSeq,
}: SourceDrawerProps) {
  const highlightRef = useRef<HTMLDivElement | null>(null);

  const chapterQuery = useQuery({
    queryKey: ['chapter-text', bookId, target?.seq],
    queryFn: () => api.getChapterText(bookId, target!.seq!),
    enabled: Boolean(target && target.seq !== null && target.seq > 0),
  });

  const historyQuery = useQuery({
    queryKey: ['memory-history', bookId, asOf, view, target?.historyParams],
    queryFn: () => api.getHistory(bookId, asOf, view, target!.historyParams ?? {}),
    enabled: Boolean(target?.historyParams),
  });

  useEffect(() => {
    if (chapterQuery.data && highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [chapterQuery.data, target?.para, target?.quote]);

  if (!target) return null;

  return (
    <aside
      aria-label="原文溯源检查器"
      className="flex h-full w-[380px] shrink-0 flex-col border-l"
      style={{
        backgroundColor: 'var(--bg-chrome)',
        borderColor: 'var(--border)',
      }}
    >
      <div
        className="flex shrink-0 items-center justify-between border-b px-4 py-3"
        style={{ borderColor: 'var(--border)' }}
      >
        <div className="min-w-0">
          <div className="truncate text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
            {target.title}
          </div>
          <div className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {target.seq === 0
              ? '来源：开书设定（无章节正文）'
              : target.seq !== null
                ? `来源：第 ${target.seq} 章${target.para ? ` · 第 ${target.para} 段` : ''}`
                : '历史变化与原文依据'}
          </div>
        </div>
        <button
          type="button"
          onClick={onClose}
          title="关闭（ESC）"
          className="rounded p-1 hover:opacity-80"
          style={{ color: 'var(--text-muted)' }}
        >
          <X size={16} strokeWidth={1.5} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4">
        {/* 原文段落预览与高亮 */}
        {target.seq !== null && target.seq > 0 && (
          <section>
            <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              <BookOpen size={13} strokeWidth={1.5} />
              定稿原文（第 {target.seq} 章
              {chapterQuery.data?.chapter.title ? `《${chapterQuery.data.chapter.title}》` : ''}）
            </div>
            {chapterQuery.isLoading ? (
              <div className="rounded border p-4 text-[12.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                正在加载第 {target.seq} 章原文…
              </div>
            ) : chapterQuery.isError ? (
              <div className="rounded border p-3 text-[12.5px]" style={{ borderColor: 'var(--danger)', color: 'var(--danger)' }}>
                无法读取原文。
              </div>
            ) : (
              <div
                className="reader-serif space-y-2 rounded-md border p-4 text-[15px] leading-[1.85]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border)',
                  color: 'var(--text-primary)',
                }}
              >
                {(chapterQuery.data?.paragraphs ?? []).map((line, idx) => {
                  const paraNo = idx + 1;
                  const isHit =
                    (target.para !== null && target.para === paraNo) ||
                    (Boolean(target.quote) && line.includes(target.quote));
                  return (
                    <div
                      key={paraNo}
                      ref={isHit ? highlightRef : undefined}
                      className="rounded px-2 py-1 transition-colors"
                      style={{
                        backgroundColor: isHit ? 'var(--accent-soft)' : 'transparent',
                        borderLeft: isHit ? '2px solid var(--accent)' : '2px solid transparent',
                      }}
                    >
                      <span
                        className="mr-2 select-none font-mono text-[11px] tabular-nums"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {paraNo}
                      </span>
                      <span>{line}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {target.quote && (target.seq === null || target.seq === 0) && (
          <section
            className="rounded-md border px-3.5 py-2.5 text-[13px]"
            style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            “{target.quote}”
          </section>
        )}

        {/* 历史变化轨迹 */}
        {target.historyParams && (
          <section>
            <div className="mb-2 flex items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--text-secondary)' }}>
              <History size={13} strokeWidth={1.5} />
              历史变化（截至第 {asOf} 章）
            </div>
            {historyQuery.isLoading ? (
              <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>读取中…</div>
            ) : (historyQuery.data?.history ?? []).length === 0 ? (
              <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>暂无更多历史记录。</div>
            ) : (
              <div className="space-y-2">
                {(historyQuery.data?.history ?? []).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onJumpSeq?.(item.seq, item.para, item.quote)}
                    className="block w-full rounded-md border px-3 py-2 text-left text-[12.5px] transition-colors hover:opacity-90"
                    style={{
                      backgroundColor: 'var(--bg-elevated)',
                      borderColor: 'var(--border)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="tabular-nums font-medium" style={{ color: 'var(--text-primary)' }}>
                        {item.seq === 0 ? '开书设定' : `第 ${item.seq} 章`}
                      </span>
                      <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                        {item.truthLabel}
                      </span>
                    </div>
                    <div className="mt-1" style={{ color: 'var(--text-primary)' }}>
                      {item.summary}
                    </div>
                    {item.quote && (
                      <div className="mt-1 truncate text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
                        “{item.quote}”
                      </div>
                    )}
                    {view === 'author' && item.authorNote && (
                      <div className="mt-1 text-[11.5px]" style={{ color: 'var(--warning)' }}>
                        仅你可见：{item.authorNote}
                      </div>
                    )}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </aside>
  );
}
