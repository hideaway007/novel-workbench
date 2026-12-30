import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Network,
  Plug,
  FolderOpen,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import { Switch, Tabs } from 'radix-ui';
import { useEffect, useState } from 'react';
import type { z } from 'zod';
import type { ProviderPreset, ReaderFont, TestModelResult, UiTheme } from '../../shared/api-types';
import type { ModelConfig, ModelRole, ProviderConfig } from '../../shared/contracts';
import { api, formatBytes, formatLocalTime } from '../api/client';
import {
  activateProvider, assertProbe, connectionError, localEndpoint, probeConnection, providerBadge, providerDefaults,
  refreshModelQueries, textRoles, usableProbe, validateProvider, type SavedProvider,
} from '../components/modelActivation';
import { useUiStore } from '../store/ui';
import './settings-layout.css';

type RoleKey = z.infer<typeof ModelRole>;

const ROLE_META: Array<{ key: RoleKey; label: string; desc: string; optional?: boolean }> = [
  { key: 'planner', label: '策划（planner）', desc: '负责开书立项、大纲与每章 3 个细纲方案。' },
  { key: 'writer', label: '写手（writer）', desc: '负责按场景写正文、选区改写与局部修补，中文文笔优先。' },
  { key: 'extractor', label: '档案员（extractor）', desc: '负责定稿后提取变化、查漏、摘要与偏好归纳，遵循格式优先。' },
  { key: 'checker', label: '核对（checker）', desc: '负责 C07～C11 矛盾检查、知情泄密排查与全书精读，推理优先。' },
  { key: 'reader', label: '陌生读者（reader）', desc: '负责追更视角反馈与对白辨识度测试，建议与写手用不同模型。' },
  { key: 'wiki', label: '百科编辑（wiki）', desc: '负责按卷归纳故事来龙去脉与关系页。' },
  { key: 'embedder', label: '向量检索（embedder）', desc: '可选。配置后增强语义召回；不配也可完整使用双字全文检索。', optional: true },
];

const SAMPLE_PARAGRAPHS = `林凡在后山捡到一枚玉佩，背面刻着一个“岳”字。
苏青凑过来看了一眼，没认出来。
“别声张。”林凡把玉佩收进怀里。`;

export function SettingsPage() {
  const route = useUiStore((s) => s.route);
  const navigate = useUiStore((s) => s.navigate);
  const activeTab = route.page === 'settings' ? route.tab : 'providers';
  const demo = Boolean(window.__STANDALONE_HTML__);

  return (
    <div className="settings-layout">
      <div className="mb-6">
        <h1 className="text-[26px] font-semibold tracking-tight" style={{ color: 'var(--text-primary)' }}>
          设置中心
        </h1>
        <p className="mt-1 text-[13px]" style={{ color: 'var(--text-secondary)' }}>
          {demo ? '离线互动体验版 · 数据存于当前浏览器，AI 输出为演示样例。'
            : activeTab === 'providers' ? '连接模型服务商，管理本机保存的密钥。'
            : activeTab === 'models' ? '为写作、审校和记忆整理分配模型，调整同时执行的请求数。'
            : '备份本机书库，调整稿纸主题、字体与行距。'}
        </p>
      </div>

      <Tabs.Root
        value={activeTab}
        onValueChange={(v) =>
          navigate({ page: 'settings', tab: v as 'providers' | 'models' | 'data' })
        }
      >
        <Tabs.List className="settings-nav" aria-label="设置分类">
          <Tabs.Trigger value="providers"><Plug size={16} />模型服务商</Tabs.Trigger>
          <Tabs.Trigger value="models"><Network size={16} />角色分工与并发</Tabs.Trigger>
          <Tabs.Trigger value="data"><Archive size={16} />本地数据与阅读排版</Tabs.Trigger>
        </Tabs.List>

        <Tabs.Content value="providers" className="outline-none">
          {demo ? <OfflineNotice /> : <ProvidersTab />}
        </Tabs.Content>
        <Tabs.Content value="models" className="outline-none">
          {demo ? <OfflineNotice /> : <ModelsTab />}
        </Tabs.Content>
        <Tabs.Content value="data" className="outline-none">
          <DataAndTypographyTab />
        </Tabs.Content>
      </Tabs.Root>
    </div>
  );
}

function OfflineNotice() {
  return (
    <div className="flex items-start gap-3 rounded-xl border p-5 text-[13px] leading-relaxed"
      style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)' }}>
      <ShieldAlert size={16} className="mt-0.5 shrink-0" />
      <div>
        <strong>离线体验版无法连接真实模型</strong>
        <p style={{ color: 'var(--text-secondary)' }}>这里不接收密钥。请打开桌面版或本机网页版，在「设置中心 → 模型服务商」测试并启用模型。浏览器中的演示书架独立保存。</p>
      </div>
    </div>
  );
}

