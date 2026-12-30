import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import {
  embedMany,
  generateText,
  NoObjectGeneratedError,
  Output,
  streamText,
  type EmbeddingModel,
  type LanguageModel,
} from 'ai';
import { z } from 'zod';
import type { TestModelBody, TestModelResult } from '../../shared/api-types.js';
import type { ModelConfig, ModelRole } from '../../shared/contracts.js';
import { defaultUlid, systemClock, type Clock, type IdGenerator } from '../../shared/ids.js';
import { estimateTokens } from '../../shared/text.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import {
  getModelsSettings,
  listStoredProviders,
  sameReceiver,
  needsCredential,
  type StoredProvider,
} from '../db/settings.js';
import { AppError, isAppError } from '../errors.js';
import { renderPrompt } from './prompts.js';
import type { SecretsStore } from './secrets.js';
import { AgentBridge } from './agent-bridge.js';
import { createLocalCliModel } from './local-cli-model.js';

export type ModelConfigType = z.infer<typeof ModelConfig>;
export type ModelRoleType = z.infer<typeof ModelRole>;

// 临时模型只继承已配置的服务商和调用参数。不借用另一模型的价格。
export function oneTimeConfig(c: ModelConfigType|null|undefined,name?:string) {
  if(!c||!name?.trim()||name.trim()===c.model)return c;
  const id=name.trim();
  if(/^codex\//i.test(id))throw new AppError('VALIDATION','请使用 remote-magpie/codex/ 前缀。');
  return {...c,model:id,priceInputPerM:null,priceOutputPerM:null};
}

export interface ValidateResult<T> {
  ok: boolean;
  value?: T;
  errors?: string[];
  /** 列表型结果支持部分接受：修复次数用完后仍保留有效条目 */
  partialValue?: T;
}

export interface CallTextRequest {
  role: ModelRoleType;
  modelSlot?:ModelRoleType;
  modelName?:string;
  promptId: string;
  vars: Record<string, string>;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
  jobId?: string | null;
  bookId?: string | null;
  promptsDir?: string;
  chapterId?: string | null;
}

export interface CallObjectRequest<T> {
  role: ModelRoleType;
  modelSlot?:ModelRoleType;
  modelName?:string;
  promptId: string;
  vars: Record<string, string>;
  schema: z.ZodType<T>;
  validate?: (value: T) => ValidateResult<T>;
  signal?: AbortSignal;
  jobId?: string | null;
  bookId?: string | null;
  promptsDir?: string;
  chapterId?: string | null;
}

export type ModelResolver = (
  provider: StoredProvider,
  modelId: string,
  apiKey: string | null,
) => LanguageModel;

export type EmbeddingResolver = (
  provider: StoredProvider,
  modelId: string,
  apiKey: string | null,
) => EmbeddingModel;

export interface GatewayOptions {
  db: SqliteDb;
  secrets: SecretsStore;
  agentBridge?: AgentBridge;
  clock?: Clock;
  ids?: IdGenerator;
  modelResolver?: ModelResolver;
  embeddingResolver?: EmbeddingResolver;
  firstChunkTimeoutMs?: number;
  idleTimeoutMs?: number;
  retryBaseDelayMs?: number;
  maxKeepFullCallRows?: number;
  logger?: (level: 'info' | 'warn' | 'error', message: string) => void;
}

const MAX_RETRIES = 4;
const MAX_REPAIRS = 2;
const DEFAULT_FIRST_TIMEOUT_MS = 120_000;
const DEFAULT_IDLE_TIMEOUT_MS = 60_000;
const DEFAULT_KEEP_FULL_ROWS = 500;

// 只对官方地址使用服务商的扩展字段，第三方兼容网关保持原协议。
function isDeepSeek(provider: StoredProvider): boolean {
  return provider.type === 'openai-compatible' &&
    /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(provider.baseURL ?? '');
}

function taskOptions(provider: StoredProvider, promptId: string, role: string, json: boolean) {
  const opts: Record<string, Record<string, string | Record<string, string>>> = {
    workbench: { promptId, role },
  };
  if (json && isDeepSeek(provider)) opts[provider.id] = {response_format:{type:'json_object'}};
  return opts;
}

function defaultResolveModel(
  provider: StoredProvider,
  modelId: string,
  apiKey: string | null,
  agentBridge?: AgentBridge,
): LanguageModel {
  const key = apiKey ?? '';
  switch (provider.type) {
    case 'openai': {
      const client = createOpenAI({
        apiKey: key,
        baseURL: provider.baseURL ?? undefined,
      });
      return client(modelId);
    }
    case 'anthropic': {
      const client = createAnthropic({
        apiKey: key,
        baseURL: provider.baseURL ?? undefined,
      });
      return client(modelId);
    }
    case 'google': {
      const client = createGoogleGenerativeAI({
        apiKey: key,
        baseURL: provider.baseURL ?? undefined,
      });
      return client(modelId);
    }
    case 'openai-compatible': {
      const deepSeek = isDeepSeek(provider);
      const client = createOpenAICompatible({
        name: provider.id,
        apiKey: key || 'ollama',
        baseURL: provider.baseURL ?? 'http://127.0.0.1:11434/v1',
        ...(deepSeek ? {
          includeUsage: true,
          // Flash 不让隐式思考耗尽正文和连通性探测的输出额度。
          transformRequestBody: (args) => modelId === 'deepseek-flash'
            ? {...args, thinking: {type:'disabled'}} : args,
        } : {}),
      });
      return client(modelId);
    }
    case 'local-cli':
      return createLocalCliModel(provider, modelId);
    case 'agent-bridge':
      if (!agentBridge) {
        throw new AppError('MODEL_NOT_CONFIGURED', '当前服务未启用桌面 Agent 接力队列。');
      }
      return agentBridge.createModel(provider.id, modelId);
  }
}

function defaultResolveEmbedder(
  provider: StoredProvider,
  modelId: string,
  apiKey: string | null,
): EmbeddingModel {
  const key = apiKey ?? '';
  switch (provider.type) {
    case 'openai': {
      const client = createOpenAI({ apiKey: key, baseURL: provider.baseURL ?? undefined });
      return client.embeddingModel(modelId);
    }
    case 'google': {
      const client = createGoogleGenerativeAI({ apiKey: key, baseURL: provider.baseURL ?? undefined });
      return client.embeddingModel(modelId);
    }
    case 'openai-compatible': {
      const client = createOpenAICompatible({
        name: provider.id,
        apiKey: key || 'ollama',
        baseURL: provider.baseURL ?? 'http://127.0.0.1:11434/v1',
      });
      return client.embeddingModel(modelId);
    }
    case 'anthropic':
      throw new AppError(
        'VALIDATION',
        'Anthropic 官方不提供向量模型接口，请为 embedder 角色选择 OpenAI、Gemini 或兼容 OpenAI 的服务商。',
      );
    case 'local-cli':
    case 'agent-bridge':
      throw new AppError(
        'VALIDATION',
        '本机 CLI 与桌面 Agent 接力不提供向量模型接口。向量检索为可选项，不配置也可完整使用本地双字全文检索。',
      );
  }
}

/**
 * 从模型原文中提取第一个完整的 JSON 对象（支持跳过 markdown 代码块与说明文字）。
 */
export function extractFirstJsonObject(raw: string): string | null {
  const start = raw.indexOf('{');
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < raw.length; i++) {
    const ch = raw[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return raw.slice(start, i + 1);
      }
    }
  }

  return null;
}

function getHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const e = err as { statusCode?: unknown; status?: unknown; cause?: unknown };
  if (typeof e.statusCode === 'number') return e.statusCode;
  if (typeof e.status === 'number') return e.status;
  if (e.cause && typeof e.cause === 'object') {
    const c = e.cause as { statusCode?: unknown; status?: unknown };
    if (typeof c.statusCode === 'number') return c.statusCode;
    if (typeof c.status === 'number') return c.status;
  }
  return null;
}

function getRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const headers = (err as { responseHeaders?: Record<string, string> }).responseHeaders;
  if (!headers) return null;
  const raw = headers['retry-after'] ?? headers['Retry-After'];
  if (!raw) return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const dateMs = Date.parse(raw);
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - Date.now());
  return null;
}

function isRetryableNetworkOrServerError(err: unknown): boolean {
  const status = getHttpStatus(err);
  if (status === 429 || (status !== null && status >= 500 && status <= 599)) {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /ECONNRESET|ETIMEDOUT|ECONNREFUSED|fetch failed|network error|socket hang up|429|rate.?limit/i.test(msg);
}

function isAuthError(err: unknown): boolean {
  const status = getHttpStatus(err);
  if (status === 401 || status === 403) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /invalid api key|unauthorized|forbidden|authentication failed/i.test(msg);
}

function isRefusalError(err: unknown, finishReason?: string): boolean {
  if (finishReason === 'content-filter') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /content.?filter|safety|refused|policy violation/i.test(msg);
}

function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && err.name === 'GatewayTimeoutError';
}

class GatewayTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayTimeoutError';
  }
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AppError('INTERNAL', '任务已取消。'));
    };
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        reject(new AppError('INTERNAL', '任务已取消。'));
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function combineSignals(parent?: AbortSignal, child?: AbortSignal): AbortSignal | undefined {
  if (!parent) return child;
  if (!child) return parent;
  return AbortSignal.any([parent, child]);
}

function formatSchemaForPrompt(schema: z.ZodType<unknown>): string {
  try {
    const jsonSchema = z.toJSONSchema(schema);
    return JSON.stringify(jsonSchema);
  } catch {
    return '{"type":"object"}';
  }
}

export class LlmGateway {
  private readonly db: SqliteDb;
  private readonly secrets: SecretsStore;
  private readonly agentBridge: AgentBridge;
  private readonly clock: Clock;
  private readonly ids: IdGenerator;
  private readonly modelResolver: ModelResolver;
  private readonly hasCustomModelResolver: boolean;
  private readonly embeddingResolver: EmbeddingResolver;
  private readonly firstChunkTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly maxKeepFullCallRows: number;
  private readonly logger: (level: 'info' | 'warn' | 'error', message: string) => void;

  constructor(opts: GatewayOptions) {
    this.db = opts.db;
    this.secrets = opts.secrets;
    this.agentBridge = opts.agentBridge ?? new AgentBridge();
    this.clock = opts.clock ?? systemClock;
    this.ids = opts.ids ?? defaultUlid;
    this.hasCustomModelResolver = Boolean(opts.modelResolver);
    this.modelResolver =
      opts.modelResolver ?? ((provider, modelId, apiKey) => defaultResolveModel(provider, modelId, apiKey, this.agentBridge));
    this.embeddingResolver = opts.embeddingResolver ?? defaultResolveEmbedder;
    this.firstChunkTimeoutMs = opts.firstChunkTimeoutMs ?? DEFAULT_FIRST_TIMEOUT_MS;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.retryBaseDelayMs = opts.retryBaseDelayMs ?? 400;
    this.maxKeepFullCallRows = opts.maxKeepFullCallRows ?? DEFAULT_KEEP_FULL_ROWS;
    this.logger =
      opts.logger ??
      ((level, msg) => {
        console[level](this.secrets.redact(msg));
      });
  }

  getAgentBridge(): AgentBridge {
    return this.agentBridge;
  }

