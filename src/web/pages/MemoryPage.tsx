import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Eye,
  GitMerge,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { Tabs } from 'radix-ui';
import { useEffect, useState } from 'react';
import { api, apiFetch } from '../api/client';
import { SourceDrawer, type SourceInspectTarget } from '../components/SourceDrawer';
import { eventText, sourceChapter, stateLabel, stateValue } from '../memoryText';
import { useUiStore, type MemoryTab } from '../store/ui';

interface MemoryPageProps {
  bookId: string;
}

const MEMORY_TABS: Array<{ value: MemoryTab; label: string }> = [
  { value: 'entities', label: '人物与物品' },
  { value: 'relations', label: '人物关系' },
  { value: 'knowledge', label: '知情表' },
  { value: 'threads', label: '伏笔' },
  { value: 'rules', label: '世界规则' },
  { value: 'timeline', label: '时间线' },
  { value: 'wiki', label: '故事百科' },
];

const TYPE_LABELS: Record<string, string> = {
  character: '人物',
  item: '物品',
  location: '地点',
  faction: '势力',
  skill: '功法',
  other: '其他',
};

const TIER_LABELS: Record<string, string> = {
  core: '核心',
  important: '重要',
  secondary: '次要',
  minor: '龙套',
};

function SecretBadge() {
  return (
    <span
      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
      style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}
    >
      <Lock size={10} strokeWidth={1.8} />
      仅你可见，不会交给写手
    </span>
  );
}

