import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExportPanel, UsagePanel } from '../components/BookTools';
import { PreferenceExamples } from '../components/PreferenceExamples';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';

interface BookSetupBrief {
  book: {
    id: string;
    title: string;
    settings: {
      targetChars: number;
      keyChapterVariants: number;
      sceneCountMin: number;
      sceneCountMax: number;
      forbiddenPhrases: string[];
      budgetLimit: number | null;
      writerPacketTokens: number;
    };
  };
}

interface PreferenceItem {
  id: string;
  rule: string;
  status: string;
  supportCount: number;
  readyToPrompt: boolean;
  examples?: unknown[];
}

export function BookSettingsPage({ bookId }: { bookId: string }) {
  const queryClient = useQueryClient();
  const navigate=useUiStore(s=>s.navigate);
  const pushToast = useUiStore((s) => s.pushToast);
  const [targetChars, setTargetChars] = useState(3000);
  const [keyChapterVariants, setKeyChapterVariants] = useState(1);
  const [sceneCountMax, setSceneCountMax] = useState(3);
  const [forbiddenText, setForbiddenText] = useState('');
  const [budgetLimit, setBudgetLimit] = useState('');
  const [packetTokens, setPacketTokens] = useState(24000);
  const [newRule, setNewRule] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const infoQuery = useQuery({
    queryKey: ['book-setup', bookId],
    queryFn: () => apiFetch<BookSetupBrief>(`/api/books/${encodeURIComponent(bookId)}/setup`),
  });
  const detailQuery = useQuery({
    queryKey: ['book-detail', bookId],
    queryFn: () => api.getBookDetail(bookId),
  });
  const prefsQuery = useQuery({
    queryKey: ['book-prefs', bookId],
    queryFn: () => apiFetch<{ preferences: PreferenceItem[]; activeCount: number }>(`/api/books/${encodeURIComponent(bookId)}/preferences`),
  });
  const samplesQuery = useQuery({
    queryKey: ['book-samples', bookId],
    queryFn: () => apiFetch<{ samples: Array<{ id: string; body: string; kind: string }> }>(`/api/books/${encodeURIComponent(bookId)}/samples`),
  });
  useEffect(() => {
    const s = infoQuery.data?.book.settings;
    if (!s) return;
    setTargetChars(s.targetChars);
    setKeyChapterVariants(s.keyChapterVariants ?? 1);
    setSceneCountMax(s.sceneCountMax ?? 3);
    setForbiddenText((s.forbiddenPhrases ?? []).join('\n'));
    setBudgetLimit(s.budgetLimit === null ? '' : String(s.budgetLimit));
    setPacketTokens(s.writerPacketTokens);
  }, [infoQuery.data?.book.id]);

  const saveMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          settings: {
            targetChars,
            keyChapterVariants,
            sceneCountMin: 1,
            sceneCountMax,
            forbiddenPhrases: forbiddenText.split('\n').map((s) => s.trim()).filter(Boolean),
            budgetLimit: budgetLimit.trim() ? Number(budgetLimit) : null,
            writerPacketTokens: packetTokens,
          },
        }),
      }),
    onSuccess: () => {
      setNotice('设置已保存。');
      pushToast('本书写作要求已保存', 'ok');
      void queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '保存失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const addRuleMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/preferences`, {
        method: 'POST',
        body: JSON.stringify({ rule: newRule.trim(), category: 'wording' }),
      }),
    onSuccess: () => {
      setNewRule('');
      pushToast('已记下这条写作习惯', 'ok');
      void queryClient.invalidateQueries({ queryKey: ['book-prefs', bookId] });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '添加失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const updatePrefMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'active' | 'rejected' | 'retired' }) =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/preferences/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      }),
    onSuccess: () => {
      pushToast('已更新写作习惯状态', 'ok');
      void queryClient.invalidateQueries({ queryKey: ['book-prefs', bookId] });
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '更新失败。', 'error'),
  });

  const deleteSampleMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/samples/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      pushToast('已移除该条文风样例', 'info');
      void queryClient.invalidateQueries({ queryKey: ['book-samples', bookId] });
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '删除失败。', 'error'),
  });

  const savedSettings = infoQuery.data?.book.settings;
  const settingsDirty = Boolean(
    savedSettings &&
      (targetChars !== savedSettings.targetChars ||
        keyChapterVariants !== (savedSettings.keyChapterVariants ?? 1) ||
        sceneCountMax !== (savedSettings.sceneCountMax ?? 3) ||
        forbiddenText !== (savedSettings.forbiddenPhrases ?? []).join('\n') ||
        budgetLimit !== (savedSettings.budgetLimit === null ? '' : String(savedSettings.budgetLimit))),
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's' && settingsDirty && !saveMutation.isPending) {
        e.preventDefault();
        saveMutation.mutate();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsDirty, saveMutation.isPending]);

  return (
    <div className="mx-auto max-w-[760px] px-8 py-9 space-y-10">
      <div className="border-b pb-4" style={{ borderColor: 'var(--border)' }}>
        <h1 className="text-[22px] font-semibold" style={{ color: 'var(--text-primary)' }}>
          {infoQuery.data?.book.title ?? '本书'} · 设置与导出
        </h1>
      </div>

      {notice && (
        <div className="border-l-2 py-1.5 pl-3 text-[13px]" style={{ borderColor: 'var(--accent)', color: 'var(--text-primary)' }}>
          {notice}
        </div>
      )}

      <ExportPanel key={bookId} bookId={bookId} chapters={detailQuery.data?.chapters??[]} />

      <div className="nk nk-row">
        <button className="ink" onClick={()=>navigate({page:'manuscript',bookId,tab:'publish'})}>Word 与概要交稿</button>
        <button onClick={()=>navigate({page:'manuscript',bookId,tab:'summaries'})}>章节概要总览</button>
        <button onClick={()=>navigate({page:'manuscript',bookId,tab:'append'})}>追加文件</button>
      </div>

      {/* 基本写作设置 */}
      <section className="space-y-4 border-t pt-7" style={{ borderColor: 'var(--border)' }}>
        <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>写作要求</h2>
        <div className="grid grid-cols-2 gap-4">
          <label className="block space-y-1 text-[13px]">
            <span style={{ color: 'var(--text-secondary)' }}>默认每章目标字数</span>
            <input type="number" value={targetChars} onChange={(e) => setTargetChars(Number(e.target.value) || 3000)} className="w-full rounded-md border px-3 py-2 text-[14px] tabular-nums" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
          </label>
          <label className="block space-y-1 text-[13px]">
            <span style={{ color: 'var(--text-secondary)' }}>单书费用提醒上限（需在「设置中心 → 角色分工」填单价）</span>
            <input value={budgetLimit} onChange={(e) => setBudgetLimit(e.target.value)} placeholder="留空表示不限制" className="w-full rounded-md border px-3 py-2 text-[14px] tabular-nums" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
          </label>
          <label className="block space-y-1 text-[13px]">
            <span style={{ color: 'var(--text-secondary)' }}>关键章生成稿数（默认 1 稿最快，选 2 稿会写两遍供挑选）</span>
            <select
              value={keyChapterVariants}
              onChange={(e) => setKeyChapterVariants(Number(e.target.value) || 1)}
              className="w-full rounded-md border px-3 py-2 text-[14px]"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
            >
              <option value={1}>1 稿（推荐 · 直接出稿更快）</option>
              <option value={2}>2 稿（关键章双稿对比，耗时翻倍）</option>
              <option value={3}>3 稿（关键章三稿对比，耗时 3 倍）</option>
            </select>
          </label>
          <label className="block space-y-1 text-[13px]">
            <span style={{ color: 'var(--text-secondary)' }}>每章最多拆场数（场次越少，叙事越连贯）</span>
            <select
              value={sceneCountMax}
              onChange={(e) => setSceneCountMax(Number(e.target.value) || 3)}
              className="w-full rounded-md border px-3 py-2 text-[14px]"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
            >
              <option value={2}>最多 2 场（长镜头连贯推进，推荐）</option>
              <option value={3}>最多 3 场（均衡节奏）</option>
              <option value={4}>最多 4 场（多线切换）</option>
              <option value={5}>最多 5 场（快切群像）</option>
            </select>
          </label>
        </div>
        <label className="block space-y-1 text-[13px]">
          <span style={{ color: 'var(--text-secondary)' }}>本书禁用词（每行一个，写完自动检查）</span>
          <textarea value={forbiddenText} onChange={(e) => setForbiddenText(e.target.value)} rows={3} placeholder="比如：五味杂陈" className="w-full rounded-md border px-3 py-2 text-[14px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }} />
        </label>
        <div className="flex items-center justify-end gap-3">
          {settingsDirty && (
            <span className="text-[12.5px] font-medium" style={{ color: 'var(--warning)' }}>
              有未保存改动（⌘S 可直接保存）
            </span>
          )}
          <button
            type="button"
            disabled={saveMutation.isPending || !settingsDirty}
            onClick={() => saveMutation.mutate()}
            className="nw-btn-primary inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {saveMutation.isPending && <Loader2 size={13} className="animate-spin" />}
            {settingsDirty ? '保存写作要求' : '已保存'}
          </button>
        </div>
      </section>

      {/* 写作习惯规则（偏好学习） */}
      <section className="space-y-3 border-t pt-7" style={{ borderColor: 'var(--border)' }}>
        <div className="flex items-center justify-between">
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
            你的写作习惯（{prefsQuery.data?.activeCount ?? 0} / 20）
          </h2>
        </div>
        <div className="flex gap-2">
          <input
            value={newRule}
            onChange={(e) => setNewRule(e.target.value)}
            placeholder="例如：少用“不禁”，直接写人物动作"
            className="flex-1 rounded-md border px-3 py-1.5 text-[13px]"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            disabled={!newRule.trim()}
            onClick={() => addRuleMutation.mutate()}
            className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-[13px] disabled:opacity-40"
            style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
          >
            <Plus size={14} /> 添加
          </button>
        </div>
        <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
          {(prefsQuery.data?.preferences ?? []).map((p) => (
            <div key={p.id} className="flex items-start justify-between gap-3 py-2.5 text-[13px]">
              <div className="min-w-0">
                <span style={{ color: 'var(--text-primary)' }}>{p.rule}</span>
                {p.readyToPrompt && (
                  <span className="ml-2 text-[11.5px]" style={{ color: 'var(--warning)' }}>
                    在 {p.supportCount} 章改稿里都出现过，要记为习惯吗？
                  </span>
                )}
                <PreferenceExamples samples={p.examples}/>
              </div>
              <div className="flex shrink-0 gap-3 text-[12px]">
                {p.status === 'candidate' && (
                  <>
                    <button type="button" onClick={() => updatePrefMutation.mutate({ id: p.id, status: 'active' })} style={{ color: 'var(--success)' }}>采用</button>
                    <button type="button" onClick={() => updatePrefMutation.mutate({ id: p.id, status: 'rejected' })} style={{ color: 'var(--danger)' }}>不要</button>
                  </>
                )}
                {p.status === 'active' && (
                  <button type="button" onClick={() => updatePrefMutation.mutate({ id: p.id, status: 'retired' })} style={{ color: 'var(--text-muted)' }}>停用</button>
                )}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* 文风样例 */}
      {(samplesQuery.data?.samples.length ?? 0) > 0 && (
        <section className="space-y-3 border-t pt-7" style={{ borderColor: 'var(--border)' }}>
          <h2 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>收藏的文风样例</h2>
          <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
            {samplesQuery.data!.samples.map((s) => (
              <div key={s.id} className="flex items-start justify-between gap-4 py-3 text-[13px]">
                <p className="leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{s.body}</p>
                <button type="button" onClick={() => deleteSampleMutation.mutate(s.id)} style={{ color: 'var(--text-muted)' }}>
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <UsagePanel key={bookId+"-usage"} bookId={bookId}/>
    </div>
  );
}