  private resolveRole(role: ModelRoleType, modelName?:string): {
    config: ModelConfigType;
    provider: StoredProvider;
    model: LanguageModel;
  } {
    const settings = getModelsSettings(this.db);
    const config = oneTimeConfig(settings.roles[role],modelName);
    if (!config) {
      throw new AppError(
        'MODEL_NOT_CONFIGURED',
        `尚未给「${role}」角色配置模型，请先前往设置页配置模型服务商并分配角色。`,
      );
    }
    const provider = listStoredProviders(this.db).find((p) => p.id === config.providerId);
    if (!provider) {
      throw new AppError(
        'MODEL_NOT_CONFIGURED',
        `找不到服务商「${config.providerId}」，请重新检查设置页。`,
      );
    }
    const apiKey = this.secrets.getKey(provider.id);
    if (!this.hasCustomModelResolver && needsCredential(provider) && !apiKey) {
      throw new AppError('MODEL_NOT_CONFIGURED', `「${provider.label}」尚未保存可用密钥。请在设置中心连接模型后再试。`);
    }
    const model = this.modelResolver(provider, config.model, apiKey);
    // JSON 模式不是严格 Schema；本机 CLI 与桌面 Agent 接力统一走提示词 JSON + 自动修复以确保兼容全部 40+ 契约。
    const forcePrompt = isDeepSeek(provider) || provider.type === 'local-cli' || provider.type === 'agent-bridge';
    return { config: forcePrompt ? {...config, structuredMode:'prompt'} : config, provider, model };
  }

  private checkContextWindow(
    config: ModelConfigType,
    instructions: string,
    prompt: string,
    vars: Record<string, string>,
  ): void {
    const totalInput = estimateTokens(instructions) + estimateTokens(prompt);
    const needed = totalInput + config.maxOutputTokens;
    if (needed > config.contextWindow) {
      let largestVar = '提示词正文';
      let largestTokens = estimateTokens(instructions);
      for (const [key, val] of Object.entries(vars)) {
        const tk = estimateTokens(val);
        if (tk > largestTokens) {
          largestTokens = tk;
          largestVar = key;
        }
      }
      throw new AppError(
        'VALIDATION',
        `输入内容过长（估算 ${totalInput} token + 预留输出 ${config.maxOutputTokens} token，超过窗口 ${config.contextWindow}）。最大部分为「${largestVar}」（约 ${largestTokens} token），请精简材料或换用更大窗口的模型。`,
        { totalInput, maxOutputTokens: config.maxOutputTokens, contextWindow: config.contextWindow, largestVar },
      );
    }
  }

  private checkBookBudget(bookId: string | null | undefined): void {
    if (!bookId) return;

    const bookRow = this.db
      .prepare(`SELECT settings_json FROM books WHERE id = ?`)
      .get(bookId) as { settings_json: string } | undefined;
    if (!bookRow) return;

    let budgetLimit: number | null = null;
    try {
      const s = JSON.parse(bookRow.settings_json) as { budgetLimit?: number | null };
      budgetLimit = typeof s.budgetLimit === 'number' && s.budgetLimit > 0 ? s.budgetLimit : null;
    } catch {
      budgetLimit = null;
    }
    if (budgetLimit === null) return;

    // 仅汇总有历史单价及用量的调用，切换写手不能重定价旧账。
    const { estCost } = this.db
      .prepare('SELECT COALESCE(SUM(estimated_cost), 0) AS estCost FROM writing_usage WHERE book_id = ?')
      .get(bookId) as { estCost: number };

    if (estCost >= budgetLimit) {
      throw new AppError(
        'BUDGET_EXCEEDED',
        `本书当前估算花费（${estCost.toFixed(4)}）已达到你设置的预算上限（${budgetLimit}），本次调用已提前停止。如需继续，请在书籍设置中调高预算上限。`,
        { estCost, budgetLimit },
      );
    }
  }

