import {CheckCoverage,PlanningThreads} from '../lab/Continuity';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowRight, BookMarked, ClipboardCheck, FileStack, Files, Highlighter, Lightbulb, List, Maximize2,
  PenLine, PencilLine, Smartphone, UserRoundSearch, X,
  BookOpen, History, MessageCircle, NotebookPen,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
  PanelRight,
  RefreshCw,
  Save,
  Sparkles,
  Undo2,
  Wand2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { countChars, formatForPlatform } from '../../shared/text';
import { withNumber } from '../../shared/studio';
import { MarkRoom, MarkedLine, ranges, type SelectionTool, type MarkTab } from '../studio/Marks';
import { ReadingRoom } from '../studio/ReadingRoom';
import { DeskLookup } from '../studio/DeskLookup';
import { VersionRoom } from '../studio/VersionRoom';
import { useAssets } from '../studio/common';
import { applyTasteRemix, resolveSparkPack, TASTE_MODIFIERS } from '../../shared/starter-sparks';
import { api, apiFetch, createJobEventStream } from '../api/client';
import { blankReferences, type Anchor, type AssistMode, type AssistChange } from '../../shared/writing-assist';
import { WritingAssistant, type AssistantStart } from '../components/WritingAssistant';
import { DeskTools, type DeskGroup } from '../components/DeskTools';
import { ChapterEditor } from '../components/ChapterEditor';
import { QuickModelBar } from '../components/QuickModelBar';
import { SourceDrawer, type SourceInspectTarget } from '../components/SourceDrawer';
import { computeInlineEditDiff } from '../editor/inlineEditDiff';
import { useUiStore } from '../store/ui';
import { ChapterDelivery, DeliveryPlan, selectedDraftForReview } from '../components/ChapterDelivery';

interface DeskPayload {
  book: { id: string; title: string; genre: string };
  chapter: {
    id: string;
    seq: number;
    title: string;
    beat: string;
    isKey: boolean;
    targetChars: number;
    status: string;
    publishedAt: string | null;
    planningNotes: { debts?: Array<{ text: string; suggestion: string; seqs: number[] }> };
    extractionReport: { expectedButAbsent?: Array<{ expected: string; why: string }>; skippedReason?: string };
  };
  chaptersNav: Array<{ id: string; seq: number; title: string; status: string; isKey: number }>;
  castPreview: Array<{ id: string; name: string; description: string }>;
  workspace: { chapter_id: string; base_revision_id: string; body: string; version: number } | null;
  revisions: Array<{ id: string; revNo: number; kind: string; variant: number; body: string; charCount: number; createdAt: string; metaJson?: string; parentId?:string|null }>;
  finalRevision: { id: string; body: string; charCount: number } | null;
  confirmedOutline: { id: string; angle: string; pitch: string; contract: Record<string, unknown> } | null;
  proposals: Array<{
    id: string;
    angle: string;
    pitch: string;
    cliches: Array<{ text: string; why: string }>;
    contract: {
      title: string;
      summary: string;
      change: string;
      price: string;
      hook: { type: string; text: string };
      scenes: Array<{ idx: number; location: string; goal: string; conflict: string; turn: string; targetChars: number; delivery?: string }>;
    };
    review: { warnings?: string[] };
  }>;
  questions: Array<{
    id: string;
    source: string;
    para: number | null;
    markerText: string;
    question: string;
    why: string;
    options: string[];
    isBlocking: boolean;
    status: string;
    answer: string;
  }>;
  checkRuns: Array<{ checkId: string; status: string; errorMessage: string | null }>;
  findings: Array<{
    id: string;
    checkId: string;
    category: string;
    severity: 'blocker' | 'warning' | 'info';
    message: string;
    quote: string;
    para: number | null;
    evidence: Array<{ seq: number | null; para: number | null; quote: string }>;
    suggestion: string;
    claimId?: string | null;
    status: string;
    possiblyOutdated: boolean;
  }>;
  activeJobs: Array<{
    id: string;
    type: string;
    status: string;
    progress: Record<string, unknown>;
    startedAt?: string | null;
    createdAt?: string | null;
  }>;
  lastFailedJob?: {
    id: string;
    type: string;
    status: string;
    errorCode: string | null;
    errorMessage: string | null;
    finishedAt: string | null;
  } | null;
  isDemoDraft?: boolean;
  awaitingVariantChoice: boolean;
  autofixAvailable: { id: string; revNo: number; body: string; charCount: number } | null;
}

interface FactsPayload {
  report?: { dropped?: Array<{rule: string; summary: string; quote: string; reason: string}> };
  events: Array<{
    id: string;
    kind: string;
    summary: string;
    evidence_quote: string;
    evidence_para: number | null;
    risk: 'low' | 'medium' | 'high';
  }>;
  newEntities: Array<{ id: string; name: string; type: string; description: string }>;
}

const ANGLE_LABEL: Record<string, string> = {
  desire: '欲望驱动',
  cost: '代价驱动',
  information_gap: '信息差驱动',
};

const CHECK_NAME: Record<string, string> = {
  C01: '字数核对',
  C02: '待确认标记',
  C03: '重复与乱码',
  C04: '句式自然度',
  C05: '禁用词',
  C06: '跨章重复',
  C07: '前文核对',
  C08: '状态连贯',
  C09: '知情不泄密',
  C10: '规则边界',
  C11: '细纲完成度',
  C12: '陌生读者',
  C13: '全书精读',
};

const JOB_LABEL: Record<string, string> = {
  writing_assist: '写作助手正在生成候选',
  propose_outlines: '构思细纲方案',
  prepare_chapter: '准备写作材料',
  draft_chapter: '正在写正文',
  expand_chapter: '正在扩写补足篇幅',
  demo_draft_chapter: '正在流式生成示例初稿',
  check_chapter: '检查前文与行文',
  autofix_chapter: '自动修正明显问题',
  extract_facts: '整理本章变化',
};

