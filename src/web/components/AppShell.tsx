import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  CheckCircle2,
  Database,
  FileText,
  Files,
  HardDrive,
  ListTree,
  PanelsTopLeft,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Sun,
  SunMedium,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { UiTheme } from '../../shared/api-types';
import { api, formatLocalTime } from '../api/client';
import { spaceDisclosure, useAuthorSpace } from '../lab/hub';
import { Modal } from '../studio/common';
import { useUiStore } from '../store/ui';
import { CommandPalette } from './CommandPalette';
import { AgentBridgeDrawer } from './AgentBridgeDrawer';
import { localEndpoint, providerBadge, providerDefaults, refreshModelQueries } from './modelActivation';

interface AppShellProps {
  children: ReactNode;
}

function DataNotice() {
  const { endpoint, site, invalid } = useAuthorSpace();
  const [open, setOpen] = useState(false);
  const scope = spaceDisclosure(site);
  const pending = invalid ? '作者空间地址无效' : !endpoint.ready
    ? endpoint.error ? '作者空间读取失败' : '正在读取作者空间…'
    : '';
  const label = pending || (site ? '共享站点 · ' + new URL(site).host : '本机作者空间');
  const warning = endpoint.error && endpoint.ready ? ' · 切换未保存' : '';
  return <>
    <button type="button" className="ws-storage nw-btn-ghost flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1"
      aria-haspopup="dialog" aria-expanded={open} title={label + warning + '。AI 请求发往所选模型，查看书稿存储与发送范围'}
      onClick={() => setOpen(true)}>
      <HardDrive size={14} className="shrink-0"/>
      <span className="truncate" aria-live="polite"
        style={{ color: warning || invalid ? 'var(--warning)' : site ? 'var(--accent)' : undefined }}>
        {label}{warning}
      </span>
      <span className="ws-disclosure shrink-0">· AI 请求发往所选模型</span>
    </button>
    {open && <Modal title="书稿存储与发送范围" close={() => setOpen(false)}>
      <div className="nk-body nk-stack" style={{ overflowWrap: 'anywhere' }}>
        <h3>本机书库</h3><p>{scope.local}</p>
        <h3>作者空间与加密副本</h3><p>{pending || scope.sharing}</p>
        {warning && <p className="warn">当前选择尚未保存，重启后请重新核对站点。</p>}
        <h3>AI 与其他服务</h3><p>{scope.model}</p><p>{scope.media}</p>
        <small>在「创作中心 → 作者中心」管理站点，在「设置中心」查看模型服务商。</small>
      </div>
    </Modal>}
  </>;
}