  private recordCall(entry: {
    pricing: ModelConfigType;
    chapterId?: string | null;
    jobId?: string | null;
    bookId?: string | null;
    role: string;
    promptId: string;
    promptVersion: string;
    provider: string;
    model: string;
    inputTokens: number | null;
    cachedTokens: number | null;
    outputTokens: number | null;
    durationMs: number;
    status: 'ok' | 'repaired' | 'failed' | 'cancelled';
    errorCode?: string | null;
    requestText?: string | null;
    responseText?: string | null;
  }): void {
    const safeReq = entry.requestText ? this.secrets.redact(entry.requestText) : null;
    const safeRes = entry.responseText ? this.secrets.redact(entry.responseText) : null;

    writeTx(this.db, () => {
      this.db
        .prepare(
          `INSERT INTO llm_calls (
            id, job_id, book_id, role, prompt_id, prompt_version,
            provider, model, input_tokens, cached_tokens, output_tokens,
            duration_ms, status, error_code, request_text, response_text, created_at,
            price_input_per_m, price_output_per_m, chapter_id
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          this.ids.next(),
          entry.jobId ?? null,
          entry.bookId ?? null,
          entry.role,
          entry.promptId,
          entry.promptVersion,
          entry.provider,
          entry.model,
          entry.inputTokens,
          entry.cachedTokens,
          entry.outputTokens,
          entry.durationMs,
          entry.status,
          entry.errorCode ?? null,
          safeReq,
          safeRes,
          this.clock.nowIso(),
          entry.pricing.priceInputPerM,
          entry.pricing.priceOutputPerM,
          entry.chapterId ?? null,
        );

      // 仅保留最近 500 条请求和回复全文，更早记录只保留 token 用量（设计文档 11.6 节）
      this.db
        .prepare(
          `UPDATE llm_calls
           SET request_text = NULL, response_text = NULL
           WHERE id NOT IN (
             SELECT id FROM llm_calls ORDER BY created_at DESC, rowid DESC LIMIT ?
           ) AND (request_text IS NOT NULL OR response_text IS NOT NULL)`,
        )
        .run(this.maxKeepFullCallRows);
    });
  }

  private async withRetry<T>(
    operation: (timeoutSignal: AbortSignal, resetTimeout: (nextMs?: number) => void) => Promise<T>,
    parentSignal?: AbortSignal,
    overrideFirstTimeoutMs?: number,
    overrideIdleTimeoutMs?: number,
  ): Promise<T> {
    let timeoutRetried = false;
    let attempt = 0;
    const firstTimeout = overrideFirstTimeoutMs ?? this.firstChunkTimeoutMs;
    const idleTimeout = overrideIdleTimeoutMs ?? this.idleTimeoutMs;

    while (true) {
      if (parentSignal?.aborted) {
        throw new AppError('INTERNAL', '任务已取消。');
      }
      const timeoutCtrl = new AbortController();
      let timer: ReturnType<typeof setTimeout> | null = null;
      const scheduleAbort = (ms: number, msg: string) => {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timeoutCtrl.abort(new GatewayTimeoutError(msg));
        }, ms);
      };
      scheduleAbort(firstTimeout, '等待模型响应超时');
      const resetTimeout = (nextMs?: number) => {
        scheduleAbort(nextMs ?? idleTimeout, '模型输出停滞超时');
      };
      const signal = combineSignals(parentSignal, timeoutCtrl.signal);

      try {
        const res = await operation(signal!, resetTimeout);
        if (timer) clearTimeout(timer);
        return res;
      } catch (err) {
        if (timer) clearTimeout(timer);
        if (parentSignal?.aborted) {
          throw new AppError('INTERNAL', '任务已取消。');
        }
        if (isAppError(err) || NoObjectGeneratedError.isInstance(err)) {
          throw err;
        }
        if (getHttpStatus(err) === 402) {
          throw new AppError('MODEL_REFUSED', '模型服务商拒绝本次用量，请检查现有账户的可用额度。本次没有切换服务商。');
        }
        if (getHttpStatus(err) === 404) {
          throw new AppError('MODEL_NOT_CONFIGURED', '未找到模型或接口。请核对设置中的模型 ID 和 API 根地址。');
        }
        if (isAuthError(err)) {
          const safeMsg = this.secrets.redact(err instanceof Error ? err.message : String(err));
          this.logger('warn', `模型鉴权失败: ${safeMsg}`);
          throw new AppError(
            'MODEL_AUTH',
            '模型密钥无效或无权限访问，请前往设置页核对密钥和接口地址（已写稿件安全未受影响）。',
          );
        }
        if (isRefusalError(err)) {
          throw new AppError(
            'MODEL_REFUSED',
            '模型拒绝处理本次内容，请尝试调整细纲表述或更换模型（已写稿件安全未受影响）。',
          );
        }
        if (timeoutCtrl.signal.aborted || isTimeoutError(err)) {
          if (!timeoutRetried) {
            timeoutRetried = true;
            continue;
          }
          throw new AppError(
            'MODEL_TIMEOUT',
            '模型响应超时，已自动重试一次仍未完成。请稍后再试或检查网络连接。',
          );
        }

        if (isRetryableNetworkOrServerError(err)) {
          if (attempt < MAX_RETRIES) {
            const retryAfter = getRetryAfterMs(err);
            const delay = retryAfter ?? this.retryBaseDelayMs * Math.pow(2, attempt);
            attempt += 1;
            await sleep(delay, parentSignal);
            continue;
          }
          const status = getHttpStatus(err);
          const safeMsg = this.secrets.redact(err instanceof Error ? err.message : String(err));
          this.logger('warn', `模型重试耗尽: ${safeMsg}`);
          if (status === 429 || /429|rate.?limit/i.test(safeMsg)) {
            throw new AppError(
              'MODEL_RATE_LIMIT',
              '模型接口触发频率限制，已自动重试 4 次仍未恢复。请稍等片刻再继续。',
            );
          }
          throw new AppError(
            'MODEL_RATE_LIMIT',
            `模型服务暂时不可用（已重试 4 次）：${safeMsg}`,
          );
        }

        const safeMsg = this.secrets.redact(err instanceof Error ? err.message : String(err));
        this.logger('error', `模型调用异常: ${safeMsg}`);
        throw new AppError('INTERNAL', `模型调用遇到异常：${safeMsg}`);
      }
    }
  }

  async callText(req: CallTextRequest): Promise<string> {
    const rendered = renderPrompt(req.promptId, req.vars, req.promptsDir);
    const { config, provider, model } = this.resolveRole(req.modelSlot??req.role,req.modelName);
    this.checkContextWindow(config, rendered.instructions, rendered.prompt, req.vars);
    this.checkBookBudget(req.bookId);

    const started = Date.now();
    let totalIn = 0;
    let totalCached = 0;
    let totalOut = 0;

    const firstWaitMs = provider.type === 'agent-bridge' ? 900_000 : provider.type === 'local-cli' ? Math.max(this.firstChunkTimeoutMs, 240_000) : this.firstChunkTimeoutMs;
    const idleWaitMs = provider.type === 'agent-bridge' ? 900_000 : provider.type === 'local-cli' ? Math.max(this.idleTimeoutMs, 180_000) : this.idleTimeoutMs;

    const runOnce = async (promptText: string): Promise<{ text: string; finishReason: string }> => {
      if (req.onDelta) {
        return this.withRetry(async (timeoutSignal, resetTimeout) => {
          let streamErr: unknown = null;
          let fullText = '';

          const stream = streamText({
            model,
            instructions: rendered.instructions,
            prompt: promptText,
            maxOutputTokens: config.maxOutputTokens,
            temperature: config.temperature ?? undefined,
            maxRetries: 0,
            abortSignal: timeoutSignal,
            providerOptions: {
              workbench: { promptId: rendered.id, role: req.role },
            },
            onError: ({ error }) => {
              streamErr = error;
            },
          });

          const iterator = stream.textStream[Symbol.asyncIterator]();
          let gotFirstChunk = false;
          while (true) {
            let chunkTimer: ReturnType<typeof setTimeout> | null = null;
            const waitMs = gotFirstChunk ? idleWaitMs : firstWaitMs;
            let next: IteratorResult<string>;
            try {
              next = await Promise.race([
                iterator.next(),
                new Promise<never>((_, reject) => {
                  chunkTimer = setTimeout(
                    () => reject(new GatewayTimeoutError(gotFirstChunk ? '流式输出间隔超时' : '等待模型首个字响应超时')),
                    Math.max(50, waitMs),
                  );
                }),
              ]);
            } finally {
              if (chunkTimer) clearTimeout(chunkTimer);
            }
            if (next.done) break;
            gotFirstChunk = true;
            // 每次收到新分片立即重置底层超时，只要持续出字就不会被 2 分钟硬上限掐断
            resetTimeout(idleWaitMs);
            fullText += next.value;
            req.onDelta?.(next.value);
          }

          if (streamErr) {
            throw streamErr;
          }

          const finishReason = await stream.finishReason;
          const usage = await stream.usage;
          totalIn += usage.inputTokens ?? 0;
          totalCached += usage.inputTokenDetails?.cacheReadTokens ?? 0;
          totalOut += usage.outputTokens ?? 0;

          if (finishReason === 'content-filter') {
            throw new AppError(
              'MODEL_REFUSED',
              '模型拒绝继续生成内容，请尝试调整细纲表述或更换模型。',
            );
          }
          if (finishReason === 'error') {
            throw new Error('模型流式输出异常终止');
          }
          return { text: fullText, finishReason };
        }, req.signal, firstWaitMs, idleWaitMs);
      }

      return this.withRetry(async (timeoutSignal) => {
        const result = await generateText({
          model,
          instructions: rendered.instructions,
          prompt: promptText,
          maxOutputTokens: config.maxOutputTokens,
          temperature: config.temperature ?? undefined,
          maxRetries: 0,
          abortSignal: timeoutSignal,
          providerOptions: {
            workbench: { promptId: rendered.id, role: req.role },
          },
        });
        totalIn += result.usage.inputTokens ?? 0;
        totalCached += result.usage.inputTokenDetails?.cacheReadTokens ?? 0;
        totalOut += result.usage.outputTokens ?? 0;

        if (result.finishReason === 'content-filter') {
          throw new AppError(
            'MODEL_REFUSED',
            '模型拒绝生成本次内容，请尝试调整细纲表述或更换模型。',
          );
        }
        return { text: result.text, finishReason: result.finishReason };
      }, req.signal, firstWaitMs, idleWaitMs);
    };

    try {
      let out = await runOnce(rendered.prompt);
      let combined = out.text;
      // 输出被截断时自动续写一次（设计文档 11.4 节）
      if (out.finishReason === 'length' && combined.trim()) {
        const continuation = await runOnce(
          `${rendered.prompt}\n\n<已生成内容>\n${combined}\n</已生成内容>\n请从上一句之后无缝接着往下写，不要重复前文。`,
        );
        combined += continuation.text;
      }
      if (!combined.trim()) {
        throw new AppError('MODEL_BAD_OUTPUT', '模型没有返回可用正文，本次没有生成候选稿。请核对模型和输出上限。');
      }

      this.recordCall({
        pricing: config, chapterId: req.chapterId,
        jobId: req.jobId,
        bookId: req.bookId,
        role: req.role,
        promptId: rendered.id,
        promptVersion: rendered.version,
        provider: provider.id,
        model: config.model,
        inputTokens: totalIn,
        cachedTokens: totalCached,
        outputTokens: totalOut,
        durationMs: Date.now() - started,
        status: 'ok',
        requestText: `${rendered.instructions}\n\n${rendered.prompt}`,
        responseText: combined,
      });
      return combined;
    } catch (err) {
      const cancelled = req.signal?.aborted ?? false;
      this.recordCall({
        pricing: config, chapterId: req.chapterId,
        jobId: req.jobId,
        bookId: req.bookId,
        role: req.role,
        promptId: rendered.id,
        promptVersion: rendered.version,
        provider: provider.id,
        model: config.model,
        inputTokens: totalIn || null,
        cachedTokens: totalCached || null,
        outputTokens: totalOut || null,
        durationMs: Date.now() - started,
        status: cancelled ? 'cancelled' : 'failed',
        errorCode: isAppError(err) ? err.code : 'INTERNAL',
        requestText: `${rendered.instructions}\n\n${rendered.prompt}`,
        responseText: isAppError(err) ? err.message : err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  async callObject<T>(req: CallObjectRequest<T>): Promise<T> {
    const rendered = renderPrompt(req.promptId, req.vars, req.promptsDir);
    const { config, provider, model } = this.resolveRole(req.modelSlot??req.role,req.modelName);
    const schemaSuffix =
      config.structuredMode === 'prompt'
        ? `\n\n请只输出一个符合以下 JSON Schema 的合法 JSON 对象，不要输出任何额外解释：\n\`\`\`json\n${formatSchemaForPrompt(req.schema)}\n\`\`\``
        : '';
    const baseInstructions = rendered.instructions + schemaSuffix;

    this.checkContextWindow(config, baseInstructions, rendered.prompt, req.vars);
    this.checkBookBudget(req.bookId);

    const started = Date.now();
    let totalIn = 0;
    let totalCached = 0;
    let totalOut = 0;
    let lastRawText = '';
    let lastPartial: T | undefined;
    let feedbackPrompt = rendered.prompt;

    const objFirstWaitMs = provider.type === 'agent-bridge' ? 900_000 : provider.type === 'local-cli' ? Math.max(this.firstChunkTimeoutMs, 240_000) : this.firstChunkTimeoutMs;
    const objIdleWaitMs = provider.type === 'agent-bridge' ? 900_000 : provider.type === 'local-cli' ? Math.max(this.idleTimeoutMs, 180_000) : this.idleTimeoutMs;

    for (let attempt = 0; attempt <= MAX_REPAIRS; attempt++) {
      let candidate: T | undefined;
      let parseErrors: string[] = [];

      try {
        if (config.structuredMode === 'native') {
          const result = await this.withRetry(async (timeoutSignal) => {
            return generateText({
              model,
              instructions: baseInstructions,
              prompt: feedbackPrompt,
              output: Output.object({ schema: req.schema }),
              maxOutputTokens: config.maxOutputTokens,
              temperature: config.temperature ?? undefined,
              maxRetries: 0,
              abortSignal: timeoutSignal,
              providerOptions: taskOptions(provider,rendered.id,req.role,true),
            });
          }, req.signal, objFirstWaitMs, objIdleWaitMs);

          totalIn += result.usage.inputTokens ?? 0;
          totalCached += result.usage.inputTokenDetails?.cacheReadTokens ?? 0;
          totalOut += result.usage.outputTokens ?? 0;
          lastRawText = result.text || JSON.stringify(result.output);

          if (result.finishReason === 'content-filter') {
            throw new AppError('MODEL_REFUSED', '模型拒绝处理本次结构化请求。');
          }
          if (result.finishReason === 'length') {
            throw new AppError(
              'MODEL_TRUNCATED',
              '模型输出被长度上限截断，请调高该角色的最大输出 token 或缩小单次处理范围。',
            );
          }

          candidate = result.output as T;
        } else {
          const result = await this.withRetry(async (timeoutSignal) => {
            return generateText({
              model,
              instructions: baseInstructions,
              prompt: feedbackPrompt,
              maxOutputTokens: config.maxOutputTokens,
              temperature: config.temperature ?? undefined,
              maxRetries: 0,
              abortSignal: timeoutSignal,
              providerOptions: taskOptions(provider,rendered.id,req.role,true),
            });
          }, req.signal, objFirstWaitMs, objIdleWaitMs);

          totalIn += result.usage.inputTokens ?? 0;
          totalCached += result.usage.inputTokenDetails?.cacheReadTokens ?? 0;
          totalOut += result.usage.outputTokens ?? 0;
          lastRawText = result.text;

          if (result.finishReason === 'content-filter') {
            throw new AppError('MODEL_REFUSED', '模型拒绝处理本次结构化请求。');
          }
          if (result.finishReason === 'length') {
            throw new AppError(
              'MODEL_TRUNCATED',
              '模型输出被长度上限截断，请调高该角色的最大输出 token 或缩小单次处理范围。',
            );
          }

          const jsonText = extractFirstJsonObject(result.text);
          if (!jsonText) {
            parseErrors = ['回复中未找到完整的 JSON 对象。'];
          } else {
            let parsedJson: unknown;
            try {
              parsedJson = JSON.parse(jsonText);
            } catch (jsonErr) {
              parseErrors = [`JSON 语法解析失败：${jsonErr instanceof Error ? jsonErr.message : String(jsonErr)}`];
            }
            if (parseErrors.length === 0) {
              const checked = req.schema.safeParse(parsedJson);
              if (checked.success) {
                candidate = checked.data;
              } else {
                parseErrors = checked.error.issues.map(
                  (i) => `${i.path.join('.') || '根节点'}: ${i.message}`,
                );
              }
            }
          }
        }
      } catch (err) {
        if (NoObjectGeneratedError.isInstance(err)) {
          lastRawText = err.text ?? '';
          parseErrors = [`结构化输出校验失败：${err.message}`];
        } else if (isAppError(err)) {
          this.recordCall({
            pricing: config, chapterId: req.chapterId,
            jobId: req.jobId,
            bookId: req.bookId,
            role: req.role,
            promptId: rendered.id,
            promptVersion: rendered.version,
            provider: provider.id,
            model: config.model,
            inputTokens: totalIn || null,
            cachedTokens: totalCached || null,
            outputTokens: totalOut || null,
            durationMs: Date.now() - started,
            status: req.signal?.aborted ? 'cancelled' : 'failed',
            errorCode: err.code,
            requestText: `${baseInstructions}\n\n${rendered.prompt}`,
            responseText: lastRawText || err.message,
          });
          throw err;
        } else {
          throw err;
        }
      }

      if (candidate !== undefined && parseErrors.length === 0) {
        if (!req.validate) {
          this.recordCall({
            pricing: config, chapterId: req.chapterId,
            jobId: req.jobId,
            bookId: req.bookId,
            role: req.role,
            promptId: rendered.id,
            promptVersion: rendered.version,
            provider: provider.id,
            model: config.model,
            inputTokens: totalIn,
            cachedTokens: totalCached,
            outputTokens: totalOut,
            durationMs: Date.now() - started,
            status: attempt === 0 ? 'ok' : 'repaired',
            requestText: `${baseInstructions}\n\n${rendered.prompt}`,
            responseText: lastRawText,
          });
          return candidate;
        }

        const v = req.validate(candidate);
        if (v.ok) {
          this.recordCall({
            pricing: config, chapterId: req.chapterId,
            jobId: req.jobId,
            bookId: req.bookId,
            role: req.role,
            promptId: rendered.id,
            promptVersion: rendered.version,
            provider: provider.id,
            model: config.model,
            inputTokens: totalIn,
            cachedTokens: totalCached,
            outputTokens: totalOut,
            durationMs: Date.now() - started,
            status: attempt === 0 ? 'ok' : 'repaired',
            requestText: `${baseInstructions}\n\n${rendered.prompt}`,
            responseText: lastRawText,
          });
          return v.value ?? candidate;
        }

        parseErrors = v.errors ?? ['业务规则校验未通过。'];
        if (v.partialValue !== undefined) {
          lastPartial = v.partialValue;
        }
      }

      if (attempt < MAX_REPAIRS) {
        feedbackPrompt = `${rendered.prompt}\n\n<上次输出>\n${lastRawText}\n</上次输出>\n<需要修正的问题>\n${parseErrors.map((e, idx) => `${idx + 1}. ${e}`).join('\n')}\n</需要修正的问题>\n请严格修正上述问题，重新输出完整且合法的结果。`;
      } else if (lastPartial !== undefined) {
        this.recordCall({
          pricing: config, chapterId: req.chapterId,
          jobId: req.jobId,
          bookId: req.bookId,
          role: req.role,
          promptId: rendered.id,
          promptVersion: rendered.version,
          provider: provider.id,
          model: config.model,
          inputTokens: totalIn,
          cachedTokens: totalCached,
          outputTokens: totalOut,
          durationMs: Date.now() - started,
          status: 'repaired',
          requestText: `${baseInstructions}\n\n${rendered.prompt}`,
          responseText: lastRawText,
        });
        return lastPartial;
      } else {
        this.recordCall({
          pricing: config, chapterId: req.chapterId,
          jobId: req.jobId,
          bookId: req.bookId,
          role: req.role,
          promptId: rendered.id,
          promptVersion: rendered.version,
          provider: provider.id,
          model: config.model,
          inputTokens: totalIn || null,
          cachedTokens: totalCached || null,
          outputTokens: totalOut || null,
          durationMs: Date.now() - started,
          status: 'failed',
          errorCode: 'MODEL_BAD_OUTPUT',
          requestText: `${baseInstructions}\n\n${rendered.prompt}`,
          responseText: lastRawText,
        });
        throw new AppError(
          'MODEL_BAD_OUTPUT',
          `模型连续 3 次未返回符合要求的结构化结果（${parseErrors.join('；')}）。原始回复已脱敏留存，可尝试切换结构化模式或更换模型。`,
          { errors: parseErrors },
        );
      }
    }

    throw new AppError('MODEL_BAD_OUTPUT', '模型未返回合法结果。');
  }

  hasEmbedderConfigured(): { configured: boolean; modelKey: string | null } {
    const settings = getModelsSettings(this.db);
    const cfg = settings.roles.embedder;
    if (!cfg) return { configured: false, modelKey: null };
    const prov = listStoredProviders(this.db).find((p) => p.id === cfg.providerId);
    if (!prov) return { configured: false, modelKey: null };
    return { configured: true, modelKey: `${prov.id}:${cfg.model}` };
  }

  /**
   * 批量生成归一化向量（仅在作者配置了 embedder 角色时调用）。
   */
  async embedTexts(
    texts: string[],
    opts: { signal?: AbortSignal; jobId?: string | null; bookId?: string | null } = {},
  ): Promise<{ model: string; dims: number; vectors: Float32Array[] }> {
    const settings = getModelsSettings(this.db);
    const cfg = settings.roles.embedder;
    if (!cfg) {
      throw new AppError('MODEL_NOT_CONFIGURED', '尚未配置向量模型（embedder）。');
    }
    const provider = listStoredProviders(this.db).find((p) => p.id === cfg.providerId);
    if (!provider) {
      throw new AppError('MODEL_NOT_CONFIGURED', `找不到服务商「${cfg.providerId}」。`);
    }
    const modelKey = `${provider.id}:${cfg.model}`;
    if (texts.length === 0) {
      return { model: modelKey, dims: 0, vectors: [] };
    }

    const embedModel = this.embeddingResolver(provider, cfg.model, this.secrets.getKey(provider.id));
    const started = Date.now();
    try {
      const res = await this.withRetry(
        (timeoutSignal) =>
          embedMany({
            model: embedModel,
            values: texts,
            maxRetries: 0,
            abortSignal: timeoutSignal,
          }),
        opts.signal,
      );
      const vectors = res.embeddings.map((arr) => {
        const f32 = new Float32Array(arr.length);
        let norm = 0;
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i] ?? 0;
          norm += v * v;
        }
        const inv = norm > 0 ? 1 / Math.sqrt(norm) : 0;
        for (let i = 0; i < arr.length; i++) {
          f32[i] = (arr[i] ?? 0) * inv;
        }
        return f32;
      });
      const dims = vectors[0]?.length ?? 0;
      this.recordCall({
        pricing: cfg,
        jobId: opts.jobId,
        bookId: opts.bookId,
        role: 'embedder',
        promptId: 'embed',
        promptVersion: 'v1',
        provider: provider.id,
        model: cfg.model,
        inputTokens: res.usage.tokens ?? null,
        cachedTokens: 0,
        outputTokens: 0,
        durationMs: Date.now() - started,
        status: 'ok',
        requestText: `embed(${texts.length} chunks)`,
        responseText: `dims=${dims}`,
      });
      return { model: modelKey, dims, vectors };
    } catch (err) {
      this.recordCall({
        pricing: cfg,
        jobId: opts.jobId,
        bookId: opts.bookId,
        role: 'embedder',
        promptId: 'embed',
        promptVersion: 'v1',
        provider: provider.id,
        model: cfg.model,
        inputTokens: null,
        cachedTokens: null,
        outputTokens: null,
        durationMs: Date.now() - started,
        status: opts.signal?.aborted ? 'cancelled' : 'failed',
        errorCode: isAppError(err) ? err.code : 'INTERNAL',
        requestText: `embed(${texts.length} chunks)`,
        responseText: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }

  /**
   * 测试模型连接：先发极简文本探测连通性，再测 native 与 prompt 两种结构化输出并给出建议。
   */
  async testConnection(body: TestModelBody): Promise<TestModelResult> {
    const stored = listStoredProviders(this.db).find((p) => p.id === body.providerId);
    const provider: StoredProvider = stored
      ? {
          id: stored.id,
          label: stored.label,
          type: body.typeOverride ?? stored.type,
          baseURL: body.baseURLOverride !== undefined ? body.baseURLOverride : stored.baseURL,
        }
      : {
          id: body.providerId,
          label: body.providerId,
          type: body.typeOverride ?? 'openai-compatible',
          baseURL: body.baseURLOverride ?? null,
        };

    if (stored && !sameReceiver(stored, provider) && this.secrets.hasKey(stored.id) && !body.apiKeyOverride?.trim()) {
      throw new AppError('VALIDATION', '测试地址或接口类型已变化。请填写新地址对应的密钥，旧密钥不会发往新地址。');
    }
    const apiKey =
      body.apiKeyOverride && body.apiKeyOverride.trim().length > 0
        ? body.apiKeyOverride.trim()
        : this.secrets.getKey(provider.id);

    if (!this.hasCustomModelResolver && needsCredential(provider) && !apiKey) {
      throw new AppError('MODEL_NOT_CONFIGURED', '请先填写该服务商的 API 密钥。');
    }

    // 桌面 Agent 接力不调外部 API，直接校验接力队列已就绪，避免在设置页卡住等待人工回复。
    if (provider.type === 'agent-bridge') {
      return {
        ok: true,
        textOk: true,
        latencyMs: 1,
        textError: null,
        nativeStructuredOk: false,
        promptStructuredOk: true,
        recommendedStructuredMode: 'prompt',
        summary: '桌面 Agent 接力已就绪（无需 API 密钥）。发起生成后，可由 T3 Code / Antigravity / Codex 桌面端通过 MCP 自动领取写回，或在顶部接力条一键复制粘贴。',
      };
    }

    const started = Date.now();
    let model: LanguageModel;
    try {
      model = this.modelResolver(provider, body.model, apiKey);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        textOk: false,
        latencyMs: Date.now() - started,
        textError: msg,
        nativeStructuredOk: false,
        promptStructuredOk: false,
        recommendedStructuredMode: 'prompt',
        summary: `连接未通过：${msg}`,
      };
    }

    // 本机登录 CLI（Codex / Claude Code）用单次 JSON 探测同时验证连通性与结构化输出，避免重复拉起 3 次进程耗时过久。
    if (provider.type === 'local-cli') {
      const probeSchema = z.object({ ok: z.boolean(), echo: z.string() });
      try {
        const r = await generateText({
          model,
          instructions: '只输出一个合法 JSON 对象：{"ok":true,"echo":"ping"}，不要附加任何解释或代码块。',
          prompt: '连通性与 JSON 结构化测试',
          maxOutputTokens: 256,
          maxRetries: 0,
          abortSignal: AbortSignal.timeout(90_000),
        });
        const latencyMs = Date.now() - started;
        const textOk = r.text.trim().length > 0;
        const jsonStr = extractFirstJsonObject(r.text);
        let promptStructuredOk = false;
        if (jsonStr) {
          const parsed = probeSchema.safeParse(JSON.parse(jsonStr));
          promptStructuredOk = parsed.success && parsed.data.ok === true && parsed.data.echo === 'ping';
        }
        return {
          ok: textOk && promptStructuredOk,
          textOk,
          latencyMs,
          textError: textOk ? null : '本机 CLI 未返回正文内容。',
          nativeStructuredOk: false,
          promptStructuredOk,
          recommendedStructuredMode: 'prompt',
          summary: promptStructuredOk
            ? `本机 CLI 连通成功（${latencyMs} ms），已复用本机登录态，推荐 prompt（提示词 JSON）模式。`
            : `本机 CLI 已响应（${latencyMs} ms），但 JSON 测试未通过，请确认所选模型能按指令输出 JSON。`,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          textOk: false,
          latencyMs: Date.now() - started,
          textError: msg,
          nativeStructuredOk: false,
          promptStructuredOk: false,
          recommendedStructuredMode: 'prompt',
          summary: `本机 CLI 未连通：${msg}`,
        };
      }
    }

    let textOk = false;
    let textError: string | null = null;

    try {
      const res = await generateText({
        model,
        instructions: '请只回复“已连通”三个字。',
        prompt: '连通性测试',
        maxOutputTokens: 512,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20_000),
      });
      textOk = res.text.trim().length > 0;
      if (!textOk) throw new Error('服务商已响应，但未收到正文。请检查模型的输出额度和接口类型。');
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      textError = this.secrets.redact(
        body.apiKeyOverride ? raw.split(body.apiKeyOverride).join('[REDACTED]') : raw,
      );
      return {
        ok: false,
        textOk: false,
        latencyMs: Date.now() - started,
        textError,
        nativeStructuredOk: false,
        promptStructuredOk: false,
        recommendedStructuredMode: 'prompt',
        summary: `连接未通过：${textError}`,
      };
    }

    const latencyMs = Date.now() - started;
    const probeSchema = z.object({ ok: z.boolean(), echo: z.string() });
    let nativeStructuredOk = false;
    let promptStructuredOk = false;

    if (!isDeepSeek(provider)) try {
      const r = await generateText({
        model,
        instructions: '返回结构化测试对象，只输出 JSON。',
        prompt: '将 ok 设为 true，echo 设为 ping。',
        output: Output.object({ schema: probeSchema }),
        maxOutputTokens: 512,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20_000),
      });
      nativeStructuredOk = r.output.ok === true && r.output.echo === 'ping';
    } catch {
      nativeStructuredOk = false;
    }

    try {
      const r = await generateText({
        model,
        instructions: '只输出一个合法 JSON 对象：{"ok":true,"echo":"ping"}，不要附加解释。',
        prompt: '请返回测试 JSON。',
        maxOutputTokens: 512,
        providerOptions: isDeepSeek(provider) ? {[provider.id]:{response_format:{type:'json_object'}}} : undefined,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(20_000),
      });
      const jsonStr = extractFirstJsonObject(r.text);
      if (jsonStr) {
        const parsed = probeSchema.safeParse(JSON.parse(jsonStr));
        promptStructuredOk = parsed.success && parsed.data.ok === true && parsed.data.echo === 'ping';
      }
    } catch {
      promptStructuredOk = false;
    }

    const recommendedStructuredMode = nativeStructuredOk ? 'native' : 'prompt';
    const summary = nativeStructuredOk
      ? `连通成功（${latencyMs} ms），支持原生严格结构化输出，推荐使用 native 模式。`
      : promptStructuredOk
        ? `连通成功（${latencyMs} ms），建议切换为 prompt（提示词 JSON）模式以保证稳定提取。`
        : `文本已响应（${latencyMs} ms），但结构化测试未通过。开书、细纲和提取记忆需要能返回指定 JSON 格式的模型。`;

    return {
      ok: textOk && (nativeStructuredOk || promptStructuredOk),
      textOk,
      latencyMs,
      textError: null,
      nativeStructuredOk,
      promptStructuredOk,
      recommendedStructuredMode,
      summary,
    };
  }
}
