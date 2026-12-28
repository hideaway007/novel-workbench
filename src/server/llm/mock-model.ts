import type {
  LanguageModelV4CallOptions,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { MockEmbeddingModelV4, MockLanguageModelV4 } from 'ai/test';
import { simulateReadableStream } from 'ai';

export interface RecordedLlmCall {
  promptId: string;
  role: string;
  model: string;
  instructions: string;
  prompt: string;
  attempt: number;
}

export type MockReply =
  | string
  | { text: string; finishReason?: LanguageModelV4FinishReason['unified']; inputTokens?: number; outputTokens?: number; cachedTokens?: number }
  | { json: unknown; inputTokens?: number; outputTokens?: number; cachedTokens?: number }
  | { streamChunks: string[]; finishReason?: LanguageModelV4FinishReason['unified'] }
  | { error: Error }
  | ((call: RecordedLlmCall) => MockReply | Promise<MockReply>);

function makeUsage(inputTokens = 120, outputTokens = 80, cachedTokens = 0): LanguageModelV4Usage {
  return {
    inputTokens: {
      total: inputTokens,
      noCache: Math.max(0, inputTokens - cachedTokens),
      cacheRead: cachedTokens,
      cacheWrite: 0,
    },
    outputTokens: {
      total: outputTokens,
      text: outputTokens,
      reasoning: 0,
    },
  };
}

function makeFinishReason(
  unified: LanguageModelV4FinishReason['unified'] = 'stop',
): LanguageModelV4FinishReason {
  return { unified, raw: unified };
}

function extractPromptStrings(options: LanguageModelV4CallOptions): {
  instructions: string;
  prompt: string;
  promptId: string;
  role: string;
} {
  const sysParts: string[] = [];
  const usrParts: string[] = [];
  for (const msg of options.prompt) {
    if (msg.role === 'system') {
      sysParts.push(typeof msg.content === 'string' ? msg.content : String(msg.content));
    } else {
      const content = msg.content;
      if (typeof content === 'string') {
        usrParts.push(content);
      } else if (Array.isArray(content)) {
        for (const part of content) {
          if (part.type === 'text') {
            usrParts.push(part.text);
          }
        }
      }
    }
  }

  const wb = (options.providerOptions?.workbench ?? {}) as {
    promptId?: unknown;
    role?: unknown;
  };
  return {
    instructions: sysParts.join('\n'),
    prompt: usrParts.join('\n'),
    promptId: typeof wb.promptId === 'string' ? wb.promptId : 'unknown',
    role: typeof wb.role === 'string' ? wb.role : 'unknown',
  };
}

/**
 * 基于 AI SDK 7 `MockLanguageModelV4` 的可编程假模型控制器：
 * - 按 `promptId` 返回预设结果队列（支持文本、JSON、流式、错误与回调）
 * - 完整记录收到的 `instructions` 与 `prompt`，供防泄密与修复测试断言
 */
export class MockLlmController {
  private readonly queues = new Map<string, MockReply[]>();
  private readonly defaults = new Map<string, MockReply>();
  readonly calls: RecordedLlmCall[] = [];

  enqueue(promptId: string, ...replies: MockReply[]): this {
    const q = this.queues.get(promptId) ?? [];
    q.push(...replies);
    this.queues.set(promptId, q);
    return this;
  }

  setDefault(promptId: string, reply: MockReply): this {
    this.defaults.set(promptId, reply);
    return this;
  }

  clear(): void {
    this.queues.clear();
    this.defaults.clear();
    this.calls.length = 0;
  }

  callsFor(promptId: string): RecordedLlmCall[] {
    return this.calls.filter((c) => c.promptId === promptId);
  }

  private async resolveReply(call: RecordedLlmCall): Promise<Exclude<MockReply, (...args: never[]) => unknown>> {
    const q = this.queues.get(call.promptId);
    let reply: MockReply | undefined;
    if (q && q.length > 0) {
      reply = q.shift()!;
    } else if (this.defaults.has(call.promptId)) {
      reply = this.defaults.get(call.promptId)!;
    } else if (this.defaults.has('*')) {
      reply = this.defaults.get('*')!;
    } else {
      reply = { json: { ok: true }, inputTokens: 20, outputTokens: 10 };
    }

    while (typeof reply === 'function') {
      reply = await reply(call);
    }
    return reply;
  }

  createModel(providerId = 'mock', modelId = 'mock-model-v1'): MockLanguageModelV4 {
    return new MockLanguageModelV4({
      provider: providerId,
      modelId,
      doGenerate: async (options): Promise<LanguageModelV4GenerateResult> => {
        const extracted = extractPromptStrings(options);
        const attempt = this.calls.filter((c) => c.promptId === extracted.promptId).length + 1;
        const record: RecordedLlmCall = {
          promptId: extracted.promptId,
          role: extracted.role,
          model: modelId,
          instructions: extracted.instructions,
          prompt: extracted.prompt,
          attempt,
        };
        this.calls.push(record);

        const reply = await this.resolveReply(record);
        if (typeof reply === 'object' && reply !== null && 'error' in reply) {
          throw reply.error;
        }

        if (typeof reply === 'string') {
          return {
            content: [{ type: 'text', text: reply }],
            finishReason: makeFinishReason('stop'),
            usage: makeUsage(120, Math.max(10, reply.length)),
            warnings: [],
          };
        }

        if ('json' in reply) {
          const text = JSON.stringify(reply.json);
          return {
            content: [{ type: 'text', text }],
            finishReason: makeFinishReason('stop'),
            usage: makeUsage(reply.inputTokens ?? 120, reply.outputTokens ?? 60, reply.cachedTokens ?? 0),
            warnings: [],
          };
        }

        if ('streamChunks' in reply) {
          const text = reply.streamChunks.join('');
          return {
            content: [{ type: 'text', text }],
            finishReason: makeFinishReason(reply.finishReason ?? 'stop'),
            usage: makeUsage(120, Math.max(10, text.length)),
            warnings: [],
          };
        }

        return {
          content: [{ type: 'text', text: reply.text }],
          finishReason: makeFinishReason(reply.finishReason ?? 'stop'),
          usage: makeUsage(
            reply.inputTokens ?? 120,
            reply.outputTokens ?? Math.max(10, reply.text.length),
            reply.cachedTokens ?? 0,
          ),
          warnings: [],
        };
      },
      doStream: async (options) => {
        const extracted = extractPromptStrings(options);
        const attempt = this.calls.filter((c) => c.promptId === extracted.promptId).length + 1;
        const record: RecordedLlmCall = {
          promptId: extracted.promptId,
          role: extracted.role,
          model: modelId,
          instructions: extracted.instructions,
          prompt: extracted.prompt,
          attempt,
        };
        this.calls.push(record);

        const reply = await this.resolveReply(record);
        if (typeof reply === 'object' && reply !== null && 'error' in reply) {
          throw reply.error;
        }

        let chunks: string[];
        let finishReason: LanguageModelV4FinishReason['unified'] = 'stop';
        if (typeof reply === 'string') {
          chunks = [reply];
        } else if ('streamChunks' in reply) {
          chunks = reply.streamChunks;
          finishReason = reply.finishReason ?? 'stop';
        } else if ('json' in reply) {
          chunks = [JSON.stringify(reply.json)];
        } else {
          chunks = [reply.text];
          finishReason = reply.finishReason ?? 'stop';
        }

        const totalLen = chunks.join('').length;
        const parts: LanguageModelV4StreamPart[] = [
          { type: 'text-start', id: 'txt-1' },
          ...chunks.map((delta): LanguageModelV4StreamPart => ({ type: 'text-delta', id: 'txt-1', delta })),
          { type: 'text-end', id: 'txt-1' },
          {
            type: 'finish',
            finishReason: makeFinishReason(finishReason),
            usage: makeUsage(120, Math.max(10, totalLen)),
          },
        ];

        return {
          stream: simulateReadableStream({ chunks: parts, chunkDelayInMs: 0, initialDelayInMs: 0 }),
        };
      },
    });
  }
}

/**
 * 确定性假向量模型（用于无密钥测试双字 + 向量混合检索）。
 * 对每个字符的 bigram 做哈希投影到固定维度并 L2 归一化，使共享词的文本点积更高。
 */
export function createDeterministicMockEmbedder(dims = 64, modelId = 'mock-embed-v1'): MockEmbeddingModelV4 {
  return new MockEmbeddingModelV4({
    provider: 'mock',
    modelId,
    doEmbed: async ({ values }) => {
      const embeddings = values.map((text) => {
        const vec = new Array<number>(dims).fill(0);
        const chars = Array.from(text.replace(/\s+/g, ''));
        if (chars.length === 0) {
          vec[0] = 1;
          return vec;
        }
        for (let i = 0; i < chars.length; i++) {
          const single = chars[i]!.codePointAt(0) ?? 0;
          vec[single % dims]! += 1;
          if (i + 1 < chars.length) {
            const pair = single * 31 + (chars[i + 1]!.codePointAt(0) ?? 0);
            vec[pair % dims]! += 2;
          }
        }
        let norm = 0;
        for (const v of vec) norm += v * v;
        const inv = norm > 0 ? 1 / Math.sqrt(norm) : 1;
        return vec.map((v) => v * inv);
      });
      return {
        embeddings,
        usage: { tokens: values.reduce((s, v) => s + Math.max(1, v.length), 0) },
        warnings: [],
      };
    },
  });
}