function ProvidersTab() {
  const queryClient = useQueryClient();
  const pushToast = useUiStore((s) => s.pushToast);
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: api.getModels });
  const presetsQuery = useQuery({ queryKey: ['presets'], queryFn: api.listPresets });
  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: api.listProviders });
  const statusQuery = useQuery({ queryKey: ['system-status'], queryFn: api.getSystemStatus });
  const bridgeStatusQuery = useQuery({
    queryKey: ['agent-bridge-status'],
    queryFn: api.getAgentBridgeStatus,
    enabled: !window.__STANDALONE_HTML__,
  });

  const [selectedId, setSelectedId] = useState<string>('');
  const [label, setLabel] = useState<string>('');
  const [type, setType] = useState<z.infer<typeof ProviderConfig>['type']>('openai-compatible');
  const [baseURL, setBaseURL] = useState<string>('');
  const [apiKey, setApiKey] = useState<string>('');
  const [testModelName, setTestModelName] = useState<string>('');
  const [contextWindow, setContextWindow] = useState<number>(64000);
  const [maxOutputTokens, setMaxOutputTokens] = useState<number>(8192);
  const [testResult, setTestResult] = useState<TestModelResult | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const providers = providersQuery.data?.providers ?? [];
  const presets = presetsQuery.data?.presets ?? [];
  const available = presets.filter(preset => !providers.some(p => p.id === preset.id));
  const currentStored = providers.find((p) => p.id === selectedId);
  const roles = modelsQuery.data?.roles;
  const missing = textRoles.filter(role => !roles?.[role]).length;
  const readyUnboundProvider = providers.find(p => p.hasKey || localEndpoint(p));
  const resetProbe = () => {
    setTestResult(null);
    setFeedback(null);
  };

  const selectExisting = (provider: SavedProvider | ProviderPreset) => {
    const defaults = providerDefaults(provider, presets.find(p => p.id === provider.id), roles);
    setSelectedId(provider.id);
    setLabel(provider.label);
    setType(provider.type);
    setBaseURL(provider.baseURL ?? '');
    setApiKey('');
    setTestModelName(defaults.model);
    setContextWindow(defaults.contextWindow);
    setMaxOutputTokens(defaults.maxOutputTokens);
    resetProbe();
  };

  const startCustom = () => {
    setSelectedId('custom-' + Date.now().toString(36));
    setLabel('自定义服务商');
    setType('openai-compatible');
    setBaseURL('');
    setApiKey('');
    setTestModelName('');
    setContextWindow(64000);
    setMaxOutputTokens(8192);
    resetProbe();
  };

  const submit = useMutation({
    mutationFn: async (action: 'test' | 'save' | 'all') => {
      setFeedback(null);
      const provider = { id: selectedId, label: label.trim(), type, baseURL: baseURL.trim() || null, apiKey: apiKey.trim() || undefined };
      const model = testModelName.trim();
      if (action === 'save' && !model) {
        validateProvider(provider, currentStored);
        if (textRoles.some(k => roles?.[k]?.providerId === selectedId)) {
          throw new Error('该服务商已有写作角色，请填写模型名，验证连接后再保存。');
        }
        await api.upsertProvider(provider);
        await refreshModelQueries(queryClient);
        return '仅保存了服务商，尚未测试或分配写作角色。';
      }
      // 已测通且连接参数未变时，保存和绑定共用同一轮测试，不重复扣费。
      let probe = testResult;
      if (action === 'test' || !probe || !usableProbe(probe)) {
        setTestResult(null);
        probe = await probeConnection(provider, model, currentStored);
        setTestResult(probe);
      }
      assertProbe(probe);
      if (action === 'test') return null;
      const count = await activateProvider(provider, { model, contextWindow, maxOutputTokens }, probe, action === 'all', queryClient);
      if (action === 'all') return '已将该模型一键应用到六个核心角色。';
      const stored = provider.apiKey ? '密钥已安全写入本机独立保险箱（权限 0600）。' : '';
      return stored + (count ? '验证通过，已为 ' + count + ' 个空缺角色启用 ' + model + '。' :
        '服务商已验证并保存。当前角色分工不变，如需切换模型请应用到六个核心角色或单独调整。');
    },
    onSuccess: (notice, action) => {
      if (!notice) return;
      setApiKey('');
      setFeedback({ kind: 'ok', text: notice });
      pushToast(action === 'all' ? '六个写作角色已启用 ' + testModelName.trim() : '服务商已保存。', 'ok');
    },
    onError: err => {
      const msg = connectionError(err, apiKey.trim());
      setFeedback({ kind: 'error', text: msg });
      pushToast(msg, 'error');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => api.deleteProvider(id),
    onSuccess: async () => {
      setSelectedId('');
      setApiKey('');
      resetProbe();
      await refreshModelQueries(queryClient);
      pushToast('已移除服务商及本机密钥。', 'ok');
    },
    onError: error => pushToast(connectionError(error), 'error'),
  });

  const quickSwitchMutation = useMutation({
    mutationFn: async (provider: SavedProvider) => {
      const defaults = providerDefaults(provider, presets.find((x) => x.id === provider.id), roles);
      const model =
        defaults.model.trim() ||
        (provider.type === 'agent-bridge' ? 'desktop-agent' : provider.type === 'local-cli' ? 'default' : '');
      if (!model) {
        selectExisting(provider);
        throw new Error(`请先为「${provider.label}」填写模型名后再启用。`);
      }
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
      return provider.label;
    },
    onSuccess: (name) => {
      pushToast(`已一键切换为「${name}」（全部 6 个核心角色生效）`, 'ok');
    },
    onError: (err) => pushToast(connectionError(err), 'error'),
  });

  const pending = submit.isPending || deleteMutation.isPending || quickSwitchMutation.isPending;
  if (providersQuery.isError || modelsQuery.isError || presetsQuery.isError) {
    return <p role="alert" style={{ color: 'var(--danger)' }}>无法读取本机模型配置，请检查工作台服务后重新打开设置。</p>;
  }
  if (!roles || !providersQuery.data || !presetsQuery.data) return <p className="text-[13px]">正在读取模型配置…</p>;
  return (
    <fieldset disabled={pending} className="min-w-0 space-y-7 nw-fade-in">
      <div className="settings-connection">
        <div>
          <strong><Zap size={16} />已配置 {6 - missing} / 6 个写作角色</strong>
          {roles.writer && (
            <span>
              当前写作　
              {providers.find((p) => p.id === roles.writer?.providerId)?.label || roles.writer.providerId}
              {statusQuery.data?.writerProviderType === 'agent-bridge'
                ? `（${statusQuery.data.activeBridgeAgent ? `当前接单：${statusQuery.data.activeBridgeAgent}` : '等待桌面 Agent 接单'}）`
                : ` · ${roles.writer.model}`}
            </span>
          )}
        </div>
        {missing > 0 && readyUnboundProvider && !selectedId && (
          <button type="button" className="nw-btn-secondary rounded-md px-3 py-1.5" onClick={() => selectExisting(readyUnboundProvider)}>
            使用已保存的配置
          </button>
        )}
      </div>
      {!selectedId && <>
        {providers.length > 0 && (
          <section className="settings-saved">
            <h2>已保存的服务商</h2>
            <div className="settings-list">
              {providers.map(p => {
                const usedCount = textRoles.filter(role => roles?.[role]?.providerId === p.id).length;
                return (
                <div key={p.id} className="settings-provider-row">
                  <button type="button" aria-label={p.label} className="settings-edit-provider" onClick={() => selectExisting(p)}>
                    <span className="settings-provider-name">
                      <b>
                        {p.label}
                        {usedCount > 0 && (
                          <span
                            className="ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium"
                            style={{ backgroundColor: 'var(--success-soft)', color: 'var(--success)' }}
                          >
                            当前使用中 · {usedCount}/6
                            {p.type === 'agent-bridge' && statusQuery.data?.activeBridgeAgent
                              ? ` · ${statusQuery.data.activeBridgeAgent}`
                              : ''}
                          </span>
                        )}
                      </b>
                      <small>{p.type}</small>
                    </span>
                    <span className="settings-key-state">
                      <KeyRound size={13} />
                      {providerBadge(p)}
                    </span>
                    <span className="settings-edit-label">配置<ChevronRight size={15}/></span>
                  </button>
                  {usedCount < 6 && (p.hasKey || localEndpoint(p)) && (
                    <button
                      type="button"
                      onClick={() => quickSwitchMutation.mutate(p)}
                      className="nw-btn-secondary shrink-0 rounded-md px-2.5 py-1 text-[12px]"
                      title="无需重跑测试，直接将六个核心角色切换为此服务商"
                    >
                      切换使用
                    </button>
                  )}
                  <button type="button" title="移除该服务商" aria-label={'移除服务商 ' + p.label}
                    className="settings-remove-provider" onClick={() => deleteMutation.mutate(p.id)}>
                    <Trash2 size={15} strokeWidth={1.5}/>
                  </button>
                </div>
                );
              })}
            </div>
          </section>
        )}
        <section className="settings-add">
          <h2>添加服务商</h2>
          <div className="settings-provider-picker">
            {providers.length === 0 && available.slice(0,3).map(preset => (
              <button type="button" key={preset.id} className="nw-btn-secondary" onClick={()=>selectExisting(preset)}>
                {preset.label}
              </button>
            ))}
            {available.length > 0 && (
              <select aria-label="选择服务商预设" value="" onChange={e=>{
                const preset=available.find(p=>p.id===e.target.value);
                if(preset) selectExisting(preset);
              }}>
                <option value="" disabled>{providers.length ? '选择服务商预设' : '全部预设'}（{available.length}）</option>
                {available.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
            )}
            <button type="button" className="nw-btn-secondary" onClick={startCustom}>
              <Plus size={15} />自定义服务商
            </button>
          </div>
          <p className="settings-hint">选择预设会填入接口地址。自建服务或其他兼容接口可选「自定义服务商」。</p>
        </section>
      </>}
      <p className="settings-privacy">
        <ShieldAlert size={16} strokeWidth={1.5}/>
        <span>测试使用简短样例，可能计入服务商用量。生成时，相关正文与设定会发送给所选服务商。
          密钥仅保存在本机的 <code>secrets.json</code>（权限 0600）。</span>
      </p>

      {/* 编辑表单 */}
      {selectedId && (
        <section
          className="settings-editor space-y-4 rounded-lg border p-5"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
        >
          <div className="settings-edit-heading">
            <h2>{label || '配置服务商'}</h2>
            <button type="button" onClick={() => {setSelectedId('');setApiKey('');resetProbe();}}>
              <ArrowLeft size={15} />返回服务商列表
            </button>
          </div>
          <div className="settings-id">ID　{selectedId}</div>
          <div className="grid grid-cols-2 gap-4">
            <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>显示名称</span>
              <input
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                className="w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              />
            </label>

            <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>接口协议</span>
              <select
                value={type}
                onChange={(e) => {
                  const nextType = e.target.value as z.infer<typeof ProviderConfig>['type'];
                  setType(nextType);
                  if (nextType === 'agent-bridge') {
                    setBaseURL('');
                    if (!testModelName.trim()) setTestModelName('desktop-agent');
                  } else if (nextType === 'local-cli') {
                    if (!baseURL.trim()) setBaseURL('codex');
                    if (!testModelName.trim()) setTestModelName('default');
                  }
                  resetProbe();
                }}
                className="w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              >
                <option value="openai-compatible">兼容 OpenAI 接口（国内主流与 Ollama）</option>
                <option value="openai">OpenAI 官方</option>
                <option value="anthropic">Anthropic Claude</option>
                <option value="google">Google Gemini</option>
                <option value="local-cli">本机登录 CLI（Codex / Claude Code，免 API）</option>
                <option value="agent-bridge">桌面 Agent 接力（T3 Code / Antigravity / Codex 桌面端，免 API）</option>
              </select>
            </label>
          </div>

          {type !== 'agent-bridge' && (
            <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>
                {type === 'local-cli'
                  ? '本机 CLI 命令（如 codex、claude，或可执行文件完整路径）'
                  : '接口地址（Base URL，官方协议可留空）'}
              </span>
              <input
                value={baseURL}
                onChange={(e) => { setBaseURL(e.target.value); resetProbe(); }}
                placeholder={type === 'local-cli' ? '例如 codex 或 claude' : '例如 https://api.deepseek.com/v1'}
                className="w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              />
            </label>
          )}

          {type === 'local-cli' && bridgeStatusQuery.data && (
            <div
              className="rounded-md border px-3.5 py-2.5 text-[12px] leading-relaxed"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)' }}
            >
              <div className="font-medium" style={{ color: 'var(--text-primary)' }}>本机 CLI 检测结果（免 API 密钥，直接复用本机登录态）</div>
              <div className="mt-1 flex flex-wrap gap-3">
                {bridgeStatusQuery.data.localClis.map((cli) => (
                  <span key={cli.kind}>
                    <code>{cli.command}</code>：
                    <strong style={{ color: cli.installed ? 'var(--success)' : 'var(--text-muted)' }}>
                      {cli.installed ? `已安装 (${cli.resolvedPath})` : '未检测到'}
                    </strong>
                  </span>
                ))}
              </div>
            </div>
          )}

          {type === 'agent-bridge' && bridgeStatusQuery.data && (
            <div
              className="space-y-2 rounded-md border px-3.5 py-3 text-[12px] leading-relaxed"
              style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)', color: 'var(--text-secondary)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong style={{ color: 'var(--text-primary)' }}>
                  桌面 Agent / MCP 接入配置（Codex 桌面端 · Antigravity · T3 Code · Claude Desktop 通用）
                </strong>
                <button
                  type="button"
                  className="nw-btn-secondary rounded px-2.5 py-1 text-[11.5px]"
                  onClick={() => {
                    void navigator.clipboard.writeText(JSON.stringify(bridgeStatusQuery.data.mcpConfigSnippet, null, 2));
                    pushToast('已复制 MCP 配置 JSON。', 'ok');
                  }}
                >
                  复制 MCP 配置
                </button>
              </div>
              <p>启用后不调用任何收费 API。工作台点生成时会在顶部弹出接力条：可由已接入 MCP 的桌面 Agent 自动领取并写回，也可一键复制提示词手动粘贴回传。</p>
              <pre className="overflow-auto rounded border p-2 text-[11px]" style={{ borderColor: 'var(--border)', color: 'var(--text-primary)' }}>
                {JSON.stringify(bridgeStatusQuery.data.mcpConfigSnippet, null, 2)}
              </pre>
            </div>
          )}

          {type !== 'local-cli' && type !== 'agent-bridge' && (
            <label className="block space-y-1.5 text-[12.5px]">
              <span className="flex items-center justify-between" style={{ color: 'var(--text-secondary)' }}>
                <span>API 密钥</span>
                {currentStored?.hasKey && (
                  <span className="text-[11.5px]" style={{ color: 'var(--success)' }}>
                    密钥已安全存储于本机（权限 0600）；留空保存将保持不变
                  </span>
                )}
              </span>
              <input
                type="password"
                autoComplete="off"
                value={apiKey}
                onChange={(e) => { setApiKey(e.target.value); resetProbe(); }}
                placeholder={currentStored?.hasKey ? '已保存（输入新密钥可覆盖）' : '填入服务商密钥，本地 Ollama 可留空'}
                className="w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              />
            </label>
          )}

          <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>写作模型名</span>
              <input
                value={testModelName}
                onChange={(e) => { setTestModelName(e.target.value); resetProbe(); }}
                placeholder="例如 deepseek-flash"
                className="w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              />
          </label>
          <details className="settings-limits">
            <summary><ChevronDown size={15}/>模型参数<span>上下文 {contextWindow.toLocaleString()} · 最大输出 {maxOutputTokens.toLocaleString()}</span></summary>
            <div className="grid grid-cols-2 gap-4">
            <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>上下文窗口</span>
              <input
                type="number"
                min={8000}
                value={contextWindow}
                onChange={(e) => setContextWindow(Number(e.target.value) || 64000)}
                className="tabular-nums w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              />
            </label>
            <label className="block space-y-1.5 text-[12.5px]">
              <span style={{ color: 'var(--text-secondary)' }}>单次最大输出</span>
              <input
                type="number"
                min={500}
                value={maxOutputTokens}
                onChange={(e) => setMaxOutputTokens(Number(e.target.value) || 8192)}
                className="tabular-nums w-full rounded-md border px-3 py-2 text-[13.5px] outline-none"
                style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              />
            </label>
            </div>
          </details>

          <div className="settings-submit space-y-2">
            <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              {!testModelName.trim() ? '填写模型名后可验证并启用。留空仅保存服务商，适合单独配置向量检索。'
                : missing ? '保存时验证连接，并为 ' + missing + ' 个空缺角色启用此模型。应用到六个角色会替换已有分工。'
                : '保存时验证连接并更新服务商。当前分工保留，除非选择应用到六个角色。'}
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => submit.mutate('save')} disabled={!label.trim()}
                className="nw-btn-primary inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-[13px] font-medium disabled:opacity-50">
                {submit.isPending && submit.variables === 'save' && <Loader2 size={14} className="animate-spin" />}
                保存服务商
              </button>
              <button type="button" onClick={() => submit.mutate('test')} disabled={!testModelName.trim() || !label.trim()}
                className="nw-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-[13px] font-medium disabled:opacity-50">
                {submit.isPending && submit.variables === 'test' ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={13} />}
                测试连接
              </button>
              <button type="button" onClick={() => submit.mutate('all')} disabled={!testModelName.trim() || !label.trim()}
                className="nw-btn-secondary inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-[13px] font-medium disabled:opacity-50"
                style={{ marginInlineStart: 'auto', borderColor: 'transparent', background: 'transparent', boxShadow: 'none', color: 'var(--accent)' }}>
                {submit.isPending && submit.variables === 'all' ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={13} />}
                一键应用到六个核心角色
              </button>
            </div>
            {submit.isPending && <p role="status" className="text-[12px]">正在验证并处理设置，请稍候…</p>}
          </div>

          {testResult && (
            <div
              className="rounded-md border px-4 py-3 text-[13px] leading-relaxed"
              style={{
                backgroundColor: usableProbe(testResult) ? 'var(--success-soft)' : 'var(--danger-soft)',
                borderColor: usableProbe(testResult) ? 'var(--success)' : 'var(--danger)',
                color: 'var(--text-primary)',
              }}
            >
              <div className="font-medium">{usableProbe(testResult) ? testResult.summary : '模型验证未通过，请核对以下结果。'}</div>
              <div className="mt-1 text-[12px] tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                文本连通：{testResult.textOk ? '通过' : '未通过'} · 原生严格结构化（native）：
                {testResult.nativeStructuredOk ? '支持' : '不支持'} · 提示词 JSON（prompt）：
                {testResult.promptStructuredOk ? '支持' : '未通过'} · 耗时 {testResult.latencyMs} ms
              </div>
            </div>
          )}

          {feedback && (
            <div
              className="text-[13px]"
              style={{ color: feedback.kind === 'ok' ? 'var(--success)' : 'var(--danger)' }}
            >
              {feedback.text}
            </div>
          )}
        </section>
      )}
    </fieldset>
  );
}

