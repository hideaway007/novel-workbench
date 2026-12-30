import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { estimateTokens } from '../../shared/text.js';
import { AppError } from '../errors.js';

export type AgentBridgeTaskStatus = 'pending' | 'claimed' | 'completed' | 'failed' | 'cancelled';

export interface AgentBridgeTaskView {
  id: string;
  status: AgentBridgeTaskStatus;
  role: string;
  promptId: string;
  model: string;
  instructions: string;
  prompt: string;
  expectsJson: boolean;
  createdAt: string;
  claimedBy: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  responsePreview: string | null;
  errorMessage: string | null;
}

interface InternalTask {
  id: string;
  status: AgentBridgeTaskStatus;
  role: string;
  promptId: string;
  model: string;
  instructions: string;
  prompt: string;
  expectsJson: boolean;
  createdAt: string;
  claimedBy: string | null;
  claimedAt: string | null;
  completedAt: string | null;
  responseText: string;
  errorMessage: string | null;
  onDelta?: (chunk: string) => void;
  resolve: (text: string) => void;
  reject: (err: Error) => void;
}

const MAX_HISTORY_TASKS = 50;

function extractPromptParts(options: LanguageModelV4CallOptions): {
  instructions: string;
  prompt: string;
  promptId: string;
  role: string;
  expectsJson: boolean;
} {
  const sysParts: string[] = [];
  const usrParts: string[] = [];
  for (const msg of options.prompt) {
    if (msg.role === 'system') {
      sysParts.push(typeof msg.content === 'string' ? msg.content : String(msg.content));
    } else if (typeof msg.content === 'string') {
      usrParts.push(msg.content);
    } else if (Array.isArray(msg.content)) {
      for (const part of msg.content) {
        if (part.type === 'text') usrParts.push(part.text);
      }
    }
  }
  const wb = (options.providerOptions?.workbench ?? {}) as { promptId?: unknown; role?: unknown };
  const instructions = sysParts.join('\n\n');
  const prompt = usrParts.join('\n\n');
  const expectsJson =
    options.responseFormat?.type === 'json' ||
    instructions.includes('JSON Schema') ||
    instructions.includes('合法 JSON 对象');
  return {
    instructions,
    prompt,
    promptId: typeof wb.promptId === 'string' ? wb.promptId : 'task',
    role: typeof wb.role === 'string' ? wb.role : 'writer',
    expectsJson,
  };
}

function makeUsage(inputText: string, outputText: string): LanguageModelV4Usage {
  const inTok = estimateTokens(inputText);
  const outTok = estimateTokens(outputText);
  return {
    inputTokens: { total: inTok, noCache: inTok, cacheRead: 0, cacheWrite: 0 },
    outputTokens: { total: outTok, text: outTok, reasoning: 0 },
  };
}

function makeFinish(unified: LanguageModelV4FinishReason['unified'] = 'stop'): LanguageModelV4FinishReason {
  return { unified, raw: unified };
}

/**
 * 本机桌面 Agent 接力队列：
 * - 当服务商为 `agent-bridge` 时，LlmGateway 发出的所有请求自动挂入此队列
 * - T3 Code / Antigravity / Codex 桌面端 / Claude Desktop 通过 MCP 或本地 HTTP 领取任务并写回结果
 * - 也支持用户在桌面端界面一键复制提示词、粘贴任意大模型输出回传
 */
export class AgentBridge {
  private readonly tasks = new Map<string, InternalTask>();
  private readonly order: string[] = [];
  private lastAgentName: string | null = null;

  activeAgentName(): string | null {
    for (let i = this.order.length - 1; i >= 0; i--) {
      const t = this.tasks.get(this.order[i]!);
      if (t && t.status === 'claimed' && t.claimedBy) return t.claimedBy;
    }
    return this.lastAgentName;
  }