function QuickModelSwitcher({
  status,
  isError,
  onOpenSettings,
}: {
  status: Awaited<ReturnType<typeof api.getSystemStatus>> | undefined;
  isError: boolean;
  onOpenSettings: () => void;
}) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: api.listProviders, enabled: open });
  const presetsQuery = useQuery({ queryKey: ['presets'], queryFn: api.listPresets, enabled: open });
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: api.getModels, enabled: open });

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const switchMutation = useMutation({
    mutationFn: async (providerId: string) => {
      const provider = (providersQuery.data?.providers ?? []).find((p) => p.id === providerId);
      if (!provider) throw new Error('找不到该服务商。');
      const preset = (presetsQuery.data?.presets ?? []).find((p) => p.id === provider.id);
      const defaults = providerDefaults(provider, preset, modelsQuery.data?.roles);
      const model =
        defaults.model.trim() ||
        (provider.type === 'agent-bridge' ? 'desktop-agent' : provider.type === 'local-cli' ? 'default' : '');
      if (!model) throw new Error(`「${provider.label}」还没有默认模型名，请先进入设置中心配置。`);
      const structuredMode =
        provider.type === 'local-cli' || provider.type === 'agent-bridge' || provider.id === 'deepseek'
          ? 'prompt'
          : 'native';
      await api.updateModels({
        applyToAllCore: {
          providerId: provider.id,
          model,
          contextWindow: defaults.contextWindow,
          maxOutputTokens: defaults.maxOutputTokens,
          temperature: null,
          structuredMode,
          priceInputPerM: null,
          priceOutputPerM: null,
        },
      });
      await refreshModelQueries(queryClient);
      return { label: provider.label, model };
    },
    onSuccess: ({ label }) => {
      setOpen(false);
      pushToast(`已切换为「${label}」（全部 6 个核心角色生效）`, 'ok');
    },
    onError: (err) => {
      pushToast(err instanceof Error ? err.message : '切换服务商失败。', 'error');
    },
  });

  const label = isError
    ? '服务未响应'
    : !status
      ? '读取模型…'
      : status.coreRolesConfigured
        ? (status.writerProviderType === 'agent-bridge'
            ? `桌面接力 · ${status.activeBridgeAgent || '待认领'}`
            : status.writerProviderType === 'local-cli'
              ? `${status.writerProviderLabel || '本机 CLI'}`
              : `${status.writerProviderLabel ? status.writerProviderLabel + ' · ' : ''}${status.writerModel || '已配置'}`) +
          ' · 6/6'
        : '连接模型 · ' + status.configuredRoleCount + '/6';

  const readyProviders = (providersQuery.data?.providers ?? []).filter((p) => p.hasKey || localEndpoint(p));

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        className="ws-model nw-btn-ghost flex min-w-0 shrink-0 items-center gap-1 rounded-md px-2 py-1"
        title="点击快速切换模型服务商（不离开当前页面）"
        style={{ color: status?.coreRolesConfigured ? 'var(--accent)' : 'var(--warning)' }}
      >
        <Sparkles size={14} />
        <span className="max-w-[260px] truncate">{label}</span>
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-1.5 w-80 rounded-xl border p-2 shadow-xl"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
        >
          <div className="px-2.5 py-1.5 text-[11.5px]" style={{ color: 'var(--text-muted)' }}>
            快速切换写作引擎（切换后留在当前页面）
          </div>
          {readyProviders.length === 0 ? (
            <div className="px-2.5 py-2 text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
              还没有可直接切换的服务商。
            </div>
          ) : (
            <div className="space-y-1">
              {readyProviders.map((p) => {
                const isCurrent = status?.writerProviderId === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="menuitem"
                    disabled={switchMutation.isPending}
                    onClick={() => {
                      if (isCurrent) {
                        setOpen(false);
                        return;
                      }
                      switchMutation.mutate(p.id);
                    }}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[12.5px] transition-colors hover:opacity-90"
                    style={{
                      backgroundColor: isCurrent ? 'var(--accent-soft)' : 'transparent',
                      color: 'var(--text-primary)',
                    }}
                  >
                    <div className="min-w-0">
                      <div className="truncate font-medium">{p.label}</div>
                      <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        {providerBadge(p)}
                        {p.type === 'agent-bridge' ? ' · 需外部 Agent 接单' : p.type === 'local-cli' ? ' · 点按钮全自动' : ' · API 自动调用'}
                      </div>
                    </div>
                    {isCurrent && (
                      <span className="shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium" style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}>
                        使用中
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
          <div className="mt-1.5 border-t pt-1.5" style={{ borderColor: 'var(--border)' }}>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                onOpenSettings();
              }}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-[12px] hover:opacity-80"
              style={{ color: 'var(--text-secondary)' }}
            >
              <span>管理服务商、MCP 与角色分工…</span>
              <Settings size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AppShell({ children }: AppShellProps) {
  const queryClient = useQueryClient();
  const route = useUiStore((s) => s.route);
  const lastBookRoute = useUiStore((s) => s.lastBookRoute);
  const navigate = useUiStore((s) => s.navigate);
  const theme = useUiStore((s) => s.prefs.theme);
  const setTheme = useUiStore((s) => s.setTheme);
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useUiStore((s) => s.toggleSidebar);
  const setCommandOpen = useUiStore((s) => s.setCommandOpen);
  const toast = useUiStore((s) => s.toast);
  const pushToast = useUiStore((s) => s.pushToast);
  const clearToast = useUiStore((s) => s.clearToast);

  const isMacDesktop =
    typeof window !== 'undefined' &&
    Boolean(window.workbenchDesktop?.isDesktop) &&
    window.workbenchDesktop?.platform === 'darwin';

  const statusQuery = useQuery({
    queryKey: ['system-status'],
    queryFn: api.getSystemStatus,
    refetchInterval: 15_000,
  });

  const routeBookId = 'bookId' in route && route.bookId !== 'global' ? route.bookId : null;
  const lastBookId = lastBookRoute && 'bookId' in lastBookRoute && lastBookRoute.bookId !== 'global' ? lastBookRoute.bookId : null;
  const activeBookId = routeBookId ?? (route.page === 'settings' ? lastBookId : null);

  const booksQuery = useQuery({
    queryKey: ['books'],
    queryFn: api.listBooks,
    enabled: Boolean(activeBookId),
  });
  const currentBook = activeBookId
    ? booksQuery.data?.books.find((b) => b.id === activeBookId) ?? null
    : null;
  const showSetupLink =
    route.page === 'setup' ||
    !currentBook ||
    (currentBook.setupStep !== 'done' && currentBook.chapterCount === 0);

  const interruptedQuery = useQuery({
    queryKey: ['interrupted-jobs'],
    queryFn: () => api.listJobs('interrupted'),
    refetchInterval: 15_000,
  });

  const backupMutation = useMutation({
    mutationFn: api.createBackup,
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: ['system-status'] });
      void queryClient.invalidateQueries({ queryKey: ['backups'] });
      pushToast(`已创建本地备份：${res.backup.name}`, 'ok');
    },
    onError: (err) => {
      pushToast(err instanceof Error ? err.message : '备份失败，请检查磁盘空间。', 'error');
    },
  });

  const resumeMutation = useMutation({
    mutationFn: (id: string) => api.resumeJob(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['interrupted-jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['system-status'] });
      pushToast('已从上次中断处继续执行任务。', 'ok');
    },
    onError: (err) => {
      pushToast(err instanceof Error ? err.message : '继续执行失败。', 'error');
    },
  });

  const cancelMutation = useMutation({
    mutationFn: (id: string) => api.cancelJob(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['interrupted-jobs'] });
      void queryClient.invalidateQueries({ queryKey: ['system-status'] });
      pushToast('已取消该任务，已完成步骤已保留。', 'info');
    },
  });

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => clearToast(), 3600);
    return () => clearTimeout(t);
  }, [toast?.id, clearToast]);

  const setSidebarCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 940px)').matches);
  useEffect(() => {
    const media = window.matchMedia('(max-width: 940px)');
    const resize = () => setNarrow(media.matches);
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);
  useEffect(() => {
    if (narrow) setSidebarCollapsed(true);
  }, [narrow, route, setSidebarCollapsed]);
  const overlay = narrow && !sidebarCollapsed;
  useEffect(() => {
    if (!overlay) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !useUiStore.getState().commandOpen) setSidebarCollapsed(true);
    };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [overlay, setSidebarCollapsed]);

  const bookId = activeBookId;
  const seq = 'seq' in route ? route.seq ?? 1 : (lastBookRoute && 'seq' in lastBookRoute ? lastBookRoute.seq ?? 1 : 1);
  function navItem(id: typeof route.page, label: string, Icon: typeof BookOpen, go: () => void) {
    return (
      <button type="button" className="ws-link" aria-current={route.page === id ? 'page' : undefined} onClick={go}>
        <Icon size={17} strokeWidth={1.65} />{label}
        {id === 'settings' && statusQuery.data && !statusQuery.data.coreRolesConfigured && (
          <span className="ws-warning" title="尚未完成模型配置" />
        )}
      </button>
    );
  }

  const interruptedJobs = interruptedQuery.data?.jobs ?? [];
  const themeCycle: Array<{ id: UiTheme; label: string; Icon: typeof Sun }> = [
    { id: 'light', label: '暖纸', Icon: Sun },
    { id: 'sepia', label: '羊皮', Icon: SunMedium },
    { id: 'dark', label: '暗墨', Icon: Moon },
  ];

  return (
    <div className="ws-shell flex h-dvh w-screen overflow-hidden" style={{ backgroundColor: 'var(--bg-canvas)' }}>
      {/* 左侧导航栏（对标 Scrivener Binder + Linear 极简风格） */}
      {overlay && <button type="button" className="ws-dim" aria-label="收起主导航" onClick={toggleSidebar} />}
      {!sidebarCollapsed && (
        <aside
          className="ws-rail flex h-full shrink-0 flex-col border-r"
          style={{
            backgroundColor: 'var(--bg-chrome)',
            borderColor: 'var(--border)',
          }}
        >
          {/* 顶部 macOS 沉浸窗口拖动区与品牌标识 */}
          <div
            className="drag-region flex shrink-0 items-center justify-between px-4 pb-3"
            style={{ paddingTop: isMacDesktop ? 38 : 16 }}
          >
            <div className="no-drag flex items-center gap-2">
              <div
                className="flex h-6 w-6 items-center justify-center rounded text-[12px] font-semibold"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                叙
              </div>
              <span className="text-[14px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
                叙事工坊
              </span>
            </div>
            <button
              type="button"
              onClick={toggleSidebar}
              title="折叠边栏（⌘\）"
              className="ws-toggle no-drag rounded p-1 transition-colors hover:opacity-80"
              style={{ color: 'var(--text-muted)' }}
            >
              <PanelLeftClose size={15} strokeWidth={1.5} />
            </button>
          </div>

          {/* ⌘K 命令面板入口 */}
          <div className="px-3 pb-3">
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              className="flex w-full items-center justify-between rounded-md border px-2.5 py-1.5 text-[12.5px] transition-colors"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border)',
                color: 'var(--text-muted)',
              }}
            >
              <span className="flex items-center gap-2">
                <Search size={13} strokeWidth={1.5} />
                快速跳转…
              </span>
              <kbd className="text-[11px] opacity-80">⌘K</kbd>
            </button>
          </div>

          <nav aria-label="主导航" className="ws-nav">
            <div className="ws-group">
              <h2>工作区</h2>
              {navItem('shelf', '书架', BookOpen, () => navigate({ page: 'shelf' }))}
              {navItem('lab', '创作中心', PanelsTopLeft, () => navigate({
                page: 'lab', bookId: bookId ?? 'global', ...(bookId ? { seq } : {}), tab: 'radar',
              }))}
            </div>
            {bookId && <>
              <div className="ws-group">
                <h2 title={currentBook?.title}>{currentBook?.title || '当前作品'}</h2>
                {showSetupLink && navItem('setup', '开书准备', Sparkles, () => navigate({ page: 'setup', bookId }))}
                {navItem('outline', '大纲', ListTree, () => navigate({ page: 'outline', bookId }))}
                {navItem('writing', '写作台', FileText, () => navigate({ page: 'writing', bookId, seq }))}
                {navItem('memory', '故事记忆', Database, () => navigate({ page: 'memory', bookId, tab: 'entities' }))}
              </div>
              <div className="ws-group">
                <h2>审阅与交稿</h2>
                {navItem('health', '节奏体检', Activity, () => navigate({ page: 'health', bookId }))}
                {navItem('manuscript', '目录与交稿', Files, () => navigate({ page: 'manuscript', bookId, tab: 'chapters' }))}
                {navItem('book-settings', '导出与本书设置', SlidersHorizontal, () => navigate({ page: 'book-settings', bookId }))}
              </div>
            </>}
          </nav>
          <div className="ws-utility">
            {navItem('settings', '设置中心', Settings, () => navigate({ page: 'settings', tab: 'providers' }))}
          </div>

          {/* 底部本地安全状态与纸墨主题切换 */}
          <div className="shrink-0 space-y-2.5 border-t px-3 py-3" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center gap-1 rounded-md border p-0.5" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}>
              {themeCycle.map(({ id, label, Icon }) => {
                const active =
                  theme === id ||
                  (theme === 'system' &&
                    ((id === 'dark' &&
                      typeof window !== 'undefined' &&
                      window.matchMedia('(prefers-color-scheme: dark)').matches) ||
                      (id === 'light' &&
                        typeof window !== 'undefined' &&
                        !window.matchMedia('(prefers-color-scheme: dark)').matches)));
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setTheme(id)}
                    className="flex flex-1 items-center justify-center gap-1 rounded py-1 text-[11.5px] transition-colors"
                    style={{
                      backgroundColor: active ? 'var(--bg-elevated)' : 'transparent',
                      color: active ? 'var(--text-primary)' : 'var(--text-muted)',
                      fontWeight: active ? 500 : 400,
                    }}
                  >
                    <Icon size={12} strokeWidth={1.5} />
                    {label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-start gap-2 px-0.5 text-[11.5px] leading-relaxed" style={{ color: 'var(--text-muted)' }}>
              <HardDrive size={14} strokeWidth={1.5} className="mt-0.5 shrink-0" style={{ color: 'var(--success)' }} />
              <div className="min-w-0">
                <div className="tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  本地存储 · 快照 {statusQuery.data?.backupCount ?? 0} 份
                </div>
                <div className="truncate tabular-nums">
                  {statusQuery.data?.latestBackupAt
                    ? `最近备份 ${formatLocalTime(statusQuery.data.latestBackupAt)}`
                    : '首次启动已就绪'}
                </div>
              </div>
            </div>
          </div>
        </aside>
      )}

      {/* 右侧主区 */}
      <div className="ws-content flex min-w-0 flex-1 flex-col" inert={overlay}>
        {/* 顶栏（仅折叠态或 macOS 沉浸拖动手柄需要） */}
        <header
          className="ws-top drag-region flex h-12 shrink-0 items-center justify-between border-b px-5"
          style={{
            borderColor: 'var(--border)',
            backgroundColor: 'var(--bg-canvas)',
            paddingLeft: sidebarCollapsed && isMacDesktop ? 84 : 20,
          }}
        >
          <div className="ws-location no-drag flex items-center gap-2 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
            {sidebarCollapsed && (
              <>
                <button
                  type="button"
                  onClick={toggleSidebar}
                  title="展开主导航（⌘\）"
                  className="nw-btn-ghost rounded-md p-1.5"
                >
                  <PanelLeftOpen size={15} strokeWidth={1.6} />
                </button>
                {route.page !== 'shelf' && (
                  <button
                    type="button"
                    onClick={() => navigate({ page: 'shelf' })}
                    className="nw-btn-ghost inline-flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px]"
                  >
                    <ArrowLeft size={13} strokeWidth={1.7} />
                    书架
                  </button>
                )}
                {route.page !== 'shelf' && <span className="opacity-30" aria-hidden>›</span>}
              </>
            )}
            {sidebarCollapsed && currentBook && <>
              <span className="ws-book" title={currentBook.title}>{currentBook.title}</span>
              <span className="ws-book" aria-hidden>›</span>
            </>}
            <span className="font-medium" style={{ color: 'var(--text-primary)' }}>
              {route.page === 'shelf'
                ? sidebarCollapsed ? '叙事工坊' : '工作区'
                : route.page === 'setup'
                  ? '开书准备'
                  : route.page==='lab' ? '创作中心'
                  : route.page==='manuscript' ? '目录与交稿'
                  : route.page === 'outline'
                    ? '大纲'
                    : route.page === 'writing'
                      ? `写作台 · 第 ${route.seq} 章`
                      : route.page === 'memory'
                        ? '故事记忆'
                        : route.page === 'health'
                          ? '节奏体检'
                          : route.page === 'book-settings'
                            ? '本书设置与导出'
                            : '设置中心'}
            </span>
            {route.page === 'settings' && (
              <>
                <span className="ws-crumb" style={{ color: 'var(--text-muted)' }}>›</span>
                <span className="ws-crumb">
                  {route.tab === 'providers'
                    ? '模型服务商'
                    : route.tab === 'models'
                      ? '角色分工与并发'
                      : '本地数据与阅读排版'}
                </span>
                {lastBookRoute && (
                  <button
                    type="button"
                    onClick={() => navigate(lastBookRoute)}
                    className="nw-btn-secondary ml-2 inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[12px]"
                  >
                    <ArrowLeft size={12} strokeWidth={1.8} />
                    返回{currentBook ? `《${currentBook.title}》` : '刚才的页面'}
                  </button>
                )}
              </>
            )}
          </div>
          <div className="ws-status no-drag flex min-w-0 max-w-[55%] items-center gap-3 text-[12px]" style={{ color: 'var(--text-muted)' }}>
            {typeof window !== 'undefined' && window.__STANDALONE_HTML__ ? (
              <>
                <span>互动体验版 · 浏览器保存 · AI 离线演示</span>
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm('重置后会清空你刚才创建的体验作品，恢复初始《玉佩疑云》演示数据，确定吗？')) {
                      window.__WORKBENCH_STANDALONE_RESET__?.();
                    }
                  }}
                  className="underline-offset-2 hover:underline"
                  style={{ color: 'var(--text-secondary)' }}
                >
                  重置演示
                </button>
              </>
            ) : (
              <>
                <QuickModelSwitcher
                  status={statusQuery.data}
                  isError={statusQuery.isError}
                  onOpenSettings={() => navigate({ page: 'settings', tab: 'providers' })}
                />
                <DataNotice />
              </>
            )}
          </div>
        </header>

        {/* 桌面 Agent 接力提醒条（仅在有待接力任务时出现，不打扰正常写作） */}
        <AgentBridgeDrawer />

        {/* 中断任务提醒条（绝不静默自动续跑，避免意外花费） */}
        {interruptedJobs.length > 0 && (
          <div
            className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b px-5 py-2.5 text-[13px]"
            style={{
              backgroundColor: 'var(--warning-soft)',
              borderColor: 'var(--border)',
              color: 'var(--text-primary)',
            }}
          >
            <div className="flex items-center gap-2">
              <AlertTriangle size={15} strokeWidth={1.5} style={{ color: 'var(--warning)' }} />
              <span>
                上次关闭时有 <strong className="tabular-nums">{interruptedJobs.length}</strong> 个任务尚未完成。已完成步骤已安全保留，继续执行不会重复调用模型。
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => resumeMutation.mutate(interruptedJobs[0]!.id)}
                disabled={resumeMutation.isPending}
                className="rounded-md px-3 py-1 text-[12.5px] font-medium transition-opacity hover:opacity-90"
                style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
              >
                继续执行
              </button>
              <button
                type="button"
                onClick={() => cancelMutation.mutate(interruptedJobs[0]!.id)}
                disabled={cancelMutation.isPending}
                className="rounded-md border px-3 py-1 text-[12.5px] transition-colors"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-secondary)' }}
              >
                放弃
              </button>
            </div>
          </div>
        )}

        {/* 主内容滚动区 */}
        <main className="min-h-0 flex-1 overflow-y-auto">
          {children}
        </main>
      </div>

      {/* 轻量触感浮层通知 */}
      {toast && (
        <div
          key={toast.id}
          role="status"
          className="nw-toast-in fixed bottom-5 right-5 z-50 flex max-w-[420px] items-center gap-2.5 rounded-xl border px-4 py-2.5 text-[13px] shadow-lg"
          style={{
            backgroundColor: toast.kind === 'error' ? 'var(--danger-soft)' : 'var(--bg-elevated)',
            borderColor:
              toast.kind === 'error'
                ? 'var(--danger)'
                : toast.kind === 'ok'
                  ? 'var(--success)'
                  : 'var(--border-strong)',
            color: toast.kind === 'error' ? 'var(--danger)' : 'var(--text-primary)',
          }}
        >
          {toast.kind === 'error' ? (
            <AlertTriangle size={15} className="shrink-0" style={{ color: 'var(--danger)' }} />
          ) : toast.kind === 'ok' ? (
            <CheckCircle2 size={15} className="shrink-0" style={{ color: 'var(--success)' }} />
          ) : (
            <Sparkles size={15} className="shrink-0" style={{ color: 'var(--accent)' }} />
          )}
          <span className="leading-snug">{toast.text}</span>
          <button
            type="button"
            onClick={clearToast}
            aria-label="关闭提示"
            className="ml-1 rounded p-0.5 opacity-60 hover:opacity-100"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <CommandPalette onCreateBackup={() => backupMutation.mutate()} />
    </div>
  );
}
