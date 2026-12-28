import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ModelRole } from '../../shared/contracts.js';
import { escapePromptTag } from '../../shared/text.js';
import { resolvePromptsDir } from '../db/paths.js';
import { AppError } from '../errors.js';

export interface LoadedPrompt {
  id: string;
  role: ModelRole;
  output: string;
  systemTemplate: string;
  userTemplate: string;
  variables: string[];
  version: string;
  filePath: string;
}

export interface RenderedPrompt {
  id: string;
  role: ModelRole;
  output: string;
  version: string;
  instructions: string;
  prompt: string;
}

const VAR_RE = /\{\{([a-zA-Z0-9_]+)\}\}/g;
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;

function parseFrontmatter(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    out[key] = val;
  }
  return out;
}

function extractVars(template: string): string[] {
  const found = new Set<string>();
  for (const m of template.matchAll(VAR_RE)) {
    found.add(m[1]!);
  }
  return Array.from(found).sort();
}

/**
 * 找到 `{{var}}` 所在的外层 XML 标签名，以便对变量内容做防逃逸转义。
 */
function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(VAR_RE, (full, name: string, offset: number) => {
    const val = vars[name];
    if (val === undefined) return full;
    // 向前寻找最近 `<标签名>` 以转义可能出现的闭合标签
    const prefix = template.slice(0, offset);
    const openMatch = /<([^\s/>]+)(?:\s[^>]*)?>$/.exec(prefix);
    if (openMatch) {
      return escapePromptTag(val, openMatch[1]!);
    }
    return val;
  });
}

export function loadPrompt(promptId: string, promptsDir = resolvePromptsDir()): LoadedPrompt {
  const filePath = path.join(promptsDir, `${promptId}.md`);
  if (!fs.existsSync(filePath)) {
    throw new AppError('NOT_FOUND', `找不到提示词文件：${promptId}.md`);
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const version = crypto.createHash('sha256').update(raw, 'utf8').digest('hex').slice(0, 12);

  const fmMatch = FRONTMATTER_RE.exec(raw);
  if (!fmMatch) {
    throw new AppError('VALIDATION', `提示词 ${promptId}.md 缺少 frontmatter 头部。`);
  }
  const meta = parseFrontmatter(fmMatch[1]!);
  const body = fmMatch[2]!;

  const sysMarker = '# system\n';
  const usrMarker = '\n# user\n';
  const sysStart = body.indexOf(sysMarker);
  const usrStart = body.indexOf(usrMarker);
  if (sysStart === -1 || usrStart === -1 || usrStart < sysStart) {
    throw new AppError('VALIDATION', `提示词 ${promptId}.md 必须包含 # system 与 # user 分节。`);
  }

  const systemTemplate = body.slice(sysStart + sysMarker.length, usrStart).trim();
  const userTemplate = body.slice(usrStart + usrMarker.length).trim();
  const variables = Array.from(new Set([...extractVars(systemTemplate), ...extractVars(userTemplate)])).sort();

  return {
    id: meta.id ?? promptId,
    role: (meta.role ?? 'planner') as ModelRole,
    output: meta.output ?? 'text',
    systemTemplate,
    userTemplate,
    variables,
    version,
    filePath,
  };
}

export function listPromptIds(promptsDir = resolvePromptsDir()): string[] {
  return fs
    .readdirSync(promptsDir)
    .filter((name) => !name.startsWith('.') && name.endsWith('.md'))
    .map((name) => name.slice(0, -3))
    .sort();
}

/**
 * 渲染提示词（设计文档 11.7 节）：缺少变量或有多余变量均立即报错。
 */
export function renderPrompt(
  promptId: string,
  vars: Record<string, string>,
  promptsDir = resolvePromptsDir(),
): RenderedPrompt {
  const loaded = loadPrompt(promptId, promptsDir);
  const required = new Set(loaded.variables);
  const provided = new Set(Object.keys(vars));

  const missing = [...required].filter((k) => !provided.has(k));
  const extra = [...provided].filter((k) => !required.has(k));

  if (missing.length > 0 || extra.length > 0) {
    throw new AppError('VALIDATION', `提示词「${promptId}」变量不匹配。`, {
      missing,
      extra,
    });
  }

  return {
    id: loaded.id,
    role: loaded.role,
    output: loaded.output,
    version: loaded.version,
    instructions: renderTemplate(loaded.systemTemplate, vars),
    prompt: renderTemplate(loaded.userTemplate, vars),
  };
}
