import { ImportFlow } from '../studio/ImportFlow';
import { Library, useShelfLibrary } from '../studio/Library';
import { Modal } from '../studio/common';
import './shelf.css';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowRight,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  BookOpen,
  Compass,
  HardDrive,
  Loader2,
  Plus,
  Sparkles,
  FileUp,
  PenLine,
} from 'lucide-react';
import { useState } from 'react';
import { TRACK_SPARKS } from '../../shared/starter-sparks';
import { api, apiFetch, formatBytes } from '../api/client';
import { QuickModelBar } from '../components/QuickModelBar';
import { localEndpoint } from '../components/modelActivation';
import { useUiStore } from '../store/ui';

export function ShelfPage() {
  const queryClient = useQueryClient();
  const navigate = useUiStore((s) => s.navigate);
  const pushToast = useUiStore((s) => s.pushToast);
  const [notice, setNotice] = useState<string | null>(null);
  const [flow,setFlow]=useState<'blank'|'file'|null>(null);
  const [creating, setCreating] = useState(false);
  const [selectedTrackId, setSelectedTrackId] = useState(TRACK_SPARKS[0]!.id);
  const [selectedHooks, setSelectedHooks] = useState<string[]>([TRACK_SPARKS[0]!.hooks[0]!]);
  const [showOptionalInput, setShowOptionalInput] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [extraIdea, setExtraIdea] = useState('');

  const statusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: api.getSystemStatus,
  });

  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: api.listProviders,
  });

  const library = useShelfLibrary();

  const activeTrack = TRACK_SPARKS.find((t) => t.id === selectedTrackId) ?? TRACK_SPARKS[0]!;

  const toggleHook = (hook: string) => {
    setSelectedHooks((prev) =>
      prev.includes(hook)
        ? prev.filter((h) => h !== hook)
        : [...prev, hook],
    );
  };

  const selectTrack = (trackId: (typeof TRACK_SPARKS)[number]['id']) => {
    setSelectedTrackId(trackId);
    const t = TRACK_SPARKS.find((x) => x.id === trackId);
    if (t && t.hooks[0]) setSelectedHooks([t.hooks[0]]);
  };

  const createBookMutation = useMutation({
    mutationFn: () => {
      const hookText = selectedHooks.join(' + ');
      const draftTitle = newTitle.trim() || `${activeTrack.label.slice(0, 2)}新作`;
      const synopsis = [hookText, extraIdea.trim()].filter(Boolean).join('。');
      return apiFetch<{ bookId: string; title: string }>('/api/books', {
        method: 'POST',
        body: JSON.stringify({
          title: draftTitle,
          keepTitle: Boolean(newTitle.trim()),
          genre: activeTrack.label,
          synopsis,
        }),
      });
    },
    onSuccess: (res) => {
      setCreating(false);
      setNewTitle('');
      setExtraIdea('');
      void queryClient.invalidateQueries({ queryKey: ['books'] });
      void queryClient.invalidateQueries({queryKey:['library']});
      pushToast(`已创建《${res.title}》，进入开书向导。`, 'ok');
      navigate({ page: 'setup', bookId: res.bookId });
    },
  });

  const demoMutation = useMutation({
    mutationFn: api.importDemoMiniBook,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['books'] });
      void queryClient.invalidateQueries({queryKey:['library']});
      pushToast(`已导入示例作品《${res.title}》`, 'ok');
      navigate({ page: 'memory', bookId: res.bookId, tab: 'entities' });
    },
    onError: (err) => {
      setNotice(err instanceof Error ? err.message : '导入示例作品失败。');
    },
  });

  const status = statusQuery.data;
  const books = library.data?.books ?? [];
  const empty = library.isSuccess && !books.length && !library.data.folders.length;
  const existingDemoBook = books.some(b => !b.trashed && b.title.includes('玉佩疑云'));
  const standalone = Boolean(window.__STANDALONE_HTML__);
  const configured = !standalone && Boolean(status?.coreRolesConfigured);
  const hasReadySavedProvider = (providersQuery.data?.providers ?? []).some(
    (p) => p.hasKey || localEndpoint(p),
  );
  function startBook() {
    createBookMutation.reset();
    setNotice(null);
    setCreating(true);
  }
  const actions = [
    {title:'直接开写', icon:PenLine, hint:'打开空白章节，写下第一段', open:()=>setFlow('blank')},
    {title:'导入作品', icon:FileUp, hint:'从 Word、TXT 或 Markdown 接着写', open:()=>setFlow('file')},
    {title:'新建小说', icon:Plus, hint:'选择题材，用向导构思故事', open:startBook},
  ];
  return (
    <div className="nw-fade-in shelf-page">
      <header className="shelf-head">
        <h1>我的书架</h1>
        {!empty && !library.isPending && <div className="shelf-commands">
          {actions.map(({title, icon:Icon, hint, open})=>
            <button key={title} type="button" className={title==='新建小说'?'nw-btn-primary':'nw-btn-secondary'}
              title={hint} onClick={open}><Icon size={16} strokeWidth={1.7}/>{title}</button>)}
        </div>}
      </header>

      {notice && <p role="alert" className="shelf-error">{notice}</p>}

      {empty && <section className="shelf-start" aria-labelledby="shelf-first">
        <div className="shelf-welcome">
          <svg viewBox="0 0 98 70" aria-hidden="true" width="92" height="66" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">
            <path d="M4 63h90" opacity=".45"/>
            <path d="M15 62V16q0-2 2-2h11q2 0 2 2v46z" fill="var(--accent-soft)"/>
            <path d="M19 20h7m-7 5h7m-7 29h7"/>
            <path d="M32 62V8q0-2 2-2h14q2 0 2 2v54z" fill="currentColor"/>
            <path d="M36 15h10m-10 4h10M36 51h10m-10 4h10" stroke="var(--accent-fg)" opacity=".87"/>
            <g transform="rotate(-19 71 62)"><rect x="66" y="16" width="15" height="46" rx="1.7" fill="var(--bg-elevated)"/><path d="M70 24h7m-7 29h7"/><rect x="71" y="30" width="5" height="15" fill="var(--accent-soft)" strokeWidth="1.1"/></g>
          </svg>
          <h2 id="shelf-first">开始第一本书</h2>
        </div>
        <div className="shelf-paths">
          {actions.map(({title,icon:Icon,hint,open})=>
            <button key={title} aria-label={title} type="button" onClick={open}>
              <Icon size={21} strokeWidth={1.6}/><span><strong>{title}</strong><small>{hint}</small></span><ChevronRight size={16}/>
            </button>)}
        </div>
      </section>}

      <Library library={library} empty={empty}/>

      <div className="shelf-links" aria-label="创作资源">
        <button type="button" onClick={()=>navigate({page:'lab',bookId:'global',tab:'radar'})}><Compass size={15}/>选题与创作工具</button>
        {!existingDemoBook && !library.isPending && <button type="button" disabled={demoMutation.isPending} onClick={()=>demoMutation.mutate()}>
          {demoMutation.isPending?<Loader2 size={15} className="animate-spin"/>:<BookOpen size={15}/>}
          导入示例作品《玉佩疑云》
        </button>}
      </div>

      {!standalone && !configured && hasReadySavedProvider && <QuickModelBar />}
      {!standalone && !configured && status && !hasReadySavedProvider && <aside className="shelf-connect">
        <div><strong>第 1 步：连接模型服务商</strong><p>要用 AI 构思和审校，请先连接模型。手写和导入可以直接使用。</p></div>
        <button className="nw-btn-secondary" type="button" onClick={()=>navigate({page:'settings',tab:'providers'})}>去配置</button>
      </aside>}

      <footer className="shelf-foot">
        <span><HardDrive size={15}/>{standalone?'体验数据保存在当前浏览器，不会调用模型。':
          status?`本机书库 · ${formatBytes(status.dbSizeBytes)} · ${status.backupCount} 份备份`:'本机书库'}</span>
        {!standalone && <button type="button" onClick={()=>navigate({page:'settings',tab:'providers'})}>
          {configured && <><CheckCircle2 size={14}/>六个核心写作与审校角色已配置</>}
          <span>管理模型与备份</span><ChevronRight size={13}/>
        </button>}
        {!standalone && <small>AI 请求会发送相关材料。主动上传的加密副本及名称等信息归所选站点保管。</small>}
      </footer>

      {flow&&<ImportFlow blank={flow==='blank'} close={()=>setFlow(null)}/>}
      {creating && <Modal title="新建小说" size="shelf-new" busy={createBookMutation.isPending} close={()=>setCreating(false)}>
        <div className="nk-body shelf-new-fields">
          {/* 1. 选赛道 */}
          <div className="space-y-2.5">
            <div className="text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
              选择题材
            </div>
            <div className="shelf-genres">
              {TRACK_SPARKS.map((track) => {
                const active = track.id === selectedTrackId;
                return (
                  <button
                    key={track.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => selectTrack(track.id)}
                    className={`nw-card rounded-xl px-3.5 py-3 text-left ${active ? 'nw-card-featured' : ''}`}
                    style={{
                      borderColor: active ? 'var(--accent)' : 'var(--border)',
                      backgroundColor: active ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[14px] font-semibold" style={{ color: 'var(--text-primary)' }}>
                        {track.label}
                      </span>
                      {active && <Check size={14} strokeWidth={2.2} style={{ color: 'var(--accent)' }} />}
                    </div>
                    <div className="mt-0.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                      {track.tagline}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. 选爽点钩子 */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-[12.5px] font-medium" style={{ color: 'var(--text-muted)' }}>
              <span>选择故事钩子 · 可多选或全部取消</span>
              {selectedHooks.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSelectedHooks([]);
                  }}
                  className="text-[12px] underline-offset-2 hover:underline"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  清空已选（{selectedHooks.length}）
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              {activeTrack.hooks.map((hook) => {
                const picked = selectedHooks.includes(hook);
                return (
                  <button
                    key={hook}
                    aria-pressed={picked}
                    type="button"
                    onClick={() => toggleHook(hook)}
                    className="nw-pill inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-[13px]"
                    style={{
                      borderColor: picked ? 'var(--accent)' : 'var(--border-strong)',
                      backgroundColor: picked ? 'var(--accent)' : 'var(--bg-canvas)',
                      color: picked ? 'var(--accent-fg)' : 'var(--text-primary)',
                    }}
                  >
                    {picked && <Check size={12} strokeWidth={2.4} />}
                    {hook}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <button type="button" className="flat" onClick={()=>setShowOptionalInput(v=>!v)} aria-expanded={showOptionalInput}>
              {showOptionalInput?<ChevronDown size={14}/>:<ChevronRight size={14}/>}已有书名或想法？点此补充（选填）
            </button>
            {showOptionalInput && <div className="shelf-optionals">
              <label>书名<input value={newTitle} onChange={e=>setNewTitle(e.target.value)} placeholder="已有书名（可留空，让 AI 帮你起）"/></label>
              <label>创作想法<input value={extraIdea} onChange={e=>setExtraIdea(e.target.value)} placeholder="补充一句偏好或雷点（可留空）"/></label>
            </div>}
          </div>
          {createBookMutation.isError && <p role="alert" className="error">{createBookMutation.error instanceof Error ? createBookMutation.error.message : '新建小说失败。'}</p>}
        </div>
        <footer className="nk-row between">
          <p>{standalone?'离线体验版使用精选示例，不调用模型。':configured?
            '书名、题材和想法将发给策划模型，按服务商计量。':'进入向导后可连接模型或选择内置示例。'}</p>
          <button type="button" className="ink" disabled={createBookMutation.isPending} onClick={()=>createBookMutation.mutate()}>
            {createBookMutation.isPending?<Loader2 size={15} className="animate-spin"/>:<Sparkles size={15}/>}
            {configured || standalone ? '生成 3 个开书脑洞' : '保存想法并进入向导'}
            <ArrowRight size={15}/>
          </button>
        </footer>
      </Modal>}
    </div>
  );
}