  private toView(t: InternalTask): AgentBridgeTaskView {
    return {
      id: t.id,
      status: t.status,
      role: t.role,
      promptId: t.promptId,
      model: t.model,
      instructions: t.instructions,
      prompt: t.prompt,
      expectsJson: t.expectsJson,
      createdAt: t.createdAt,
      claimedBy: t.claimedBy,
      claimedAt: t.claimedAt,
      completedAt: t.completedAt,
      responsePreview: t.responseText ? t.responseText.slice(0, 200) : null,
      errorMessage: t.errorMessage,
    };
  }

  private pruneHistory(): void {
    while (this.order.length > MAX_HISTORY_TASKS) {
      const oldestId = this.order[0]!;
      const task = this.tasks.get(oldestId);
      if (!task || task.status === 'pending' || task.status === 'claimed') break;
      this.order.shift();
      this.tasks.delete(oldestId);
    }
  }

  listTasks(statuses?: AgentBridgeTaskStatus[]): AgentBridgeTaskView[] {
    const filter = statuses && statuses.length > 0 ? new Set(statuses) : null;
    const out: AgentBridgeTaskView[] = [];
    for (let i = this.order.length - 1; i >= 0; i--) {
      const t = this.tasks.get(this.order[i]!);
      if (!t) continue;
      if (filter && !filter.has(t.status)) continue;
      out.push(this.toView(t));
    }
    return out;
  }

  getTask(id: string): AgentBridgeTaskView | null {
    const t = this.tasks.get(id);
    return t ? this.toView(t) : null;
  }

