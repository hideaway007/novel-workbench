import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowDown,
  ArrowRight,
  ArrowUp,
  Lock,
  Plus,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useState } from 'react';
import { apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';

interface OutlineChapter {
  id: string;
  seq: number;
  title: string;
  beat: string;
  isKey: boolean;
  target_chars: number;
  status: string;
  locked: boolean;
  titleLocked: boolean;
  beatLocked: boolean;
  published_at: string | null;
}

interface OutlineTree {
  book: {
    id: string;
    title: string;
    genre: string;
    synopsis: string;
    setupStep: string;
    hasStartedWriting: boolean;
  };
  volumes: Array<{
    id: string;
    idx: number;
    title: string;
    goal: string;
    units: Array<{
      id: string;
      idx: number;
      title: string;
      goal: string;
      est_chapters: number;
      chapters: OutlineChapter[];
    }>;
  }>;
  canUndo: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  planned: '待写',
  outline_ready: '挑细纲',
  outline_confirmed: '准备动笔',
  questions_pending: '待答疑问',
  ready_to_write: '可写正文',
  in_review: '改稿中',
  finalized: '整理记忆中',
  facts_review: '核对变化',
  committed: '已完成',
};

export function OutlinePage({ bookId }: { bookId: string }) {
  const queryClient = useQueryClient();
  const navigate = useUiStore((s) => s.navigate);
  const pushToast = useUiStore((s) => s.pushToast);
  const [selected, setSelected] = useState<{ kind: 'volume' | 'unit' | 'chapter'; id: string } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const outlineQuery = useQuery({
    queryKey: ['book-outline', bookId],
    queryFn: () => apiFetch<OutlineTree>(`/api/books/${encodeURIComponent(bookId)}/outline`),
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ['book-outline', bookId] });

  const undoMutation = useMutation({
    mutationFn: () => apiFetch(`/api/books/${encodeURIComponent(bookId)}/undo`, { method: 'POST' }),
    onSuccess: () => {
      refresh();
      setNotice('已撤销上一次修改。');
      pushToast('已撤销上一次大纲改动', 'info');
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '撤销失败。', 'error'),
  });

  const addVolumeMutation = useMutation({
    mutationFn: () =>
      apiFetch<{ volume: { id: string } }>(`/api/volumes`, {
        method: 'POST',
        body: JSON.stringify({ bookId, title: '新卷' }),
      }),
    onSuccess: (res) => {
      refresh();
      if (res?.volume?.id) setSelected({ kind: 'volume', id: res.volume.id });
      pushToast('已新增一卷', 'ok');
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '新增失败。', 'error'),
  });

  const addUnitMutation = useMutation({
    mutationFn: (volumeId: string) =>
      apiFetch<{ unit: { id: string } }>(`/api/units`, {
        method: 'POST',
        body: JSON.stringify({ volumeId, title: '新单元' }),
      }),
    onSuccess: (res) => {
      refresh();
      if (res?.unit?.id) setSelected({ kind: 'unit', id: res.unit.id });
      pushToast('已新增剧情单元', 'ok');
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '新增单元失败。', 'error'),
  });

  const addChapterMutation = useMutation({
    mutationFn: (unitId: string) =>
      apiFetch<{ chapter: { id: string } }>(`/api/chapters`, {
        method: 'POST',
        body: JSON.stringify({ unitId, title: '新章节' }),
      }),
    onSuccess: (res) => {
      refresh();
      if (res?.chapter?.id) setSelected({ kind: 'chapter', id: res.chapter.id });
      pushToast('已新增一章，可在右侧填写章名与看点', 'ok');
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '新增章节失败。', 'error'),
  });

  const reorderMutation = useMutation({
    mutationFn: (chapterIds: string[]) =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/chapters/reorder`, {
        method: 'POST',
        body: JSON.stringify({ chapterIds }),
      }),
    onSuccess: () => {
      refresh();
      pushToast('已调整章节顺序', 'ok');
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '调序失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const deleteChapterMutation = useMutation({
    mutationFn: (chapterId: string) => apiFetch(`/api/chapters/${encodeURIComponent(chapterId)}`, { method: 'DELETE' }),
    onSuccess: () => {
      setSelected(null);
      refresh();
      pushToast('已删除该待写章节', 'info');
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '删除失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const saveChapterMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch(`/api/chapters/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      refresh();
      setNotice('已保存修改。');
      pushToast('章节设置已保存', 'ok');
    },
    onError: (err) => {
      refresh();
      pushToast(err instanceof Error ? err.message : '保存失败。', 'error');
    },
  });

  const saveUnitMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch(`/api/units/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      refresh();
      setNotice('已保存修改。');
      pushToast('单元信息已保存', 'ok');
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '保存失败。', 'error'),
  });

  const saveVolumeMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Record<string, unknown> }) =>
      apiFetch(`/api/volumes/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    onSuccess: () => {
      refresh();
      setNotice('已保存修改。');
      pushToast('分卷信息已保存', 'ok');
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '保存失败。', 'error'),
  });

  if (outlineQuery.isLoading) {
    return <div className="p-12 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>正在加载大纲…</div>;
  }

  if (outlineQuery.isError || !outlineQuery.data) {
    return <div className="p-12 text-center text-[13.5px]" style={{ color: 'var(--danger)' }}>加载大纲失败，请刷新重试。</div>;
  }

  const data = outlineQuery.data;
  const allChapters = data.volumes.flatMap((v) => v.units.flatMap((u) => u.chapters));
  const nextWritable = allChapters.find((c) => c.status !== 'committed') ?? allChapters[0];

  const moveChapter = (chapterId: string, dir: -1 | 1) => {
    const ids = allChapters.map((c) => c.id);
    const idx = ids.indexOf(chapterId);
    const target = idx + dir;
    if (idx < 0 || target < 0 || target >= ids.length) return;
    [ids[idx], ids[target]] = [ids[target]!, ids[idx]!];
    reorderMutation.mutate(ids);
  };

  let activeChapter: OutlineChapter | undefined;
  let activeUnit: OutlineTree['volumes'][number]['units'][number] | undefined;
  let activeVolume: OutlineTree['volumes'][number] | undefined;
  if (selected?.kind === 'chapter') {
    activeChapter = allChapters.find((c) => c.id === selected.id);
  } else if (selected?.kind === 'unit') {
    activeUnit = data.volumes.flatMap((v) => v.units).find((u) => u.id === selected.id);
  } else if (selected?.kind === 'volume') {
    activeVolume = data.volumes.find((v) => v.id === selected.id);
  }

  return (
    <div className="ws-outline flex h-full min-h-0 flex-col">
      {/* 顶栏 */}
      <div className="ws-outline-top flex shrink-0 flex-wrap gap-3 items-center justify-between border-b px-7 py-4" style={{ borderColor: 'var(--border)' }}>
        <div>
          <h1 className="text-[19px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            {data.book.title} · 大纲
          </h1>
          <p className="mt-0.5 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
            按卷、单元、章整理。已经开始写的章节自动锁定顺序，避免乱了章号。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {data.canUndo && (
            <button
              type="button"
              onClick={() => undoMutation.mutate()}
              className="inline-flex items-center gap-1 text-[13px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Undo2 size={14} />
              撤销
            </button>
          )}
          {nextWritable && (
            <button
              type="button"
              onClick={() => navigate({ page: 'writing', bookId, seq: nextWritable.seq })}
              className="inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-[13px] font-medium"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              去写第 {nextWritable.seq} 章
              <ArrowRight size={14} />
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="border-b px-7 py-2 text-[12.5px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}>
          {notice}
        </div>
      )}

      {/* 左树 + 右编辑区（无多层框套框） */}
      <div className="flex min-h-0 flex-1">
        <div className="ws-tree w-[340px] shrink-0 overflow-y-auto border-r px-4 py-4" style={{ borderColor: 'var(--border)' }}>
          <div className="mb-3 flex items-center justify-between px-1">
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>目录结构</span>
            <button
              type="button"
              onClick={() => addVolumeMutation.mutate()}
              className="inline-flex items-center gap-1 text-[12px]"
              style={{ color: 'var(--text-secondary)' }}
            >
              <Plus size={13} />
              新增一卷
            </button>
          </div>

          {data.volumes.length === 0 ? (
            <div className="py-10 text-center text-[13px]" style={{ color: 'var(--text-muted)' }}>
              还没有章节。
              <button
                type="button"
                onClick={() => navigate({ page: 'setup', bookId })}
                className="ml-1 underline"
                style={{ color: 'var(--accent)' }}
              >
                去开书向导排大纲
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              {data.volumes.map((v) => (
                <div key={v.id} className="space-y-1.5">
                  <div className="flex items-center justify-between px-1">
                    <button
                      type="button"
                      onClick={() => setSelected({ kind: 'volume', id: v.id })}
                      className="text-left text-[13.5px] font-semibold"
                      style={{ color: selected?.id === v.id ? 'var(--accent)' : 'var(--text-primary)' }}
                    >
                      {v.title}
                    </button>
                    <button
                      type="button"
                      title="新增单元"
                      onClick={() => addUnitMutation.mutate(v.id)}
                      className="p-0.5 hover:opacity-70"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <Plus size={13} />
                    </button>
                  </div>

                  {v.units.map((u) => (
                    <div key={u.id} className="pl-3 space-y-1">
                      <div className="flex items-center justify-between px-1">
                        <button
                          type="button"
                          onClick={() => setSelected({ kind: 'unit', id: u.id })}
                          className="text-left text-[13px] font-medium"
                          style={{ color: selected?.id === u.id ? 'var(--accent)' : 'var(--text-secondary)' }}
                        >
                          {u.title}
                        </button>
                        <button
                          type="button"
                          title="新增章节"
                          onClick={() => addChapterMutation.mutate(u.id)}
                          className="p-0.5 hover:opacity-70"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          <Plus size={12} />
                        </button>
                      </div>

                      <div className="space-y-0.5 pl-2">
                        {u.chapters.map((ch) => (
                          <div
                            key={ch.id}
                            className="flex items-center justify-between rounded px-2 py-1.5 text-[13px]"
                            style={{
                              backgroundColor: selected?.id === ch.id ? 'var(--bg-hover)' : 'transparent',
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => setSelected({ kind: 'chapter', id: ch.id })}
                              className="min-w-0 flex-1 truncate text-left"
                              style={{ color: 'var(--text-primary)' }}
                            >
                              <span className="tabular-nums mr-1.5" style={{ color: 'var(--text-muted)' }}>{ch.seq}</span>
                              {ch.title || '未命名'}
                            </button>
                            <div className="flex shrink-0 items-center gap-1.5">
                              {ch.locked && <Lock size={11} style={{ color: 'var(--text-muted)' }} aria-label="顺序已锁定" />}
                              <span className="text-[11px]" style={{ color: ch.status === 'committed' ? 'var(--success)' : 'var(--text-muted)' }}>
                                {STATUS_LABEL[ch.status] ?? ch.status}
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 右侧简洁编辑表单 */}
        <div className="flex-1 overflow-y-auto px-10 py-8">
          {!selected ? (
            <div className="py-20 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
              在左侧点选一卷、一个单元或一章，即可修改内容。
            </div>
          ) : activeChapter ? (
            <ChapterEditorForm
              key={activeChapter.id}
              chapter={activeChapter}
              canMoveUp={
                !activeChapter.locked &&
                allChapters.findIndex((c) => c.id === activeChapter!.id) > 0 &&
                !allChapters[allChapters.findIndex((c) => c.id === activeChapter!.id) - 1]?.locked
              }
              canMoveDown={
                !activeChapter.locked &&
                allChapters.findIndex((c) => c.id === activeChapter!.id) < allChapters.length - 1
              }
              saving={saveChapterMutation.isPending}
              onSave={(patch) => saveChapterMutation.mutate({ id: activeChapter!.id, patch })}
              onMoveUp={() => moveChapter(activeChapter!.id, -1)}
              onMoveDown={() => moveChapter(activeChapter!.id, 1)}
              onDelete={() => deleteChapterMutation.mutate(activeChapter!.id)}
              onOpenWrite={() => navigate({ page: 'writing', bookId, seq: activeChapter!.seq })}
            />
          ) : activeUnit ? (
            <SimpleEditForm
              key={activeUnit.id}
              heading="编辑单元"
              title={activeUnit.title}
              descLabel="本单元目标"
              desc={activeUnit.goal}
              onSave={(t, g) => saveUnitMutation.mutate({ id: activeUnit!.id, patch: { title: t, goal: g } })}
            />
          ) : activeVolume ? (
            <SimpleEditForm
              key={activeVolume.id}
              heading="编辑卷"
              title={activeVolume.title}
              descLabel="本卷目标"
              desc={activeVolume.goal}
              onSave={(t, g) => saveVolumeMutation.mutate({ id: activeVolume!.id, patch: { title: t, goal: g } })}
            />
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ChapterEditorForm({
  chapter,
  canMoveUp,
  canMoveDown,
  saving,
  onSave,
  onMoveUp,
  onMoveDown,
  onDelete,
  onOpenWrite,
}: {
  chapter: OutlineChapter;
  canMoveUp: boolean;
  canMoveDown: boolean;
  saving: boolean;
  onSave: (patch: Record<string, unknown>) => void;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onDelete: () => void;
  onOpenWrite: () => void;
}) {
  const [title, setTitle] = useState(chapter.title);
  const [beat, setBeat] = useState(chapter.beat);
  const [targetChars, setTargetChars] = useState(chapter.target_chars);
  const [isKey, setIsKey] = useState(chapter.isKey);
  const patch = {
    ...(!chapter.titleLocked && title !== chapter.title && { title }),
    ...(!chapter.beatLocked && beat !== chapter.beat && { beat }),
    ...(targetChars !== chapter.target_chars && { targetChars }),
    ...(isKey !== chapter.isKey && { isKey }),
  };

  return (
    <div className="max-w-[560px] space-y-5">
      <div className="flex items-center justify-between border-b pb-4" style={{ borderColor: 'var(--border)' }}>
        <h2 className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          第 {chapter.seq} 章
        </h2>
        <button
          type="button"
          onClick={onOpenWrite}
          className="inline-flex items-center gap-1 rounded-md px-3.5 py-1.5 text-[13px] font-medium"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          去写作台
          <ArrowRight size={13} />
        </button>
      </div>

      {chapter.beatLocked && (
        <p className="flex items-center gap-1.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
          <Lock size={13} />
          {chapter.titleLocked
            ? `本章已${chapter.published_at ? '发布' : '定稿'}，章名和节拍已锁定。`
            : '本章已进入细纲阶段，节拍已锁定。仍可修改章名。'}
        </p>
      )}
      <label className="block space-y-1.5 text-[13px]">
        <span style={{ color: 'var(--text-secondary)' }}>章节名</span>
        <input disabled={chapter.titleLocked} value={chapter.titleLocked ? chapter.title : title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded-md border px-3 py-2 text-[14px] disabled:opacity-65" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
      </label>

      <label className="block space-y-1.5 text-[13px]">
        <span style={{ color: 'var(--text-secondary)' }}>这一章发生什么（一句话看点）</span>
        <textarea disabled={chapter.beatLocked} value={chapter.beatLocked ? chapter.beat : beat} onChange={(e) => setBeat(e.target.value)} rows={3} className="w-full rounded-md border px-3 py-2 text-[14px] disabled:opacity-65" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
      </label>

      <div className="flex items-center gap-6">
        <label className="space-y-1 text-[13px]">
          <span className="block" style={{ color: 'var(--text-secondary)' }}>目标字数</span>
          <input type="number" min={500} max={20000} value={targetChars} onChange={(e) => setTargetChars(Number(e.target.value) || 3000)} className="w-32 rounded-md border px-3 py-1.5 text-[14px] tabular-nums" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
        </label>
        <label className="mt-5 flex items-center gap-2 text-[13px]" style={{ color: 'var(--text-primary)' }}>
          <input type="checkbox" checked={isKey} onChange={(e) => setIsKey(e.target.checked)} />
          设为关键章（可生成多稿对比）
        </label>
      </div>

      <div className="flex items-center justify-between border-t pt-5" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center gap-3 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
          <button type="button" disabled={!canMoveUp} onClick={onMoveUp} className="nw-btn-ghost inline-flex items-center gap-1 rounded px-2 py-1 disabled:opacity-35">
            <ArrowUp size={14} /> 上移
          </button>
          <button type="button" disabled={!canMoveDown} onClick={onMoveDown} className="nw-btn-ghost inline-flex items-center gap-1 rounded px-2 py-1 disabled:opacity-35">
            <ArrowDown size={14} /> 下移
          </button>
          <button type="button" disabled={chapter.locked} onClick={onDelete} className="nw-btn-ghost inline-flex items-center gap-1 rounded px-2 py-1 disabled:opacity-35" style={{ color: 'var(--danger)' }}>
            <Trash2 size={14} /> 删除
          </button>
        </div>
        <button
          type="button"
          disabled={saving || !Object.keys(patch).length}
          onClick={() => onSave(patch)}
          className="nw-btn-secondary rounded-md px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
        >
          {saving ? '保存中…' : '保存修改'}
        </button>
      </div>
    </div>
  );
}

function SimpleEditForm({
  heading,
  title: initTitle,
  descLabel,
  desc: initDesc,
  onSave,
}: {
  heading: string;
  title: string;
  descLabel: string;
  desc: string;
  onSave: (title: string, desc: string) => void;
}) {
  const [title, setTitle] = useState(initTitle);
  const [desc, setDesc] = useState(initDesc);

  return (
    <div className="max-w-[560px] space-y-5">
      <h2 className="border-b pb-4 text-[18px] font-semibold" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
        {heading}
      </h2>
      <label className="block space-y-1.5 text-[13px]">
        <span style={{ color: 'var(--text-secondary)' }}>标题</span>
        <input value={title} onChange={(e) => setTitle(e.target.value)} className="w-full rounded-md border px-3 py-2 text-[14px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
      </label>
      <label className="block space-y-1.5 text-[13px]">
        <span style={{ color: 'var(--text-secondary)' }}>{descLabel}</span>
        <textarea value={desc} onChange={(e) => setDesc(e.target.value)} rows={4} className="w-full rounded-md border px-3 py-2 text-[14px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
      </label>
      <div className="flex justify-end pt-2">
        <button
          type="button"
          onClick={() => onSave(title, desc)}
          className="rounded-md border px-4 py-1.5 text-[13px] font-medium"
          style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          保存修改
        </button>
      </div>
    </div>
  );
}
