import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { resolveProjectRoot } from '../db/paths.js';

const OhStoryFindingSchema = z
  .object({
    line: z.number().int().min(1).optional(),
    type: z.string().optional(),
    severity: z.enum(['blocking', 'review_required', 'advisory']).optional(),
    message: z.string().optional(),
    excerpt: z.string().optional(),
  })
  .passthrough();

const OhStoryOutputSchema = z
  .object({
    findings: z.array(OhStoryFindingSchema).default([]),
  })
  .passthrough();

export interface SubprocessFinding {
  checkId: 'C03' | 'C04';
  category: string;
  severity: 'blocker' | 'warning' | 'info';
  message: string;
  quote: string;
  para: number;
  suggestion: string;
  autofixable: boolean;
}

export type OhStoryRunResult =
  | { status: 'succeeded'; findings: SubprocessFinding[] }
  | { status: 'failed'; errorCode: string; errorMessage: string };

function mapSeverity(sev?: 'blocking' | 'review_required' | 'advisory'): 'blocker' | 'warning' | 'info' {
  if (sev === 'blocking') return 'blocker';
  if (sev === 'review_required') return 'warning';
  return 'info';
}

export function resolveOhStoryScript(scriptName: 'check-degeneration.js' | 'check-ai-patterns.js'): string {
  const root = resolveProjectRoot();
  const unpacked = root.replace(/app\.asar(?=[\\/]|$)/, 'app.asar.unpacked');
  const candidate1 = path.join(unpacked, 'vendor', 'oh-story', scriptName);
  if (fs.existsSync(candidate1)) return candidate1;
  return path.join(root, 'vendor', 'oh-story', scriptName);
}

/**
 * 调用 vendor/oh-story 检查脚本（17.2 节）：
 * - 正文写入独立临时目录，避免读取项目里的 .deslop-whitelist，执行后立即删除
 * - 传入 ELECTRON_RUN_AS_NODE=1，兼容打包后的 Electron 环境
 * - 退出码 0 和 1 都视为正常完成并解析 stdout JSON；2 或超时视为检查失败
 */
export async function runOhStoryScript(opts: {
  checkId: 'C03' | 'C04';
  scriptName: 'check-degeneration.js' | 'check-ai-patterns.js';
  body: string;
  timeoutMs?: number;
  scriptPathOverride?: string;
}): Promise<OhStoryRunResult> {
  const scriptPath = opts.scriptPathOverride ?? resolveOhStoryScript(opts.scriptName);
  if (!fs.existsSync(scriptPath)) {
    return {
      status: 'failed',
      errorCode: 'SCRIPT_MISSING',
      errorMessage: `找不到检查脚本：${opts.scriptName}`,
    };
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nw-ohstory-'));
  const targetFile = path.join(tmpDir, 'chapter.txt');
  fs.writeFileSync(targetFile, opts.body, 'utf8');

  const args =
    opts.scriptName === 'check-ai-patterns.js'
      ? [scriptPath, '--json', '--mode=long', '--fail-on=blocking', targetFile]
      : [scriptPath, '--json', targetFile];

  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(
        process.execPath,
        args,
        {
          timeout: opts.timeoutMs ?? 20_000,
          cwd: tmpDir,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, out, errOut) => {
          if (!error) {
            resolve(out);
            return;
          }
          const code = (error as { code?: number | string }).code;
          // oh-story 约定：退出码 1 表示正常发现问题，结果仍在 stdout
          if (code === 1 && out && out.trim().startsWith('{')) {
            resolve(out);
            return;
          }
          if ((error as { killed?: boolean }).killed || code === 'ETIMEDOUT') {
            reject({ errorCode: 'MODEL_TIMEOUT', errorMessage: '检查超时，本次未完成。' });
            return;
          }
          reject({
            errorCode: 'CHECK_FAILED',
            errorMessage: `检查脚本异常退出（码 ${String(code)}）：${(errOut || error.message).slice(0, 120)}`,
          });
        },
      );
    });

    const parsed = OhStoryOutputSchema.parse(JSON.parse(stdout));
    const findings: SubprocessFinding[] = parsed.findings.map((f) => {
      const severity = mapSeverity(f.severity);
      const fType = f.type ?? (opts.checkId === 'C03' ? 'degeneration' : 'ai-pattern');
      const autofixable =
        opts.checkId === 'C03'
          ? ['verbatim-repeat', 'markdown-leak'].includes(fType)
          : severity === 'warning';
      return {
        checkId: opts.checkId,
        category: fType,
        severity,
        message: f.message ?? '检测到疑似行文问题。',
        quote: f.excerpt ?? '',
        para: f.line ?? 1,
        suggestion: '可点击「改这段」由 AI 给出润色建议，确认后替换。',
        autofixable,
      };
    });
    return { status: 'succeeded', findings };
  } catch (err) {
    if (err && typeof err === 'object' && 'errorCode' in err && 'errorMessage' in err) {
      return {
        status: 'failed',
        errorCode: String((err as { errorCode: unknown }).errorCode),
        errorMessage: String((err as { errorMessage: unknown }).errorMessage),
      };
    }
    return {
      status: 'failed',
      errorCode: 'CHECK_FAILED',
      errorMessage: err instanceof Error ? err.message : '检查结果解析失败。',
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