function ModelsTab() {
  const queryClient = useQueryClient();
  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: api.listProviders });
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: api.getModels });

  const [roles, setRoles] = useState<Record<RoleKey, z.infer<typeof ModelConfig> | null>>({
    planner: null,
    writer: null,
    extractor: null,
    checker: null,
    reader: null,
    wiki: null,
    embedder: null,
  });
  const [concurrency, setConcurrency] = useState(4);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState(false);
  const [showPerRoleAdvanced, setShowPerRoleAdvanced] = useState(false);

  useEffect(() => {
    if (modelsQuery.data) {
      setRoles(modelsQuery.data.roles);
      setConcurrency(modelsQuery.data.concurrency);
    }
  }, [modelsQuery.data]);

  const providers = providersQuery.data?.providers ?? [];
  const coreKeys: RoleKey[] = ['planner', 'writer', 'extractor', 'checker', 'reader', 'wiki'];
  const unifiedModel =
    roles.writer &&
    coreKeys.every((k) => roles[k]?.providerId === roles.writer?.providerId && roles[k]?.model === roles.writer?.model)
      ? roles.writer
      : null;

  const saveMutation = useMutation({
    mutationFn: async () => {
      setSavedNotice(null);
      const next = { ...roles };
      const probes = new Map<string, TestModelResult>();
      for (const role of textRoles) {
        const cfg = roles[role];
        if (!cfg) continue;
        const stored = providers.find(p => p.id === cfg.providerId);
        if (!stored || !cfg.model.trim()) throw new Error('请完整填写' + ROLE_META.find(r => r.key === role)?.label + '的服务商和模型名。');
        if (cfg.maxOutputTokens >= cfg.contextWindow) throw new Error('单次最大输出需小于上下文窗口，请调整 ' + cfg.model + ' 的参数。');
        const model = cfg.model.trim();
        next[role] = { ...cfg, model };
        const prev = modelsQuery.data?.roles[role];
        if (prev && prev.providerId === cfg.providerId && prev.model === model && prev.structuredMode === cfg.structuredMode) continue;
        const key = JSON.stringify([stored.id, model]);
        let probe = probes.get(key);
        if (!probe) {
          probe = await probeConnection({ id: stored.id, label: stored.label, type: stored.type, baseURL: stored.baseURL }, model, stored);
          assertProbe(probe);
          probes.set(key, probe);
        }
        if (cfg.structuredMode === 'prompt' ? !probe.promptStructuredOk : !probe.nativeStructuredOk) {
          throw new Error(model + ' 未通过所选 JSON 模式，请改用 ' + (probe.promptStructuredOk ? 'prompt' : 'native') + '。');
        }
      }
      return api.updateModels({ roles: next, concurrency });
    },
    onSuccess: async () => {
      setSaveError(false);
      setSavedNotice('角色分工与并发上限已保存。');
      await refreshModelQueries(queryClient);
    },
    onError: err => {
      setSaveError(true);
      setSavedNotice(connectionError(err));
    },
  });

  const updateRole = (key: RoleKey, patch: Partial<z.infer<typeof ModelConfig>>) => {
    const existing = roles[key] ?? {
      providerId: providers[0]?.id ?? '',
      model: '',
      contextWindow: 64000,
      maxOutputTokens: 8192,
      temperature: null,
      structuredMode: 'prompt' as const,
      priceInputPerM: null,
      priceOutputPerM: null,
    };
    setRoles((prev) => ({ ...prev, [key]: { ...existing, ...patch } }));
  };

  const modelsDirty = Boolean(
    modelsQuery.data &&
      (concurrency !== modelsQuery.data.concurrency ||
        JSON.stringify(roles) !== JSON.stringify(modelsQuery.data.roles)),
  );

  if (modelsQuery.isError || providersQuery.isError) {
    return <p role="alert" style={{ color: 'var(--danger)' }}>本机模型配置读取失败，请检查工作台服务。</p>;
  }
  if (!providersQuery.data || !modelsQuery.data) return <p>正在读取角色分工…</p>;
  if (providers.length === 0) {
    return (
      <div className="rounded-lg border p-8 text-center text-[13.5px]" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-elevated)', color: 'var(--text-secondary)' }}>
        请先在「模型服务商」标签页添加并保存至少一个服务商，再来分配各角色使用的模型。
      </div>
    );
  }

  return (
    <fieldset className="min-w-0 space-y-6" disabled={saveMutation.isPending}>
      {unifiedModel && !showPerRoleAdvanced && (
        <div
          className="flex flex-wrap items-center justify-between gap-4 rounded-xl border px-5 py-4 text-[13.5px]"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-strong)' }}
        >
          <div className="space-y-0.5">
            <div className="font-medium" style={{ color: 'var(--text-primary)' }}>
              六个写作角色共用 {providers.find((p) => p.id === unifiedModel.providerId)?.label ?? unifiedModel.providerId} ·{' '}
              <code className="text-[12.5px]">{unifiedModel.model}</code>
            </div>
            <div className="text-[12.5px]" style={{ color: 'var(--text-secondary)' }}>
              可为写手、审校等角色单独选模型，也可调整并发上限。
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowPerRoleAdvanced(true)}
            className="nw-btn-secondary shrink-0 rounded-lg px-3.5 py-1.5 text-[12.5px]"
          >
            按角色配置
          </button>
        </div>
      )}

      {(!unifiedModel || showPerRoleAdvanced) && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-3 text-[13px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
            <div>
              <span className="font-medium" style={{ color: 'var(--text-primary)' }}>全局模型并发上限</span>
              <span className="ml-2" style={{ color: 'var(--text-secondary)' }}>检查和全书精读同时发出的请求上限（默认 4）。</span>
            </div>
            <input
              type="number"
              min={1}
              max={16}
              aria-label="全局模型并发上限"
              value={concurrency}
              onChange={(e) => setConcurrency(Math.max(1, Math.min(16, Number(e.target.value) || 4)))}
              className="tabular-nums w-20 rounded-md border px-2.5 py-1 text-center text-[13.5px] outline-none"
              style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
            />
          </div>

          <div className="settings-list">
        {ROLE_META.map((meta) => {
          const cfg = roles[meta.key];
          const roleName = meta.label.split('（')[0];
          const service = providers.find(p => p.id === cfg?.providerId);
          return (
            <details key={meta.key} className="settings-role">
              <summary>
                <ChevronDown size={16}/>
                <b>{roleName}</b>
                <span>{cfg ? [service?.label, cfg.model || '请填写模型名'].filter(Boolean).join(' · ')
                  : meta.optional ? '可选，未启用' : '未配置'}</span>
              </summary>
              <div className="settings-role-info">
                <span>{meta.desc}</span>
                {cfg && (
                  <button type="button" aria-label={'清空' + roleName + '配置'}
                    onClick={() => setRoles((prev) => ({ ...prev, [meta.key]: null }))}>清空</button>
                )}
              </div>
              <div className="settings-role-fields">
                <label>服务商
                <select
                  value={cfg?.providerId ?? ''}
                  onChange={(e) =>
                    e.target.value
                      ? updateRole(meta.key, { providerId: e.target.value, model: '', priceInputPerM: null, priceOutputPerM: null })
                      : setRoles((prev) => ({ ...prev, [meta.key]: null }))
                  }
                  className="rounded-md border px-2.5 py-1.5 text-[13px] outline-none"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  <option value="">{meta.optional ? '不启用' : '未配置'}</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
                </label>
                <label>模型名称
                <input
                  value={cfg?.model ?? ''}
                  disabled={!cfg}
                  onChange={(e) => updateRole(meta.key, { model: e.target.value })}
                  placeholder="模型名称"
                  className="col-span-2 rounded-md border px-2.5 py-1.5 text-[13px] outline-none disabled:opacity-50"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                />

                </label>
                <label>结构化输出
                <select
                  value={cfg?.structuredMode ?? 'prompt'}
                  disabled={!cfg}
                  onChange={(e) =>
                    updateRole(meta.key, { structuredMode: e.target.value as 'native' | 'prompt' })
                  }
                  className="rounded-md border px-2.5 py-1.5 text-[13px] outline-none disabled:opacity-50"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                >
                  <option value="native">原生严格 JSON (native)</option>
                  <option value="prompt">提示词 JSON (prompt)</option>
                </select>

                </label>
                <label>上下文窗口
                <input
                  type="number"
                  min={8000}
                  disabled={!cfg}
                  value={cfg?.contextWindow ?? 64000}
                  onChange={(e) => updateRole(meta.key, { contextWindow: Number(e.target.value) || 64000 })}
                  title="上下文窗口大小"
                  className="tabular-nums rounded-md border px-2.5 py-1.5 text-[13px] outline-none disabled:opacity-50"
                  style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
                />
                </label>
              </div>

              {cfg && (
                <div className="settings-prices flex flex-wrap items-center gap-4 pt-0.5 text-[12px]" style={{ color: 'var(--text-muted)' }}>
                  <label className="inline-flex items-center gap-1.5">
                    <span>输入单价（每百万 token）</span>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={cfg.priceInputPerM ?? ''}
                      onChange={(e) =>
                        updateRole(meta.key, {
                          priceInputPerM: e.target.value.trim() === '' ? null : Math.max(0, Number(e.target.value)),
                        })
                      }
                      placeholder="留空不估算"
                      className="tabular-nums w-24 rounded border px-2 py-0.5 text-[12px] outline-none"
                      style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <label className="inline-flex items-center gap-1.5">
                    <span>输出单价（每百万 token）</span>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={cfg.priceOutputPerM ?? ''}
                      onChange={(e) =>
                        updateRole(meta.key, {
                          priceOutputPerM: e.target.value.trim() === '' ? null : Math.max(0, Number(e.target.value)),
                        })
                      }
                      placeholder="留空不估算"
                      className="tabular-nums w-24 rounded border px-2 py-0.5 text-[12px] outline-none"
                      style={{ backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border)', color: 'var(--text-primary)' }}
                    />
                  </label>
                  <span>填好单价后，单书预算上限才会按用量自动拦截。</span>
                </div>
              )}
            </details>
          );
        })}
      </div>

      <p className="text-[12px]" style={{ color: 'var(--text-secondary)' }}>保存时会用简短样例测试新选的文本模型，可能计入用量。向量检索单独配置，不参与上述测试。</p>
      <div className="flex flex-wrap items-center gap-4">
        <button
          type="button"
          onClick={() => saveMutation.mutate()}
          disabled={saveMutation.isPending || !modelsDirty}
          className="nw-btn-primary rounded-md px-4 py-2 text-[13px] font-medium disabled:opacity-50"
        >
          {saveMutation.isPending ? '正在验证与保存…' : modelsDirty ? '保存角色分工' : '已保存'}
        </button>
        {modelsDirty && !saveMutation.isPending && (
          <span className="text-[12.5px] font-medium" style={{ color: 'var(--warning)' }}>
            有未保存改动，离开页面前请点击保存
          </span>
        )}
        {savedNotice && (
          <span role={saveError ? 'alert' : 'status'} className="text-[13px]" style={{ color: saveError ? 'var(--danger)' : 'var(--success)' }}>
            {savedNotice}
          </span>
        )}
      </div>
        </>
      )}
    </fieldset>
  );
}

