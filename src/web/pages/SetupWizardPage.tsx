import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  Flame,
  Loader2,
  Lock,
  RefreshCw,
  Sparkles,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  applyTasteRemix,
  resolveSparkPack,
  TASTE_MODIFIERS,
  type BookOutlineData,
  type ChapterBeatsData,
  type ConceptCard,
  type StyleTrialsData,
  type UnitPlansData,
  type WorldSetupData,
} from '../../shared/starter-sparks';
import { api, apiFetch } from '../api/client';
import { QuickModelBar } from '../components/QuickModelBar';
import { useUiStore } from '../store/ui';

interface SetupOverview {
  revision?: string;
  currentJob?: { id: string; status: string; error: string | null; startedAt?: string | null; createdAt?: string | null } | null;
  book: {
    id: string;
    title: string;
    genre: string;
    audience: string;
    synopsis: string;
    authorTitle?: string;
    originalIdea?: string;
    premise: string;
    protagonistGoal: string;
    endingDirection: string;
    styleGuide: string;
    setupStep: 'concept' | 'world' | 'style' | 'outline' | 'done';
    concept: ConceptCard | null;
  };
  locked: boolean;
  outline: Array<{
    id: string;
    title: string;
    units: Array<{ id: string; title: string }>;
  }>;
  latestDrafts: {
    concepts: { jobId?: string; output: { concepts?: ConceptCard[] } | null } | null;
    world: { jobId?: string; output: WorldSetupData | null } | null;
    style: { jobId?: string; output: StyleTrialsData | null } | null;
    outline: { jobId?: string; output: BookOutlineData | null } | null;
    units: { output: { firstUnitId?: string; unitPlans?: UnitPlansData } | UnitPlansData | null } | null;
    beats: { output: { unitId?: string; beats?: ChapterBeatsData } | ChapterBeatsData | null } | null;
  };
}

const STEPS: Array<{ id: 'concept' | 'world' | 'style' | 'outline'; label: string }> = [
  { id: 'concept', label: '1 挑开书脑洞' },
  { id: 'world', label: '2 选人物底牌' },
  { id: 'style', label: '3 选开篇文风' },
  { id: 'outline', label: '4 定黄金三章' },
];

export function SetupWizardPage({ bookId }: { bookId: string }) {
  return <OpeningSteps key={bookId} bookId={bookId} />;
}

