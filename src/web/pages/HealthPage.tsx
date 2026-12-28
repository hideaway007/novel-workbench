import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {FindingsLinks,type ReviewItem} from '../lab/Continuity';
import { Activity, Check, Loader2 } from 'lucide-react';
import { useState } from 'react';
import { apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';

interface HealthReport {
  id: string;
  scope: 'unit' | 'volume';
  seqFrom: number;
  seqTo: number;
  metrics: {
    chapterCount?: number;
    maxPayoffGap?: number;
    threadsPlanted?: number;
    threadsResolved?: number;
    overdueThreads?: Array<{ code: string; title: string; dueToSeq: number }>;
    staleThreads?: Array<{ code: string; title: string; lastSeq: number }>;
    consecutiveRepeats?: Array<{ field: string; value: string; seqFrom: number; seqTo: number }>;
    topPhrases?: Array<{ text: string; count: number }>;
    totalChecked?: number;
    accurateCount?: number;
    accuracyPct?: number;
  };
  audit: {
    suggestions?: Array<{ text: string }>;
    repeatedTropes?: Array<{ trope: string; seqs: number[]; note: string }>;
    voiceReport?: { skipped: boolean; reason: string; results: Array<{ name: string; samples: number; accuracy: number | null; insufficient: boolean }> };
    notes?: string;
    samples?:ReviewItem[];
  };
  createdAt: string;
}

interface OutlineMini {
  volumes: Array<{
    id: string;
    title: string;
    units: Array<{ id: string; title: string }>;
  }>;
}

function UnitMetrics({ metrics }: { metrics: HealthReport['metrics'] }) {
  const { chapterCount, maxPayoffGap, threadsPlanted, threadsResolved, overdueThreads } = metrics;
  const overdue = Array.isArray(overdueThreads) ? overdueThreads.length : undefined;
  const partial = [maxPayoffGap, threadsPlanted, threadsResolved, overdue].some((n) => n == null);
  return (
    <div className="space-y-2 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
      <div className="grid grid-cols-3 gap-4">
        <div>最长爽点间隔：<strong className="tabular-nums" style={{ color: 'var(--text-primary)' }}>
          {maxPayoffGap == null ? '未记录' : chapterCount === 0 ? '样本不足' : maxPayoffGap + ' 章'}
        </strong></div>
        <div>埋下 / 收回伏笔：<strong className="tabular-nums" style={{ color: 'var(--text-primary)' }}>
          {threadsPlanted ?? '未记录'} / {threadsResolved ?? '未记录'}
        </strong></div>
        <div>逾期未收伏笔：<strong className="tabular-nums" style={{ color: overdue ? 'var(--warning)' : 'var(--text-primary)' }}>
          {overdue ?? '未记录'}
        </strong></div>
      </div>
      {partial && <p style={{ color: 'var(--text-muted)' }}>这份报告没有保存全部指标。“未记录”表示没有数据，不能据此判断是否存在问题。</p>}
    </div>
  );
}

function VolumeApproval({ report }: { report: HealthReport }) {
  const { accuracyPct, totalChecked, accurateCount } = report.metrics;
  const samples = report.audit.samples;
  const total = totalChecked ?? samples?.length;
  const accepted = accurateCount ?? samples?.filter((item) => item.ok).length;
  const hasCounts = total != null && total > 0 && accepted != null;
  const rate = hasCounts ? Math.round(accepted * 100 / total) : accuracyPct;
  return (
    <span className="text-[13px] font-medium tabular-nums" style={{ color: 'var(--text-secondary)' }}>
      抽查认可率 {rate == null || total === 0 ? '未记录' : rate + '%'}
      {hasCounts && ' · ' + accepted + '/' + total + ' 条已认可'}
    </span>
  );
}

export function HealthPage({ bookId }: { bookId: string }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [notice, setNotice] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJobLabel, setActiveJobLabel] = useState<string>('');
  const [reviewSample, setReviewSample] = useState<{
    volumeId: string;
    title: string;
    seqFrom: number;
    seqTo: number;
    items: ReviewItem[];
  } | null>(null);

  const outlineQuery = useQuery({
    queryKey: ['book-outline', bookId],
    queryFn: () => apiFetch<OutlineMini>(`/api/books/${encodeURIComponent(bookId)}/outline`),
  });

  const healthQuery = useQuery({
    queryKey: ['book-health', bookId],
    queryFn: () => apiFetch<{ reports: HealthReport[] }>(`/api/books/${encodeURIComponent(bookId)}/health`),
  });

  // 真实轮询体检后台任务直到完成或失败，彻底告别假 1.5s setTimeout
  useQuery({
    queryKey: ['health-job', activeJobId],
    enabled: Boolean(activeJobId),
    refetchInterval: 500,
    queryFn: async () => {
      const res = await apiFetch<{
        job: { status: string; progress?: { label?: string }; errorMessage: string | null };
      }>(`/api/jobs/${encodeURIComponent(activeJobId!)}`);
      if (res.job.progress?.label) setActiveJobLabel(res.job.progress.label);
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(res.job.status)) {
        setActiveJobId(null);
        setActiveJobLabel('');
        await queryClient.refetchQueries({ queryKey: ['book-health', bookId] });
        if (res.job.status === 'succeeded') {
          setNotice('本单元节奏与伏笔体检已完成！');
          pushToast('节奏体检完成，报告已更新', 'ok');
        } else {
          const msg = res.job.errorMessage || '体检未完成，请确认该单元已有已入库章节且模型已连通。';
          setNotice(msg);
          pushToast(msg, 'error');
        }
      }
      return res;
    },
  });

  const runHealthMutation = useMutation({
    mutationFn: (unitId: string) =>
      apiFetch<{ jobId: string }>(`/api/units/${encodeURIComponent(unitId)}/health`, { method: 'POST' }),
    onSuccess: (res) => {
      setNotice(null);
      setActiveJobId(res.jobId);
      setActiveJobLabel('正在统计爽点间隔、逾期伏笔与对白辨识度…');
      pushToast('已开始体检，请稍候几秒…', 'info');
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '启动体检失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const loadSampleMutation = useMutation({
    mutationFn: async (vol: { id: string; title: string }) => {
      const res = await apiFetch<{
        seqFrom: number;
        seqTo: number;
        randomEvents: Array<{ id: string; seq: number; summary: string;quote?:string;para?:number|null }>;
        coreStates: Array<{ id: string; entityName: string; summary: string;seq?:number;quote?:string;para?:number|null }>;
      }>(`/api/volumes/${encodeURIComponent(vol.id)}/review-sample`);
      return { vol, res };
    },
    onSuccess: ({ vol, res }) => {
      const items = [
        ...res.randomEvents.map((e) => ({ id: e.id, seq:e.seq,para:e.para,quote:e.quote, label: `第 ${e.seq} 章：${e.summary}`, ok: true })),
        ...res.coreStates.map((s) => ({ id: `st:${s.id}`,seq:s.seq,name:s.entityName,para:s.para,quote:s.quote, label: `核心人物 ${s.entityName}：${s.summary}`, ok: true })),
      ];
      setReviewSample({ volumeId: vol.id, title: vol.title, seqFrom: res.seqFrom, seqTo: res.seqTo, items });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : '读取抽查内容失败。';
      setNotice(msg);
      pushToast(msg, 'error');
    },
  });

  const submitVolumeReview = useMutation({
    mutationFn: () => {
      if (!reviewSample) throw new Error('无抽查数据');
      const totalChecked = Math.max(1, reviewSample.items.length);
      const accurateCount = reviewSample.items.filter((i) => i.ok).length;
      return apiFetch<{ accuracyPct: number }>(`/api/volumes/${encodeURIComponent(reviewSample.volumeId)}/review-submit`, {
        method: 'POST',
        body: JSON.stringify({
          seqFrom: reviewSample.seqFrom,
          seqTo: reviewSample.seqTo,
          totalChecked,
          accurateCount,
          samples: reviewSample.items,
          notes: '',
        }),
      });
    },
    onSuccess: (res) => {
      setReviewSample(null);
      setNotice(`本卷抽查完成，抽查认可率 ${res.accuracyPct}%，仅按本次勾选结果统计。`);
      pushToast('本卷抽查已保存', 'ok');
      void queryClient.invalidateQueries({ queryKey: ['book-health', bookId] });
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '提交失败。', 'error'),
  });

  const units = outlineQuery.data?.volumes.flatMap((v) => v.units) ?? [];
  const volumes = outlineQuery.data?.volumes ?? [];
  const reports = (healthQuery.data?.reports ?? []).map((r) => ({ ...r, metrics: r.metrics ?? {}, audit: r.audit ?? {} }));

  return (
    <div className="mx-auto max-w-[820px] px-8 py-9 space-y-8">
      <div className="flex items-end justify-between border-b pb-4" style={{ borderColor: 'var(--border)' }}>
        <div>
          <h1 className="text-[22px] font-semibold" style={{ color: 'var(--text-primary)' }}>节奏与伏笔体检</h1>
          <p className="mt-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
            定期看看有没有漏掉的伏笔、重复的套路，或者哪个人物说话不够鲜明。
          </p>
        </div>
        {units[0] && (
          <button
            type="button"
            disabled={runHealthMutation.isPending || Boolean(activeJobId)}
            onClick={() => runHealthMutation.mutate(units[units.length - 1]!.id)}
            className="nw-btn-primary inline-flex items-center gap-1.5 rounded-lg px-4 py-1.5 text-[13px] font-medium disabled:opacity-50"
          >
            {runHealthMutation.isPending || activeJobId ? <Loader2 size={14} className="animate-spin" /> : <Activity size={14} />}
            {activeJobId ? '体检进行中…' : '体检最近单元'}
          </button>
        )}
      </div>

      {activeJobId && (
        <div className="nw-fade-in overflow-hidden rounded-xl border" style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--accent-soft)' }}>
          <div className="nw-shimmer-track h-1 w-full" />
          <div className="flex items-center gap-2.5 px-4 py-3 text-[13px]" style={{ color: 'var(--text-primary)' }}>
            <Loader2 size={14} className="animate-spin" style={{ color: 'var(--accent)' }} />
            <span>{activeJobLabel || '正在执行体检…'}</span>
          </div>
        </div>
      )}

      {notice && (
        <div className="border-l-2 py-1.5 pl-3 text-[13px]" style={{ borderColor: 'var(--accent)', color: 'var(--text-primary)' }}>
          {notice}
        </div>
      )}

      {volumes.length > 0 && (
        <div className="flex flex-wrap items-center gap-2.5 text-[13px]">
          <span style={{ color: 'var(--text-muted)' }}>卷末核对抽查：</span>
          {volumes.map((v) => (
            <button
              key={v.id}
              type="button"
              disabled={loadSampleMutation.isPending}
              onClick={() => loadSampleMutation.mutate(v)}
              className="nw-btn-secondary rounded-md px-3 py-1 text-[12.5px] disabled:opacity-50"
            >
              抽查《{v.title}》
            </button>
          ))}
        </div>
      )}

      {reviewSample && (
        <section className="space-y-3 border-y py-5" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] font-semibold">卷末抽查 · {reviewSample.title}</h2>
            <button type="button" onClick={() => setReviewSample(null)} className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>关闭</button>
          </div>
          {reviewSample.items.length === 0 ? (
            <div className="text-[13px]" style={{ color: 'var(--text-muted)' }}>这一卷还没有已入库的记忆可抽查。</div>
          ) : (
            <div className="space-y-2">
              {reviewSample.items.map((it, idx) => (
                <label key={it.id} className="flex items-center gap-2.5 text-[13px]">
                  <input
                    type="checkbox"
                    checked={it.ok}
                    onChange={(e) => {
                      const next = [...reviewSample.items];
                      next[idx] = { ...it, ok: e.target.checked };
                      setReviewSample({ ...reviewSample, items: next });
                    }}
                  />
                  <span>{it.label}</span>
                </label>
              ))}
              <p className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                已认可 {reviewSample.items.filter((item) => item.ok).length}/{reviewSample.items.length} 条。取消勾选的条目会保留为待核实。
              </p>
              <button
                type="button"
                disabled={submitVolumeReview.isPending}
                onClick={() => submitVolumeReview.mutate()}
                className="mt-2 inline-flex items-center gap-1 rounded-md px-4 py-1.5 text-[13px] font-medium"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                <Check size={14} /> 提交核对结果
              </button>
            </div>
          )}
        </section>
      )}

      {healthQuery.isLoading ? (
        <div className="py-10 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>正在读取报告…</div>
      ) : reports.length === 0 ? (
        <div className="py-14 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>
          还没有体检报告。写完一个单元后点右上角即可做一次全面体检。
        </div>
      ) : (
        <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
          {reports.map((rep) => (
            <article key={rep.id} className="py-5 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                  {rep.scope === 'volume' ? '卷末抽查报告' : '单元体检报告'}（第 {rep.seqFrom}～{rep.seqTo} 章）
                </h3>
                {rep.scope === 'volume' && <VolumeApproval report={rep} />}
              </div>

              {rep.scope === 'unit' && <UnitMetrics metrics={rep.metrics} />}

              {(rep.audit.suggestions?.length ?? 0) > 0 && (
                <ul className="list-disc space-y-1 pl-5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                  {rep.audit.suggestions!.map((s, i) => (
                    <li key={i}>{s.text}</li>
                  ))}
                </ul>
              )}
              <FindingsLinks bookId={bookId} report={rep}/>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
