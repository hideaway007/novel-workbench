import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, Loader2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { api } from '../api/client';
import { useUiStore } from '../store/ui';
import { activateProvider, connectionError, localEndpoint, probeConnection, providerDefaults, textRoles } from './modelActivation';

export function QuickModelBar({ onConnected }: { onConnected?: () => void }) {
  if (window.__STANDALONE_HTML__) {
    return (
      <p className="mb-5 rounded-lg border px-4 py-3 text-[13px]" style={{ borderColor: 'var(--border)', color: 'var(--text-secondary)' }}>
        此页为离线演示，内容为内置样例。使用真实模型请打开桌面版或本机网页版，在「设置中心」连接服务商。
      </p>
    );
  }
  return <LiveQuickModelBar onConnected={onConnected} />;
}

function LiveQuickModelBar({ onConnected }: { onConnected?: () => void }) {
  const queryClient = useQueryClient();
  const pushToast = useUiStore(s => s.pushToast);
  const navigate = useUiStore(s => s.navigate);
  const [choice, setChoice] = useState('');
  const [modelName, setModelName] = useState<string | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [error, setError] = useState('');
  const providersQuery = useQuery({ queryKey: ['providers'], queryFn: api.listProviders });
  const presetsQuery = useQuery({ queryKey: ['presets'], queryFn: api.listPresets });
  const modelsQuery = useQuery({ queryKey: ['models'], queryFn: api.getModels });
  const providers = providersQuery.data?.providers ?? [];
  const presets = presetsQuery.data?.presets ?? [];
  const choices = [...providers, ...presets.filter(p => !providers.some(s => s.id === p.id))];
  const ready = providers.find(p => p.hasKey || localEndpoint(p));
  const chosen = choice ? choices.find(p => p.id === choice) : ready ?? choices[0];
  const stored = providers.find(p => p.id === chosen?.id);
  const preset = presets.find(p => p.id === chosen?.id);
  const roles = modelsQuery.data?.roles;
  const missing = textRoles.filter(key => !roles?.[key]).length;
  const defaults = chosen && providerDefaults(chosen, preset, roles);
  const model = (modelName ?? defaults?.model ?? '').trim();
  const offline = chosen && localEndpoint(chosen);
  const busyLoading = providersQuery.isPending || presetsQuery.isPending || modelsQuery.isPending;
  const failedLoading = providersQuery.isError || presetsQuery.isError || modelsQuery.isError;

  const connect = useMutation({
    mutationFn: async () => {
      if (!chosen || !defaults || !model) throw new Error('请选择服务商并填写模型名。');
      const provider = {
        id: chosen.id, label: chosen.label, type: chosen.type, baseURL: chosen.baseURL,
        apiKey: apiKey.trim() || undefined,
      };
      const result = await probeConnection(provider, model, stored);
      return activateProvider(provider, { ...defaults, model }, result, false, queryClient);
    },
    onSuccess: count => {
      setApiKey('');
      setError('');
      pushToast(count ? model + ' 已通过验证，已为 ' + count + ' 个空缺角色启用。' : '服务商已验证，保留原有角色分工。', 'ok');
      if (count) onConnected?.();
    },
    onError: e => setError(connectionError(e, apiKey.trim())),
  });
  const canSubmit = !connect.isPending && !busyLoading && !failedLoading && !!chosen && !!model &&
    !!(stored?.hasKey || offline || apiKey.trim()) && missing > 0;
  const inputStyle = { backgroundColor: 'var(--bg-canvas)', borderColor: 'var(--border-strong)', color: 'var(--text-primary)' };
  return (
    <fieldset disabled={connect.isPending}
      className="nw-fade-in mb-6 flex min-w-0 flex-wrap items-center gap-2.5 rounded-xl border px-4 py-3 text-[13px]"
      style={{ borderColor: 'var(--border-strong)', backgroundColor: 'var(--bg-elevated)' }}>
      <div className="flex w-full flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: 'var(--text-primary)' }}>
          <KeyRound size={14} style={{ color: 'var(--accent)' }} />
          {busyLoading ? '正在读取模型设置…' : failedLoading ? '模型设置读取失败' : '连接写作模型 · 还有 ' + missing + ' 个角色待配置'}
        </span>
        <button type="button" className="text-[12px]" style={{ color: 'var(--accent)' }}
          onClick={() => navigate({ page: 'settings', tab: 'providers' })}>自定义接口与更多设置</button>
      </div>
      {!busyLoading && !failedLoading && chosen && <>
        <select value={chosen.id} aria-label="选择模型服务商" style={inputStyle}
          onChange={e => { setChoice(e.target.value); setApiKey(''); setModelName(null); setError(''); }}
          className="max-w-full rounded-md border px-2.5 py-1.5 text-[12.5px]">
          {choices.map(p => <option key={p.id} value={p.id}>{p.label}{'hasKey' in p ? ' · 已保存' : ''}</option>)}
        </select>
        <input aria-label="写作模型名" value={modelName ?? defaults?.model ?? ''} placeholder="输入该服务商的模型名" style={inputStyle}
          onChange={e => { setModelName(e.target.value); setError(''); }}
          className="min-w-[145px] flex-1 rounded-md border px-3 py-1.5 text-[12.5px]" />
        {chosen.type !== 'local-cli' && chosen.type !== 'agent-bridge' && (
          <input aria-label="API 密钥" type="password" autoComplete="off" value={apiKey} style={inputStyle}
            onChange={e => { setApiKey(e.target.value); setError(''); }}
            onKeyDown={e => { if (e.key === 'Enter' && canSubmit) { e.preventDefault(); connect.mutate(); } }}
            placeholder={stored?.hasKey ? '已保存，留空沿用原密钥' : offline ? '本机服务可留空' : '填写 API 密钥'}
            className="min-w-[150px] flex-1 rounded-md border px-3 py-1.5 text-[12.5px]" />
        )}
        <button type="button" disabled={!canSubmit} onClick={() => connect.mutate()}
          className="nw-btn-primary inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-[12.5px] font-medium disabled:opacity-40">
          {connect.isPending ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
          {connect.isPending ? '正在验证连接…' : '验证并启用'}
        </button>
        <span className="w-full break-all text-[12px]" style={{ color: 'var(--text-secondary)' }}>
          {chosen.type === 'agent-bridge'
            ? '桌面 Agent 接力（免 API 密钥）· 启用后工作台请求挂入本机接力队列，由 T3 Code / Antigravity / Codex 桌面端通过 MCP 或手动复制粘贴回传。'
            : chosen.type === 'local-cli'
              ? `本机 CLI 登录（${chosen.baseURL || 'codex'}，免 API 密钥）· 将直接调用本机官方 CLI 的只读纯生成模式测试连通性。`
              : `${chosen.baseURL || chosen.label + ' 官方接口'} · 先用简短样例测试文本和 JSON，可能计入用量。`}
          只补齐空缺角色，保留已有分工。
          {onConnected && '接通后继续当前创作，相关材料会发送给所选服务商。'}
        </span>
      </>}
      {error && <span role="alert" className="w-full text-[12px]" style={{ color: 'var(--danger)' }}>{error}</span>}
    </fieldset>
  );
}