function OpeningSteps({ bookId }: { bookId: string }) {
  const queryClient = useQueryClient();
  const navigate = useUiStore((s) => s.navigate);
  const pushToast = useUiStore((s) => s.pushToast);
  const [viewingStep, setStep] = useState<'concept' | 'world' | 'style' | 'outline' | null>(null);
  const standalone = Boolean(window.__STANDALONE_HTML__);
  const [preview, setPreview] = useState(standalone);
  const [praise, setPraise] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJobLabel, setActiveJobLabel] = useState<string>('');
  const [activeJobStartedAt, setActiveJobStartedAt] = useState<number | null>(null);
  const [reattachedJob, setReattachedJob] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showTweak, setShowTweak] = useState(false);
  const [tweakNote, setTweakNote] = useState('');
  const [remixTags, setRemixTags] = useState<Record<string, string>>({});
  const [uncheckedEntityKeys, setUncheckedEntityKeys] = useState<Set<string>>(new Set());
  const autoTriggeredRef = useRef<Set<string>>(new Set());

  const statusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: api.getSystemStatus,
  });
  const configured = !standalone && Boolean(statusQuery.data?.coreRolesConfigured);

  const setupQuery = useQuery({
    queryKey: ['book-setup', bookId],
    queryFn: () => apiFetch<SetupOverview>(`/api/books/${encodeURIComponent(bookId)}/setup`),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const data = setupQuery.data;
  const step = viewingStep ?? (data?.book.setupStep === 'done' ? 'outline' : data?.book.setupStep ?? 'concept');
  const spark = resolveSparkPack(data?.book.genre, data?.book.title);

  useEffect(() => {
    setTweakNote('');
    setShowTweak(false);
    setUncheckedEntityKeys(new Set());
  }, [step, data?.latestDrafts.world?.jobId]);

  // 按后端任务真实的 startedAt 实时计时：首帧即按真实起点计算，切到设置再返回永不闪现 0 秒
  useEffect(() => {
    if (!activeJobId) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeJobId, activeJobStartedAt]);
  const busySeconds =
    activeJobId && activeJobStartedAt
      ? Math.max(0, Math.floor((Math.max(nowMs, Date.now()) - activeJobStartedAt) / 1000))
      : 0;

  // 轮询正在执行的生成任务
  useQuery({
    queryKey: ['setup-job', activeJobId],
    enabled: Boolean(activeJobId),
    refetchInterval: 450,
    queryFn: async () => {
      const res = await apiFetch<{
        job: { status: string; startedAt?: string | null; createdAt?: string | null; progress?: { label?: string }; errorMessage: string | null };
      }>(`/api/jobs/${activeJobId}`);
      if (res.job.progress?.label) setActiveJobLabel(res.job.progress.label);
      const parsedStart = Date.parse(res.job.startedAt || res.job.createdAt || '');
      if (Number.isFinite(parsedStart)) {
        setActiveJobStartedAt((prev) => (prev === parsedStart ? prev : parsedStart));
      }
      if (['succeeded', 'failed', 'cancelled', 'interrupted'].includes(res.job.status)) {
        await queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
        setActiveJobId(null);
        setActiveJobStartedAt(null);
        setReattachedJob(false);
        if (res.job.status !== 'succeeded') {
          setErrMsg(res.job.errorMessage || '本次生成没有完成。请检查连接和用量后再试。');
        } else if (res.job.status === 'succeeded') {
          setErrMsg(null);
        }
      }
      return res;
    },
  });

  const generateMutation = useMutation({
    mutationFn: ({ target, note, automatic }: { target: 'concepts' | 'world' | 'style' | 'outline'; note?: string; automatic?: boolean }) =>
      apiFetch<{ jobId: string }>(`/api/books/${encodeURIComponent(bookId)}/setup/${target}`, {
        method: 'POST',
        body: JSON.stringify({
          setupRevision: data?.revision,
          automatic: Boolean(automatic),
          idea: data?.book.originalIdea || data?.book.synopsis || data?.book.title,
          genre: data?.book.genre || '未定',
          premisePublic: data?.book.concept?.logline || data?.book.synopsis || data?.book.title,
          note: note || '',
          avoid: '老套降智反派、无代价开挂',
          chainOpeningArc: target === 'outline',
        }),
      }),
    onSuccess: (res, vars) => {
      setErrMsg(null);
      setActiveJobId(res.jobId);
      setActiveJobStartedAt(Date.now());
      setReattachedJob(false);
      setActiveJobLabel(
        vars.target === 'concepts'
          ? '正在为你憋 3 个反套路开书脑洞…'
          : vars.target === 'world'
            ? '正在塑造人物班底、代表台词与隐藏底牌…'
            : vars.target === 'style'
              ? '正在用 3 种不同文风为你实写同一场开篇…'
              : '正在搭建主线伏笔与黄金三章…',
      );
      void queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
    },
    onError: (err) => {
      setErrMsg(err instanceof Error ? err.message : '暂时无法调用 AI 生成。');
    },
  });

  const cancelSetupJobMutation = useMutation({
    mutationFn: (jobId: string) => api.cancelJob(jobId),
    onSuccess: () => {
      setActiveJobId(null);
      setActiveJobStartedAt(null);
      setReattachedJob(false);
      pushToast('已取消当前开书生成任务。', 'info');
      void queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
      void queryClient.invalidateQueries({ queryKey: ['agent-bridge-tasks'] });
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '取消失败。', 'error'),
  });

  // 只自动生成当前待确认的一步。重开页面先接续任务，失败或中断后等待作者决定是否重试。
  useEffect(() => {
    if (!data || data.locked || step !== data.book.setupStep || activeJobId || generateMutation.isPending) return;
    if (data.currentJob) {
      if (['queued', 'running'].includes(data.currentJob.status)) {
        const parsedStart = Date.parse(data.currentJob.startedAt || data.currentJob.createdAt || '');
        setActiveJobStartedAt(Number.isFinite(parsedStart) ? parsedStart : Date.now());
        setReattachedJob(true);
        setActiveJobId(data.currentJob.id);
      }
      return;
    }
    if (!configured || setupQuery.isFetching) return;
    const key = `${bookId}:${step}:${data.revision}`;
    if (autoTriggeredRef.current.has(key)) return;

    const hasAi =
      step === 'concept'
        ? Boolean(data.latestDrafts.concepts?.output?.concepts?.length)
        : step === 'world'
          ? Boolean(data.latestDrafts.world?.output)
          : step === 'style'
            ? Boolean(data.latestDrafts.style?.output?.trials?.length)
            : Boolean(data.latestDrafts.beats?.output);

    if (!hasAi) {
      autoTriggeredRef.current.add(key);
      const apiStep = step === 'concept' ? 'concepts' : step;
      generateMutation.mutate({ target: apiStep, automatic: true });
    }
  }, [data, configured, step, activeJobId, bookId, setupQuery.isFetching]);

  const pickConceptMutation = useMutation({
    mutationFn: (concept: ConceptCard) =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/setup/concepts/accept`, {
        method: 'POST',
        body: JSON.stringify({
          setupRevision: data?.revision,
          sourceJobId: data?.latestDrafts.concepts?.jobId,
          genre: data?.book.genre || '未定',
          concept,
        }),
      }),
    onSuccess: async (_, concept) => {
      const msg = `好眼光！《${concept.title}》的钩子很抓人，接下来帮你配齐人物班底和隐藏底牌。`;
      setPraise(msg);
      pushToast(`已选定《${concept.title}》，进入第 2 关：人物底牌`, 'ok');
      setStep(null);
      setErrMsg(null);
      setShowTweak(false);
      await queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['books'] });
    },
    onError: (err) => setErrMsg(err instanceof Error ? err.message : '保存失败。'),
  });

  const acceptWorldMutation = useMutation({
    mutationFn: (world: WorldSetupData) => {
      const keptEntities = world.entities.filter((e) => !uncheckedEntityKeys.has(e.key));
      const keptKeys = new Set(keptEntities.map((e) => e.key));
      const filtered: WorldSetupData = {
        ...world,
        entities: keptEntities,
        initialStates: world.initialStates.filter(
          (st) => keptKeys.has(st.entityKey) && (!st.objectKey || keptKeys.has(st.objectKey)),
        ),
        relations: world.relations.filter((r) => keptKeys.has(r.fromKey) && keptKeys.has(r.toKey)),
        secrets: world.secrets.map((s) => ({
          ...s,
          topicKeys: s.topicKeys.filter((k) => keptKeys.has(k)),
          knownByKeys: s.knownByKeys.filter((k) => keptKeys.has(k)),
          revealsAlias: s.revealsAlias && keptKeys.has(s.revealsAlias.entityKey) ? s.revealsAlias : null,
        })),
      };
      return apiFetch(`/api/books/${encodeURIComponent(bookId)}/setup/world/accept`, {
        method: 'POST',
        body: JSON.stringify({ ...filtered, setupRevision: data?.revision, sourceJobId: data?.latestDrafts.world?.jobId }),
      });
    },
    onSuccess: async () => {
      setPraise('班底和底牌已锁进保险箱（仅你可见）！现在来盲测一下最对味的开篇文风。');
      pushToast('人物班底已保存，进入第 3 关：试看文风', 'ok');
      setStep(null);
      setErrMsg(null);
      setShowTweak(false);
      await queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
    },
    onError: (err) => setErrMsg(err instanceof Error ? err.message : '保存人物设定失败。'),
  });

  const pickStyleMutation = useMutation({
    mutationFn: (trial: StyleTrialsData['trials'][number]) =>
      apiFetch(`/api/books/${encodeURIComponent(bookId)}/setup/style/accept`, {
        method: 'POST',
        body: JSON.stringify({
          setupRevision: data?.revision,
          sourceJobId: data?.latestDrafts.style?.jobId,
          styleGuide: `${trial.name}：${trial.traits.join('；')}`,
          samples: [{ kind: 'narration', body: trial.sample, source: 'approved_ai' }],
        }),
      }),
    onSuccess: async (_, trial) => {
      setPraise(`就锁定「${trial.name}」！正在为你排好第一卷大势和黄金三章。`);
      pushToast(`已锁定「${trial.name}」，进入最后一关：黄金三章`, 'ok');
      setStep(null);
      setErrMsg(null);
      setShowTweak(false);
      await queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
    },
    onError: (err) => setErrMsg(err instanceof Error ? err.message : '保存文风失败。'),
  });

  const startBookMutation = useMutation({
    mutationFn: async ({
      outline,
      units,
      beats,
      existingUnitId,
    }: {
      outline: BookOutlineData;
      units: UnitPlansData;
      beats: ChapterBeatsData;
      existingUnitId?: string;
    }) => {
      if (data?.latestDrafts.outline?.jobId && !existingUnitId) {
        await apiFetch(`/api/books/${encodeURIComponent(bookId)}/setup/opening/accept`, {
          method: 'POST',
          body: JSON.stringify({ setupRevision: data.revision, sourceJobId: data.latestDrafts.outline.jobId }),
        });
        return;
      }
      let unitId = existingUnitId;
      if (!unitId) {
        const outRes = await apiFetch<{ volumeIds: string[] }>(
          `/api/books/${encodeURIComponent(bookId)}/setup/outline/accept`,
          { method: 'POST', body: JSON.stringify(outline) },
        );
        const unitRes = await apiFetch<{ unitIds: string[] }>(
          `/api/volumes/${encodeURIComponent(outRes.volumeIds[0]!)}/plan-units/accept`,
          { method: 'POST', body: JSON.stringify(units) },
        );
        unitId = unitRes.unitIds[0]!;
      }
      await apiFetch(`/api/units/${encodeURIComponent(unitId)}/plan-beats/accept`, {
        method: 'POST',
        body: JSON.stringify(beats),
      });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['books'] });
      await queryClient.invalidateQueries({ queryKey: ['book-outline', bookId] });
      await queryClient.invalidateQueries({ queryKey: ['library'] });
      await queryClient.invalidateQueries({ queryKey: ['book-setup', bookId] });
      navigate({ page: 'writing', bookId, seq: 1 });
    },
    onError: (err) => setErrMsg(err instanceof Error ? err.message : '开书失败，请重试。'),
  });

  if (setupQuery.isLoading) {
    return (
      <div className="p-16 text-center text-[14px]" style={{ color: 'var(--text-muted)' }}>
        <Loader2 size={18} className="mx-auto mb-2 animate-spin" />
        正在准备你的灵感卡片…
      </div>
    );
  }
  if (!data) {
    return <div className="p-12 text-center text-[13.5px]" style={{ color: 'var(--danger)' }}>找不到这本书的开书资料。</div>;
  }

  // 一组候选只取一个来源，正式版在模型返回前不显示任何内置备选。
  const aiConcepts = data.latestDrafts.concepts?.output?.concepts;
  const conceptCards = aiConcepts?.length
    ? aiConcepts.map((c) => ({ ...c, title: data.book.authorTitle || c.title }))
    : applyTasteRemix(spark.concepts, remixTags.concept ?? '');
  const usingSparkConcepts = !aiConcepts?.length;

  const aiWorld = data.latestDrafts.world?.output;
  const worldData = aiWorld ?? spark.world;
  const usingSparkWorld = !aiWorld;

  const aiStyles = data.latestDrafts.style?.output?.trials;
  const styleTrials = aiStyles?.length
    ? aiStyles
    : applyTasteRemix(spark.styles, remixTags.style ?? '');
  const usingSparkStyles = !aiStyles?.length;

  const aiOutline = data.latestDrafts.outline?.output;
  const outlineData = aiOutline ?? spark.outline;
  const rawUnits = data.latestDrafts.units?.output;
  const aiUnits = rawUnits && 'units' in rawUnits ? rawUnits : rawUnits?.unitPlans;

  const rawBeats = data.latestDrafts.beats?.output;
  const baseBeatsObj =
    rawBeats && 'beats' in rawBeats && rawBeats.beats
      ? rawBeats.beats
      : rawBeats && 'chapters' in rawBeats
        ? (rawBeats as ChapterBeatsData)
        : spark.beats;
  const beatsObj = rawBeats
    ? baseBeatsObj
    : {
        ...baseBeatsObj,
        chapters: remixTags.outline
          ? [
              ...baseBeatsObj.chapters.slice(0, 1),
              ...applyTasteRemix(baseBeatsObj.chapters.slice(1, 3), remixTags.outline),
              ...baseBeatsObj.chapters.slice(3),
            ]
          : baseBeatsObj.chapters,
      };
  const chainedUnitId = rawBeats && 'unitId' in rawBeats ? rawBeats.unitId : undefined;
  const usingSparkOutline = !rawBeats;

  const generating = Boolean(activeJobId) || generateMutation.isPending;
  const isBusy = generating || pickConceptMutation.isPending || acceptWorldMutation.isPending ||
    pickStyleMutation.isPending || startBookMutation.isPending;
  const hasRealResult = step === 'concept' ? !usingSparkConcepts : step === 'world' ? !usingSparkWorld :
    step === 'style' ? !usingSparkStyles : Boolean(aiOutline && aiUnits && rawBeats);
  const canShow = !generating && (hasRealResult || (!configured && preview));
  const previousError = step === data.book.setupStep && data.currentJob &&
    ['failed', 'cancelled', 'interrupted'].includes(data.currentJob.status)
    ? data.currentJob.error || '上次任务未完成，未自动重发。' : '';

  const triggerStepRegen = (note?: string) => {
    if (isBusy || data.locked) return;
    if (!configured && note) {
      setRemixTags((prev) => ({ ...prev, [step]: `${note}-${Date.now() % 7}` }));
      const msg = `已按「${note}」为你切换推荐顺序！开启上方模型后还可实时重捏全新方案。`;
      setPraise(msg);
      pushToast(`已切换「${note}」推荐视角`, 'info');
      return;
    }
    const apiStep = step === 'concept' ? 'concepts' : step;
    generateMutation.mutate({ target: apiStep, note });
  };

  const toggleEntity = (key: string) => {
    setUncheckedEntityKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="mx-auto max-w-[1000px] px-8 py-8">
      {/* 顶部标题 + 闯关步骤条 */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4 border-b pb-4" style={{ borderColor: 'var(--border)' }}>
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
            {data.book.title}
          </h1>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {STEPS.map((s, idx) => {
              const active = step === s.id;
              const doneIdx = data.book.setupStep === 'done' ? STEPS.length : STEPS.findIndex((x) => x.id === data.book.setupStep);
              const completed = idx < doneIdx;
              const reachable = idx <= doneIdx;
              return (
                <button
                  key={s.id}
                  type="button"
                  disabled={!reachable || isBusy}
                  onClick={() => { if (reachable) { setStep(s.id); setErrMsg(null); setPraise(null); } }}
                  className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-[12.5px] transition-colors disabled:opacity-45"
                  style={{
                    backgroundColor: active ? 'var(--accent-soft)' : 'transparent',
                    color: active ? 'var(--text-primary)' : completed ? 'var(--success)' : 'var(--text-muted)',
                    fontWeight: active ? 600 : 400,
                  }}
                >
                  {completed && !active && <Check size={12} />}
                  {s.label}
                </button>
              );
            })}
          </div>
        </div>
        {data.outline.length > 0 && (
          <button
            type="button"
            onClick={() => navigate({ page: 'outline', bookId })}
            className="nw-btn-ghost rounded-md px-2.5 py-1 text-[12.5px]"
          >
            查看完整大纲
          </button>
        )}
      </div>

      {/* 未配模型时：顶部一行直连密钥条（不用离开页面） */}
      {!configured && !standalone && !statusQuery.isPending && <QuickModelBar />}

      {/* 正反馈横幅 */}
      {praise && (
        <div
          className="mb-6 flex items-center gap-2 border-l-2 py-1.5 pl-3.5 text-[13.5px]"
          style={{ borderColor: 'var(--success)', color: 'var(--text-primary)' }}
        >
          <Sparkles size={14} style={{ color: 'var(--success)' }} />
          {praise}
        </div>
      )}

      {!generating && (errMsg || previousError) && (
        <div role="alert" className="mb-6 border-l-2 py-1.5 pl-3.5 text-[13px]" style={{ borderColor: 'var(--warning)', color: 'var(--text-primary)' }}>
          {errMsg || previousError}
        </div>
      )}

      {!canShow && !isBusy && !statusQuery.isPending && (
        <div className="nw-card mb-6 space-y-3 rounded-xl p-5 text-[13.5px]">
          <p>{data.locked ? '本书已开始写作，请到大纲或故事记忆中查看已保存的资料。' :
            configured ? '等待本步骤的模型结果。未采用内置示例。' : '先连接模型，就可以按本书的想法生成候选。'}</p>
          {!data.locked && (configured
            ? <button type="button" className="nw-btn-primary rounded-lg px-4 py-2" onClick={() => triggerStepRegen()}>
                {errMsg || previousError ? '重新生成本步骤' : '生成本步骤'}
              </button>
            : <button type="button" className="nw-btn-secondary rounded-lg px-4 py-2" onClick={() => setPreview(true)}>
                用内置示例体验四步开书
              </button>)}
          <button type="button" className="nw-btn-ghost ml-2 rounded-lg px-3 py-2" onClick={() => void setupQuery.refetch()}>刷新进度</button>
        </div>
      )}
      {canShow && !hasRealResult && <p className="mb-5 text-[13px]" style={{ color: 'var(--warning)' }}>内置示例 · 未向 AI 发送请求，采纳后会作为设定保存。</p>}
      {canShow && hasRealResult && <p className="mb-5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>本书 AI 候选 · 选定后进入下一步</p>}

      {/* 正在实时生成时的进度条（明确区分接力等待 vs 自动执行，并支持随时取消） */}
      {generating && (
        <div
          className="nw-fade-in mb-6 overflow-hidden rounded-xl border"
          style={{
            borderColor: statusQuery.data?.writerProviderType === 'agent-bridge' ? 'var(--warning)' : 'var(--accent)',
            backgroundColor: statusQuery.data?.writerProviderType === 'agent-bridge' ? 'var(--warning-soft)' : 'var(--accent-soft)',
            color: 'var(--text-primary)',
          }}
        >
          {statusQuery.data?.writerProviderType !== 'agent-bridge' && <div className="nw-shimmer-track h-1 w-full" />}
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-[13.5px]">
            <div className="flex items-center gap-2.5">
              <Loader2
                size={16}
                className="animate-spin shrink-0"
                style={{ color: statusQuery.data?.writerProviderType === 'agent-bridge' ? 'var(--warning)' : 'var(--accent)' }}
              />
              <div>
                <div className="font-medium">{activeJobLabel || 'AI 正在为你量身定制方案…'}</div>
                <div className="mt-0.5 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                  {reattachedJob ? '已继续接续上次任务（未重复派单）' : '任务执行中'}
                  {statusQuery.data?.writerProviderType === 'agent-bridge'
                    ? ` · 当前为「桌面 Agent 接力」，不会自动调模型（请喊 T3 Code / Codex 接单，或点右上角切到 Codex 本机全自动）`
                    : statusQuery.data?.writerProviderLabel
                      ? ` · 当前通道：${statusQuery.data.writerProviderLabel}`
                      : ''}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-[12px] tabular-nums" style={{ color: 'var(--text-muted)' }}>
                已进行 {busySeconds} 秒
              </span>
              {activeJobId && (
                <button
                  type="button"
                  disabled={cancelSetupJobMutation.isPending}
                  onClick={() => cancelSetupJobMutation.mutate(activeJobId)}
                  className="rounded border px-2.5 py-1 text-[12px]"
                  style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)', color: 'var(--danger)' }}
                >
                  取消任务
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ════════════ 第 1 关：挑开书脑洞 ════════════ */}
      {canShow && step === 'concept' && (
        <div key="step-concept" className="nw-fade-in space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                挑一个让你“哇，有点意思”的方向
              </h2>
              <p className="mt-0.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {usingSparkConcepts
                  ? '以下为预先编写的精选灵感。'
                  : '对比主角、核心矛盾和故事能否持续推进，选择一个方向。'}
              </p>
            </div>
            {configured && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() => triggerStepRegen('换三个完全不同、更抓人的新脑洞')}
                className="nw-btn-secondary inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] disabled:opacity-40"
              >
                <RefreshCw size={13} /> 换一批
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {conceptCards.map((c, idx) => (
              <article
                key={`${c.title}-${idx}`}
                className={`nw-card flex flex-col justify-between rounded-xl p-5 ${idx === 0 ? 'nw-card-featured' : ''}`}
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[17px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                      《{c.title}》
                    </h3>
                    {idx === 0 && (
                      <span className="rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}>推荐</span>
                    )}
                  </div>
                  <p className="text-[14px] leading-relaxed font-medium" style={{ color: 'var(--text-primary)' }}>
                    {c.logline}
                  </p>
                  <div className="space-y-1.5 border-t pt-3 text-[12.5px] leading-relaxed" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                    <div><strong style={{ color: 'var(--text-primary)' }}>主角：</strong>{c.protagonist} · {c.desire}</div>
                    <div><strong style={{ color: 'var(--text-primary)' }}>为什么能写长：</strong>{c.engine}</div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {c.differentiators.slice(0, 2).map((d) => (
                      <span
                        key={d}
                        className="rounded px-2 py-0.5 text-[11.5px]"
                        style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}
                      >
                        {d}
                      </span>
                    ))}
                  </div>
                </div>

                <button
                  type="button"
                  disabled={data.locked || isBusy}
                  onClick={() => pickConceptMutation.mutate(c)}
                  className={`${idx === 0 ? 'nw-btn-primary' : 'nw-btn-secondary'} mt-5 inline-flex w-full items-center justify-center gap-1 rounded-lg py-2.5 text-[13.5px] font-medium disabled:opacity-40`}
                >
                  {pickConceptMutation.isPending && <Loader2 size={14} className="animate-spin" />}
                  就写这个方向 <ArrowRight size={14} />
                </button>
              </article>
            ))}
          </div>

          <TasteBar
            tags={TASTE_MODIFIERS.concepts}
            disabled={isBusy}
            onPick={(tag) => triggerStepRegen(configured ? `请保留方向感，但往这个味道调整：${tag}` : tag)}
            showTweak={showTweak}
            onToggleTweak={() => setShowTweak((v) => !v)}
            tweakNote={tweakNote}
            onChangeTweak={setTweakNote}
            onSubmitTweak={() => {
              if (tweakNote.trim()) triggerStepRegen(tweakNote.trim());
            }}
          />
        </div>
      )}

      {/* ════════════ 第 2 关：选人物底牌 ════════════ */}
      {canShow && step === 'world' && (
        <div key="step-world" className="nw-fade-in space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                你的核心班底与秘密底牌
              </h2>
              <p className="mt-0.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {usingSparkWorld
                  ? '精选班底预览 · 看看每个人的台词是不是一眼就能认出来，不喜欢的点一下就能去掉'
                  : '点选要保留的人物和设定，至少保留一项。隐藏信息按故事记忆的知情范围处理。'}
              </p>
            </div>
            <button
              type="button"
              disabled={data.locked || isBusy || !worldData.entities.some((e) => !uncheckedEntityKeys.has(e.key))}
              onClick={() => acceptWorldMutation.mutate(worldData)}
              className="nw-btn-primary inline-flex items-center gap-1.5 rounded-lg px-5 py-2.5 text-[13.5px] font-medium disabled:opacity-40"
            >
              {acceptWorldMutation.isPending && <Loader2 size={14} className="animate-spin" />}
              班底定好了，试看文风 <ArrowRight size={14} />
            </button>
          </div>

          {/* 隐藏底牌（仅作者可见） */}
          <div className="border-l-2 py-2 pl-4 text-[13.5px]" style={{ borderColor: 'var(--warning)', backgroundColor: 'var(--bg-elevated)' }}>
            <div className="flex items-center gap-1.5 text-[12px] font-medium" style={{ color: 'var(--warning)' }}>
              <Lock size={12} /> 故事核心底牌（作者与策划角色可见）
            </div>
            <p className="mt-1 leading-relaxed" style={{ color: 'var(--text-primary)' }}>{worldData.premise}</p>
          </div>

          {/* 人物名片网格 */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {worldData.entities.map((ent) => {
              const checked = !uncheckedEntityKeys.has(ent.key);
              return (
                <button
                  key={ent.key}
                  type="button"
                  onClick={() => toggleEntity(ent.key)}
                  className="rounded-xl border p-4 text-left transition-opacity"
                  style={{
                    borderColor: checked ? 'var(--border-strong)' : 'var(--border)',
                    backgroundColor: 'var(--bg-elevated)',
                    opacity: checked ? 1 : 0.45,
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[15px] font-semibold" style={{ color: 'var(--text-primary)' }}>{ent.name}</span>
                      <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        {ent.profile?.role ?? (ent.type === 'item' ? '关键物件' : ent.type === 'location' ? '关键地点' : '设定')}
                      </span>
                    </div>
                    <span className="text-[12px]" style={{ color: checked ? 'var(--success)' : 'var(--text-muted)' }}>
                      {checked ? '✓ 保留' : '已跳过'}
                    </span>
                  </div>
                  <p className="mt-1.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>{ent.description}</p>
                  {ent.secretAliases.length > 0 && (
                    <div className="mt-1.5 text-[12px]" style={{ color: 'var(--warning)' }}>
                      <Lock size={11} className="mr-1 inline" />
                      隐藏马甲：{ent.secretAliases.join('、')}
                    </div>
                  )}
                  {ent.profile?.speech?.samples?.[0] && (
                    <div className="mt-2.5 border-t pt-2 text-[12.5px] italic" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                      “{ent.profile.speech.samples[0]}”
                    </div>
                  )}
                </button>
              );
            })}
          </div>

          {/* 阶梯与代价规则 */}
          <div className="grid grid-cols-1 gap-6 border-t pt-4 md:grid-cols-2" style={{ borderColor: 'var(--border)' }}>
            <div>
              <div className="mb-2 text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                {worldData.powerSystem.name}阶梯
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                {worldData.powerSystem.levels.map((lv, idx) => (
                  <span key={lv.name} className="inline-flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
                    <span>{lv.name}</span>
                    {idx < worldData.powerSystem.levels.length - 1 && <span style={{ color: 'var(--text-muted)' }}>→</span>}
                  </span>
                ))}
              </div>
            </div>
            <div>
              <div className="mb-2 text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
                让冲突成立的代价铁律
              </div>
              <ul className="space-y-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {worldData.rules.map((r) => (
                  <li key={r.text}>· {r.text}</li>
                ))}
              </ul>
            </div>
          </div>

          {configured ? (
            <TasteBar
              tags={TASTE_MODIFIERS.world}
              disabled={isBusy}
              onPick={(tag) => triggerStepRegen(tag)}
              showTweak={showTweak}
              onToggleTweak={() => setShowTweak((v) => !v)}
              tweakNote={tweakNote}
              onChangeTweak={setTweakNote}
              onSubmitTweak={() => {
                if (tweakNote.trim()) triggerStepRegen(tweakNote.trim());
              }}
            />
          ) : (
            <div className="border-t pt-4 text-[12.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
              开启上方 AI 模型后，可随时用一句话重新生成人物性格、关系和底牌。
            </div>
          )}
        </div>
      )}

      {/* ════════════ 第 3 关：盲测三段文风 ════════════ */}
      {canShow && step === 'style' && (
        <div key="step-style" className="nw-fade-in space-y-6">
          <div>
            <h2 className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
              读一下这三段开场，哪段最让你想往下翻页？
            </h2>
            <p className="mt-0.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
              {usingSparkStyles ? '精选文风试写 · 选中后会记住它的节奏和口感，全书保持同一个味道' : '选定后我们会把它的语气特点锁进整本书。'}
            </p>
          </div>

          <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
            {styleTrials.map((trial, idx) => (
              <article
                key={trial.name}
                className={`nw-card flex flex-col justify-between rounded-xl p-5 ${idx === 0 ? 'nw-card-featured' : ''}`}
              >
                <div className="space-y-3">
                  <h3 className="text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>{trial.name}</h3>
                  <div className="flex flex-wrap gap-1.5">
                    {trial.traits.slice(0, 3).map((t) => (
                      <span key={t} className="rounded px-2 py-0.5 text-[11px]" style={{ backgroundColor: 'var(--bg-chrome)', color: 'var(--text-muted)' }}>
                        {t}
                      </span>
                    ))}
                  </div>
                  <div className="whitespace-pre-wrap border-t pt-3 text-[13.5px] leading-[1.85]" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                    {trial.sample}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={data.locked || isBusy}
                  onClick={() => pickStyleMutation.mutate(trial)}
                  className={`${idx === 0 ? 'nw-btn-primary' : 'nw-btn-secondary'} mt-5 inline-flex w-full items-center justify-center gap-1 rounded-lg py-2.5 text-[13.5px] font-medium disabled:opacity-40`}
                >
                  {pickStyleMutation.isPending && <Loader2 size={14} className="animate-spin" />}
                  就是这个味儿 →
                </button>
              </article>
            ))}
          </div>

          <TasteBar
            tags={TASTE_MODIFIERS.style}
            disabled={isBusy}
            onPick={(tag) => triggerStepRegen(tag)}
            showTweak={showTweak}
            onToggleTweak={() => setShowTweak((v) => !v)}
            tweakNote={tweakNote}
            onChangeTweak={setTweakNote}
            onSubmitTweak={() => {
              if (tweakNote.trim()) triggerStepRegen(tweakNote.trim());
            }}
          />
        </div>
      )}

      {/* ════════════ 第 4 关：确认黄金三章 ════════════ */}
      {canShow && step === 'outline' && (
        <div key="step-outline" className="nw-fade-in space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-[18px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                第一卷开篇路线已经排好了
              </h2>
              <p className="mt-0.5 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                {usingSparkOutline ? '精选开篇路线 · 满意直接点右侧按钮开写第 1 章' : '前三章已自动设为关键章，方便你多稿挑选最炸的开局。'}
              </p>
            </div>
            <button
              type="button"
              disabled={data.locked || isBusy}
              onClick={() =>
                startBookMutation.mutate({
                  outline: outlineData,
                  units: aiUnits ?? spark.units,
                  beats: beatsObj,
                  existingUnitId: chainedUnitId,
                })
              }
              className="nw-btn-primary inline-flex items-center gap-1.5 rounded-lg px-5 py-2.5 text-[14px] font-medium disabled:opacity-40"
            >
              {startBookMutation.isPending ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
              太棒了，去写第 1 章 →
            </button>
          </div>

          <div className="border-b pb-4 text-[13.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
            <strong style={{ color: 'var(--text-primary)' }}>{outlineData.volumes[0]?.title}：</strong>
            {outlineData.volumes[0]?.goal}
          </div>

          <div className="divide-y rounded-xl border px-5" style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)' }}>
            {beatsObj.chapters.map((ch, i) => (
              <div key={`${ch.title}-${i}`} className="flex items-start gap-4 py-4">
                <div className="w-16 shrink-0 pt-0.5 text-[13px] font-semibold tabular-nums" style={{ color: i < 3 ? 'var(--accent)' : 'var(--text-muted)' }}>
                  第 {i + 1} 章
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[14.5px] font-semibold" style={{ color: 'var(--text-primary)' }}>{ch.title}</span>
                    {i < 3 && (
                      <span className="inline-flex items-center gap-0.5 text-[11px] font-medium" style={{ color: 'var(--warning)' }}>
                        <Flame size={11} /> 黄金三章
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[13px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>{ch.beat}</p>
                </div>
              </div>
            ))}
          </div>

          <TasteBar
            tags={TASTE_MODIFIERS.outline}
            disabled={isBusy}
            onPick={(tag) => triggerStepRegen(tag)}
            showTweak={showTweak}
            onToggleTweak={() => setShowTweak((v) => !v)}
            tweakNote={tweakNote}
            onChangeTweak={setTweakNote}
            onSubmitTweak={() => {
              if (tweakNote.trim()) triggerStepRegen(tweakNote.trim());
            }}
          />
        </div>
      )}
    </div>
  );
}

function TasteBar({
  tags,
  disabled,
  onPick,
  showTweak,
  onToggleTweak,
  tweakNote,
  onChangeTweak,
  onSubmitTweak,
}: {
  tags: readonly string[];
  disabled: boolean;
  onPick: (tag: string) => void;
  showTweak: boolean;
  onToggleTweak: () => void;
  tweakNote: string;
  onChangeTweak: (v: string) => void;
  onSubmitTweak: () => void;
}) {
  return (
    <div className="space-y-2.5 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>想换个味道？</span>
        {tags.map((tag) => (
          <button
            key={tag}
            type="button"
            disabled={disabled}
            onClick={() => onPick(tag)}
            className="nw-pill rounded-full border px-3 py-1 text-[12px] disabled:opacity-40"
            style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
          >
            {tag}
          </button>
        ))}
        <button
          type="button"
          onClick={onToggleTweak}
          className="nw-btn-ghost ml-auto inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12px]"
        >
          {showTweak ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          补一句想法
        </button>
      </div>
      {showTweak && (
        <div className="flex gap-2">
          <input
            value={tweakNote}
            onChange={(e) => onChangeTweak(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && tweakNote.trim() && !disabled) onSubmitTweak();
            }}
            placeholder="比如：把主角性格改得更狠一点"
            className="flex-1 rounded-md border px-3 py-1.5 text-[13px]"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
          />
          <button
            type="button"
            disabled={disabled || !tweakNote.trim()}
            onClick={onSubmitTweak}
            className="nw-btn-secondary rounded-md px-3.5 py-1.5 text-[12.5px] font-medium disabled:opacity-40"
          >
            按这句重出
          </button>
        </div>
      )}
    </div>
  );
}
