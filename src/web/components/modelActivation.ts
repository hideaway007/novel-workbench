import type { QueryClient } from '@tanstack/react-query';
import type { ModelsSettings, ProviderPreset, ProviderUpsertBody, TestModelResult } from '../../shared/api-types';
import { api } from '../api/client';

export type SavedProvider = Awaited<ReturnType<typeof api.listProviders>>['providers'][number];
type TextConfig = NonNullable<ModelsSettings['roles']['writer']>;
export const textRoles = ['planner', 'writer', 'extractor', 'checker', 'reader', 'wiki'] as const;
type Endpoint = Pick<SavedProvider, 'baseURL' | 'type'>;

export function localEndpoint(provider: Endpoint) {
  if (provider.type === 'local-cli' || provider.type === 'agent-bridge') return true;
  try {
    const { hostname } = new URL(provider.baseURL ?? '');
    return ['127.0.0.1', 'localhost', '[::1]'].includes(hostname);
  } catch {
    return false;
  }
}

export function providerBadge(provider: Endpoint & { hasKey?: boolean }) {
  if (provider.type === 'local-cli') return '本机 CLI 登录';
  if (provider.type === 'agent-bridge') return '桌面 Agent 接力';
  if (provider.hasKey) return '密钥已存本机';
  if (localEndpoint(provider)) return '本机接口';
  return '未填密钥';
}

export function sameEndpoint(a: Endpoint, b: Endpoint) {
  return a.type === b.type && (a.baseURL ?? '').replace(/\/+$/, '') === (b.baseURL ?? '').replace(/\/+$/, '');
}

// 自定义服务商决不借用另一服务商的模型名，已分工的服务商优先显示实际使用中的名称。
export function providerDefaults(provider: Endpoint & { id: string }, preset?: ProviderPreset, roles?: ModelsSettings['roles']) {
  const active = roles && [roles.writer, ...textRoles.map(role => roles[role])].find(c => c?.providerId === provider.id);
  const defaults = preset && sameEndpoint(provider, preset) ? preset : null;
  return {
    model: active?.model ?? defaults?.recommendedModel ?? '',
    contextWindow: active?.contextWindow ?? defaults?.contextWindow ?? 64000,
    maxOutputTokens: active?.maxOutputTokens ?? defaults?.maxOutputTokens ?? 8192,
  };
}