export function WritingDeskPage({ bookId, seq }: { bookId: string; seq: number }) {
  const queryClient = useQueryClient();
  const navigate = useUiStore((s) => s.navigate);
  const pushToast = useUiStore((s) => s.pushToast);

  const maxLineWidth = useUiStore((s) => s.prefs.maxLineWidthEm);
  const deskRef = useRef<HTMLDivElement>(null);
  const [deskWidth, setDeskWidth] = useState(() => window.innerWidth);
  const [drawer, setDrawer] = useState(false);
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(false);
  const userToggledRightRef = useRef(false);
  const [inspectorTab, setInspectorTab] = useState<'findings' | 'outline' | 'versions'>('findings');
  const [showPacketAdvanced, setShowPacketAdvanced] = useState(false);
  const [assistant,setAssistant]=useState<AssistantStart|null>(null);
  const [lookup,setLookup]=useState<string|null>(null);
  const [floating,setFloating]=useState(false);
  const [evidence,setEvidence]=useState<{target:SourceInspectTarget;asOf:number;view:'writer'|'author'}|null>(null);
  const [room,setRoom]=useState<{kind:'versions';id?:string}|{kind:'read'}|{kind:'mark';mode:MarkTab;anchor:Anchor}|null>(null);
  const [assistTarget,setAssistTarget]=useState<Anchor|null>(null);
  const [assistLock,setAssistLock]=useState(false);
  const anchorReader=useRef<(() => Anchor)|null>(null);
  const assistCount=useRef(0);
  const inspectBeforeWriting=useRef(false);
  const savingPromise=useRef<Promise<boolean>|null>(null);
  const [localBody, setLocalBody] = useState('');
  const [wsVersion, setWsVersion] = useState(1);
  const [dirty, setDirty] = useState(false);
  const [savingWs, setSavingWs] = useState(false);
  const [pendingLabel, setPendingLabel] = useState<string | null>(null);
  const [pendingSinceMs, setPendingSinceMs] = useState<number | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [conflictState, setConflictState] = useState<{
    localBody: string;
    serverBody: string;
    serverVersion: number;
  } | null>(null);
  const [dismissedFailedJobId, setDismissedFailedJobId] = useState<string | null>(null);
  const [highlightPara, setHighlightPara] = useState<number | null>(null);
  const [sourceRef, setSourceRef] = useState<SourceInspectTarget | null>(null);
  const [showLowFindings, setShowLowFindings] = useState(false);
  const [showAutoFacts, setShowAutoFacts] = useState(false);
  const [pasteMode, setPasteMode] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [failedConfirm, setFailedConfirm] = useState<string[] | null>(null);
  const [packetData, setPacketData] = useState<{
    items?: Array<{ ord: number; section: string; source_id?: string; body: string; reason: string }>;
    dropped?: Array<{ section: string; preview: string; reason: string }>;
  } | null>(null);
  const [entityDecisions, setEntityDecisions] = useState<Record<string, 'confirm' | 'reject'>>({});
  const [eventDecisions, setEventDecisions] = useState<Record<string, 'confirm' | 'reject'>>({});
  const [streamingText, setStreamingText] = useState('');
  const [streamingVariant, setStreamingVariant] = useState(1);
  const [chapterRemixTag, setChapterRemixTag] = useState('');
  const [deliveryEdits,setDeliveryEdits]=useState<Record<string,Record<number,string>>>({});
  const [fixPreview, setFixPreview] = useState<{ findingId: string; para: number; original: string; options: Array<{ text: string; note: string }> } | null>(null);
  const saveTimerRef = useRef<number | null>(null);
  const localBodyRef = useRef('');
  const wsVersionRef = useRef(1);
  const dirtyRef = useRef(false);
  const activeChapterIdRef = useRef<string | undefined>(undefined);

  localBodyRef.current = localBody;
  wsVersionRef.current = wsVersion;
  dirtyRef.current = dirty;

  const statusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: api.getSystemStatus,
  });
  const configured = statusQuery.data?.coreRolesConfigured ?? false;
  const needsModel = !configured && !window.__STANDALONE_HTML__;

  const deskQuery = useQuery({
    queryKey: ['chapter-desk', bookId, seq],
    queryFn: () => apiFetch<DeskPayload>(`/api/books/${encodeURIComponent(bookId)}/chapters/${seq}/detail`),
    refetchInterval: (q) => ((q.state.data?.activeJobs.length ?? 0) > 0 || Boolean(pendingLabel) ? 450 : false),
  });

  const desk = deskQuery.data;
  const chapterId = desk?.chapter.id;
  useEffect(() => {
    const root = deskRef.current;
    if (!root) return;
    const resize = new ResizeObserver(([entry]) => {
      if (entry) setDeskWidth(entry.contentRect.width);
    });
    resize.observe(root);
    return () => resize.disconnect();
  }, [chapterId, deskQuery.isError]);
  useEffect(() => {
    if (!drawer) return;
    const close = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) setDrawer(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [drawer]);
  const writingRoute=useUiStore(s=>s.route);
  const jumpTo=writingRoute.page==='writing'?writingRoute.para:undefined;
  const assets=useAssets(bookId,chapterId??'');
  const markText=(desk?.chapter.publishedAt||['committed','finalized','facts_review'].includes(desk?.chapter.status??''))?desk?.finalRevision?.body??'':localBody;
  const marks=useMemo(()=>ranges(markText,assets.items),[markText,assets.items]);
  const offsets=useMemo(()=>{
    let start=0;
    return markText.split('\n').map(line=>{const n=start;start+=line.length+1;return n;});
  },[markText]);
  useEffect(()=>{
    if(highlightPara)document.querySelector('[data-read-para="'+highlightPara+'"]')?.scrollIntoView({block:'center',behavior:'smooth'});
  },[highlightPara,chapterId]);
  useEffect(()=>{
    if(chapterId)void apiFetch('/api/library/manage',{method:'POST',body:JSON.stringify({action:'open',ids:[bookId],chapter:chapterId})}).catch(()=>{});
  },[chapterId,bookId]);
  activeChapterIdRef.current = chapterId;

  const factsQuery = useQuery({
    // 等提取事务进入待确认状态再读列表，避免沿用提取中最后一次轮询的空数组。
    queryKey: ['chapter-facts', chapterId, desk?.finalRevision?.id, desk?.chapter.status],
    enabled: Boolean(chapterId) && desk?.chapter.status === 'facts_review',
    queryFn: () => apiFetch<FactsPayload>(`/api/chapters/${encodeURIComponent(chapterId!)}/facts`),
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  // 切换章节时立即清空上一章的编辑态与待保存定时器，彻底避免 ⌘S 把上一章正文存进空白章
  useEffect(() => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    userToggledRightRef.current = false;
    setDrawer(false);
    setRightOpen(false);
    setLocalBody('');
    setWsVersion(1);
    setDirty(false);
    setSavingWs(false);
    setPendingLabel(null);
    setConflictState(null);
    setFixPreview(null);
    setHighlightPara(null);
    setPasteMode(false);
    setEntityDecisions({});
    setEventDecisions({});
    setFailedConfirm(null);
    setShowLowFindings(false);
    setPacketData(null);
    setShowPacketAdvanced(false);
    setAssistant(null);setAssistTarget(null);setAssistLock(false);
    setLookup(null);setRoom(null);setEvidence(null);setSourceRef(null);
    inspectBeforeWriting.current=false;
    setDismissedFailedJobId(null);
  }, [bookId, seq]);

  // 聚焦模式：选细纲/读纯净正文时默认收起右侧栏；一旦进入改稿且发现可一键修补的问题，自动弹开右侧检查器
  const deskStatus = desk?.chapter.status;
  useEffect(()=>{
    if(jumpTo&&chapterId){const frame=requestAnimationFrame(()=>setHighlightPara(jumpTo));return()=>cancelAnimationFrame(frame);}
  },[chapterId,jumpTo]);
  const openIssueCount =
    desk?.findings.filter((f) => f.status === 'open' && (f.severity === 'blocker' || f.severity === 'warning')).length ?? 0;
  useEffect(() => {
    if (userToggledRightRef.current) return;
    if (deskStatus === 'in_review' && openIssueCount > 0 && deskWidth >= 850) {
      setRightOpen(true);
    } else if (deskStatus && ['planned', 'outline_ready', 'outline_confirmed', 'ready_to_write'].includes(deskStatus)) {
      setRightOpen(false);
    }
  }, [deskStatus, openIssueCount, deskWidth]);

  useEffect(()=>{
    if(deskStatus==='ready_to_write'&&inspectBeforeWriting.current&&!desk?.activeJobs.length){
      inspectBeforeWriting.current=false;
      setAssistant({id:++assistCount.current,mode:'draft',tab:'references',anchor:{from:0,to:0,body:''}});
    }
  },[deskStatus,desk?.activeJobs.length]);
  // 按后端任务真实 startedAt 实时读秒：首帧即算准，切到设置页再回来永不闪现 0 秒
  const activeJobRaw = desk?.activeJobs[0] ?? null;
  const hasAnyActiveJob = Boolean(activeJobRaw);
  const activeJobStartIso = activeJobRaw?.startedAt || activeJobRaw?.createdAt || null;
  useEffect(() => {
    if (hasAnyActiveJob && pendingLabel) {
      setPendingLabel(null);
      setPendingSinceMs(null);
    }
  }, [hasAnyActiveJob, pendingLabel]);

  useEffect(() => {
    if (pendingLabel && !pendingSinceMs) {
      setPendingSinceMs(Date.now());
    } else if (!pendingLabel && pendingSinceMs) {
      setPendingSinceMs(null);
    }
  }, [pendingLabel, pendingSinceMs]);

  useEffect(() => {
    if (!hasAnyActiveJob && !pendingLabel) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [hasAnyActiveJob, activeJobStartIso, pendingLabel]);

  const parsedActiveStart = activeJobStartIso ? Date.parse(activeJobStartIso) : NaN;
  const effectiveStartMs = Number.isFinite(parsedActiveStart) ? parsedActiveStart : pendingSinceMs;
  const busySeconds =
    (hasAnyActiveJob || pendingLabel) && effectiveStartMs
      ? Math.max(0, Math.floor((Math.max(nowMs, Date.now()) - effectiveStartMs) / 1000))
      : 0;

  useEffect(() => {
    if (!desk) return;
    if (!desk.workspace) {
      setLocalBody('');
      setDirty(false);
      return;
    }
    if (!dirty && !conflictState) {
      setLocalBody(desk.workspace.body);
      setWsVersion(desk.workspace.version);
    }
  }, [desk?.chapter.id, desk?.workspace?.base_revision_id, desk?.workspace?.version, desk?.workspace?.body]);

  useEffect(() => {
    if (!showPacketAdvanced || inspectorTab !== 'outline' || !chapterId) return;
    void apiFetch<{ packet: { items: Array<{ ord: number; section: string; source_id?: string; body: string; reason: string }>; dropped: Array<{ section: string; preview: string; reason: string }> } | null }>(
      `/api/chapters/${encodeURIComponent(chapterId)}/packet?purpose=writer`,
    ).then((res) => setPacketData(res.packet)).catch(() => {});
  }, [showPacketAdvanced, inspectorTab, chapterId]);

  // 取消当前正在运行的后台任务
  const cancelJobMutation = useMutation({
    mutationFn: (jobId: string) => api.cancelJob(jobId),
    onSuccess: () => {
      setPendingLabel(null);
      pushToast('已取消当前后台任务。', 'info');
      void queryClient.invalidateQueries({ queryKey: ['chapter-desk', bookId, seq] });
      void queryClient.invalidateQueries({ queryKey: ['agent-bridge-tasks'] });
      void queryClient.invalidateQueries({ queryKey: ['system-status'] });
    },
    onError: (err) => pushToast(err instanceof Error ? err.message : '取消失败。', 'error'),
  });

  // 订阅 draft_chapter / expand_chapter / demo_draft_chapter 的实时流式正文（兼容 file:// 独立 HTML）
  const activeDraftJobId =
    desk?.activeJobs.find(
      (j) => j.type === 'draft_chapter' || j.type === 'expand_chapter' || j.type === 'demo_draft_chapter',
    )?.id ?? null;
  useEffect(() => {
    setStreamingText('');
    setStreamingVariant(1);
    if (!activeDraftJobId) return;
    return createJobEventStream(activeDraftJobId, {
      onText: (delta) => setStreamingText((prev) => prev + delta),
      onDraft: (variant, body) => {
        setStreamingVariant(variant);
        setStreamingText(body);
      },
      onFinished: () => {
        void queryClient.refetchQueries({ queryKey: ['chapter-desk', bookId, seq] });
      },
    });
  }, [activeDraftJobId, bookId, seq, queryClient]);

  const refreshDesk = () => {
    void queryClient.refetchQueries({ queryKey: ['chapter-desk', bookId, seq] });
    void queryClient.invalidateQueries({ queryKey: ['chapter-facts', chapterId] });
    void queryClient.invalidateQueries({ queryKey: ['book-outline', bookId] });
  };

  // 立即把待保存的正文落盘（定稿、重查、恢复版本或切章前必调用，防止 1 秒防抖期间丢字）
  const flushPendingSave = async (targetChId?: string): Promise<boolean> => {
    while (savingPromise.current) {
      if (!await savingPromise.current) return false;
    }
    if (targetChId && targetChId!==activeChapterIdRef.current) return false;
    const saving=saveCurrentWorkspace(targetChId);
    savingPromise.current=saving;
    try { return await saving; } finally { if(savingPromise.current===saving)savingPromise.current=null; }
  };
  const saveCurrentWorkspace = async (targetChId?: string): Promise<boolean> => {
    const cid = targetChId ?? activeChapterIdRef.current;
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (!cid || !dirtyRef.current) return true;
    const bodySnapshot = localBodyRef.current;
    const versionSnapshot = wsVersionRef.current;
    setSavingWs(true);
    try {
      const res = await apiFetch<{ version: number }>(`/api/chapters/${encodeURIComponent(cid)}/workspace`, {
        method: 'PUT',
        body: JSON.stringify({ body: bodySnapshot, version: versionSnapshot }),
      });
      if (activeChapterIdRef.current!==cid) return false;
      setWsVersion(res.version);
      wsVersionRef.current = res.version;
      const modified=bodySnapshot!==localBodyRef.current;
      setDirty(modified);
      dirtyRef.current = modified;
      setConflictState(null);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : '保存失败';
      if (msg.includes('另一个标签页') || msg.includes('VERSION_CONFLICT')) {
        try {
          const latest = await apiFetch<DeskPayload>(`/api/books/${encodeURIComponent(bookId)}/chapters/${seq}/detail`);
          setConflictState({
            localBody: bodySnapshot,
            serverBody: latest.workspace?.body ?? '',
            serverVersion: latest.workspace?.version ?? versionSnapshot + 1,
          });
        } catch {
          setConflictState({
            localBody: bodySnapshot,
            serverBody: '',
            serverVersion: versionSnapshot + 1,
          });
        }
        setNotice('另一处修改了这一章。下方已为你展示两份版本的差异对比，你的文字不会丢失。');
        return false;
      }
      setNotice(msg);
      return false;
    } finally {
      setSavingWs(false);
    }
  };

  // 自动保存（停止输入 1 秒后提交，乐观锁 VERSION_CONFLICT 绝不静默覆盖）
  const handleBodyChange = (next: string) => {
    setFailedConfirm(null);
    setLocalBody(next);
    localBodyRef.current = next;
    setDirty(true);
    dirtyRef.current = true;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    if (!chapterId) return;
    const targetCid = chapterId;
    saveTimerRef.current = window.setTimeout(() => {
      void flushPendingSave(targetCid);
    }, 1000);
  };

  const actionMutation = useMutation({
    mutationFn: async ({
      url,
      body,
      method = 'POST',
    }: {
      url: string;
      body?: unknown;
      method?: string;
      busyLabel?: string;
      toastText?: string;
    }) =>
      apiFetch<Record<string, unknown>>(url, {
        method,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      }),
    onMutate: (vars) => {
      if (vars.url.endsWith('/check') || vars.url.endsWith('/finalize')) setFailedConfirm(null);
      if (vars.busyLabel) setPendingLabel(vars.busyLabel);
    },
    onSuccess: (res, vars) => {
      refreshDesk();
      if (vars.busyLabel && !res.jobId && !res.prepareJobId && !res.extractJobId && !res.checkJobId) {
        setPendingLabel(null);
      } else if (vars.busyLabel) {
        window.setTimeout(() => setPendingLabel((cur) => (cur === vars.busyLabel ? null : cur)), 2000);
      }
      if (vars.toastText) {
        pushToast(vars.toastText, 'ok');
      }
      if (typeof res.suggestion === 'string' && res.suggestion) {
        setNotice(`建议改写：${res.suggestion}`);
      }
      if (res.autoSavedSnapshot && typeof res.autoSavedSnapshot === 'object') {
        const snap = res.autoSavedSnapshot as { revNo?: number };
        const msg = `已恢复旧版本（恢复前未保存的改动已自动存成版本 ${snap.revNo ?? ''}，随时可找回）。`;
        setNotice(msg);
        pushToast(msg, 'ok');
      }
    },
    onError: (err) => {
      setPendingLabel(null);
      const e = err as Error & { code?: string; details?: { failedChecks?: string[] } };
      if (e.details?.failedChecks && e.details.failedChecks.length > 0) {
        setFailedConfirm(e.details.failedChecks);
      } else {
        if (e.code === 'UNRESOLVED_BLOCKERS') {
          setRightOpen(true);
          setInspectorTab('findings');
        }
        const msg = e.message || '操作未成功，请重试。';
        setNotice(msg);
        pushToast(msg, 'error');
      }
    },
  });

  // ⌘S 手动存版本（严格限定仅当前章处于改稿中且有工作区时才生效，防止把上一章正文误存进空白章）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 's' &&
        chapterId &&
        desk?.chapter.status === 'in_review' &&
        Boolean(desk?.workspace) &&
        localBodyRef.current.trim().length > 0
      ) {
        e.preventDefault();
        const latestRevBody = desk?.revisions?.[0]?.body;
        if (!dirtyRef.current && latestRevBody === localBodyRef.current) {
          pushToast('正文已自动保存，无需重复建历史版本。', 'info');
          return;
        }
        void flushPendingSave(chapterId).then((ok) => {
          if (!ok) return;
          actionMutation.mutate({
            url: `/api/chapters/${encodeURIComponent(chapterId)}/revisions`,
            body: { body: localBodyRef.current },
          });
          pushToast('已存为一个新的历史版本快照（平时正文已自动保存）。', 'ok');
        });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chapterId, desk?.chapter.status, desk?.workspace]);

  if (deskQuery.isLoading) {
    return <div className="p-12 text-center text-[13.5px]" style={{ color: 'var(--text-muted)' }}>正在打开写作台…</div>;
  }
  if (deskQuery.isError || !desk) {
    return (
      <div className="p-12 text-center text-[13.5px]" style={{ color: 'var(--danger)' }}>
        打不开这一章：{deskQuery.error instanceof Error ? deskQuery.error.message : '请返回大纲重试。'}
      </div>
    );
  }

  const status = desk.chapter.status;
  function planChoice(p:{id:string;contract:DeskPayload['proposals'][number]['contract']}) {
    const edits=deliveryEdits[p.id];
    if(edits && !p.id.startsWith('spark-')) {
      const scenes=p.contract.scenes.map(sc=>{
        const goal=edits[sc.idx]?.trim();
        if(!goal || goal===(sc.delivery||sc.turn))return sc;
        return {...sc, delivery:goal,turn:goal,directives:[goal]};
      });
      if(scenes.some((x,i)=>x!==p.contract.scenes[i])) {
        return {contract:{...p.contract,scenes},source:'mixed',proposalId:null};
      }
    }
    return {contract:p.contract,source:p.id.startsWith('spark-')?'author':'ai',proposalId:p.id.startsWith('spark-')?null:p.id};
  }
  const connectModel = () => navigate({ page: 'settings', tab: 'providers' });
  const activeJob = desk.activeJobs[0] ?? null;
  const simpleStepIndex =
    ['planned', 'outline_ready'].includes(status)
      ? 1
      : ['outline_confirmed', 'questions_pending', 'ready_to_write', 'in_review'].includes(status)
        ? 2
        : 3;

  const failedChecks = desk.checkRuns.filter((r) => r.status === 'failed');
  const openBlockers = desk.findings.filter((f) => f.status === 'open' && f.severity === 'blocker');
  const openWarnings = desk.findings.filter((f) => f.status === 'open' && f.severity === 'warning');
  const hints = desk.findings.filter((f) => f.status === 'open' && f.severity === 'info');
  const readerFindings = hints.filter((f) => f.checkId === 'C12');
  const infoFindings = hints.filter((f) => f.checkId !== 'C12');
  const liveChars = status === 'in_review' ? countChars(localBody) : desk.finalRevision?.charCount ?? 0;
  const selectedDraft=selectedDraftForReview(desk.revisions,desk.finalRevision?.id??desk.workspace?.base_revision_id);
  const isBusy = Boolean(activeJob) || Boolean(pendingLabel) || assistLock;
  const locked=Boolean(desk.chapter.publishedAt)||['committed','finalized','facts_review'].includes(status);
  const sourceText=markText;
  const editableVersion=status==='in_review'&&desk.workspace&&!locked&&!isBusy&&!dirty&&!conflictState&&!desk.awaitingVariantChoice?wsVersion:null;
  const canWrite=!locked&&!desk.awaitingVariantChoice&&!pasteMode&&!activeDraftJobId;
  const readAnchor=():Anchor=>{
    const value=anchorReader.current?.();
    if(value&&value.body===sourceText)return value;
    return {from:sourceText.length,to:sourceText.length,body:sourceText};
  };
  const showAssist=(mode:AssistMode,tab?:AssistantStart['tab'],instruction?:string,cursor=false)=>{
    const anchor=readAnchor();
    setLookup(null);
    setAssistant({id:++assistCount.current,mode,tab,anchor,instruction,scope:cursor?'cursor':undefined});
  };
  const showKit=(kit:'ideas'|'templates',ideaSeed?:string)=>{
    const anchor=readAnchor();
    setLookup(null);
    setAssistant({id:++assistCount.current,mode:kit==='ideas'||locked?'chat':'continue',kit,ideaSeed,anchor});
  };
  async function openRoom(t:'versions'|'read'|SelectionTool,restoreId?:string){
    const anchor=readAnchor();
    const selected=anchor.body.slice(anchor.from,anchor.to).trim();
    if(t==='lookup'){
      setAssistant(null);setLookup(selected.slice(0,80));return;
    }
    if(t==='review'){
      if(await flushPendingSave(chapterId)&&!dirtyRef.current&&activeChapterIdRef.current===chapterId)
        navigate({page:'lab',bookId,seq,tab:'review',seed:selected});
      return;
    }
    if(t==='ideas'){showKit('ideas',selected.slice(0,500));return;}
    if(t==='read'){setRoom({kind:'read'});return;}
    if(!await flushPendingSave(chapterId)||dirtyRef.current||activeChapterIdRef.current!==chapterId)return;
    setRoom(t==='versions'?{kind:'versions',id:restoreId}:{kind:'mark',mode:t,anchor});
  }
  const applyChange=(change:AssistChange)=>{
    if(activeChapterIdRef.current!==chapterId)return;
    setLocalBody(change.body);localBodyRef.current=change.body;
    setDirty(false);dirtyRef.current=false;
    setWsVersion(change.version);wsVersionRef.current=change.version;
    setConflictState(null);setAssistTarget(null);
    queryClient.setQueryData<DeskPayload>(['chapter-desk',bookId,seq],old=>old?.workspace?{
      ...old,workspace:{...old.workspace,version:change.version,body:change.body},
    }:old);
    refreshDesk();
  };
  const activeProgressText =
    (typeof activeJob?.progress?.label === 'string' && activeJob.progress.label) ||
    (activeJob ? JOB_LABEL[activeJob.type] : null) ||
    pendingLabel;

  // 唯一主按钮（13.3）
  const pendingFacts = factsQuery.isSuccess && !factsQuery.isFetching ? factsQuery.data : undefined;
  const undecidedEntityCount =
    status === 'facts_review' && pendingFacts
      ? pendingFacts.newEntities.filter((ne) => !entityDecisions[ne.id]).length
      : 0;
  const undecidedHighCount =
    status === 'facts_review' && pendingFacts
      ? pendingFacts.events.filter((ev) => ev.risk === 'high' && !eventDecisions[ev.id]).length
      : 0;
  const undecidedCriticalCount = undecidedEntityCount + undecidedHighCount;

  const renderFactChoice = (ev: FactsPayload['events'][number]) => {
    const choice = eventDecisions[ev.id] ?? (ev.risk === 'medium' ? 'confirm' : undefined);
    return (
      <div
        key={ev.id}
        role="group"
        aria-label={ev.summary}
        className="flex flex-wrap items-start justify-between gap-2 rounded-md border px-3 py-2.5 text-[13.5px]"
        style={{
          borderColor: choice ? 'var(--border)' : 'var(--warning)',
          backgroundColor: choice ? 'transparent' : 'var(--warning-soft)',
        }}
      >
        <button type="button" className="min-w-0 flex-1 basis-48 text-left"
          disabled={!ev.evidence_para} onClick={() => setHighlightPara(ev.evidence_para)}>
          <div>{ev.summary}</div>
          <div className="mt-0.5 text-xs" style={{ color: 'var(--text-muted)' }}>
            {ev.evidence_para ? `第 ${ev.evidence_para} 段 · ` : ''}
            {ev.evidence_quote ? `“${ev.evidence_quote}”` : '未附原句'}
          </div>
        </button>
        <div className="flex shrink-0 gap-2 text-[12.5px]">
          {(['confirm', 'reject'] as const).map((action) => (
            <button key={action} type="button" aria-pressed={choice === action}
              disabled={isBusy || actionMutation.isPending}
              onClick={() => setEventDecisions((d) => ({ ...d, [ev.id]: action }))}
              className="rounded border px-2 py-0.5"
              style={{
                backgroundColor: choice !== action ? 'transparent' : action === 'reject' ? 'var(--danger)' : 'var(--accent)',
                color: choice !== action ? 'var(--text-secondary)' : action === 'reject' ? '#fff' : 'var(--accent-fg)',
                borderColor: choice === action ? 'transparent' : 'var(--border-strong)',
              }}>
              {action === 'reject' ? '忽略' : ev.risk === 'high' ? '确认' : '保留'}
            </button>
          ))}
        </div>
      </div>
    );
  };

  const triggerFinalize = async (allowFailedChecks = false) => {
    const saved = await flushPendingSave(chapterId);
    if (!saved || dirtyRef.current || chapterId !== activeChapterIdRef.current) return;
    actionMutation.mutate({
      url: `/api/chapters/${chapterId}/finalize`,
      body: {
        allowFailedChecks,
        body: localBodyRef.current,
        version: wsVersionRef.current,
      },
      busyLabel: configured ? '正在定稿并整理本章新变化…' : '正在定稿…',
    });
  };

  let primaryBtnLabel = '生成细纲';
  let onPrimaryClick: (() => void) | null = null;
  if (isBusy) {
    primaryBtnLabel = `${activeProgressText ?? '处理中'}…`;
    onPrimaryClick = null;
  } else if (needsModel && ['planned','outline_ready','outline_confirmed','questions_pending','ready_to_write'].includes(status)) {
    primaryBtnLabel = statusQuery.isLoading ? '正在读取模型设置…' : '连接模型后写作';
    onPrimaryClick = statusQuery.isLoading ? null : connectModel;
  } else if (status === 'planned') {
    primaryBtnLabel = configured ? '生成细纲' : '体验流式写作演示';
    onPrimaryClick = () =>
      configured
        ? actionMutation.mutate({
            url: `/api/chapters/${chapterId}/propose-outlines`,
            body: {},
            busyLabel: '正在构思 3 套不落俗套的细纲方案…',
          })
        : actionMutation.mutate({
            url: `/api/chapters/${chapterId}/demo-draft`,
            body: { contract: resolveSparkPack(desk.book.genre, desk.book.title).firstChapterProposals[0]?.contract },
            busyLabel: '正在流式生成示例初稿…',
          });
  } else if (status === 'outline_ready') {
    primaryBtnLabel = configured ? '重出 3 个方案' : '体验流式写作演示';
    onPrimaryClick = () =>
      configured
        ? actionMutation.mutate({
            url: `/api/chapters/${chapterId}/propose-outlines`,
            body: {},
            busyLabel: '正在重新构思 3 个新方案…',
          })
        : actionMutation.mutate({
            url: `/api/chapters/${chapterId}/demo-draft`,
            body: { contract: resolveSparkPack(desk.book.genre, desk.book.title).firstChapterProposals[0]?.contract },
            busyLabel: '正在流式生成示例初稿…',
          });
  } else if (status === 'outline_confirmed') {
    primaryBtnLabel = configured ? '准备写作材料' : '体验流式写作演示';
    onPrimaryClick = () =>
      configured
        ? actionMutation.mutate({
            url: `/api/chapters/${chapterId}/prepare`,
            busyLabel: '正在整理前文线索与写作材料…',
          })
        : actionMutation.mutate({
            url: `/api/chapters/${chapterId}/demo-draft`,
            body: {},
            busyLabel: '正在流式生成示例初稿…',
          });
  } else if (status === 'questions_pending') {
    const openPrepareQs = desk.questions.filter((q) => q.status === 'open');
    primaryBtnLabel = inspectBeforeWriting.current ? '跳过提问，查看引用' : '跳过提问，直接让 AI 写';
    onPrimaryClick = () => {
      if (openPrepareQs.length === 0) {
        actionMutation.mutate({
          url: `/api/chapters/${chapterId}/draft`,
          body: {},
          busyLabel: '正在开始按场景流式写正文…',
        });
        return;
      }
      setPendingLabel('已跳过小问题，正在自动准备写正文…');
      void Promise.all(
        openPrepareQs.map((q, idx) =>
          apiFetch(`/api/questions/${encodeURIComponent(q.id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'dismissed', autoDraft: !inspectBeforeWriting.current && idx === openPrepareQs.length - 1 }),
          }),
        ),
      )
        .then(() => {
          pushToast(inspectBeforeWriting.current?'正在准备写手引用。':'已交给 AI 自由发挥，开始准备写正文！', 'ok');
          refreshDesk();
        })
        .catch((err) => {
          setPendingLabel(null);
          pushToast(err instanceof Error ? err.message : '跳过失败，请重试。', 'error');
        });
    };
  } else if (status === 'ready_to_write') {
    primaryBtnLabel = configured ? '开始写正文' : '体验流式写作演示';
    onPrimaryClick = () =>
      actionMutation.mutate({
        url: configured ? `/api/chapters/${chapterId}/draft` : `/api/chapters/${chapterId}/demo-draft`,
        body: {},
        busyLabel: configured ? '正在准备按场景流式写正文…' : '正在流式生成示例初稿…',
      });
  } else if (status === 'in_review') {
    primaryBtnLabel = desk.awaitingVariantChoice ? '请先选定一稿' : '定稿';
    onPrimaryClick = desk.awaitingVariantChoice ? null : () => void triggerFinalize(false);
  } else if (status === 'facts_review') {
    primaryBtnLabel =
      !pendingFacts ? (factsQuery.isError ? '请重新读取变化' : '正在读取本章变化…') :
        undecidedCriticalCount > 0 ? `还有 ${undecidedCriticalCount} 项重要变化待拍板` : '确认并进入下一章';
    onPrimaryClick =
      !pendingFacts
        ? null
        : undecidedCriticalCount > 0
          ? () => {
              document.querySelector('[data-facts-critical]')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
              pushToast(`还有 ${undecidedCriticalCount} 项重要变化待确认，可在列表中逐条点选或点「全部确认」。`, 'info');
            }
          : () => {
            const facts = factsQuery.data;
            if (!facts) return;
            const entitiesPayload = facts.newEntities.map((ne) => ({
              entityId: ne.id,
              action: entityDecisions[ne.id]!,
              mergeInto: null,
              aliasIsSecret: false,
              name: null,
            }));
            const decisionsPayload = facts.events.filter((e) => e.risk !== 'low').map((ev) => ({
              eventId: ev.id,
              action: ev.risk === 'medium' ? eventDecisions[ev.id] ?? 'confirm' : eventDecisions[ev.id]!,
              edited: null,
              acknowledgedWarnings: [],
            }));
            actionMutation.mutate({
              url: `/api/chapters/${chapterId}/commit`,
              body: { entities: entitiesPayload, decisions: decisionsPayload, confirmRemainingMedium: false },
              toastText: `第 ${desk.chapter.seq} 章已记住并入库！`,
            });
          };
  } else if (status === 'committed') {
    const nextCh = desk.chaptersNav.find((c) => c.seq === seq + 1);
    primaryBtnLabel = !nextCh ? '回到大纲' :
      ['committed', 'finalized', 'facts_review'].includes(nextCh.status) ? `查看第 ${nextCh.seq} 章` : `去写第 ${nextCh.seq} 章`;
    onPrimaryClick = () =>
      nextCh
        ? navigate({ page: 'writing', bookId, seq: nextCh.seq })
        : navigate({ page: 'outline', bookId });
  }

  const inspectorOpen = rightOpen && !assistant && lookup === null;
  const useDrawer = !!assistant || (lookup !== null && !floating) || deskWidth < (inspectorOpen ? 1110 : 830);
  const directoryOpen = useDrawer ? drawer : leftOpen;
  const toggleDirectory = () => useDrawer ? setDrawer(v => !v) : setLeftOpen(v => !v);
  const toggleInspector = () => {
    userToggledRightRef.current = true;
    setDrawer(false);
    if (assistant || lookup !== null) {
      setAssistant(null);
      setLookup(null);
      setRightOpen(true);
    } else setRightOpen(v => !v);
  };
  const recheck = async () => {
    if (await flushPendingSave(chapterId) && !dirtyRef.current && activeChapterIdRef.current === chapterId) {
      actionMutation.mutate({ url: `/api/chapters/${chapterId}/check`, body: {}, busyLabel: '正在核对前文与行文问题…' });
    }
  };
  const copyChapter = async () => {
    const formatted = formatForPlatform(sourceText, { indentFirstLine: true, blankLineBetweenParas: false });
    try {
      await navigator.clipboard.writeText(formatted);
      pushToast('已按网文后台格式（首行缩进两格）复制本章！', 'ok');
    } catch {
      pushToast('复制失败，请检查浏览器剪贴板权限。', 'error');
    }
  };
  const compose: DeskGroup = { title: '写作与构思', actions: [] };
  if (canWrite) {
    compose.actions.push({ label: '自由续写', hint: '接着已有正文写下去', Icon: Sparkles, quick: 1, run: () => showAssist('continue') });
    if (status === 'in_review') compose.actions.push(
      { label: '改写润色', hint: '调整选中文字的表达', Icon: PenLine, quick: 2, run: () => showAssist('rewrite') },
      { label: '选区扩写', hint: '为选中的片段补充细节', Icon: Maximize2, run: () => showAssist('expand') },
    );
  }
  compose.actions.push(
    { label: 'AI 对话', hint: '讨论剧情或写作问题', Icon: MessageCircle, quick: canWrite ? 3 : 1, run: () => showAssist('chat') },
    { label: '单项构思', hint: '构思人物、冲突和场景', Icon: Lightbulb, run: () => showKit('ideas') },
    { label: '任务模板', hint: '套用或自建写作指令', Icon: FileStack, run: () => showKit('templates') },
  );
  const records: DeskGroup = { title: '资料与记录', actions: [
    { label: status === 'ready_to_write' ? '调整整章引用' : '参考资料', hint: '选择本次要引用的内容', Icon: BookOpen,
      quick: canWrite ? 4 : 2, run: () => showAssist(status === 'ready_to_write' ? 'draft' : locked ? 'chat' : 'continue', 'references') },
    { label: '人物词条', hint: '查询人物、别名和设定', Icon: UserRoundSearch, pressed: lookup !== null,
      run: () => lookup !== null ? setLookup(null) : void openRoom('lookup') },
    { label: '便笺', hint: '随手记录灵感和待办', Icon: NotebookPen, quick: locked ? 4 : undefined,
      run: () => showAssist(locked ? 'chat' : 'continue', 'notes') },
    { label: '生成历史', hint: '找回以前生成的内容', Icon: History, run: () => showAssist(locked ? 'chat' : 'continue', 'history') },
    { label: '版本对比', hint: '比较、命名或恢复版本', Icon: Files, run: () => void openRoom('versions') },
  ] };
  const review: DeskGroup = { title: '审阅与交稿', actions: [
    { label: '专项审稿', hint: '按指定方向审阅文稿', Icon: ClipboardCheck, run: () => void openRoom('review') },
    { label: '批注与着色', hint: '标记需要回看的段落', Icon: Highlighter, run: () => void openRoom('comment') },
    { label: '手机预览', hint: '预览小屏阅读效果', Icon: Smartphone, disabled: !sourceText.trim(), quick: locked ? 3 : undefined,
      run: () => void openRoom('read') },
  ] };
  if (status === 'in_review' && desk.workspace)
    review.actions.push({ label: '重查', hint: '重新检查前文与行文', Icon: RefreshCw, disabled: isBusy, run: recheck });
  if (sourceText.trim() && (status === 'in_review' || locked))
    review.actions.push({ label: '复制本章', hint: '按网文格式复制正文', Icon: Copy, run: copyChapter });
  review.actions.push({ label: '目录与交稿', hint: '管理章节与交稿进度', Icon: BookMarked, run: async () => {
    if (await flushPendingSave(chapterId) && !dirtyRef.current && activeChapterIdRef.current === chapterId)
      navigate({ page: 'manuscript', bookId, tab: 'chapters' });
  } });
  const manuscriptWidth = status === 'in_review' && !desk.awaitingVariantChoice ? `${maxLineWidth}em`
    : status === 'committed' ? '40em' : ['finalized', 'facts_review'].includes(status) ? '980px'
    : pasteMode || activeDraftJobId ? '680px' : '920px';

  return (
    <div ref={deskRef} className="desk-workspace flex h-full min-h-0 flex-col">
      <header className="desk-bar" role="toolbar" aria-label="章内写作工具">
        <button type="button" className="desk-btn desk-directory" aria-expanded={directoryOpen}
          title="切换章节栏" aria-label="章节目录" onClick={toggleDirectory}>
          <List size={17} /><span>章节目录</span>
        </button>
        {!pasteMode && !activeDraftJobId && <>
          <span className="desk-divider" />
          <DeskTools groups={[compose, records, review]} disabled={assistLock} />
        </>}
        <span className="desk-space" />
        {status === 'facts_review' && !isBusy && (
          <button type="button" className="desk-btn" onClick={() =>
            actionMutation.mutate({ url: `/api/chapters/${chapterId}/unfinalize`, toastText: '已退回改稿状态，可以继续修改正文。' })
          }><Undo2 size={15} />退回改稿</button>
        )}
        <button type="button" aria-expanded={inspectorOpen} disabled={assistLock} onClick={toggleInspector}
          className="desk-btn desk-check" title="切换右侧检查与版本栏"
          aria-label={openIssueCount ? `检查建议 (${openIssueCount})` : '检查与版本'}>
          <PanelRight size={16} /><span>{openIssueCount ? '检查建议' : '检查与版本'}</span>
          {openIssueCount > 0 && <b>{openIssueCount}</b>}
        </button>
        {!pasteMode && !isBusy && status !== 'finalized' && (
          <button type="button" className="nw-btn-primary desk-primary" title={primaryBtnLabel}
            disabled={!onPrimaryClick || actionMutation.isPending} onClick={() => onPrimaryClick?.()}>
            {actionMutation.isPending && <Loader2 size={14} className="animate-spin" />}
            {primaryBtnLabel}
          </button>
        )}
      </header>

      {/* 即时动态进度条（明确区分真正执行中 vs 桌面 Agent 接力等待认领，并支持随时取消） */}
      {isBusy && !activeDraftJobId && (
        <div
          className="nw-fade-in shrink-0 border-b"
          style={{
            borderColor: statusQuery.data?.writerProviderType === 'agent-bridge' ? 'var(--warning)' : 'var(--border)',
            backgroundColor: statusQuery.data?.writerProviderType === 'agent-bridge' ? 'var(--warning-soft)' : 'var(--accent-soft)',
          }}
        >
          {statusQuery.data?.writerProviderType !== 'agent-bridge' && <div className="nw-shimmer-track h-1 w-full" />}
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 text-[12.5px]" style={{ color: 'var(--text-primary)' }}>
            <div className="flex items-center gap-2">
              <Loader2 size={14} className="animate-spin shrink-0" style={{ color: statusQuery.data?.writerProviderType === 'agent-bridge' ? 'var(--warning)' : 'var(--accent)' }} />
              <div>
                <span className="font-medium">{activeProgressText || 'AI 正在处理中…'}</span>
                {statusQuery.data?.writerProviderType === 'agent-bridge' ? (
                  <span className="ml-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    · 当前为「桌面 Agent 接力」，不会自动调模型：请喊 T3 Code / Codex 接单、点顶部手动回传，或点右上角切为「Codex 本机」全自动
                  </span>
                ) : statusQuery.data?.writerProviderLabel ? (
                  <span className="ml-2 text-[12px]" style={{ color: 'var(--text-secondary)' }}>
                    · {statusQuery.data.writerProviderLabel}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="tabular-nums text-[12px]" style={{ color: 'var(--text-muted)' }}>
                已进行 {busySeconds} 秒
              </span>
              {activeJob && (
                <button
                  type="button"
                  disabled={cancelJobMutation.isPending}
                  onClick={() => cancelJobMutation.mutate(activeJob.id)}
                  className="rounded border px-2.5 py-0.5 text-[12px] transition-opacity hover:opacity-80 disabled:opacity-40"
                  style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)', color: 'var(--danger)' }}
                >
                  取消任务
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 醒目提醒条（AI 失败 / 检查未完成 / 双窗口保存冲突 / 普通提示） */}
      {desk.lastFailedJob && !activeJob && !(status === 'finalized' && desk.lastFailedJob.type === 'extract_facts') && dismissedFailedJobId !== desk.lastFailedJob.id && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-5 py-2.5 text-[13px]" style={{ borderColor: 'var(--danger)', backgroundColor: 'var(--danger-soft)', color: 'var(--text-primary)' }}>
          <div className="flex items-center gap-2">
            <AlertTriangle size={14} style={{ color: 'var(--danger)' }} />
            <span>
              <strong>{JOB_LABEL[desk.lastFailedJob.type] ?? 'AI 处理'}失败：</strong>
              {desk.lastFailedJob.errorMessage || '请求未完成，请检查模型配置或稍后重试。'}
            </span>
          </div>
          <div className="flex items-center gap-3 text-[12.5px]">
            {(desk.lastFailedJob.errorCode === 'MODEL_AUTH' || desk.lastFailedJob.errorCode === 'MODEL_NOT_CONFIGURED') && (
              <button
                type="button"
                onClick={() => navigate({ page: 'settings', tab: 'providers' })}
                className="font-medium underline"
                style={{ color: 'var(--danger)' }}
              >
                去检查密钥
              </button>
            )}
            <button
              type="button"
              onClick={() => setDismissedFailedJobId(desk.lastFailedJob!.id)}
              style={{ color: 'var(--text-secondary)' }}
            >
              知道了
            </button>
          </div>
        </div>
      )}
      {failedChecks.length > 0 && (
        <div className="flex items-center gap-2 border-b px-5 py-2 text-[12.5px]" style={{ borderColor: 'var(--warning)', backgroundColor: 'var(--warning-soft)', color: 'var(--text-primary)' }}>
          <AlertTriangle size={14} style={{ color: 'var(--warning)' }} />
          <span>未完成的检查：{failedChecks.map((f) => `${CHECK_NAME[f.checkId] ?? f.checkId}`).join('、')}。结果可能不完整。</span>
          {status === 'in_review' && desk.workspace &&
            <button type="button" className="desk-link" disabled={isBusy} onClick={recheck}>重查</button>}
        </div>
      )}
      {failedConfirm && (
        <div className="flex items-center justify-between border-b px-5 py-2.5 text-[13px]" style={{ borderColor: 'var(--warning)', backgroundColor: 'var(--warning-soft)' }}>
          <span>有检查未完成（{failedConfirm.map((id) => CHECK_NAME[id] ?? id).join('、')}），确认要仍然定稿吗？</span>
          <div className="flex items-center gap-3">
            <button type="button" onClick={() => setFailedConfirm(null)} style={{ color: 'var(--text-secondary)' }}>先去重查</button>
            <button
              type="button"
              onClick={() => {
                setFailedConfirm(null);
                void triggerFinalize(true);
              }}
              className="font-medium"
              style={{ color: 'var(--danger)' }}
            >
              仍然定稿
            </button>
          </div>
        </div>
      )}
      {conflictState !== null && (
        <div className="border-b px-5 py-3 text-[13px] space-y-2.5" style={{ borderColor: 'var(--danger)', backgroundColor: 'var(--danger-soft)', color: 'var(--text-primary)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">保存冲突：另一处也改了这一章（红字为另一处内容，绿字为你当前窗口改动）</span>
            <div className="flex items-center gap-2.5 text-[12.5px]">
              <button
                type="button"
                onClick={() => {
                  const { serverBody, serverVersion } = conflictState;
                  setLocalBody(serverBody);
                  localBodyRef.current = serverBody;
                  setWsVersion(serverVersion);
                  wsVersionRef.current = serverVersion;
                  setDirty(false);
                  dirtyRef.current = false;
                  setConflictState(null);
                  setNotice('已采用另一窗口的最新版本。');
                }}
                className="rounded border px-3 py-1"
                style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
              >
                采用另一窗口版本
              </button>
              <button
                type="button"
                onClick={async () => {
                  if (!chapterId) return;
                  try {
                    const res = await apiFetch<{ version: number }>(`/api/chapters/${encodeURIComponent(chapterId)}/workspace`, {
                      method: 'PUT',
                      body: JSON.stringify({ body: conflictState.localBody, version: conflictState.serverVersion }),
                    });
                    setWsVersion(res.version);
                    wsVersionRef.current = res.version;
                    setDirty(false);
                    dirtyRef.current = false;
                    setConflictState(null);
                    setNotice('已保留你的改动并保存成功。');
                    refreshDesk();
                  } catch (e) {
                    setNotice(e instanceof Error ? e.message : '保存仍存在冲突，请再点一次。');
                  }
                }}
                className="rounded px-3 py-1 font-medium"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                保留我的改动并保存
              </button>
            </div>
          </div>
          <div className="max-h-40 overflow-y-auto rounded border p-2.5 text-[12.5px] leading-relaxed whitespace-pre-wrap" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)' }}>
            {computeInlineEditDiff(conflictState.serverBody, conflictState.localBody).map((part, i) => (
              <span
                key={i}
                style={
                  part.kind === 'added'
                    ? { backgroundColor: 'var(--success-soft)', color: 'var(--success)' }
                    : part.kind === 'removed'
                      ? { backgroundColor: 'var(--danger-soft)', color: 'var(--danger)', textDecoration: 'line-through' }
                      : undefined
                }
              >
                {part.value}
              </span>
            ))}
          </div>
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between border-b px-5 py-1.5 text-[12.5px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-[11.5px] opacity-70">收起</button>
        </div>
      )}

      <div className="desk-body">
        {useDrawer && drawer && <button type="button" className="desk-dim" aria-label="收起章节目录" onClick={toggleDirectory} />}
        {directoryOpen && (
          <aside className={`desk-index${useDrawer ? ' desk-drawer' : ''}`} aria-label="章节目录">
            <div className="desk-index-head">
              <h2>章节目录</h2>
              <span>{desk.chaptersNav.length} 章</span>
              <button type="button" className="desk-close" aria-label="关闭章节目录" onClick={toggleDirectory}><X size={15}/></button>
            </div>
            <nav aria-label="跳转章节">
              {desk.chaptersNav.map(c => (
                <button key={c.id} type="button" aria-current={c.seq === seq ? 'page' : undefined}
                  title={`第 ${c.seq} 章 ${c.title || '未命名'}${c.status === 'committed' ? ' · 已入库' : ''}`}
                  onClick={async () => {
                    if (c.seq === seq) { setDrawer(false); return; }
                    if (!await flushPendingSave(chapterId) || dirtyRef.current || activeChapterIdRef.current !== chapterId) return;
                    setDrawer(false);
                    navigate({ page: 'writing', bookId, seq: c.seq });
                  }}>
                  <span className="desk-num">{c.seq}</span>
                  <span className="truncate">{c.title || '未命名'}</span>
                  {c.status === 'committed' && <Check size={13} aria-label="已入库" />}
                </button>
              ))}
            </nav>
            {desk.castPreview.length > 0 && (
              <details>
                <summary>主要人物 <span>{desk.castPreview.length}</span></summary>
                {desk.castPreview.map(person => <p key={person.id} title={person.description}>{person.name}</p>)}
                <button type="button" className="desk-link" disabled={assistLock} onClick={() => {
                  setDrawer(false); void openRoom('lookup');
                }}>查询人物词条 <ChevronRight size={13}/></button>
              </details>
            )}
            {!!desk.chapter.planningNotes.debts?.length && (
              <details>
                <summary>前文待回应 <span>{desk.chapter.planningNotes.debts.length}</span></summary>
                {desk.chapter.planningNotes.debts.map((d,i) => <p key={i}>{d.text}</p>)}
              </details>
            )}
          </aside>
        )}

        <section aria-label="书稿" inert={assistLock || (useDrawer && drawer)} className="desk-main">
          <div className="desk-heading" style={{ maxWidth: manuscriptWidth }}>
            <div className="desk-title">
              <h1><span>第 {desk.chapter.seq} 章</span>{desk.chapter.title || '未命名'}</h1>
              {status === 'committed' && <button type="button" className="desk-btn desk-reopen"
                disabled={isBusy || actionMutation.isPending}
                onClick={() => {
                  if (desk.chapter.publishedAt) {
                    if (!window.confirm('本章已标为已发布，解锁重开修改会影响与已发布稿件的一致性，确定继续吗？')) return;
                    actionMutation.mutate({ url: `/api/chapters/${chapterId}/reopen`, body: { unlock: true } });
                  } else {
                    actionMutation.mutate({ url: `/api/chapters/${chapterId}/reopen`, body: {} });
                  }
                }}><PencilLine size={14} />{desk.chapter.publishedAt ? '解锁重开' : '重开修改'}</button>}
            </div>
            <div className="desk-meta">
              <span className="desk-count">{liveChars > 0 || status === 'in_review' ? `${liveChars} / ${desk.chapter.targetChars} 字` : `目标 ${desk.chapter.targetChars} 字`}</span>
              {status === 'in_review' && desk.workspace && (
                <span className="desk-save" aria-live="polite">{conflictState ? '保存冲突' : savingWs ? '保存中…' : dirty ? '待保存' : '已自动保存'}</span>
              )}
              {status === 'committed' ? <>
                <span className="desk-saved"><Check size={14} />{desk.chapter.publishedAt ? '已发布 · 正文已锁定' : '已记入故事记忆'}</span>
                <span className="desk-space" />
                {!desk.chapter.publishedAt && <button type="button" className="desk-meta-btn" disabled={isBusy || actionMutation.isPending}
                  onClick={() => {
                    if (window.confirm('标为已发布后会锁定本章正文，防止误改动。确定标记吗？')) {
                      actionMutation.mutate({ url: `/api/chapters/${chapterId}/publish`, body: {}, toastText: '已标为已发布并锁定正文。' });
                    }
                  }}>标为已发布</button>}
                <button type="button" className="desk-meta-btn" onClick={() => navigate({ page: 'memory', bookId, tab: 'entities' })}>
                  查看记忆 <ArrowRight size={13} />
                </button>
              </> : !pasteMode && <ol className="desk-steps" aria-label="写作进度">
                {['选写法', '写正文', '存入记忆'].map((label, i) =>
                  <li key={label} aria-current={simpleStepIndex === i + 1 ? 'step' : undefined}>
                    {i < simpleStepIndex - 1 ? <Check size={13} /> : i + 1} {label}
                    {i < 2 && <ChevronRight size={12} aria-hidden />}
                  </li>)}
              </ol>}
            </div>
          </div>

          {/* 跳过 AI 直接贴自己的正文 */}
          {pasteMode && (
            <div className="mx-auto max-w-[680px] space-y-4">
              <h2 className="text-[17px] font-semibold" style={{ color: 'var(--text-primary)' }}>直接粘贴你写的正文</h2>
              <textarea
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
                rows={16}
                placeholder="把写好的正文粘贴到这里，保存后即可检查和定稿…"
                className="w-full rounded-md border p-4 text-[15px] leading-relaxed"
                style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
              />
              <div className="flex justify-end gap-3">
                <button type="button" onClick={() => setPasteMode(false)} className="text-[13px]" style={{ color: 'var(--text-secondary)' }}>取消</button>
                <button
                  type="button"
                  disabled={!pasteText.trim()}
                  onClick={() => {
                    actionMutation.mutate({ url: `/api/chapters/${chapterId}/paste-draft`, body: { body: pasteText } });
                    setPasteMode(false);
                    setPasteText('');
                  }}
                  className="rounded-md px-4 py-1.5 text-[13px] font-medium disabled:opacity-40"
                  style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                >
                  放进编辑区
                </button>
              </div>
            </div>
          )}

          {/* 状态 1：待写或挑细纲 */}
          {!pasteMode && !activeDraftJobId && ['planned', 'outline_ready'].includes(status) && (
            <div className="nw-fade-in mx-auto max-w-[920px] space-y-6">
              <PlanningThreads bookId={bookId} seq={seq} inspect={setSourceRef}/>
              {!configured && !statusQuery.isLoading && <QuickModelBar/>}

              <div className="flex flex-wrap items-end justify-between gap-3 border-b pb-4" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <h2 className="text-[19px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {desk.proposals.length > 0 ? '选定写法，直接开写或先调整引用'
                      : needsModel ? '本章细纲' : configured ? '本章的 3 种写法' : '体验版 · 内置写法示例'}
                  </h2>
                  <p className="mt-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    看点：{desk.chapter.beat || '按故事主线自然推进'}
                  </p>
                </div>
                <button type="button" onClick={() => setPasteMode(true)} className="text-[12.5px] underline-offset-4 hover:underline" style={{ color: 'var(--text-muted)' }}>
                  跳过，直接贴自己写的正文
                </button>
              </div>

              {(() => {
                const rawDisplayProposals =
                  desk.proposals.length > 0
                    ? desk.proposals
                    : !configured && window.__STANDALONE_HTML__
                      ? resolveSparkPack(desk.book.genre, desk.book.title).firstChapterProposals.map((sp, i) => ({
                          id: `spark-${i}`,
                          angle: sp.angle,
                          pitch: sp.pitch,
                          cliches: sp.cliches,
                          contract: sp.contract,
                          review: {},
                        }))
                      : [];
                const displayProposals =
                  desk.proposals.length > 0 || !chapterRemixTag
                    ? rawDisplayProposals
                    : applyTasteRemix(rawDisplayProposals, chapterRemixTag);
                const cliches = displayProposals[0]?.cliches ?? [];
                if (displayProposals.length === 0) {
                  return (
                    <div className="py-16 text-center text-[14px]" style={{ color: 'var(--text-muted)' }}>
                      {activeJob ? '正在构思本章细纲…' : statusQuery.isLoading ? '正在读取模型设置…'
                        : needsModel ? '连接模型后，写作台会根据本书资料生成细纲。也可以直接粘贴自己的正文。'
                        : '点右上角「生成细纲」，获取本章的 3 个方向。'}
                    </div>
                  );
                }
                return (
                  <div className="space-y-5">
                    {!configured && (
                      <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                        {needsModel ? '已保留本章细纲，连接模型后可继续写作。' : '内置体验稿仅演示操作，不会发送给模型。'}
                      </div>
                    )}
                    {cliches.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                        <span>已帮你避开的俗套：</span>
                        {cliches.slice(0, 3).map((cl) => (
                          <span key={cl.text} className="line-through opacity-80">{cl.text}</span>
                        ))}
                      </div>
                    )}
                    <div className="desk-proposals">
                      {displayProposals.map((p, idx) => (
                        <div
                          key={p.id}
                          className={`nw-card flex flex-col rounded-xl p-5 ${idx === 0 ? 'nw-card-featured' : ''}`}
                        >
                          <div className="flex-1">
                            <div className="flex items-center justify-between text-[11.5px] font-medium" style={{ color: idx === 0 ? 'var(--accent)' : 'var(--text-muted)' }}>
                              <span>{ANGLE_LABEL[p.angle] ?? p.angle}</span>
                              {idx === 0 && (
                                <span className="rounded-full px-2 py-0.5 text-[10.5px]" style={{ backgroundColor: 'var(--accent-soft)', color: 'var(--accent)' }}>推荐</span>
                              )}
                            </div>
                            <h3 className="mt-1 text-[16px] font-semibold" style={{ color: 'var(--text-primary)' }}>{p.contract.title}</h3>
                            <p className="mt-2 text-[13.5px] leading-relaxed font-medium" style={{ color: 'var(--text-primary)' }}>{p.pitch}</p>
                            <details className="mt-3 space-y-1.5 border-t pt-3 text-[12.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                              <summary>情节与结尾</summary>
                              <div><strong style={{ color: 'var(--text-primary)' }}>改变：</strong>{p.contract.change}</div>
                              <div><strong style={{ color: 'var(--text-primary)' }}>代价：</strong>{p.contract.price}</div>
                              <div><strong style={{ color: 'var(--text-primary)' }}>章末钩子：</strong>{p.contract.hook.text}</div>
                            </details>
                            <DeliveryPlan scenes={p.contract.scenes}
                              warnings={desk.proposals.find(row=>row.id===p.id)?.review?.warnings}
                              disabled={isBusy} edits={deliveryEdits[p.id]}
                              change={configured?(scene,text)=>setDeliveryEdits(prev=>({...prev,[p.id]:{...prev[p.id],[scene]:text}})):undefined}/>
                          </div>
                          <button
                            type="button"
                            disabled={isBusy || actionMutation.isPending}
                            onClick={() =>
                              needsModel ? connectModel() : configured
                                ? actionMutation.mutate({
                                    url: `/api/chapters/${chapterId}/confirm-outline`,
                                    body: {
                                      ...planChoice(p),
                                      autoDraft: true,
                                    },
                                    busyLabel: `已选定「${p.contract.title}」，正在备料并开写约 ${desk.chapter.targetChars} 字正文…`,
                                    toastText: `已选定「${p.contract.title}」，开始写这一章！`,
                                  })
                                : actionMutation.mutate({
                                    url: `/api/chapters/${chapterId}/demo-draft`,
                                    body: { contract: p.contract },
                                    busyLabel: '正在流式生成示例演示稿…',
                                  })
                            }
                            className={`${idx === 0 ? 'nw-btn-primary' : 'nw-btn-secondary'} mt-5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg py-2.5 text-[13.5px] font-medium disabled:opacity-40`}
                          >
                            {isBusy && <Loader2 size={14} className="animate-spin" />}
                            {needsModel ? '去连接模型' : configured ? '就按这个写 →' : '体验写这一章（流式演示） →'}
                          </button>
                          {(configured||window.__STANDALONE_HTML__)&&<button type="button"
                            disabled={isBusy||actionMutation.isPending}
                            className="wa-before"
                            onClick={()=>{
                              inspectBeforeWriting.current=true;
                              actionMutation.mutate({url:`/api/chapters/${chapterId}/confirm-outline`,body:{
                                ...planChoice(p),autoDraft:false,
                              },busyLabel:'正在准备本章引用，暂不写正文…'});
                            }}><BookOpen size={13}/>选这个，先看引用</button>}
                        </div>
                      ))}
                    </div>

                    {configured && <form key={chapterId} className="nw-card rounded-xl p-4" onSubmit={e=>{
                      e.preventDefault();
                      const note=String(new FormData(e.currentTarget).get('note')||'').trim();
                      if(note && !isBusy)actionMutation.mutate({url:`/api/chapters/${chapterId}/propose-outlines`,
                        body:{note},busyLabel:'正在结合你的要求重新构思…'});
                    }}>
                      <label className="block text-[13px] font-medium">这章必须写到什么？
                        <textarea required name="note" disabled={isBusy} rows={2} maxLength={1800}
                          className="mt-2 block w-full rounded-lg border px-3 py-2 font-normal leading-relaxed"
                          style={{borderColor:'var(--border)',background:'var(--bg-elevated)'}}
                          placeholder="例如：当场验证旧录音的来源，读者能看懂证据。先不揭晓幕后的人。"/>
                      </label>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                        <small style={{color:'var(--text-muted)'}}>用模型重新构思三套方案，会替换当前未选的方案和临时修改。</small>
                        <button type="submit" className="nw-btn-secondary rounded-md px-3 py-1.5 text-[13px]" disabled={isBusy}>按要求重新构思</button>
                      </div>
                    </form>}
                    <div className="flex flex-wrap items-center gap-2 border-t pt-4" style={{ borderColor: 'var(--border)' }}>
                      <span className="text-[12px]" style={{ color: 'var(--text-muted)' }}>想换个味道？</span>
                      {TASTE_MODIFIERS.chapter.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          disabled={isBusy}
                          onClick={() => {
                            if (needsModel) {
                              connectModel();
                            } else if (configured) {
                              actionMutation.mutate({
                                url: `/api/chapters/${chapterId}/propose-outlines`,
                                body: { note: tag },
                                busyLabel: `正在按「${tag}」重想 3 套方案…`,
                              });
                            } else {
                              setChapterRemixTag(`${tag}-${Date.now() % 7}`);
                              pushToast(`已按「${tag}」切换推荐视角；开启模型后可实时重捏方案`, 'info');
                            }
                          }}
                          className="nw-pill rounded-full border px-3 py-1 text-[12px] disabled:opacity-40"
                          style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}
                        >
                          {tag}
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* 实时流式写作纸面（实时字数条 + 闪烁墨水光标，让生成过程看得见摸得着） */}
          {!pasteMode && activeDraftJobId && (
            <div className="nw-fade-in mx-auto max-w-[40em] space-y-5">
              <div className="rounded-xl border p-4 space-y-2.5" style={{ borderColor: 'var(--accent)', backgroundColor: 'var(--bg-elevated)' }}>
                <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
                  <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--accent)' }}>
                    <Loader2 size={15} className="animate-spin shrink-0" />
                    <span>{activeProgressText || '正在一字一句帮你写出本章正文…'}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="tabular-nums text-[12.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
                      第 {streamingVariant} 稿 · 已写出 {countChars(streamingText)} / {desk.chapter.targetChars} 字 · {busySeconds} 秒
                    </span>
                    <button
                      type="button"
                      disabled={cancelJobMutation.isPending}
                      onClick={() => cancelJobMutation.mutate(activeDraftJobId)}
                      className="rounded border px-2.5 py-0.5 text-[12px]"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--danger)' }}
                    >
                      取消写作
                    </button>
                  </div>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full" style={{ backgroundColor: 'var(--accent-soft)' }}>
                  <div
                    className="h-full rounded-full transition-all duration-300"
                    style={{
                      width: `${Math.min(100, Math.max(6, Math.round((countChars(streamingText) / Math.max(1, desk.chapter.targetChars)) * 100)))}%`,
                      backgroundColor: 'var(--accent)',
                    }}
                  />
                </div>
              </div>
              <div className="whitespace-pre-wrap text-[17.5px] leading-[1.9]" style={{ color: 'var(--text-primary)' }}>
                {streamingText || '正在铺开开场画面…'}
                <span className="nw-stream-cursor" aria-hidden="true" />
              </div>
            </div>
          )}

          {/* 状态 2：备料与回答问题 */}
          {!pasteMode && !activeDraftJobId && ['outline_confirmed', 'questions_pending', 'ready_to_write'].includes(status) && (
            <div className="mx-auto max-w-[660px] space-y-6">
              <div className="flex items-end justify-between border-b pb-4" style={{ borderColor: 'var(--border)' }}>
                <div>
                  <h2 className="text-[19px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                    {status === 'questions_pending'
                      ? '先帮我确认这几个小问题'
                      : status === 'outline_confirmed'
                        ? isBusy
                          ? '正在核对前文并整理写作材料…'
                          : '细纲已确定，先备料再动笔'
                        : '材料已经备齐，可以动笔了'}
                  </h2>
                  <p className="mt-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
                    你的回答只给这一章写作参考，定稿前不会改动全书记忆。
                  </p>
                </div>
                <button type="button" onClick={() => setPasteMode(true)} className="text-[13px] underline-offset-4 hover:underline" style={{ color: 'var(--text-secondary)' }}>
                  我自己写，直接粘贴
                </button>
              </div>

              {desk.questions.filter((q) => q.status === 'open').length === 0 ? (
                <div className="py-12 text-center text-[14px]" style={{ color: 'var(--text-secondary)' }}>
                  没有需要额外确认的疑问，可直接开写。
                  <button className="wa-before" onClick={()=>showAssist('draft','references')}><BookOpen size={14}/>先查看本章引用和预计用量</button>
                </div>
              ) : (
                <div className="divide-y" style={{ borderColor: 'var(--border)' }}>
                  {desk.questions
                    .filter((q) => q.status === 'open')
                    .map((q) => (
                      <QuestionRow
                        key={q.id}
                        q={q}
                        onAnswer={(answer) =>
                          actionMutation.mutate({
                            url: `/api/questions/${q.id}`,
                            method: 'PATCH',
                            body: { status: 'answered', answer, autoDraft: !needsModel && !inspectBeforeWriting.current },
                          })
                        }
                        onDismiss={() =>
                          actionMutation.mutate({
                            url: `/api/questions/${q.id}`,
                            method: 'PATCH',
                            body: { status: 'dismissed', autoDraft: !needsModel && !inspectBeforeWriting.current },
                          })
                        }
                      />
                    ))}
                </div>
              )}
            </div>
          )}

          {/* 状态 3：多稿选稿 或 纯净编辑区 */}
          {!pasteMode && !activeDraftJobId && status === 'in_review' && desk.awaitingVariantChoice && (
            <div className="nw-fade-in mx-auto max-w-[920px] space-y-5">
              <h2 className="border-b pb-3 text-[18px] font-semibold" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                关键章生成了多稿，请先选定一稿进入修改
              </h2>
              <div className="grid grid-cols-2 gap-6">
                {desk.revisions
                  .filter((r) => r.kind === 'draft')
                  .map((rev) => (
                    <div key={rev.id} className="space-y-3 border-t-2 pt-3" style={{ borderColor: 'var(--border-strong)' }}>
                      <div className="flex items-center justify-between text-[13px]">
                        <span className="font-medium">第 {rev.variant} 稿 · {rev.charCount} 字</span>
                        <button
                          type="button"
                          onClick={() =>
                            actionMutation.mutate({
                              url: `/api/chapters/${chapterId}/choose-variant`,
                              body: { revisionId: rev.id },
                              busyLabel: `已选定第 ${rev.variant} 稿，正在进入编辑与核对…`,
                              toastText: `已选定第 ${rev.variant} 稿！`,
                            })
                          }
                          className="nw-btn-primary rounded-lg px-3.5 py-1.5 text-[12.5px] font-medium"
                        >
                          选这一稿
                        </button>
                      </div>
                      <ChapterDelivery draft={rev} body={rev.body}/>
                      <div className="max-h-[420px] overflow-y-auto whitespace-pre-wrap text-[14px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
                        {rev.body}
                      </div>
                    </div>
                  ))}
              </div>
            </div>
          )}

          {!pasteMode && !activeDraftJobId && status === 'in_review' && !desk.awaitingVariantChoice && (
            <div className="desk-manuscript nw-fade-in space-y-4" style={{maxWidth: manuscriptWidth}}>
              <ChapterDelivery draft={selectedDraft} body={localBody}/>
              {!configured && (
                <div className="mx-auto max-w-[40em]">
                  <QuickModelBar/>
                  <div className="border-b pb-2.5 text-[12.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}>
                    {desk.isDemoDraft ? '内置演示稿' : '当前草稿'} · {liveChars} 字。
                    {needsModel ? '连接模型后可使用续写、扩写及润色，手动编辑不受影响。' : '离线体验版仅演示操作。'}
                  </div>
                </div>
              )}
              {configured && liveChars > 0 && liveChars < Math.round(desk.chapter.targetChars * 0.85) && (
                <div className="desk-expand">
                  <span>{desk.isDemoDraft ? '离线演示短稿 · ' : ''}距目标还差约 {desk.chapter.targetChars - liveChars} 字</span>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => {
                      void flushPendingSave(chapterId).then((ok) => {
                        if (!ok) return;
                        actionMutation.mutate({
                          url: `/api/chapters/${chapterId}/expand`,
                          body: { targetChars: desk.chapter.targetChars },
                          busyLabel: `正在流式扩写补足至约 ${desk.chapter.targetChars} 字…`,
                          toastText: '已开始流式扩写本章篇幅！',
                        });
                      });
                    }}
                    className="desk-link"
                  >
                    <Wand2 size={13} />
                    一键扩写补足到 {desk.chapter.targetChars} 字
                  </button>
                </div>
              )}
              {desk.autofixAvailable && (
                <div className="mx-auto flex max-w-[40em] items-center justify-between border-b pb-3 text-[13px]" style={{ borderColor: 'var(--border)' }}>
                  <span style={{ color: 'var(--text-secondary)' }}>
                    后台有一份自动修正版（你修改过正文，系统没有擅自覆盖你的文字）。
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      handleBodyChange(desk.autofixAvailable!.body);
                      pushToast('已载入自动修正版。', 'ok');
                    }}
                    className="font-medium underline"
                    style={{ color: 'var(--accent)' }}
                  >
                    载入替换
                  </button>
                </div>
              )}
              <ChapterEditor
                key={chapterId}
                anchorReader={anchorReader}
                authorMarks={marks}
                onTool={t=>void openRoom(t)}
                assistTarget={assistTarget}
                onAssist={(mode,instruction)=>showAssist(mode,undefined,instruction,mode==='continue')}
                body={localBody}
                highlightPara={highlightPara}
                onChangeBody={handleBodyChange}
                onRequestRewrite={async ({ before, selection, after, instruction }) => {
                  const anchor=readAnchor();
                  const chosen=anchor.body.slice(anchor.from,anchor.to);
                  if(!chosen.trim()||chosen!==selection.trim()||!await flushPendingSave(chapterId)||activeChapterIdRef.current!==chapterId){
                    throw new Error('原稿或选区已变化，请重新选中要修改的文字。');
                  }
                  const res = await apiFetch<{ options?: Array<{ text: string; note: string }>;id?:string;jobId?:string }>(
                    `/api/chapters/${chapterId}/rewrite`, {
                      method:'POST',
                      body:JSON.stringify({before,selection,after,instruction,count:2,source:anchor.body,input:{
                        mode:'rewrite',scope:'selection',instruction,from:anchor.from,to:anchor.to,
                        target:Math.min(20000,Math.max(10,countChars(chosen))),refs:blankReferences(),
                      }}),
                    });
                  if(res.id&&res.jobId&&activeChapterIdRef.current===chapterId){
                    setAssistant({id:++assistCount.current,mode:'rewrite',anchor,instruction,job:{id:res.id,jobId:res.jobId}});
                    refreshDesk();
                  }
                  return res.options??[];
                }}
                onSaveStyleSample={(text) => {
                  actionMutation.mutate({
                    url: `/api/books/${bookId}/samples`,
                    body: { kind: 'narration', body: text, source: 'final_chapter' },
                  });
                  setNotice('已收藏到本书文风样例。');
                }}
              />
            </div>
          )}

          {/* 状态 4：确认变化（13.3 极简分组，1 分钟确认；重要变化必须显式拍板，提取失败绝不卡死） */}
          {!pasteMode && ['finalized', 'facts_review'].includes(status) && (
            <div className="desk-facts mx-auto max-w-[980px]">
              <div className="space-y-6">
                <h2 className="border-b pb-3 text-[18px] font-semibold" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                  {status === 'finalized'
                    ? activeJob
                      ? '正在整理本章新发生的变化…'
                      : '正文已保存，故事记忆待整理'
                    : '确认要记入故事的变化'}
                </h2>

                {status === 'finalized' && !activeJob && (
                  <div className="rounded-lg border p-4 space-y-3 text-[13px]" style={{ borderColor: 'var(--warning)', backgroundColor: 'var(--warning-soft)' }}>
                    <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
                      {desk.lastFailedJob?.type === 'extract_facts' && desk.lastFailedJob.errorMessage
                        ? desk.lastFailedJob.errorMessage : '还没有提取本章变化。可以稍后重试，也可以跳过提取后手动整理。'}
                      {(!configured || ['MODEL_AUTH', 'MODEL_NOT_CONFIGURED'].includes(desk.lastFailedJob?.errorCode ?? '')) &&
                        <button type="button" onClick={connectModel} className="desk-link ml-2">检查模型设置</button>}
                    </div>
                    <div className="flex flex-wrap gap-2.5">
                      {configured && (
                        <button
                          type="button" disabled={isBusy || actionMutation.isPending}
                          onClick={() => actionMutation.mutate({ url: `/api/chapters/${chapterId}/retry-extract`, body: {} })}
                          className="rounded-md px-3.5 py-1.5 text-[12.5px] font-medium"
                          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
                        >
                          重试整理变化
                        </button>
                      )}
                      <button
                        type="button" disabled={isBusy || actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ url: `/api/chapters/${chapterId}/skip-extract`, body: {} })}
                        className="rounded-md border px-3.5 py-1.5 text-[12.5px] font-medium"
                        style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
                      >
                        跳过提取，直接入库
                      </button>
                      <button
                        type="button" disabled={isBusy || actionMutation.isPending}
                        onClick={() => actionMutation.mutate({ url: `/api/chapters/${chapterId}/unfinalize`, body: {} })}
                        className="rounded-md px-2.5 py-1.5 text-[12.5px]"
                        style={{ color: 'var(--text-secondary)' }}
                      >
                        退回改稿
                      </button>
                    </div>
                  </div>
                )}

                {status === 'facts_review' && desk.chapter.extractionReport.skippedReason && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3.5 py-2.5 text-[12.5px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
                    <span>{desk.chapter.extractionReport.skippedReason}</span>
                    {configured && (
                      <button
                        type="button"
                        onClick={() => actionMutation.mutate({ url: `/api/chapters/${chapterId}/retry-extract`, body: {} })}
                        className="font-medium"
                        style={{ color: 'var(--accent)' }}
                      >
                        用 AI 重新整理
                      </button>
                    )}
                  </div>
                )}

                {status === 'facts_review' && !pendingFacts && (
                  <div className="text-[13px]" role="status">
                    {factsQuery.isError ? <>
                      读取变化列表失败，定稿和已提取的记录都已保留。
                      <button type="button" className="nw-btn-secondary ml-2" onClick={() => void factsQuery.refetch()}>重新读取变化</button>
                    </> : '正在读取本章变化…'}
                  </div>
                )}
                {status === 'facts_review' && factsQuery.data && (
                  <>
                    {!!factsQuery.data.report?.dropped?.length && (
                      <details className="my-3 rounded-lg border px-3 py-2 text-[13px]" style={{borderColor:'var(--border-strong)'}}
                        open={factsQuery.data.report.dropped.some(row => row.rule === 'V02')}>
                        <summary className="cursor-pointer font-medium">未记入的变化（{factsQuery.data.report.dropped.length}）</summary>
                        <p className="mt-1 text-[12px]" style={{color:'var(--text-secondary)'}}>以下记录保留原文供核对，确认本章后也不会写入故事记忆。其余变化可以继续确认。</p>
                        {factsQuery.data.report.dropped.map((row,index)=><div key={index} className="mt-2 border-t pt-2" style={{borderColor:'var(--border)'}}>
                          <p>{row.summary}</p>
                          {row.quote && <blockquote className="mt-1">“{row.quote}”</blockquote>}
                          <p className="text-[12px]" style={{color:'var(--text-secondary)'}}>{row.reason}</p>
                        </div>)}
                      </details>
                    )}
                    {/* 需要你拍板（新人物 & 高风险：支持逐条选择，也提供一键全部确认） */}
                    {(factsQuery.data.newEntities.length > 0 || factsQuery.data.events.some((e) => e.risk === 'high')) && (
                      <section data-facts-critical className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px]">
                          <span className="font-medium" style={{ color: 'var(--warning)' }}>
                            需要你亲自拍板（{factsQuery.data.newEntities.length + factsQuery.data.events.filter((e) => e.risk === 'high').length}）
                          </span>
                          {undecidedCriticalCount > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextEnt: Record<string, 'confirm' | 'reject'> = { ...entityDecisions };
                                for (const ne of factsQuery.data!.newEntities) {
                                  if (!nextEnt[ne.id]) nextEnt[ne.id] = 'confirm';
                                }
                                const nextEv: Record<string, 'confirm' | 'reject'> = { ...eventDecisions };
                                for (const ev of factsQuery.data!.events) {
                                  if (ev.risk === 'high' && !nextEv[ev.id]) nextEv[ev.id] = 'confirm';
                                }
                                setEntityDecisions(nextEnt);
                                setEventDecisions(nextEv);
                                pushToast('已全部标为确认，核对无误后点右上角即可入库。', 'ok');
                              }}
                              className="nw-btn-secondary rounded px-2.5 py-0.5 text-[12px]"
                            >
                              一键确认剩余 {undecidedCriticalCount} 项
                            </button>
                          )}
                        </div>
                        {factsQuery.data.newEntities.map((ne) => {
                          const dec = entityDecisions[ne.id];
                          return (
                            <div
                              key={ne.id}
                              className="flex items-center justify-between rounded-md border px-3 py-2.5 text-[13.5px]"
                              style={{
                                borderColor: dec ? 'var(--border)' : 'var(--warning)',
                                backgroundColor: dec ? 'transparent' : 'var(--warning-soft)',
                              }}
                            >
                              <div>
                                <span className="font-medium">新出现：{ne.name}</span>
                                {ne.description && <span className="ml-2 text-[12.5px]" style={{ color: 'var(--text-muted)' }}>{ne.description}</span>}
                              </div>
                              <div className="flex shrink-0 gap-2 text-[12.5px]">
                                <button
                                  type="button"
                                  onClick={() => setEntityDecisions((d) => ({ ...d, [ne.id]: 'confirm' }))}
                                  className="rounded px-2 py-0.5"
                                  style={{
                                    backgroundColor: dec === 'confirm' ? 'var(--accent)' : 'transparent',
                                    color: dec === 'confirm' ? 'var(--accent-fg)' : 'var(--text-primary)',
                                    border: dec === 'confirm' ? 'none' : '1px solid var(--border-strong)',
                                  }}
                                >
                                  记住
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEntityDecisions((d) => ({ ...d, [ne.id]: 'reject' }))}
                                  className="rounded px-2 py-0.5"
                                  style={{
                                    backgroundColor: dec === 'reject' ? 'var(--danger)' : 'transparent',
                                    color: dec === 'reject' ? '#fff' : 'var(--text-secondary)',
                                    border: dec === 'reject' ? 'none' : '1px solid var(--border-strong)',
                                  }}
                                >
                                  不记
                                </button>
                              </div>
                            </div>
                          );
                        })}
                        {factsQuery.data.events.filter((e) => e.risk === 'high').map(renderFactChoice)}
                      </section>
                    )}

                    {factsQuery.data.events.some((e) => e.risk === 'medium') && (
                      <section className="space-y-2">
                        <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-secondary)' }}>
                          请扫一眼（{factsQuery.data.events.filter((e) => e.risk === 'medium').length}）
                        </div>
                        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
                          这些变化默认保留。点引句核对原文，选择「忽略」的条目不会记入故事记忆。
                        </p>
                        {factsQuery.data.events.filter((e) => e.risk === 'medium').map(renderFactChoice)}
                      </section>
                    )}

                    {/* 已自动记好（低风险默认收起） */}
                    {factsQuery.data.events.some((e) => e.risk === 'low') && (
                      <section>
                        <button
                          type="button"
                          onClick={() => setShowAutoFacts((v) => !v)}
                          className="flex items-center gap-1 text-[12.5px]"
                          style={{ color: 'var(--text-muted)' }}
                        >
                          {showAutoFacts ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          已自动记好（{factsQuery.data.events.filter((e) => e.risk === 'low').length}）
                        </button>
                        {showAutoFacts && (
                          <div className="mt-2 space-y-1.5 pl-4 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                            {factsQuery.data.events
                              .filter((e) => e.risk === 'low')
                              .map((ev) => (
                                <div key={ev.id}>{ev.summary}</div>
                              ))}
                          </div>
                        )}
                      </section>
                    )}
                  </>
                )}
              </div>

              <div className="desk-proof text-[16px] leading-[1.9]" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                <h2>本章正文</h2>
                {(desk.finalRevision?.body ?? '').split('\n').map((line, i) => (
                  <p
                    key={i}
                    data-read-para={i+1}
                    className="mb-3 rounded px-1"
                    style={highlightPara === i + 1 ? { backgroundColor: 'var(--accent-soft)' } : undefined}
                  >
                    <MarkedLine line={line} start={offsets[i]??0} items={marks}/>
                  </p>
                ))}
              </div>
            </div>
          )}

          {/* 状态 5：已入库完成只读查看 */}
          {!pasteMode && status === 'committed' && (
            <div className="desk-manuscript mx-auto max-w-[40em] space-y-4">
              <ChapterDelivery draft={selectedDraft} body={desk.finalRevision?.body??''}/>
              <div className="space-y-4 text-[17px] leading-[1.9]" style={{ color: 'var(--text-primary)' }}>
                {(desk.finalRevision?.body ?? '').split('\n').map((line, i) => (
                  <p key={i} data-read-para={i+1} className={highlightPara===i+1?'nw-para-highlight':''}>
                    <MarkedLine line={line} start={offsets[i]??0} items={marks}/>
                  </p>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* 右栏：精简 3 标签检查器（问题 / 细纲 / 版本） */}
        {assistant&&chapterId&&!pasteMode&&!activeDraftJobId&&<WritingAssistant key={chapterId+'-'+assistant.id}
          bookId={bookId} chapterId={chapterId} seq={seq} source={sourceText} version={dirty?null:wsVersion}
          targetChars={desk.chapter.targetChars} ready={status==='ready_to_write'}
          locked={locked} canWrite={canWrite} busy={isBusy} start={assistant}
          mark={setAssistTarget} readAnchor={readAnchor} onClose={()=>setAssistant(null)}
          onLock={setAssistLock} onRefresh={refreshDesk} onChange={applyChange}
          flush={async()=>{
            if(conflictState||!(await flushPendingSave(chapterId))||dirtyRef.current)return null;
            if(chapterId!==activeChapterIdRef.current)return null;
            return {body:locked?sourceText:localBodyRef.current,version:desk.workspace?wsVersionRef.current:0};
          }}/>}
        {lookup!==null&&!assistant&&chapterId&&!pasteMode&&!activeDraftJobId&&<DeskLookup key={chapterId+lookup}
          bookId={bookId} seq={status==='committed'?seq:Math.max(0,seq-1)} assets={assets} initial={lookup}
          close={()=>setLookup(null)} inspect={(target,asOf,view)=>setEvidence({target,asOf,view})}
          create={name=>showKit('ideas',name)} floating={floating} toggle={()=>setFloating(v=>!v)}/>}
        {inspectorOpen && (
          <aside aria-label="检查与版本" className="desk-inspector flex w-[312px] shrink-0 flex-col border-l text-[13px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-chrome)' }}>
            <div className="flex shrink-0 border-b px-3" style={{ borderColor: 'var(--border)' }}>
              {[
                { id: 'findings', label: `问题${openBlockers.length + openWarnings.length > 0 ? ` ${openBlockers.length + openWarnings.length}` : ''}` },
                { id: 'outline', label: '细纲' },
                { id: 'versions', label: '版本' },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={t.id === inspectorTab}
                  onClick={() => setInspectorTab(t.id as typeof inspectorTab)}
                  className="border-b-2 px-3 py-2.5 text-[12.5px]"
                  style={{
                    borderColor: inspectorTab === t.id ? 'var(--accent)' : 'transparent',
                    color: inspectorTab === t.id ? 'var(--text-primary)' : 'var(--text-muted)',
                    fontWeight: inspectorTab === t.id ? 600 : 400,
                  }}
                >
                  {t.label}
                </button>
              ))}
              <button type="button" className="desk-close" onClick={toggleInspector} aria-label="关闭检查与版本"><X size={16} /></button>
            </div>

            <div className="flex-1 overflow-y-auto px-4 py-4">
              {inspectorTab === 'findings' && (
                <div className="space-y-4">
                  <CheckCoverage runs={desk.checkRuns} names={CHECK_NAME} important={desk.chapter.isKey} edited={dirty||desk.findings.some(f=>f.possiblyOutdated)}/>
                  {openBlockers.length === 0 && openWarnings.length === 0 && failedChecks.length === 0 && (
                    <div className="py-6 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                      {desk.checkRuns.length === 0 ? '还没有跑过检查' : '暂未发现需要马上处理的问题'}
                    </div>
                  )}

                  {openBlockers.map((f) => (
                    <FindingItem
                      key={f.id}
                      f={f}
                      defaultBackfillSeq={Math.max(0, seq - 1)}
                      onJump={() => setHighlightPara(f.para)}
                      onOpenSource={(s) => setSourceRef(s)}
                      onSuggestFix={
                        status === 'in_review'
                          ? async () => {
                              try {
                                const res = await apiFetch<{ para: number; original: string; options: Array<{ text: string; note: string }> }>(
                                  `/api/findings/${f.id}/suggest-fix`,
                                  { method: 'POST' },
                                );
                                setFixPreview({ findingId: f.id, ...res });
                              } catch (err) {
                                pushToast(err instanceof Error ? err.message : '生成修改建议失败，请重试。', 'error');
                              }
                            }
                          : undefined
                      }
                      fixPreview={fixPreview?.findingId === f.id ? fixPreview : null}
                      onApplyFix={(newText) => {
                        if (!fixPreview) return;
                        const lines = localBody.split('\n');
                        if (fixPreview.para >= 1 && fixPreview.para <= lines.length) {
                          lines[fixPreview.para - 1] = newText;
                          handleBodyChange(lines.join('\n'));
                        }
                        actionMutation.mutate({
                          url: `/api/findings/${f.id}`,
                          method: 'PATCH',
                          body: { status: 'fixed', resolutionNote: '已采用 AI 修改' },
                        });
                        setFixPreview(null);
                      }}
                      onDismissFix={() => setFixPreview(null)}
                      onBackfill={
                        f.claimId
                          ? async ({ seq: evSeq, summary }) => {
                              await apiFetch(`/api/claims/${encodeURIComponent(f.claimId!)}/backfill`, {
                                method: 'POST',
                                body: JSON.stringify({
                                  seq: evSeq,
                                  authorOnly: false,
                                  acknowledgedWarnings: [],
                                  event: {
                                    kind: 'event',
                                    summary,
                                    evidence: { para: f.para ?? 1, quote: f.quote || summary },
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
                              });
                              actionMutation.mutate({
                                url: `/api/findings/${f.id}`,
                                method: 'PATCH',
                                body: { status: 'accepted_new', resolutionNote: '已补进故事记忆' },
                              });
                              setNotice(`已将前文事实补进第 ${evSeq} 章的故事记忆。`);
                            }
                          : undefined
                      }
                      onResolve={(st, note) =>
                        actionMutation.mutate({
                          url: `/api/findings/${f.id}`,
                          method: 'PATCH',
                          body: { status: st, resolutionNote: note },
                        })
                      }
                    />
                  ))}

                  {openWarnings.map((f) => (
                    <FindingItem
                      key={f.id}
                      f={f}
                      defaultBackfillSeq={Math.max(0, seq - 1)}
                      onJump={() => setHighlightPara(f.para)}
                      onOpenSource={(s) => setSourceRef(s)}
                      onSuggestFix={
                        status === 'in_review'
                          ? async () => {
                              try {
                                const res = await apiFetch<{ para: number; original: string; options: Array<{ text: string; note: string }> }>(
                                  `/api/findings/${f.id}/suggest-fix`,
                                  { method: 'POST' },
                                );
                                setFixPreview({ findingId: f.id, ...res });
                              } catch (err) {
                                pushToast(err instanceof Error ? err.message : '生成修改建议失败，请重试。', 'error');
                              }
                            }
                          : undefined
                      }
                      fixPreview={fixPreview?.findingId === f.id ? fixPreview : null}
                      onApplyFix={(newText) => {
                        if (!fixPreview) return;
                        const lines = localBody.split('\n');
                        if (fixPreview.para >= 1 && fixPreview.para <= lines.length) {
                          lines[fixPreview.para - 1] = newText;
                          handleBodyChange(lines.join('\n'));
                        }
                        actionMutation.mutate({
                          url: `/api/findings/${f.id}`,
                          method: 'PATCH',
                          body: { status: 'fixed', resolutionNote: '已采用 AI 修改' },
                        });
                        setFixPreview(null);
                      }}
                      onDismissFix={() => setFixPreview(null)}
                      onBackfill={
                        f.claimId
                          ? async ({ seq: evSeq, summary }) => {
                              await apiFetch(`/api/claims/${encodeURIComponent(f.claimId!)}/backfill`, {
                                method: 'POST',
                                body: JSON.stringify({
                                  seq: evSeq,
                                  authorOnly: false,
                                  acknowledgedWarnings: [],
                                  event: {
                                    kind: 'event',
                                    summary,
                                    evidence: { para: f.para ?? 1, quote: f.quote || summary },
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
                              });
                              actionMutation.mutate({
                                url: `/api/findings/${f.id}`,
                                method: 'PATCH',
                                body: { status: 'accepted_new', resolutionNote: '已补进故事记忆' },
                              });
                              setNotice(`已将前文事实补进第 ${evSeq} 章的故事记忆。`);
                            }
                          : undefined
                      }
                      onResolve={(st, note) =>
                        actionMutation.mutate({
                          url: `/api/findings/${f.id}`,
                          method: 'PATCH',
                          body: { status: st, resolutionNote: note },
                        })
                      }
                    />
                  ))}

                  {readerFindings.length > 0 && (
                    <section aria-label="陌生读者反馈" className="space-y-2">
                      <h3 className="text-xs font-medium" style={{ color: 'var(--text-secondary)' }}>
                        陌生读者反馈（{readerFindings.length}）
                      </h3>
                      {readerFindings.map((f) => {
                        const quote = f.quote.trim();
                        let para = f.para;
                        // 改稿后只追踪可确认的段落，避免把读者意见跳到同段号的新内容上。
                        if (quote && (!para || !markText.split('\n')[para - 1]?.includes(quote))) {
                          const first = markText.indexOf(quote);
                          para = first >= 0 && first === markText.lastIndexOf(quote)
                            ? markText.slice(0, first).split('\n').length
                            : null;
                        }
                        if (para && !offsets[para - 1] && para !== 1) para = null;
                        return (
                          <div key={f.id} className="space-y-1.5 border-b pb-3 text-[12.5px]" style={{ borderColor: 'var(--border)' }}>
                            <p>{f.message}</p>
                            {para ? (
                              <button type="button" onClick={() => setHighlightPara(para)}
                                className="block w-full text-left" style={{ color: 'var(--accent)' }}>
                                {quote && <span className="block" style={{ color: 'var(--text-secondary)' }}>“{quote}”</span>}
                                <span className="underline">定位本章第 {para} 段</span>
                              </button>
                            ) : (
                              <p style={{ color: 'var(--text-muted)' }}>
                                {quote ? `“${quote}” · 无法唯一定位，请重查` : '未附定位信息'}
                              </p>
                            )}
                            {f.suggestion && <p style={{ color: 'var(--text-secondary)' }}>{f.suggestion}</p>}
                          </div>
                        );
                      })}
                    </section>
                  )}
                  {infoFindings.length > 0 && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowLowFindings((v) => !v)}
                        className="flex items-center gap-1 text-[12px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        {showLowFindings ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        小提示（{infoFindings.length}）
                      </button>
                      {showLowFindings && (
                        <div className="mt-2 space-y-3">
                          {infoFindings.map((f) => (
                            <div key={f.id} className="border-b pb-2 text-[12.5px]" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
                              {f.message}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'outline' && (
                <div className="space-y-4 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
                  {desk.confirmedOutline ? (
                    <div className="space-y-2">
                      <div className="font-medium" style={{ color: 'var(--text-primary)' }}>{desk.confirmedOutline.pitch}</div>
                      <pre className="whitespace-pre-wrap font-sans text-[12px] leading-relaxed">
                        {JSON.stringify((desk.confirmedOutline.contract as { summary?: string }).summary ?? '', null, 2).replace(/^"|"$/g, '')}
                      </pre>
                    </div>
                  ) : (
                    <div className="py-6 text-center" style={{ color: 'var(--text-muted)' }}>尚未确认本章细纲</div>
                  )}

                  {/* 进阶：AI 参考材料包（默认折叠，不打扰日常写作） */}
                  {chapterId && (
                    <div className="border-t pt-3" style={{ borderColor: 'var(--border)' }}>
                      <button
                        type="button"
                        onClick={() => setShowPacketAdvanced((v) => !v)}
                        className="flex w-full items-center justify-between text-[12px]"
                        style={{ color: 'var(--text-muted)' }}
                      >
                        <span>AI 写作参考材料（进阶）</span>
                        {showPacketAdvanced ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      </button>

                      {showPacketAdvanced&&<div className="wa-stack mt-3">
                        <button className="wa-before" onClick={()=>showAssist(status==='ready_to_write'?'draft':locked?'chat':'continue','references')}>调整新任务的资料</button>
                        <small>上次整章备料 · 写手视角</small>
                        {packetData?.items?.map(m=><details key={m.ord}>
                          <summary>{m.reason}</summary><p className="whitespace-pre-wrap">{m.body}</p>
                        </details>)}
                        {!packetData?.items?.length&&<small>本章暂未备料。</small>}
                      </div>}
                    </div>
                  )}
                </div>
              )}

              {inspectorTab === 'versions' && (
                <div className="space-y-2">
                  <button type="button" className="nk-link" onClick={()=>void openRoom('versions')}>版本对比与命名</button>
                  {status === 'in_review' && localBody.trim() && (
                    <button
                      type="button"
                      onClick={() => actionMutation.mutate({ url: `/api/chapters/${chapterId}/revisions`, body: { body: localBody } })}
                      className="mb-3 flex w-full items-center justify-center gap-1 rounded border py-1.5 text-[12.5px]"
                      style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                    >
                      <Save size={13} />
                      保存当前版本
                    </button>
                  )}
                  {desk.revisions.map((r) => (
                    <div key={r.id} className="flex items-center justify-between border-b py-2 text-[12.5px]" style={{ borderColor: 'var(--border)' }}>
                      <div>
                        <div style={{ color: 'var(--text-primary)' }}>
                          版本 {r.revNo}（{r.kind === 'final' ? '定稿' : r.kind === 'draft' ? '初稿' : r.kind === 'autofix' ? '自动修' : '手改'}）
                        </div>
                        <div className="text-[11px] tabular-nums" style={{ color: 'var(--text-muted)' }}>{r.charCount} 字</div>
                      </div>
                      {status === 'in_review' && (
                        <button
                          type="button"
                          onClick={()=>void openRoom('versions',r.id)}
                          className="text-[12px]"
                          style={{ color: 'var(--accent)' }}
                        >
                          恢复前对比
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </aside>
        )}
      </div>

      {room?.kind==='read'&&<ReadingRoom title={withNumber(seq,desk.chapter.title)} body={sourceText} close={()=>setRoom(null)}/>}
      {room?.kind==='versions'&&chapterId&&<VersionRoom bookId={bookId} seq={seq} chapterId={chapterId} source={sourceText}
        restoreId={room.id} version={editableVersion} change={applyChange} refresh={refreshDesk} close={()=>setRoom(null)}/>}
      {room?.kind==='mark'&&chapterId&&<MarkRoom chapterId={chapterId} assets={assets} anchor={room.anchor} initial={room.mode}
        jump={p=>{setHighlightPara(null);requestAnimationFrame(()=>setHighlightPara(p));}}
        version={editableVersion} change={applyChange} close={()=>setRoom(null)}/>}
      {evidence&&<SourceDrawer bookId={bookId} {...evidence} onClose={()=>setEvidence(null)}/>}
      {sourceRef && (
        <SourceDrawer
          bookId={bookId}
          asOf={Math.max(0, seq - 1)}
          view="author"
          target={sourceRef}
          onClose={() => setSourceRef(null)}
        />
      )}
    </div>
  );
}

function QuestionRow({
  q,
  onAnswer,
  onDismiss,
}: {
  q: { id: string; question: string; why: string; options: string[] };
  onAnswer: (a: string) => void;
  onDismiss: () => void;
}) {
  const [val, setVal] = useState('');
  return (
    <div className="py-4 space-y-2.5">
      <div className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>{q.question}</div>
      {q.why && <div className="text-[12.5px]" style={{ color: 'var(--text-muted)' }}>{q.why}</div>}
      {q.options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {q.options.map((opt) => (
            <button
              key={opt}
              type="button"
              onClick={() => onAnswer(opt)}
              className="rounded-full border px-3 py-1 text-[12.5px]"
              style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            >
              {opt}
            </button>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <input
          value={val}
          onChange={(e) => setVal(e.target.value)}
          placeholder="直接写一句你的决定…"
          className="flex-1 rounded-md border px-3 py-1.5 text-[13px]"
          style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-primary)' }}
        />
        <button
          type="button"
          disabled={!val.trim()}
          onClick={() => onAnswer(val.trim())}
          className="rounded-md px-3 py-1.5 text-[12.5px] font-medium disabled:opacity-40"
          style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
        >
          确定
        </button>
        <button type="button" onClick={onDismiss} className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
          自由发挥
        </button>
      </div>
    </div>
  );
}

function FindingItem({
  f,
  defaultBackfillSeq = 0,
  onJump,
  onOpenSource,
  onSuggestFix,
  fixPreview,
  onApplyFix,
  onDismissFix,
  onBackfill,
  onResolve,
}: {
  f: DeskPayload['findings'][number];
  defaultBackfillSeq?: number;
  onJump: () => void;
  onOpenSource: (s: SourceInspectTarget) => void;
  onSuggestFix?: () => Promise<void>;
  fixPreview?: { original: string; options: Array<{ text: string; note: string }> } | null;
  onApplyFix?: (newText: string) => void;
  onDismissFix?: () => void;
  onBackfill?: (input: { seq: number; summary: string }) => Promise<void>;
  onResolve: (status: string, note: string) => void;
}) {
  const isBlocker = f.severity === 'blocker';
  const [loadingFix, setLoadingFix] = useState(false);
  const [backfillOpen, setBackfillOpen] = useState(false);
  const [backfillSeq, setBackfillSeq] = useState(defaultBackfillSeq);
  const [backfillSummary, setBackfillSummary] = useState(f.quote || f.message);
  const [backfilling, setBackfilling] = useState(false);
  return (
    <div className="border-b pb-3 space-y-1.5" style={{ borderColor: 'var(--border)' }}>
      <button type="button" onClick={onJump} className="block w-full text-left">
        <div className="flex items-center gap-1.5 text-[12px] font-medium" style={{ color: isBlocker ? 'var(--danger)' : 'var(--warning)' }}>
          <span>{isBlocker ? '● 必须先处理' : '○ 建议留意'}</span>
          {f.possiblyOutdated && <span className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>可能已过时</span>}
        </div>
        <div className="mt-1 text-[13px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>{f.message}</div>
        {f.quote && <div className="mt-0.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>“{f.quote}”</div>}
      </button>
      <div className="flex flex-wrap gap-1.5 text-[11.5px]" style={{color:'var(--text-muted)'}}>
        {f.quote&&f.para&&<span>本章第 {f.para} 段</span>}
        {!f.evidence.length&&!f.quote&&<span>未附引文，需自行核对</span>}
        {f.evidence.map((e,i)=>e.seq===null?<span key={i}>{e.quote||'来源待定位'}</span>:
          <button key={i} type="button" className="underline" style={{color:'var(--accent)'}}
            onClick={()=>onOpenSource({title:f.message,seq:e.seq,para:e.para,quote:e.quote})}>
            {e.seq===0?'开书设定':'对照第 '+e.seq+' 章原文'}{e.para?' · 第 '+e.para+' 段':''}
          </button>)}
      </div>
      {fixPreview && fixPreview.options.length > 0 && (
        <div className="mt-2 space-y-2 rounded-md border p-2.5 text-[12px]" style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)' }}>
          {fixPreview.options.map((opt, idx) => (
            <div key={idx} className="space-y-1.5 border-b pb-2 last:border-b-0 last:pb-0" style={{ borderColor: 'var(--border)' }}>
              <div className="leading-relaxed">
                {computeInlineEditDiff(fixPreview.original, opt.text).map((part, pi) => (
                  <span
                    key={pi}
                    style={
                      part.kind === 'added'
                        ? { backgroundColor: 'var(--success-soft)', color: 'var(--success)' }
                        : part.kind === 'removed'
                          ? { backgroundColor: 'var(--danger-soft)', color: 'var(--danger)', textDecoration: 'line-through' }
                          : undefined
                    }
                  >
                    {part.value}
                  </span>
                ))}
              </div>
              <div className="flex justify-end gap-3">
                <button type="button" onClick={onDismissFix} style={{ color: 'var(--text-muted)' }}>放弃</button>
                <button type="button" onClick={() => onApplyFix?.(opt.text)} className="font-medium" style={{ color: 'var(--accent)' }}>采用修改</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {backfillOpen && onBackfill && (
        <div className="mt-2 space-y-2 rounded-md border p-2.5 text-[12px]" style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)' }}>
          <div className="flex items-center gap-2">
            <span style={{ color: 'var(--text-muted)' }}>发生于第</span>
            <input
              type="number"
              min={0}
              value={backfillSeq}
              onChange={(e) => setBackfillSeq(Math.max(0, Number(e.target.value) || 0))}
              className="w-14 rounded border px-1.5 py-0.5 text-center tabular-nums"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
            />
            <span style={{ color: 'var(--text-muted)' }}>章（0=开书设定）</span>
          </div>
          <input
            value={backfillSummary}
            onChange={(e) => setBackfillSummary(e.target.value)}
            placeholder="简写这条前文事实…"
            className="w-full rounded border px-2 py-1"
            style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-primary)' }}
          />
          <div className="flex justify-end gap-3">
            <button type="button" onClick={() => setBackfillOpen(false)} style={{ color: 'var(--text-muted)' }}>取消</button>
            <button
              type="button"
              disabled={backfilling || !backfillSummary.trim()}
              onClick={() => {
                setBackfilling(true);
                void onBackfill({ seq: backfillSeq, summary: backfillSummary.trim() })
                  .then(() => setBackfillOpen(false))
                  .finally(() => setBackfilling(false));
              }}
              className="font-medium disabled:opacity-40"
              style={{ color: 'var(--accent)' }}
            >
              {backfilling ? '写入中…' : '确认补进记忆'}
            </button>
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 pt-1 text-[12px]">
        {onSuggestFix && (
          <button
            type="button"
            disabled={loadingFix}
            onClick={() => {
              setLoadingFix(true);
              void onSuggestFix().finally(() => setLoadingFix(false));
            }}
            className="font-medium"
            style={{ color: 'var(--accent)' }}
          >
            {loadingFix ? '改写中…' : '帮我修好这句'}
          </button>
        )}
        {onBackfill && (
          <button type="button" onClick={() => setBackfillOpen((v) => !v)} className="font-medium" style={{ color: 'var(--accent)' }}>
            补进记忆
          </button>
        )}
        <button type="button" onClick={() => onResolve('fixed', '已修改')} style={{ color: 'var(--success)' }}>已改</button>
        <button type="button" onClick={() => onResolve('intentional', '作者确认无需修改')} style={{ color: 'var(--text-muted)' }}>不用改</button>
      </div>
    </div>
  );
}
