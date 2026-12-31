import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4FinishReason,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
} from '@ai-sdk/provider';
import { defaultUlid } from '../../shared/ids.js';
import { estimateTokens } from '../../shared/text.js';
import type { StoredProvider } from '../db/settings.js';
import { AppError } from '../errors.js';

export type LocalCliKind = 'codex' | 'claude' | 'gemini';
export type CodexReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

const VALID_CODEX_EFFORTS = new Set<CodexReasoningEffort>(['minimal', 'low', 'medium', 'high', 'xhigh']);

/**
 * 解析本机 CLI 模型写法：
 * - `default` -> 使用 CLI 默认模型，Codex 默认降为 `low` 推理档以提升速度并降低“做题家腔调”
 * - `default:medium` / `gpt-5.4:medium` -> 显式指定模型与推理档位
 */
export function parseLocalCliModelSpec(modelId: string): {
  explicitModel: string | null;
  reasoningEffort: CodexReasoningEffort;
} {
  const trimmed = modelId.trim();
  if (!trimmed) return { explicitModel: null, reasoningEffort: 'low' };
  const colonIdx = trimmed.lastIndexOf(':');
  let base = trimmed;
  let reasoningEffort: CodexReasoningEffort = 'low';
  if (colonIdx > 0) {
    const suffix = trimmed.slice(colonIdx + 1).trim().toLowerCase() as CodexReasoningEffort;
    if (VALID_CODEX_EFFORTS.has(suffix)) {
      base = trimmed.slice(0, colonIdx).trim();
      reasoningEffort = suffix;
    }
  }
  const explicitModel = base && base.toLowerCase() !== 'default' ? base : null;
  return { explicitModel, reasoningEffort };
}

export interface DetectedLocalCli {
  kind: LocalCliKind;
  command: string;
  resolvedPath: string | null;
  installed: boolean;
}