function DataAndTypographyTab() {
  const queryClient = useQueryClient();
  const prefs = useUiStore((s) => s.prefs);
  const setTheme = useUiStore((s) => s.setTheme);
  const setFont = useUiStore((s) => s.setFont);
  const setFontSize = useUiStore((s) => s.setFontSize);
  const setLineHeight = useUiStore((s) => s.setLineHeight);
  const setIndentFirstLine = useUiStore((s) => s.setIndentFirstLine);

  const backupsQuery = useQuery({ queryKey: ['backups'], queryFn: api.listBackups });
  const statusQuery = useQuery({ queryKey: ['system-status'], queryFn: api.getSystemStatus });
  const [notice, setNotice] = useState<string | null>(null);

  const backupMutation = useMutation({
    mutationFn: api.createBackup,
    onSuccess: (res) => {
      setNotice(`已生成快照备份：${res.backup.name}`);
      void queryClient.invalidateQueries({ queryKey: ['backups'] });
      void queryClient.invalidateQueries({ queryKey: ['system-status'] });
    },
    onError: (err) => {
      setNotice(err instanceof Error ? err.message : '备份失败。');
    },
  });

  const fontClass =
    prefs.font === 'serif' ? 'reader-serif' : prefs.font === 'kai' ? 'reader-kai' : 'reader-sans';

  return (
    <div className="space-y-8">
      {/* 本地数据与备份 */}
      <section className="settings-backups space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
            本地数据与快照备份
          </h2>
          <div className="flex items-center gap-2">
            {window.workbenchDesktop?.isDesktop && (
              <button
                type="button"
                onClick={() => void window.workbenchDesktop?.openDataFolder()}
                className="inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-[12.5px] transition-colors"
                style={{ borderColor: 'var(--border-strong)', color: 'var(--text-primary)' }}
              >
                <FolderOpen size={13} strokeWidth={1.5} />
                在访达中打开
              </button>
            )}
            <button
              type="button"
              onClick={() => backupMutation.mutate()}
              disabled={backupMutation.isPending}
              className="inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px] font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{ backgroundColor: 'var(--accent)', color: 'var(--accent-fg)' }}
            >
              {backupMutation.isPending ? <Loader2 size={13} className="animate-spin" /> : <Archive size={13} strokeWidth={1.5} />}
              立即手动备份
            </button>
          </div>
        </div>

        <div className="rounded-lg border p-5 text-[13px]" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}>
          <div className="mb-4 grid grid-cols-2 gap-4 border-b pb-4" style={{ borderColor: 'var(--border)' }}>
            <div>
              <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>数据存放位置</div>
              <div className="mt-1 break-all font-mono text-[12px]" style={{ color: 'var(--text-primary)' }}>
                {backupsQuery.data?.dataDir ?? statusQuery.data?.dataDir ?? '读取中…'}
              </div>
            </div>
            <div>
              <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>当前主库体积 / 备份数</div>
              <div className="mt-1 tabular-nums" style={{ color: 'var(--text-primary)' }}>
                {statusQuery.data ? formatBytes(statusQuery.data.dbSizeBytes) : '—'} · 保留最近{' '}
                {backupsQuery.data?.backups.length ?? 0} / 14 份快照
              </div>
            </div>
          </div>

          <details className="settings-limits">
            <summary><ChevronDown size={15}/>备份记录
              <span>{statusQuery.data?.latestBackupAt ? '最近备份　' + formatLocalTime(statusQuery.data.latestBackupAt) : '暂无记录'}</span>
            </summary>
            <div className="mb-4 space-y-2">
            {(backupsQuery.data?.backups ?? []).length === 0 ? (
              <div className="py-4 text-center text-[12.5px]" style={{ color: 'var(--text-muted)' }}>
                暂无备份文件，点击右上角「立即手动备份」即可创建第一份快照。
              </div>
            ) : (
              (backupsQuery.data?.backups ?? []).map((b) => (
                <div
                  key={b.name}
                  className="flex items-center justify-between rounded border px-3 py-2 text-[12.5px]"
                  style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-canvas)' }}
                >
                  <span className="truncate font-mono" style={{ color: 'var(--text-primary)' }}>
                    {b.name}
                  </span>
                  <span className="ml-4 shrink-0 tabular-nums" style={{ color: 'var(--text-muted)' }}>
                    {formatBytes(b.sizeBytes)} · {formatLocalTime(b.createdAt)}
                  </span>
                </div>
              ))
            )}
          </div>

          <div className="rounded border px-4 py-3 text-[12.5px] leading-relaxed" style={{ borderColor: 'var(--border)', backgroundColor: 'var(--bg-chrome)', color: 'var(--text-secondary)' }}>
            <strong style={{ color: 'var(--text-primary)' }}>恢复方法（三步）：</strong>
            ① 完全关闭本软件；② 将当前数据目录中的 <code className="text-[11.5px]">workbench.sqlite</code> 改名留底；③ 复制上方 <code className="text-[11.5px]">backups/</code> 中某个快照文件到数据目录并改名为 <code className="text-[11.5px]">workbench.sqlite</code>，重新打开软件即可。
          </div>

          </details>
          {notice && (
            <div className="mt-3 text-[12.5px]" role="status" style={{ color: 'var(--success)' }}>
              {notice}
            </div>
          )}
        </div>
      </section>

      {/* 纸墨主题与排版偏好 */}
      <section className="space-y-4">
        <h2 className="text-[14.5px] font-medium" style={{ color: 'var(--text-primary)' }}>
          纸墨主题与中文阅读排版
        </h2>
        <div
          className="space-y-4 rounded-lg border p-5"
          style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border)' }}
        >
          <div className="settings-type-options">
            <div className="flex items-center gap-2">
              <span style={{ color: 'var(--text-secondary)' }}>主题</span>
              {(
                [
                  { id: 'system', label: '跟随系统' },
                  { id: 'light', label: '暖纸浅色' },
                  { id: 'sepia', label: '护眼羊皮纸' },
                  { id: 'dark', label: '暗墨深色' },
                ] as Array<{ id: UiTheme; label: string }>
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  aria-pressed={prefs.theme === t.id}
                  onClick={() => setTheme(t.id)}
                  className="rounded-md border px-2.5 py-1 text-[12.5px] transition-colors"
                  style={{
                    backgroundColor: prefs.theme === t.id ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: prefs.theme === t.id ? 'var(--accent)' : 'var(--border)',
                    color: prefs.theme === t.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {t.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <span style={{ color: 'var(--text-secondary)' }}>字体</span>
              {(
                [
                  { id: 'serif', label: '宋体' },
                  { id: 'kai', label: '楷体' },
                  { id: 'sans', label: '黑体' },
                ] as Array<{ id: ReaderFont; label: string }>
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={prefs.font === f.id}
                  onClick={() => setFont(f.id)}
                  className="rounded-md border px-2.5 py-1 text-[12.5px] transition-colors"
                  style={{
                    backgroundColor: prefs.font === f.id ? 'var(--accent-soft)' : 'var(--bg-canvas)',
                    borderColor: prefs.font === f.id ? 'var(--accent)' : 'var(--border)',
                    color: prefs.font === f.id ? 'var(--text-primary)' : 'var(--text-secondary)',
                  }}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-8 text-[13px]">
            <label className="flex items-center gap-2.5">
              <span style={{ color: 'var(--text-secondary)' }}>字号</span>
              <input
                type="range"
                min={15}
                max={24}
                step={1}
                value={prefs.fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
              />
              <span className="tabular-nums w-10" style={{ color: 'var(--text-primary)' }}>
                {prefs.fontSize}px
              </span>
            </label>

            <label className="flex items-center gap-2.5">
              <span style={{ color: 'var(--text-secondary)' }}>行距</span>
              <input
                type="range"
                min={1.5}
                max={2.4}
                step={0.1}
                value={prefs.lineHeight}
                onChange={(e) => setLineHeight(Number(e.target.value))}
              />
              <span className="tabular-nums w-8" style={{ color: 'var(--text-primary)' }}>
                {prefs.lineHeight.toFixed(1)}
              </span>
            </label>

            <div className="flex items-center gap-2.5">
              <span style={{ color: 'var(--text-secondary)' }}>显示首行缩进两格</span>
              <Switch.Root
                aria-label="显示首行缩进两格"
                checked={prefs.indentFirstLine}
                onCheckedChange={setIndentFirstLine}
                className="relative h-5 w-9 cursor-pointer rounded-full border transition-colors"
                style={{
                  backgroundColor: prefs.indentFirstLine ? 'var(--accent)' : 'var(--bg-chrome)',
                  borderColor: prefs.indentFirstLine ? 'var(--accent)' : 'var(--border-strong)',
                }}
              >
                <Switch.Thumb
                  className="block h-3.5 w-3.5 rounded-full transition-transform data-[state=checked]:translate-x-[18px] data-[state=unchecked]:translate-x-[2px]"
                  style={{ backgroundColor: prefs.indentFirstLine ? 'var(--accent-fg)' : 'var(--text-muted)' }}
                />
              </Switch.Root>
            </div>
          </div>

          {/* 实时稿纸预览 */}
          <div
            className={`rounded-md border px-8 py-6 ${fontClass} ${prefs.indentFirstLine ? 'reader-indent' : ''}`}
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border)',
              color: 'var(--text-primary)',
              fontSize: `${prefs.fontSize}px`,
              lineHeight: prefs.lineHeight,
            }}
          >
            <div className="mx-auto space-y-2" style={{ maxWidth: '40em' }}>
              {SAMPLE_PARAGRAPHS.split('\n').map((line, i) => (
                <p key={i} className="m-0">
                  {line}
                </p>
              ))}
            </div>
          </div>

          <div className="text-[12px]" style={{ color: 'var(--text-muted)' }}>
            底层存储始终为纯文本（每段一行，无空行与缩进），写完可在写作台一键按起点/番茄格式复制本章。
          </div>
        </div>
      </section>
    </div>
  );
}