export function validateProvider(provider: ProviderUpsertBody, stored?: SavedProvider) {
  if (window.__STANDALONE_HTML__) throw new Error('离线体验版不连接模型，请打开桌面版或本机网页版。');
  if (!provider.label.trim()) throw new Error('请填写服务商名称。');
  if (provider.type === 'agent-bridge') return;
  if (provider.type === 'local-cli') {
    const cmd = (provider.baseURL ?? '').trim();
    if (cmd && /[\s;&|`$<>]/.test(cmd)) {
      throw new Error('本机 CLI 命令只填写可执行名或完整路径（例如 codex、claude），不能包含空格或特殊符号。');
    }
    return;
  }
  if (provider.type === 'openai-compatible' && !provider.baseURL) throw new Error('请填写兼容接口的完整地址。');
  if (provider.baseURL) {
    let url: URL;
    try { url = new URL(provider.baseURL); } catch { throw new Error('接口地址无效，请填写完整的 http 或 https 地址。'); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
      throw new Error('接口地址只填写协议、主机和路径，密钥请单独填写。');
    }
  }
  if (!provider.apiKey && stored?.hasKey && !sameEndpoint(provider, stored)) {
    throw new Error('接口地址或协议已改变，请重新填写对应密钥，或新建一个独立服务商。');
  }
  if (!provider.apiKey && !stored?.hasKey && !localEndpoint(provider)) {
    throw new Error('请先填写该服务商的 API 密钥。本机回环地址可留空。');
  }
}

export const usableProbe = (r: TestModelResult) => r.textOk && (r.promptStructuredOk || r.nativeStructuredOk);

export function connectionError(reason: unknown, key?: string) {
  let msg = reason instanceof Error ? reason.message : '未能连接服务商，请检查网络与接口地址。';
  if (key) msg = msg.split(key).join('[已隐藏]');
  if (/401|403|unauthorized|invalid api key/i.test(msg)) return '密钥或权限未通过验证，请核对密钥与服务商地址。';
  if (/402|insufficient balance/i.test(msg)) return '服务商余额不足，请检查所选账号的可用额度。';
  if (/404|model not found/i.test(msg)) return '找不到模型或接口，请核对模型名和接口地址。';
  if (/429|rate.?limit/i.test(msg)) return '服务商繁忙或已限流，请稍后再连接。';
  if (/timeout|timed out|fetch failed|ECONNREFUSED/i.test(msg)) return '未收到服务商响应，请核对网络和地址。使用本机模型时，请先启动模型服务。';
  return msg;
}

export function assertProbe(result: TestModelResult) {
  if (!result.textOk) throw new Error(result.textError || '未收到有效文本，请检查模型、接口地址和访问权限。');
  if (!usableProbe(result)) throw new Error('模型能返回文本，但两种 JSON 测试都未通过，无法用于细纲与记忆提取。请更换模型。');
}

export async function probeConnection(provider: ProviderUpsertBody, model: string, stored?: SavedProvider) {
  validateProvider(provider, stored);
  if (!model.trim()) throw new Error('请填写该服务商支持的模型名称。');
  return api.testModel({
    providerId: provider.id, model: model.trim(), typeOverride: provider.type,
    baseURLOverride: provider.baseURL, apiKeyOverride: provider.apiKey,
  });
}

// 只在测试通过后落盘。普通保存只补空位，显式应用时才替换已配置的模型；向量检索保持独立。
export async function activateProvider(
  provider: ProviderUpsertBody,
  config: Pick<TextConfig, 'model' | 'contextWindow' | 'maxOutputTokens'>,
  result: TestModelResult,
  replaceAll: boolean,
  client: QueryClient,
) {
  assertProbe(result);
  const { contextWindow, maxOutputTokens } = config;
  if (!Number.isInteger(contextWindow) || contextWindow < 8000 ||
      !Number.isInteger(maxOutputTokens) || maxOutputTokens < 500 || maxOutputTokens >= contextWindow) {
    throw new Error('上下文窗口至少 8000。单次最大输出至少 500，并且应小于上下文窗口。');
  }
  const current = await api.getModels();
  const roles = { ...current.roles };
  const model = config.model.trim();
  const usePrompt = result.promptStructuredOk && (provider.id === 'deepseek' || !result.nativeStructuredOk || result.recommendedStructuredMode === 'prompt');
  let count = 0;
  for (const role of textRoles) {
    const old = roles[role];
    if (old && !replaceAll) continue;
    const same = old?.providerId === provider.id && old?.model === model ? old : null;
    roles[role] = {
      providerId: provider.id, model, contextWindow, maxOutputTokens,
      structuredMode: usePrompt ? 'prompt' : 'native',
      temperature: same?.temperature ?? null,
      priceInputPerM: same?.priceInputPerM ?? null,
      priceOutputPerM: same?.priceOutputPerM ?? null,
    };
    count++;
  }
  await api.upsertProvider(provider);
  try {
    if (count) await api.updateModels({ roles });
  } catch (err) {
    throw new Error('服务商已保存，但角色分配失败。' + connectionError(err, provider.apiKey));
  } finally {
    await refreshModelQueries(client);
  }
  return count;
}

export async function refreshModelQueries(client: QueryClient) {
  await Promise.all(['providers', 'models', 'lab-models', 'assist-catalog', 'system-status'].map(
    key => client.invalidateQueries({ queryKey: [key] }),
  ));
}