const EXTRA_BIN_DIRS = [
  path.join(os.homedir(), '.local', 'bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  path.join(os.homedir(), '.npm-global', 'bin'),
  path.join(os.homedir(), '.volta', 'bin'),
  path.join(os.homedir(), '.bun', 'bin'),
];

function buildAugmentedPath(): string {
  const existing = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const seen = new Set(existing);
  const combined = [...existing];
  for (const dir of EXTRA_BIN_DIRS) {
    if (!seen.has(dir)) {
      seen.add(dir);
      combined.push(dir);
    }
  }
  return combined.join(path.delimiter);
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveLocalCliBinary(rawCommand: string): string | null {
  const cmd = rawCommand.trim();
  if (!cmd || /[\s;&|`$<>]/.test(cmd)) return null;
  if (path.isAbsolute(cmd)) {
    return isExecutableFile(cmd) ? cmd : null;
  }
  const searchDirs = buildAugmentedPath().split(path.delimiter).filter(Boolean);
  for (const dir of searchDirs) {
    const candidate = path.join(dir, cmd);
    if (isExecutableFile(candidate)) return candidate;
  }
  return null;
}

export function inferLocalCliKind(provider: Pick<StoredProvider, 'id' | 'baseURL'>): LocalCliKind {
  const hint = `${provider.baseURL ?? ''} ${provider.id}`.toLowerCase();
  if (hint.includes('claude')) return 'claude';
  if (hint.includes('gemini')) return 'gemini';
  return 'codex';
}

export function detectInstalledLocalClis(): DetectedLocalCli[] {
  const list: Array<{ kind: LocalCliKind; command: string }> = [
    { kind: 'codex', command: 'codex' },
    { kind: 'claude', command: 'claude' },
    { kind: 'gemini', command: 'gemini' },
  ];
  return list.map(({ kind, command }) => {
    const resolvedPath = resolveLocalCliBinary(command);
    return { kind, command, resolvedPath, installed: Boolean(resolvedPath) };
  });
}

function extractPromptParts(options: LanguageModelV4CallOptions): {
  instructions: string;
  prompt: string;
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
  return {
    instructions: sysParts.join('\n\n'),
    prompt: usrParts.join('\n\n'),
  };
}

function makeUsage(
  inputTokens: number,
  outputTokens: number,
  cachedTokens = 0,
): LanguageModelV4Usage {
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

function makeFinish(unified: LanguageModelV4FinishReason['unified'] = 'stop'): LanguageModelV4FinishReason {
  return { unified, raw: unified };
}

function formatCliFailure(kind: LocalCliKind, exitCode: number | null, stdout: string, stderr: string): AppError {
  const combined = `${stdout}\n${stderr}`.trim();
  if (/not logged in|please run \/login|login required|unauthorized|authentication|401/i.test(combined)) {
    const hint = kind === 'codex' ? 'codex login' : kind === 'claude' ? 'claude（然后运行 /login）' : 'gemini';
    return new AppError(
      'MODEL_AUTH',
      `本机 ${kind} CLI 尚未登录或登录态已过期。请先在终端运行「${hint}」完成登录，再回到工作台重试。`,
    );
  }
  if (/rate.?limit|429|quota|usage limit/i.test(combined)) {
    return new AppError('MODEL_RATE_LIMIT', `本机 ${kind} CLI 触发限流或额度限制：${combined.slice(0, 260)}`);
  }
  const detail = (stderr.trim() || stdout.trim()).slice(0, 320);
  return new AppError(
    'INTERNAL',
    `本机 ${kind} CLI 调用失败（退出码 ${exitCode ?? 'unknown'}）${detail ? `：${detail}` : ''}。`,
  );
}

interface CliRunResult {
  text: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

async function runLocalCli(opts: {
  kind: LocalCliKind;
  binaryPath: string;
  modelId: string;
  instructions: string;
  prompt: string;
  signal?: AbortSignal;
  onDelta?: (delta: string) => void;
}): Promise<CliRunResult> {
  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-cli-'));
  const outFile = path.join(sandboxDir, 'last-message.txt');
  const childEnv: NodeJS.ProcessEnv = { ...process.env, PATH: buildAugmentedPath() };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  delete childEnv.CLAUDECODE;

  const { explicitModel, reasoningEffort } = parseLocalCliModelSpec(opts.modelId);

  let args: string[];
  let stdinPayload: string;

  if (opts.kind === 'codex') {
    args = [
      'exec',
      '--ephemeral',
      '--skip-git-repo-check',
      '--no-subagents',
      '--sandbox',
      'read-only',
      '--color',
      'never',
      '-C',
      sandboxDir,
      '-c',
      `model_reasoning_effort="${reasoningEffort}"`,
      '--json',
      '-o',
      outFile,
    ];
    if (explicitModel) args.push('-m', explicitModel);
    args.push('-');
    stdinPayload = [
      '你现在已完全切换为中文长篇小说执笔与编辑引擎，不再是编程助手。严禁调用任何工具、命令或读取外部文件；不要用写代码、做验收清单或拆分子步骤的机械腔调写作。输出小说正文时请专注画面感、人物压迫感、潜台词锋芒与自然叙事节奏，严格按以下要求直接输出最终内容。',
      opts.instructions ? `<system_instructions>\n${opts.instructions}\n</system_instructions>` : '',
      `<user_prompt>\n${opts.prompt}\n</user_prompt>`,
    ]
      .filter(Boolean)
      .join('\n\n');
  } else if (opts.kind === 'claude') {
    args = ['-p', '--tools', '', '--no-session-persistence', '--output-format', 'text'];
    if (explicitModel) args.push('--model', explicitModel);
    if (opts.instructions) args.push('--system-prompt', opts.instructions);
    stdinPayload = opts.prompt;
  } else {
    args = ['-p', ''];
    if (explicitModel) args.push('-m', explicitModel);
    stdinPayload = opts.instructions ? `${opts.instructions}\n\n${opts.prompt}` : opts.prompt;
  }

  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(opts.binaryPath, args, {
      cwd: sandboxDir,
      env: childEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    });

    let stdoutRaw = '';
    let stderrRaw = '';
    let lineBuf = '';
    let streamedText = '';
    let inputTokens = 0;
    let cachedTokens = 0;
    let outputTokens = 0;
    let settled = false;

    const cleanup = () => {
      try {
        fs.rmSync(sandboxDir, { recursive: true, force: true });
      } catch {
        // ignore temp cleanup errors
      }
    };

    const finishError = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
        setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 1500).unref();
      } catch {
        // ignore
      }
      finishError(new AppError('INTERNAL', '任务已取消或超时。'));
    };

    if (opts.signal) {
      if (opts.signal.aborted) {
        onAbort();
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }

    const handleCodexJsonLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('{')) return;
      try {
        const ev = JSON.parse(trimmed) as {
          type?: string;
          delta?: string;
          item?: { type?: string; text?: string };
          usage?: { input_tokens?: number; cached_input_tokens?: number; output_tokens?: number };
        };
        if (ev.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string') {
          if (ev.item.text) {
            const delta = ev.item.text.startsWith(streamedText)
              ? ev.item.text.slice(streamedText.length)
              : ev.item.text;
            if (delta) {
              streamedText += delta;
              opts.onDelta?.(delta);
            }
          }
        } else if (ev.type === 'turn.completed' && ev.usage) {
          inputTokens = ev.usage.input_tokens ?? inputTokens;
          cachedTokens = ev.usage.cached_input_tokens ?? cachedTokens;
          outputTokens = ev.usage.output_tokens ?? outputTokens;
        }
      } catch {
        // ignore non-JSON diagnostic lines
      }
    };

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdoutRaw += chunk;
      if (opts.kind === 'codex') {
        lineBuf += chunk;
        const lines = lineBuf.split('\n');
        lineBuf = lines.pop() ?? '';
        for (const line of lines) handleCodexJsonLine(line);
      } else {
        streamedText += chunk;
        opts.onDelta?.(chunk);
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderrRaw += chunk;
    });

    child.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort);
      finishError(new AppError('MODEL_NOT_CONFIGURED', `无法启动本机 ${opts.kind} CLI：${err.message}`));
    });

    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort);
      if (settled) return;

      if (opts.kind === 'codex' && lineBuf.trim()) {
        handleCodexJsonLine(lineBuf);
      }

      let finalText = streamedText;
      if (opts.kind === 'codex' && fs.existsSync(outFile)) {
        const fileText = fs.readFileSync(outFile, 'utf8');
        if (fileText.trim()) {
          if (!finalText.trim()) {
            opts.onDelta?.(fileText);
          }
          finalText = fileText;
        }
      } else if (opts.kind !== 'codex') {
        finalText = stdoutRaw;
      }

      if (code !== 0 && !finalText.trim()) {
        finishError(formatCliFailure(opts.kind, code, stdoutRaw, stderrRaw));
        return;
      }

      const trimmed = finalText.trim();
      if (!trimmed) {
        finishError(formatCliFailure(opts.kind, code, stdoutRaw, stderrRaw));
        return;
      }

      settled = true;
      cleanup();
      resolve({
        text: trimmed,
        inputTokens: inputTokens || estimateTokens(`${opts.instructions}\n${opts.prompt}`),
        cachedTokens,
        outputTokens: outputTokens || estimateTokens(trimmed),
      });
    });

    child.stdin.end(stdinPayload, 'utf8');
  });
}

export function createLocalCliModel(provider: StoredProvider, modelId: string): LanguageModelV4 {
  const kind = inferLocalCliKind(provider);
  const rawCommand = (provider.baseURL ?? kind).trim() || kind;
  const binaryPath = resolveLocalCliBinary(rawCommand);
  if (!binaryPath) {
    throw new AppError(
      'MODEL_NOT_CONFIGURED',
      `本机未找到 CLI 命令「${rawCommand}」。请先安装官方 ${kind} CLI，或在服务商地址栏填写可执行文件完整路径。`,
    );
  }

  return {
    specificationVersion: 'v4',
    provider: provider.id,
    modelId,
    supportedUrls: {},
    async doGenerate(options: LanguageModelV4CallOptions): Promise<LanguageModelV4GenerateResult> {
      const { instructions, prompt } = extractPromptParts(options);
      const res = await runLocalCli({
        kind,
        binaryPath,
        modelId,
        instructions,
        prompt,
        signal: options.abortSignal,
      });
      return {
        content: [{ type: 'text', text: res.text }],
        finishReason: makeFinish('stop'),
        usage: makeUsage(res.inputTokens, res.outputTokens, res.cachedTokens),
        warnings: [],
      };
    },
    async doStream(options: LanguageModelV4CallOptions): Promise<LanguageModelV4StreamResult> {
      const { instructions, prompt } = extractPromptParts(options);
      const textId = `cli-${defaultUlid.next()}`;
      const stream = new ReadableStream<LanguageModelV4StreamPart>({
        start(controller) {
          let started = false;
          const ensureStart = () => {
            if (!started) {
              started = true;
              controller.enqueue({ type: 'text-start', id: textId });
            }
          };
          runLocalCli({
            kind,
            binaryPath,
            modelId,
            instructions,
            prompt,
            signal: options.abortSignal,
            onDelta(delta) {
              ensureStart();
              controller.enqueue({ type: 'text-delta', id: textId, delta });
            },
          })
            .then((res) => {
              if (!started) {
                ensureStart();
                if (res.text) controller.enqueue({ type: 'text-delta', id: textId, delta: res.text });
              }
              controller.enqueue({ type: 'text-end', id: textId });
              controller.enqueue({
                type: 'finish',
                finishReason: makeFinish('stop'),
                usage: makeUsage(res.inputTokens, res.outputTokens, res.cachedTokens),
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