export function MemoryPage({ bookId }: MemoryPageProps) {
  const queryClient = useQueryClient();
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const pushToast = useUiStore((s) => s.pushToast);
  const activeTab: MemoryTab = route.page === 'memory' ? route.tab : 'entities';

  const statusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: api.getSystemStatus,
  });
  const configured = statusQuery.data?.coreRolesConfigured ?? false;

  const detailQuery = useQuery({
    queryKey: ['book-detail', bookId],
    queryFn: () => api.getBookDetail(bookId),
  });

  const maxSeq = detailQuery.data?.maxCommittedSeq ?? 0;
  const [asOf, setAsOf] = useState<number | null>(null);
  const [view, setView] = useState<'author' | 'writer'>('author');
  const [searchText, setSearchText] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [selectedEntityId, setSelectedEntityId] = useState<string | null>(null);
  const [selectedWikiPage, setSelectedWikiPage] = useState<{ kind: 'entity' | 'relationship' | 'plotline'; key: string; title: string } | null>(null);
  const [wikiJobId, setWikiJobId] = useState<string | null>(null);
  const [inspectTarget, setInspectTarget] = useState<SourceInspectTarget | null>(null);
  const [mergeSource, setMergeSource] = useState<{ id: string; name: string } | null>(null);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [mergeSecret, setMergeSecret] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [addEventOpen, setAddEventOpen] = useState(false);
  const [addEventSeq, setAddEventSeq] = useState(0);
  const [addEventSummary, setAddEventSummary] = useState('');
  const [addEventQuote, setAddEventQuote] = useState('');

  useEffect(() => {
    if (detailQuery.data && asOf === null) {
      setAsOf(detailQuery.data.maxCommittedSeq);
    }
  }, [detailQuery.data, asOf]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (mergeSource) setMergeSource(null);
        else if (inspectTarget) setInspectTarget(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectTarget, mergeSource]);

  const effectiveAsOf = asOf ?? maxSeq;

  const entitiesQuery = useQuery({
    queryKey: ['mem-entities', bookId, effectiveAsOf, view],
    queryFn: () => api.getEntities(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data),
  });

  const stateQuery = useQuery({
    queryKey: ['mem-state', bookId, effectiveAsOf, view],
    queryFn: () => api.getBookState(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data),
  });

  const knowledgeQuery = useQuery({
    queryKey: ['mem-knowledge', bookId, effectiveAsOf, view],
    queryFn: () => api.getKnowledgeMatrix(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data) && activeTab === 'knowledge',
  });

  const threadsQuery = useQuery({
    queryKey: ['mem-threads', bookId, effectiveAsOf, view],
    queryFn: () => api.getThreads(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data) && activeTab === 'threads',
  });

  const rulesQuery = useQuery({
    queryKey: ['mem-rules', bookId, effectiveAsOf, view],
    queryFn: () => api.getRules(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data) && activeTab === 'rules',
  });

  const timelineQuery = useQuery({
    queryKey: ['mem-timeline', bookId, effectiveAsOf, view],
    queryFn: () => api.getTimeline(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data) && activeTab === 'timeline',
  });

  const wikiPagesQuery = useQuery({
    queryKey: ['mem-wiki', bookId, effectiveAsOf, view],
    queryFn: () => api.getWikiPages(bookId, effectiveAsOf, view),
    enabled: Boolean(detailQuery.data) && activeTab === 'wiki',
  });

  const wikiDetailQuery = useQuery({
    queryKey: ['mem-wiki-detail', bookId, selectedWikiPage?.kind, selectedWikiPage?.key, effectiveAsOf, view],
    queryFn: () =>
      api.getWikiDetail(bookId, selectedWikiPage!.kind, selectedWikiPage!.key, effectiveAsOf, view),
    enabled: Boolean(selectedWikiPage && activeTab === 'wiki'),
  });

  const searchQuery = useQuery({
    queryKey: ['mem-search', bookId, submittedSearch, effectiveAsOf, view],
    queryFn: () => api.searchBook(bookId, submittedSearch, effectiveAsOf, view),
    enabled: Boolean(submittedSearch.trim()),
  });

  useQuery({
    queryKey: ['wiki-job', wikiJobId],
    enabled: Boolean(wikiJobId),
    refetchInterval: 600,
    queryFn: async () => {
      const res = await apiFetch<{ job: { status: string; errorMessage: string | null } }>(
        `/api/jobs/${encodeURIComponent(wikiJobId!)}`,
      );
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(res.job.status)) {
        setWikiJobId(null);
        await queryClient.refetchQueries({ queryKey: ['mem-wiki', bookId] });
        await queryClient.refetchQueries({ queryKey: ['mem-wiki-detail', bookId] });
        if (res.job.status === 'succeeded') {
          setNotice('百科已更新完成。');
          pushToast('故事百科已更新', 'ok');
        } else {
          const msg = res.job.errorMessage || '百科更新失败，请检查模型连接。';
          setNotice(msg);
          pushToast(msg, 'error');
        }
      }
      return res;
    },
  });

  const mergeMutation = useMutation({
    mutationFn: () => api.mergeEntity(mergeSource!.id, mergeTargetId, mergeSecret),
    onSuccess: () => {
      setMergeSource(null);
      setMergeTargetId('');
      setMergeSecret(false);
      setNotice('已完成实体合并，账本自动归并，历史原文不变。');
      pushToast('实体合并完成', 'ok');
      void queryClient.invalidateQueries({ queryKey: ['mem-entities', bookId] });
      void queryClient.invalidateQueries({ queryKey: ['mem-state', bookId] });
      void queryClient.invalidateQueries({ queryKey: ['mem-timeline', bookId] });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '合并失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const rebuildWikiMutation = useMutation({
    mutationFn: () => api.rebuildWiki(bookId),
    onSuccess: (res) => {
      setWikiJobId(res.jobId);
      setNotice('正在整理并更新故事百科，请稍候…');
      pushToast('正在更新百科…', 'info');
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '启动百科重建失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const supersedeMutation = useMutation({
    mutationFn: (id: string) => api.supersedeEvent(id),
    onSuccess: () => {
      setNotice('已作废该条账本记录（原记录已保留为已替代状态）。');
      pushToast('已作废该条记忆记录', 'info');
      void queryClient.invalidateQueries({ queryKey: ['mem-timeline', bookId] });
      void queryClient.invalidateQueries({ queryKey: ['mem-state', bookId] });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '操作失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const addLedgerMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/ledger`, {
        method: 'POST',
        body: JSON.stringify({
          seq: addEventSeq,
          authorOnly: false,
          acknowledgedWarnings: [],
          event: {
            kind: 'event',
            summary: addEventSummary.trim(),
            evidence: { para: 1, quote: addEventQuote.trim() || addEventSummary.trim() },
            authorNote: '',
            readerKnowsTruth: true,
            surfaceNames: [],
            truthStatus: 'fact',
            timeMode: 'present',
            storyTimeText: '',
            storyDay: null,
            plotlines: [],
            participants: [],
            witnesses: [],
            location: null,
          },
        }),
      }),
    onSuccess: () => {
      setAddEventOpen(false);
      setAddEventSummary('');
      setAddEventQuote('');
      setNotice('已手动补录这条前文事实到故事记忆。');
      void queryClient.invalidateQueries({ queryKey: ['mem-timeline', bookId] });
    },
    onError: (err) => setNotice(err instanceof Error ? err.message : '补录失败。'),
  });

  const chapters = detailQuery.data?.chapters ?? [];
  const entities = entitiesQuery.data?.entities ?? [];
  const states = stateQuery.data?.states ?? [];
  const relations = stateQuery.data?.relations ?? [];
  const resources = stateQuery.data?.resources ?? [];

  // 写作视图下把“身份未知：黑袍人”这类虚拟分组也展示在左侧列表中
  const unknownMasks = Array.from(
    new Set(states.filter((s) => s.subjectMask).map((s) => s.groupKey)),
  );

  const selectedEntity =
    selectedEntityId && !selectedEntityId.startsWith('mask:')
      ? entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null
      : null;

  const selectedMaskGroup =
    selectedEntityId && selectedEntityId.startsWith('mask:')
      ? selectedEntityId.slice(5)
      : null;

  if (detailQuery.isLoading) {
    return (
      <div className="p-10 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
        正在读取作品记忆…
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="p-10 text-center text-[13.5px]" style={{ color: 'var(--danger)' }}>
        无法读取该作品记忆：{detailQuery.error instanceof Error ? detailQuery.error.message : '作品不存在'}
      </div>
    );
  }

  return (
    <div className="ws-memory flex h-full min-h-0 overflow-hidden">
      {/* 主内容列 */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* 顶部时光机与视图切换控制条 */}
        <div
          className="ws-memory-head flex shrink-0 flex-wrap items-center justify-between gap-4 border-b px-6 py-3"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
        >
          <div className="flex items-center gap-3">
            <h1 title={detailQuery.data.book.title} className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              {detailQuery.data.book.title}
            </h1>
            <span className="ws-memory-divider" aria-hidden />

            {/* 截至第 N 章时光机 */}
            <div className="flex items-center gap-1.5 text-[13px]">
              <span style={{ color: 'var(--text-secondary)' }}>截至</span>
              <button
                type="button"
                aria-label="上一章"
                disabled={effectiveAsOf <= 0}
                onClick={() => setAsOf(Math.max(0, effectiveAsOf - 1))}
                className="rounded border p-1 disabled:opacity-40"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                <ChevronLeft size={13} strokeWidth={1.5} />
              </button>
              <select
                aria-label="截至第几章"
                value={effectiveAsOf}
                onChange={(e) => setAsOf(Number(e.target.value))}
                className="tabular-nums rounded-md border px-2.5 py-1 text-[13px] font-medium outline-none"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--text-primary)',
                }}
              >
                <option value={0}>第 0 章 · 开书设定</option>
                {chapters
                  .filter((c) => c.status === 'committed')
                  .map((c) => (
                    <option key={c.id} value={c.seq}>
                      第 {c.seq} 章{c.title ? ` · ${c.title}` : ''}
                    </option>
                  ))}
              </select>
              <button
                type="button"
                aria-label="下一章"
                disabled={effectiveAsOf >= maxSeq}
                onClick={() => setAsOf(Math.min(maxSeq, effectiveAsOf + 1))}
                className="rounded border p-1 disabled:opacity-40"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                <ChevronRight size={13} strokeWidth={1.5} />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-3">
            {/* 搜索框 */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setSubmittedSearch(searchText.trim());
              }}
              className="flex items-center rounded-md border px-2.5 py-1"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)' }}
            >
              <Search size={13} strokeWidth={1.5} style={{ color: 'var(--text-muted)' }} />
              <input
                value={searchText}
                onChange={(e) => {
                  setSearchText(e.target.value);
                  if (!e.target.value.trim()) setSubmittedSearch('');
                }}
                placeholder="搜原文或账本（如：玉佩）"
                className="ml-2 w-44 bg-transparent text-[12.5px] outline-none"
                style={{ color: 'var(--text-primary)' }}
              />
              {searchText && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchText('');
                    setSubmittedSearch('');
                  }}
                  style={{ color: 'var(--text-muted)' }}
                >
                  <X size={12} />
                </button>
              )}
            </form>

            {/* 作者视图 vs 写手视图预览 */}
            <div
              role="group" aria-label="查看范围" className="ws-memory-switch flex items-center rounded-md border p-0.5 text-[12px]"
              style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-canvas)' }}
            >
              <button
                type="button"
                aria-pressed={view === 'author'} onClick={() => setView('author')}
                className="inline-flex items-center gap-1 rounded px-2.5 py-1 transition-colors"
                style={{
                  backgroundColor: view === 'author' ? 'var(--bg-elevated)' : 'transparent',
                  color: view === 'author' ? 'var(--text-primary)' : 'var(--text-muted)',
                  fontWeight: view === 'author' ? 500 : 400,
                }}
              >
                <Eye size={12} strokeWidth={1.5} />
                作者全知视图
              </button>
              <button
                type="button"
                aria-pressed={view === 'writer'} onClick={() => setView('writer')}
                className="inline-flex items-center gap-1 rounded px-2.5 py-1 transition-colors"
                style={{
                  backgroundColor: view === 'writer' ? 'var(--accent-soft)' : 'transparent',
                  color: view === 'writer' ? 'var(--text-primary)' : 'var(--text-muted)',
                  fontWeight: view === 'writer' ? 500 : 400,
                }}
              >
                <ShieldCheck size={12} strokeWidth={1.5} />
                写手可见视图
              </button>
            </div>
          </div>
        </div>

        {/* 写手视图提示条 */}
        {view === 'writer' && (
          <div
            className="flex shrink-0 items-center justify-between border-b px-6 py-2 text-[12.5px]"
            style={{ backgroundColor: 'var(--accent-soft)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            <span>
              当前为<strong>防泄密写手视图预览</strong>：已隐藏作者真相、未揭开身份和“谎言/误以为”等标签，写手 AI 动笔时只会看到这里的内容。
            </span>
          </div>
        )}

        {notice && (
          <div
            className="flex shrink-0 items-center justify-between border-b px-6 py-2 text-[12.5px]"
            style={{ backgroundColor: 'var(--success-soft)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
          >
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice(null)} style={{ color: 'var(--text-muted)' }}>
              <X size={13} />
            </button>
          </div>
        )}

        {/* 搜索结果覆盖区 */}
        {submittedSearch && (
          <div
            className="max-h-[260px] shrink-0 overflow-y-auto border-b px-6 py-3"
            style={{ backgroundColor: 'var(--bg-chrome)', borderColor: 'var(--border)' }}
          >
            <div className="mb-2 flex items-center justify-between text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>
                搜索「<strong>{submittedSearch}</strong>」（截至第 {effectiveAsOf} 章）：原文命中{' '}
                <strong className="tabular-nums">{searchQuery.data?.chunks.length ?? 0}</strong> 处，账本命中{' '}
                <strong className="tabular-nums">{searchQuery.data?.events.length ?? 0}</strong> 条
              </span>
              <button
                type="button"
                onClick={() => {
                  setSearchText('');
                  setSubmittedSearch('');
                }}
                className="text-[12px] hover:opacity-80"
                style={{ color: 'var(--text-muted)' }}
              >
                收起
              </button>
            </div>
            {searchQuery.isLoading ? (
              <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>搜索中…</div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  {(searchQuery.data?.chunks ?? []).slice(0, 6).map((hit) => (
                    <button
                      key={hit.chunkId}
                      type="button"
                      onClick={() =>
                        setInspectTarget({
                          title: `第 ${hit.seq} 章原文命中`,
                          seq: hit.seq,
                          para: hit.paraStart,
                          quote: submittedSearch,
                        })
                      }
                      className="block w-full rounded border px-3 py-2 text-left text-[12.5px] transition-colors hover:opacity-90"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                    >
                      <span className="tabular-nums font-medium" style={{ color: 'var(--accent)' }}>
                        第 {hit.seq} 章
                      </span>
                      <span className="ml-2 line-clamp-2" style={{ color: 'var(--text-primary)' }}>
                        {hit.body}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="space-y-1.5">
                  {(searchQuery.data?.events ?? []).slice(0, 6).map((ev) => (
                    <button
                      key={ev.eventId}
                      type="button"
                      onClick={() =>
                        setInspectTarget({
                          title: `账本记录 · 第 ${ev.seq} 章`,
                          seq: ev.seq,
                          para: ev.para,
                          quote: ev.quote,
                        })
                      }
                      className="block w-full rounded border px-3 py-2 text-left text-[12.5px] transition-colors hover:opacity-90"
                      style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                    >
                      <span className="rounded px-1 text-[11px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                        第 {ev.seq} 章 · {ev.label}
                      </span>
                      <div className="mt-1" style={{ color: 'var(--text-primary)' }}>
                        {ev.summary}
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 七大标签页 */}
        <Tabs.Root
          value={activeTab}
          onValueChange={(v) => navigate({ page: 'memory', bookId, tab: v as MemoryTab })}
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <Tabs.List
            aria-label="故事记忆分类" className="ws-memory-tabs flex shrink-0 border-b px-6"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
          >
            {MEMORY_TABS.map((t) => (
              <Tabs.Trigger
                key={t.value}
                value={t.value}
                data-section={t.value}
                className="relative -mb-px border-b-2 py-2.5 text-[13.5px] outline-none transition-colors data-[state=active]:font-medium"
                style={{
                  borderColor: activeTab === t.value ? 'var(--accent)' : 'transparent',
                  color: activeTab === t.value ? 'var(--text-primary)' : 'var(--text-muted)',
                }}
              >
                {t.label}
              </Tabs.Trigger>
            ))}
          </Tabs.List>

          {/* 1. 人物与物品 */}
          <Tabs.Content value="entities" className="flex min-h-0 flex-1 overflow-hidden outline-none">
            <div
              className="w-[240px] shrink-0 overflow-y-auto border-r p-3"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-chrome)' }}
            >
              <div className="space-y-0.5">
                {entities.map((ent) => {
                  const isActive = !selectedMaskGroup && (selectedEntity?.id === ent.id);
                  return (
                    <button
                      key={ent.id}
                      type="button"
                      onClick={() => setSelectedEntityId(ent.id)}
                      className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-[13.5px]"
                      style={{
                        backgroundColor: isActive ? 'var(--bg-elevated)' : 'transparent',
                        color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                        fontWeight: isActive ? 500 : 400,
                      }}
                    >
                      <span className="truncate">{ent.name}</span>
                      <span className="ml-2 shrink-0 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {TYPE_LABELS[ent.type] ?? ent.type}
                      </span>
                    </button>
                  );
                })}

                {view === 'writer' && unknownMasks.length > 0 && (
                  <>
                    <div className="mt-4 px-2 pb-1 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      未揭开身份（单独成组）
                    </div>
                    {unknownMasks.map((gk) => {
                      const active = selectedMaskGroup === gk;
                      return (
                        <button
                          key={gk}
                          type="button"
                          onClick={() => setSelectedEntityId(`mask:${gk}`)}
                          className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-[13px]"
                          style={{
                            backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                            color: 'var(--text-primary)',
                          }}
                        >
                          <span className="truncate">{gk}</span>
                        </button>
                      );
                    })}
                  </>
                )}
              </div>
            </div>

            <div className="min-w-0 flex-1 overflow-y-auto p-6">
              {selectedMaskGroup ? (
                <div className="max-w-[680px] space-y-5">
                  <div>
                    <h2 className="text-[19px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      {selectedMaskGroup}
                    </h2>
                    <p className="mt-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                      在写手视图下，截至第 {effectiveAsOf} 章该身份尚未向读者揭开，因此单独建组、不关联真身与编号。
                    </p>
                  </div>
                  <div className="divide-y rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                    {states
                      .filter((s) => s.groupKey === selectedMaskGroup)
                      .map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() =>
                            setInspectTarget({
                              title: `${selectedMaskGroup} · ${stateLabel(s)}`,
                              seq: s.seq,
                              para: s.para,
                              quote: s.quote,
                            })
                          }
                          className="flex w-full items-center justify-between px-4 py-3 text-left text-[13.5px] hover:opacity-85"
                        >
                          <span style={{ color: 'var(--text-secondary)' }}>
                            {stateLabel(s)}{s.slot ? `（${s.slot}）` : ''}
                          </span>
                          <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                            {stateValue(s)}
                            <span className="ml-2 text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                              {sourceChapter(s.seq)}
                            </span>
                          </span>
                        </button>
                      ))}
                  </div>
                </div>
              ) : selectedEntity ? (
                <div className="max-w-[700px] space-y-6">
                  <div className="flex items-start justify-between gap-4 border-b pb-4" style={{ borderColor: 'var(--border)' }}>
                    <div>
                      <div className="flex items-center gap-2.5">
                        <h2 className="text-[20px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                          {selectedEntity.name}
                        </h2>
                        {view === 'author' && selectedEntity.code && (
                          <span className="font-mono text-[12px]" style={{ color: 'var(--text-muted)' }}>
                            {selectedEntity.code}
                          </span>
                        )}
                        <span className="rounded px-1.5 py-0.5 text-[11.5px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                          {TYPE_LABELS[selectedEntity.type] ?? selectedEntity.type} · {TIER_LABELS[selectedEntity.tier] ?? selectedEntity.tier}
                        </span>
                      </div>
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                        <span>称呼：</span>
                        {selectedEntity.aliases.length === 0 ? (
                          <span style={{ color: 'var(--text-muted)' }}>暂无别名</span>
                        ) : (
                          selectedEntity.aliases.map((al, i) => {
                            if (typeof al === 'string') {
                              return (
                                <span key={i} className="rounded border px-2 py-0.5 text-[12px]" style={{ borderColor: 'var(--border)' }}>
                                  {al}
                                </span>
                              );
                            }
                            return (
                              <span
                                key={al.id}
                                className="inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[12px]"
                                style={{
                                  borderColor: al.is_secret ? 'var(--warning)' : 'var(--border)',
                                  backgroundColor: al.is_secret ? 'var(--warning-soft)' : 'transparent',
                                }}
                              >
                                {al.alias}
                                {al.is_secret === 1 && (
                                  <span className="text-[11px]" style={{ color: 'var(--warning)' }}>
                                    {al.revealed_seq !== null && al.revealed_seq <= effectiveAsOf
                                      ? `第${al.revealed_seq}章已揭开`
                                      : '未揭开'}
                                  </span>
                                )}
                              </span>
                            );
                          })
                        )}
                      </div>
                    </div>

                    {view === 'author' && entities.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setMergeSource({ id: selectedEntity.id, name: selectedEntity.name });
                          setMergeTargetId('');
                          setMergeSecret(false);
                        }}
                        className="nw-btn-secondary inline-flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px]"
                      >
                        <GitMerge size={13} strokeWidth={1.5} />
                        合并到其他对象
                      </button>
                    )}
                  </div>

                  {/* 作者秘密备注 */}
                  {view === 'author' && selectedEntity.secret_notes && (
                    <div
                      className="rounded-md border px-4 py-3 text-[13px]"
                      style={{ backgroundColor: 'var(--warning-soft)', borderColor: 'var(--border)' }}
                    >
                      <div className="mb-1.5">
                        <SecretBadge />
                      </div>
                      <div style={{ color: 'var(--text-primary)' }}>{selectedEntity.secret_notes}</div>
                    </div>
                  )}

                  {/* 当前状态（截至第 N 章，点击可看原文与历史） */}
                  <section>
                    <h3 className="mb-2.5 text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                      当前状态（截至第 {effectiveAsOf} 章，点击任意一项查看原文与历史）
                    </h3>
                    {states.filter((s) => !s.subjectMask && s.subjectId === selectedEntity.id).length === 0 ? (
                      <div className="rounded-lg border px-4 py-6 text-center text-[13px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                        截至第 {effectiveAsOf} 章暂无已确认的状态记录。
                      </div>
                    ) : (
                      <div className="divide-y rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                        {states
                          .filter((s) => !s.subjectMask && s.subjectId === selectedEntity.id)
                          .map((s) => (
                            <button
                              key={s.id}
                              type="button"
                              onClick={() =>
                                setInspectTarget({
                                  title: `${selectedEntity.name} · ${stateLabel(s)}${s.slot ? `（${s.slot}）` : ''}`,
                                  seq: s.seq,
                                  para: s.para,
                                  quote: s.quote,
                                  historyParams: {
                                    subjectId: selectedEntity.id,
                                    attribute: s.attribute,
                                    slot: s.slot,
                                  },
                                })
                              }
                              className="flex w-full items-center justify-between px-4 py-3 text-left text-[13.5px] transition-colors hover:opacity-85"
                            >
                              <div className="flex items-center gap-2">
                                <span style={{ color: 'var(--text-secondary)' }}>
                                  {stateLabel(s)}
                                  {s.slot ? `（${s.slot}）` : ''}
                                </span>
                                {s.authorOnly && <SecretBadge />}
                              </div>
                              <div className="flex items-center gap-3">
                                <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                                  {stateValue(s)}
                                </span>
                                <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                                  {sourceChapter(s.seq)} ›
                                </span>
                              </div>
                            </button>
                          ))}
                      </div>
                    )}
                  </section>

                  {/* 资源数量 */}
                  {resources.filter((r) => !r.subjectMask && r.subjectKey === selectedEntity.id).length > 0 && (
                    <section>
                      <h3 className="mb-2.5 text-[13px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                        资源余额
                      </h3>
                      <div className="divide-y rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                        {resources
                          .filter((r) => !r.subjectMask && r.subjectKey === selectedEntity.id)
                          .map((r) => (
                            <button
                              key={`${r.subjectKey}-${r.resource}`}
                              type="button"
                              onClick={() =>
                                setInspectTarget({
                                  title: `${selectedEntity.name} · ${r.resource}`,
                                  seq: r.lastSeq,
                                  para: r.lastPara,
                                  quote: r.lastQuote,
                                })
                              }
                              className="flex w-full items-center justify-between px-4 py-3 text-left text-[13.5px]"
                            >
                              <span style={{ color: 'var(--text-secondary)' }}>{r.resource}</span>
                              <span className="tabular-nums font-medium" style={{ color: 'var(--text-primary)' }}>
                                {r.amount}
                                {r.unknownInitial && (
                                  <span className="ml-2 text-[11.5px]" style={{ color: 'var(--warning)' }}>
                                    起始数量未知
                                  </span>
                                )}
                              </span>
                            </button>
                          ))}
                      </div>
                    </section>
                  )}
                </div>
              ) : (
                <div className="py-12 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
                  暂无人物或设定记录。
                </div>
              )}
            </div>
          </Tabs.Content>

          {/* 2. 关系 */}
          <Tabs.Content value="relations" className="min-h-0 flex-1 overflow-y-auto p-6 outline-none">
            <div className="max-w-[780px] space-y-3">
              {relations.length === 0 ? (
                <div className="rounded-lg border py-12 text-center text-[13.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  截至第 {effectiveAsOf} 章暂无已确认的关系变化。
                </div>
              ) : (
                <div className="divide-y rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                  {relations.map((rel) => (
                    <button
                      key={rel.id}
                      type="button"
                      onClick={() =>
                        setInspectTarget({
                          title: `${rel.from} → ${rel.to}（${rel.attribute}）`,
                          seq: rel.seq,
                          para: rel.para,
                          quote: rel.quote,
                        })
                      }
                      className="flex w-full items-center justify-between px-5 py-3.5 text-left text-[13.5px] hover:opacity-85"
                    >
                      <div className="flex items-center gap-2.5">
                        <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
                          {rel.from} → {rel.to}
                        </span>
                        <span className="rounded px-1.5 py-0.5 text-[11.5px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                          {rel.attribute}
                        </span>
                        {rel.authorOnly && <SecretBadge />}
                      </div>
                      <div className="flex items-center gap-3">
                        <span style={{ color: 'var(--text-primary)' }}>
                          {rel.value}
                          {rel.score !== null ? ` (${rel.score > 0 ? `+${rel.score}` : rel.score})` : ''}
                        </span>
                        <span className="text-[11.5px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                          第 {rel.seq} 章 ›
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Tabs.Content>

          {/* 3. 知情表 */}
          <Tabs.Content value="knowledge" className="min-h-0 flex-1 overflow-y-auto p-6 outline-none">
            <div className="max-w-[900px]">
              {(knowledgeQuery.data?.rows ?? []).length === 0 ? (
                <div className="rounded-lg border py-12 text-center text-[13.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  截至第 {effectiveAsOf} 章暂无可见的命题记录。
                </div>
              ) : (
                <div className="overflow-x-auto rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                  <table className="w-full border-collapse text-[13px]">
                    <thead>
                      <tr className="border-b" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-chrome)' }}>
                        <th className="px-4 py-2.5 text-left font-medium" style={{ color: 'var(--text-secondary)' }}>
                          命题
                        </th>
                        {(knowledgeQuery.data?.characters ?? []).map((ch) => (
                          <th key={ch.id} className="px-3 py-2.5 text-center font-medium" style={{ color: 'var(--text-secondary)' }}>
                            {ch.name}
                          </th>
                        ))}
                        <th className="px-3 py-2.5 text-center font-medium" style={{ color: 'var(--accent)' }}>
                          读者
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--border)' }}>
                      {(knowledgeQuery.data?.rows ?? []).map((row) => (
                        <tr key={row.proposition.id}>
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span style={{ color: 'var(--text-primary)' }}>{row.proposition.text}</span>
                              {view === 'author' && row.proposition.isSecret && (
                                row.reader.stance === 'knows' ? (
                                  <span
                                    className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px]"
                                    style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}
                                    title="此命题原为秘密，在当前章节的写手视图中已可见。实际写作时可在引用预览中核对。"
                                  >
                                    <Eye size={11} aria-hidden="true" />
                                    已揭晓，写手可见{row.reader.seq != null && row.reader.seq > 0 ? ' · 第 ' + row.reader.seq + ' 章' : ''}
                                  </span>
                                ) : <SecretBadge />
                              )}
                            </div>
                          </td>
                          {(knowledgeQuery.data?.characters ?? []).map((ch) => {
                            const cell = row.holders[ch.id]!;
                            return (
                              <td key={ch.id} className="px-3 py-3 text-center">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setInspectTarget({
                                      title: `${ch.name} · ${row.proposition.text}`,
                                      seq: cell.seq,
                                      para: null,
                                      quote: '',
                                      historyParams: {
                                        propositionId: row.proposition.id,
                                        subjectId: ch.id,
                                      },
                                    })
                                  }
                                  className="rounded px-2 py-0.5 text-[12px] transition-opacity hover:opacity-80"
                                  style={{
                                    backgroundColor:
                                      cell.stance === 'knows'
                                        ? 'var(--success-soft)'
                                        : cell.stance === 'suspects' || cell.stance === 'believes_false'
                                          ? 'var(--warning-soft)'
                                          : 'var(--bg-chrome)',
                                    color:
                                      cell.stance === 'knows'
                                        ? 'var(--success)'
                                        : cell.stance === 'suspects' || cell.stance === 'believes_false'
                                          ? 'var(--warning)'
                                          : 'var(--text-muted)',
                                  }}
                                >
                                  {cell.label}
                                </button>
                              </td>
                            );
                          })}
                          <td className="px-3 py-3 text-center">
                            <button
                              type="button"
                              onClick={() =>
                                setInspectTarget({
                                  title: `读者 · ${row.proposition.text}`,
                                  seq: row.reader.seq,
                                  para: null,
                                  quote: '',
                                  historyParams: { propositionId: row.proposition.id },
                                })
                              }
                              className="rounded px-2 py-0.5 text-[12px]"
                              style={{
                                backgroundColor: row.reader.stance === 'knows' ? 'var(--accent-soft)' : 'var(--bg-chrome)',
                                color: row.reader.stance === 'knows' ? 'var(--accent)' : 'var(--text-muted)',
                              }}
                            >
                              {row.reader.label}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </Tabs.Content>

          {/* 4. 伏笔 */}
          <Tabs.Content value="threads" className="min-h-0 flex-1 overflow-y-auto p-6 outline-none">
            <div className="max-w-[800px] space-y-3">
              {(threadsQuery.data?.threads ?? []).length === 0 ? (
                <div className="rounded-lg border py-12 text-center text-[13.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                  截至第 {effectiveAsOf} 章暂无可见的伏笔或线索。
                </div>
              ) : (
                (threadsQuery.data?.threads ?? []).map((th) => (
                  <button
                    key={th.id}
                    type="button"
                    onClick={() =>
                      setInspectTarget({
                        title: `线索：${th.title}`,
                        seq: th.last_seq,
                        para: null,
                        quote: '',
                        historyParams: { threadId: th.id },
                      })
                    }
                    className="block w-full rounded-lg border p-4 text-left transition-opacity hover:opacity-90"
                    style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          {th.title}
                        </span>
                        <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                          {th.state === 'open' ? '进行中' : th.state === 'planned' ? '计划中' : th.state === 'resolved' ? '已收' : '已放弃'}
                        </span>
                        {th.is_overdue && (
                          <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--danger-soft)', color: 'var(--danger)' }}>
                            已逾期
                          </span>
                        )}
                        {th.is_stale_long && (
                          <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--warning-soft)', color: 'var(--warning)' }}>
                            超 40 章未推进
                          </span>
                        )}
                      </div>
                      <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                        {th.due_to_seq !== null ? `预计第 ${th.due_from_seq ?? '?'}～${th.due_to_seq} 章收` : '未设到期章'}
                      </span>
                    </div>
                    {view === 'author' && th.secret_answer && (
                      <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px]">
                        <SecretBadge />
                        <span style={{ color: 'var(--text-secondary)' }}>谜底：{th.secret_answer}</span>
                      </div>
                    )}
                  </button>
                ))
              )}
            </div>
          </Tabs.Content>

          {/* 5. 规则 */}
          <Tabs.Content value="rules" className="min-h-0 flex-1 overflow-y-auto p-6 outline-none">
            <div className="max-w-[800px] space-y-6">
              <section>
                <h3 className="mb-2.5 text-[13.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  境界 / 等级顺序
                </h3>
                {(rulesQuery.data?.powerLevels ?? []).length === 0 ? (
                  <div className="rounded border px-4 py-4 text-[13px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    尚未定义境界表。
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 rounded-lg border p-4" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                    {(rulesQuery.data?.powerLevels ?? []).map((p, i, arr) => (
                      <span key={p.id} className="inline-flex items-center gap-2 text-[13.5px]">
                        <span className="rounded px-2.5 py-1 font-medium" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-primary)' }}>
                          {p.rank}. {p.name}
                        </span>
                        {i < arr.length - 1 && <span style={{ color: 'var(--text-muted)' }}>→</span>}
                      </span>
                    ))}
                  </div>
                )}
              </section>

              <section>
                <h3 className="mb-2.5 text-[13.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                  世界规则（截至第 {effectiveAsOf} 章生效文字）
                </h3>
                {(rulesQuery.data?.rules ?? []).length === 0 ? (
                  <div className="rounded border px-4 py-6 text-center text-[13px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    截至第 {effectiveAsOf} 章暂无已登记的世界规则。
                  </div>
                ) : (
                  <div className="space-y-3">
                    {(rulesQuery.data?.rules ?? []).map((r) => (
                      <div key={r.id} className="rounded-lg border p-4" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                        <div className="flex items-center gap-2 text-[13.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                          <span className="font-mono text-[12px]" style={{ color: 'var(--text-muted)' }}>{r.code}</span>
                          <span>{r.current_text}</span>
                          {r.author_only === 1 && <SecretBadge />}
                        </div>
                        {r.exceptions.length > 0 && (
                          <div className="mt-2 space-y-1 border-t pt-2 text-[12.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                            {r.exceptions.map((ex) => (
                              <div key={ex.eventId}>例外（第 {ex.seq} 章）：{ex.valueText}</div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </div>
          </Tabs.Content>

          {/* 6. 时间线 */}
          <Tabs.Content value="timeline" className="min-h-0 flex-1 overflow-y-auto p-6 outline-none">
            <div className="mb-4 max-w-[820px]">
              {view === 'author' && !addEventOpen && (
                <button
                  type="button"
                  onClick={() => {
                    setAddEventSeq(effectiveAsOf);
                    setAddEventOpen(true);
                  }}
                  className="rounded-md border px-3 py-1.5 text-[12.5px] font-medium"
                  style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  + 手动补录前文事实
                </button>
              )}
              {view === 'author' && addEventOpen && (
                <div className="space-y-2.5 rounded-lg border p-4 text-[13px]" style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)' }}>
                  <div className="flex items-center gap-2">
                    <span style={{ color: 'var(--text-secondary)' }}>发生于第</span>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, maxSeq)}
                      value={addEventSeq}
                      onChange={(e) => setAddEventSeq(Math.max(0, Number(e.target.value) || 0))}
                      className="w-16 rounded border px-2 py-1 text-center tabular-nums"
                      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                    />
                    <span style={{ color: 'var(--text-muted)' }}>章（0 = 开书设定）</span>
                  </div>
                  <input
                    value={addEventSummary}
                    onChange={(e) => setAddEventSummary(e.target.value)}
                    placeholder="一句话记下这条事实（如：林凡在后山拜见了师叔周衡）"
                    className="w-full rounded border px-3 py-1.5"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                  />
                  <input
                    value={addEventQuote}
                    onChange={(e) => setAddEventQuote(e.target.value)}
                    placeholder="对应原文片段（选填）"
                    className="w-full rounded border px-3 py-1.5 text-[12.5px]"
                    style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
                  />
                  <div className="flex justify-end gap-2.5">
                    <button type="button" onClick={() => setAddEventOpen(false)} style={{ color: 'var(--text-muted)' }}>取消</button>
                    <button
                      type="button"
                      disabled={!addEventSummary.trim() || addLedgerMutation.isPending}
                      onClick={() => addLedgerMutation.mutate()}
                      className="rounded px-3.5 py-1 font-medium disabled:opacity-40"
                      style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                    >
                      写入故事记忆
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="max-w-[820px] divide-y rounded-lg border" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
              {(timelineQuery.data?.events ?? []).length === 0 ? (
                <div className="py-12 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
                  截至第 {effectiveAsOf} 章暂无时间线记录。
                </div>
              ) : (
                (timelineQuery.data?.events ?? []).map((ev) => (
                  <div key={ev.id} className="flex items-start justify-between gap-4 px-5 py-3.5 text-[13px]">
                    <button
                      type="button"
                      onClick={() =>
                        setInspectTarget({
                          title: `${ev.seq === 0 ? '开书设定' : `第 ${ev.seq} 章`} · 原文依据`,
                          seq: ev.seq,
                          para: ev.para,
                          quote: ev.quote,
                        })
                      }
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="tabular-nums font-medium" style={{ color: 'var(--accent)' }}>
                          {ev.seq === 0 ? '开书设定' : `第 ${ev.seq} 章`}
                        </span>
                        <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                          {ev.truthLabel}
                        </span>
                        {ev.timeMode !== 'present' && (
                          <span className="rounded px-1.5 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-muted)' }}>
                            {ev.timeMode === 'unreal' ? '非现实' : ev.timeMode === 'past' ? '回忆' : '未来'}
                          </span>
                        )}
                        {ev.authorOnly && <SecretBadge />}
                      </div>
                      <div className="mt-1" style={{ color: 'var(--text-primary)' }}>
                        {eventText(ev.seq,ev.summary,ev.truthLabel)}
                      </div>
                      {ev.quote && (
                        <div className="mt-0.5 truncate text-[12px]" style={{ color: 'var(--text-muted)' }}>
                          “{ev.quote}”
                        </div>
                      )}
                      {view === 'author' && ev.authorNote && (
                        <div className="mt-1 text-[12px]" style={{ color: 'var(--warning)' }}>
                          真相备注：{ev.authorNote}
                        </div>
                      )}
                    </button>
                    {view === 'author' && (
                      <button
                        type="button"
                        onClick={() => {
                          if (window.confirm('确定将这条变化标为“已替代”？原记录会留痕，不再影响当前状态。')) {
                            supersedeMutation.mutate(ev.id);
                          }
                        }}
                        className="shrink-0 text-[12px] hover:opacity-80"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        作废
                      </button>
                    )}
                  </div>
                ))
              )}
            </div>
          </Tabs.Content>

          {/* 7. Wiki */}
          <Tabs.Content value="wiki" className="flex min-h-0 flex-1 overflow-hidden outline-none">
            <div className="w-[240px] shrink-0 overflow-y-auto border-r p-3" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-chrome)' }}>
              <button
                type="button"
                onClick={() => rebuildWikiMutation.mutate()}
                disabled={!configured || rebuildWikiMutation.isPending || Boolean(wikiJobId)}
                title={configured ? '用 AI 按卷整理故事百科' : '请先在设置中心启用 AI 模型'}
                className="nw-btn-secondary mb-3 inline-flex w-full items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-[12px] disabled:opacity-45"
              >
                <RefreshCw size={12} strokeWidth={1.5} className={wikiJobId ? 'animate-spin' : ''} />
                {wikiJobId ? '正在更新百科…' : configured ? '更新故事百科' : '启用模型后可生成百科'}
              </button>
              {(wikiPagesQuery.data?.pages ?? []).map((p) => (
                <button
                  key={`${p.pageKind}-${p.pageKey}`}
                  type="button"
                  onClick={() => setSelectedWikiPage({ kind: p.pageKind, key: p.pageKey, title: p.title })}
                  className="mb-1 flex w-full items-center justify-between rounded px-2.5 py-2 text-left text-[13px]"
                  style={{
                    backgroundColor:
                      selectedWikiPage?.kind === p.pageKind && selectedWikiPage?.key === p.pageKey
                        ? 'var(--bg-elevated)'
                        : 'transparent',
                    color: 'var(--text-primary)',
                  }}
                >
                  <span className="truncate">{p.title}</span>
                  {p.hasStale && (
                    <AlertCircle size={12} style={{ color: 'var(--warning)' }} />
                  )}
                </button>
              ))}
              {(wikiPagesQuery.data?.pages ?? []).length === 0 && (
                <div className="px-2 py-4 text-[12px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  本卷说明尚未生成到这一章。
                </div>
              )}
            </div>
            <div className="min-w-0 flex-1 overflow-y-auto p-6">
              {!selectedWikiPage ? (
                <div className="py-12 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
                  本卷说明尚未生成到这一章。
                </div>
              ) : (
                <div className="max-w-[700px] space-y-5">
                  <h2 className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {selectedWikiPage.title}（{view === 'author' ? '作者版' : '写作版'}）
                  </h2>
                  {wikiDetailQuery.data?.notice && (
                    <div className="rounded border px-4 py-2.5 text-[13px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
                      {wikiDetailQuery.data.notice}
                    </div>
                  )}
                  {(wikiDetailQuery.data?.sections ?? []).map((sec) => (
                    <div key={sec.id} className="rounded-lg border p-5" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
                      <div className="mb-3 flex items-center justify-between text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                        <span>{sec.volumeTitle}（第 {sec.seqFrom}～{sec.seqTo} 章）</span>
                        {sec.isStale && <span style={{ color: 'var(--warning)' }}>待更新</span>}
                      </div>
                      <p className="reader-serif text-[16px] leading-[1.9]" style={{ color: 'var(--text-primary)' }}>
                        {sec.sentences.map((s, idx) => (
                          <span key={idx}>
                            {s.text}
                            {s.seqs.map((sq) => (
                              <button
                                key={sq}
                                type="button"
                                onClick={() =>
                                  setInspectTarget({
                                    title: `第 ${sq} 章依据`,
                                    seq: sq,
                                    para: null,
                                    quote: '',
                                  })
                                }
                                className="mx-0.5 font-sans text-[11.5px] tabular-nums hover:underline"
                                style={{ color: 'var(--accent)' }}
                              >
                                [{sq}]
                              </button>
                            ))}
                          </span>
                        ))}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </Tabs.Content>
        </Tabs.Root>
      </div>

      {/* 右侧原文溯源抽屉 */}
      <SourceDrawer
        bookId={bookId}
        asOf={effectiveAsOf}
        view={view}
        target={inspectTarget}
        onClose={() => setInspectTarget(null)}
        onJumpSeq={(seq, para, quote) =>
          setInspectTarget({
            title: seq === 0 ? '开书设定' : `第 ${seq} 章原文依据`,
            seq,
            para,
            quote,
            historyParams: inspectTarget?.historyParams,
          })
        }
      />

      {/* 合并实体对话框 */}
      {mergeSource && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4">
          <div
            className="w-full max-w-[440px] space-y-4 rounded-xl border p-6 shadow-lg"
            style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
          >
            <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              合并「{mergeSource.name}」到已有对象
            </h3>
            <p className="text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              合并不会改写账本历史，查询时自动归并；旧名称会变成目标对象的别名。
            </p>
            <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>合并到哪个对象？</span>
              <select
                value={mergeTargetId}
                onChange={(e) => setMergeTargetId(e.target.value)}
                className="w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              >
                <option value="">请选择目标…</option>
                {entities
                  .filter((e) => e.id !== mergeSource.id)
                  .map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.code} {e.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="flex items-start gap-2.5 text-[13px]">
              <input
                type="checkbox"
                checked={mergeSecret}
                onChange={(e) => setMergeSecret(e.target.checked)}
                className="mt-1"
              />
              <span style={{ color: 'var(--text-primary)' }}>
                读者现在<strong>还不知道</strong>他们是同一个人/物（勾选后将保密，并自动建立秘密命题）
              </span>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMergeSource(null)}
                className="rounded-md border px-3.5 py-1.5 text-[13px]"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                取消
              </button>
              <button
                type="button"
                disabled={!mergeTargetId || mergeMutation.isPending}
                onClick={() => mergeMutation.mutate()}
                className="rounded-md px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                确认合并
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