  pendingCount(): number {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.status === 'pending' || t.status === 'claimed') n += 1;
    }
    return n;
  }

  enqueue(input: {
    role: string;
    promptId: string;
    model: string;
    instructions: string;
    prompt: string;
    expectsJson: boolean;
    signal?: AbortSignal;
    onDelta?: (chunk: string) => void;
  }): { id: string; promise: Promise<string> } {
    const id = defaultUlid.next();
    let resolveFn!: (text: string) => void;
    let rejectFn!: (err: Error) => void;
    const promise = new Promise<string>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });

    const task: InternalTask = {
      id,
      status: 'pending',
      role: input.role,
      promptId: input.promptId,
      model: input.model,
      instructions: input.instructions,
      prompt: input.prompt,
      expectsJson: input.expectsJson,
      createdAt: systemClock.nowIso(),
      claimedBy: null,
      claimedAt: null,
      completedAt: null,
      responseText: '',
      errorMessage: null,
      onDelta: input.onDelta,
      resolve: resolveFn,
      reject: rejectFn,
    };

    this.tasks.set(id, task);
    this.order.push(id);
    this.pruneHistory();

    if (input.signal) {
      const onAbort = () => {
        if (task.status === 'pending' || task.status === 'claimed') {
          task.status = 'cancelled';
          task.completedAt = systemClock.nowIso();
          task.errorMessage = '任务已取消或等待超时。';
          task.reject(new AppError('INTERNAL', '接力任务已取消。'));
        }
      };
      if (input.signal.aborted) {
        onAbort();
      } else {
        input.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    return { id, promise };
  }

  claim(id: string, agentName = 'desktop-agent'): AgentBridgeTaskView {
    const task = this.tasks.get(id);
    if (!task) throw new AppError('NOT_FOUND', `找不到接力任务 ${id}。`);
    if (task.status !== 'pending' && task.status !== 'claimed') {
      throw new AppError('INVALID_STATE', `接力任务 ${id} 当前状态为 ${task.status}，无法领取。`);
    }
    task.status = 'claimed';
    task.claimedBy = agentName.trim() || 'desktop-agent';
    task.claimedAt = systemClock.nowIso();
    this.lastAgentName = task.claimedBy;
    return this.toView(task);
  }

  pushDelta(id: string, delta: string): void {
    const task = this.tasks.get(id);
    if (!task) throw new AppError('NOT_FOUND', `找不到接力任务 ${id}。`);
    if (task.status !== 'pending' && task.status !== 'claimed') {
      throw new AppError('INVALID_STATE', `接力任务 ${id} 已结束，无法继续写入流式分片。`);
    }
    if (!delta) return;
    task.status = 'claimed';
    task.responseText += delta;
    task.onDelta?.(delta);
  }

  complete(id: string, text: string, agentName?: string): AgentBridgeTaskView {
    const task = this.tasks.get(id);
    if (!task) throw new AppError('NOT_FOUND', `找不到接力任务 ${id}。`);
    if (task.status !== 'pending' && task.status !== 'claimed') {
      throw new AppError('INVALID_STATE', `接力任务 ${id} 已结束（${task.status}），无需重复提交。`);
    }
    const finalText = text.trim() ? text : task.responseText;
    if (!finalText.trim()) {
      throw new AppError('VALIDATION', '回传内容不能为空。');
    }
    if (agentName?.trim()) {
      this.lastAgentName = agentName.trim();
      if (!task.claimedBy) {
        task.claimedBy = agentName.trim();
        task.claimedAt = systemClock.nowIso();
      }
    }
    // 若调用方之前未推送分片，在完成时把全文交给流式监听器
    if (!task.responseText && finalText) {
      task.onDelta?.(finalText);
    }
    task.responseText = finalText;
    task.status = 'completed';
    task.completedAt = systemClock.nowIso();
    task.resolve(finalText);
    return this.toView(task);
  }

  fail(id: string, message: string): AgentBridgeTaskView {
    const task = this.tasks.get(id);
    if (!task) throw new AppError('NOT_FOUND', `找不到接力任务 ${id}。`);
    if (task.status !== 'pending' && task.status !== 'claimed') {
      return this.toView(task);
    }
    task.status = 'failed';
    task.completedAt = systemClock.nowIso();
    task.errorMessage = message.trim() || '桌面 Agent 取消或放弃了该任务。';
    task.reject(new AppError('INTERNAL', task.errorMessage));
    return this.toView(task);
  }

  createModel(providerId: string, modelId: string): LanguageModelV4 {
    const bridge = this;
    return {
      specificationVersion: 'v4',
      provider: providerId,
      modelId,
      supportedUrls: {},
      async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
        const extracted = extractPromptParts(options);
        const { promise } = bridge.enqueue({
          role: extracted.role,
          promptId: extracted.promptId,
          model: modelId,
          instructions: extracted.instructions,
          prompt: extracted.prompt,
          expectsJson: extracted.expectsJson,
          signal: options.abortSignal,
        });
        const text = await promise;
        return {
          content: [{ type: 'text', text }],
          finishReason: makeFinish('stop'),
          usage: makeUsage(`${extracted.instructions}\n${extracted.prompt}`, text),
          warnings: [],
        };
      },
      async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
        const extracted = extractPromptParts(options);
        const textId = `bridge-${defaultUlid.next()}`;
        const stream = new ReadableStream<LanguageModelV4StreamPart>({
          start(controller) {
            let started = false;
            const ensureStart = () => {
              if (!started) {
                started = true;
                controller.enqueue({ type: 'text-start', id: textId });
              }
            };
            const { promise } = bridge.enqueue({
              role: extracted.role,
              promptId: extracted.promptId,
              model: modelId,
              instructions: extracted.instructions,
              prompt: extracted.prompt,
              expectsJson: extracted.expectsJson,
              signal: options.abortSignal,
              onDelta(chunk) {
                ensureStart();
                controller.enqueue({ type: 'text-delta', id: textId, delta: chunk });
              },
            });
            promise
              .then((fullText) => {
                if (!started) {
                  ensureStart();
                  if (fullText) controller.enqueue({ type: 'text-delta', id: textId, delta: fullText });
                }
                controller.enqueue({ type: 'text-end', id: textId });
                controller.enqueue({
                  type: 'finish',
                  finishReason: makeFinish('stop'),
                  usage: makeUsage(`${extracted.instructions}\n${extracted.prompt}`, fullText),
                });
                controller.close();
              })
              .catch((err) => {
                controller.error(err);
              });
          },
        });
        return { stream };
      },
    };
  }
}
