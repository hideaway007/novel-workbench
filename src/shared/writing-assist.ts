import { textRole } from './lab.js';
import { z } from 'zod';
import { countChars, normalizeBody, normalizeBodyLines } from './text.js';
import { isChapterHeading } from './chapter-headings.js';

export const assistLabels = {
  continue: '自由续写', expand: '选区扩写', rewrite: '改写润色', chat: '讨论剧情', draft: '整章写作',
} as const;
export type AssistMode = keyof typeof assistLabels;

// 转存前候选可能包含多章，第一行是拆分依据。采纳到当前单章时仍由 applyCandidate 规范化正文。
export function normalizeAssistResult(mode: AssistMode, raw: string): string {
  if (mode === 'chat') return raw.trim();
  if (mode !== 'draft') {
    const lines = normalizeBodyLines(raw);
    if (lines[0] && isChapterHeading(lines[0]) && lines.some((line, i) => i > 0 && isChapterHeading(line))) {
      return lines.join('\n');
    }
  }
  return normalizeBody(raw);
}
export type Placement = 'append' | 'insert' | 'replace';
export const placementLabels = { append: '追加到章末', insert: '插入此处', replace: '替换选区' } as const;

const ids = z.array(z.string().min(1).max(180)).max(128);
export const ReferenceChoice = z.object({
  chapters: z.array(z.object({ id: z.string().min(1), form: z.enum(['full', 'digest']) })).max(30),
  entityIds: ids,
  excluded: ids,
  queries: z.array(z.string().trim().min(1).max(80)).max(8),
  noteIds: ids,
  cardIds: ids.optional(),
});
export type References = z.infer<typeof ReferenceChoice>;
export function blankReferences(): References {
  return { chapters: [], entityIds: [], excluded: [], queries: [], noteIds: [] };
}

export const AssistRequest = z.object({
  mode: z.enum(['continue', 'expand', 'rewrite', 'chat', 'draft']),
  scope: z.enum(['tail', 'cursor', 'selection', 'chapter', 'none']),
  from: z.number().int().nonnegative(), to: z.number().int().nonnegative(),
  instruction: z.string().trim().max(5000),
  target: z.number().int().min(10).max(20000),
  refs: ReferenceChoice,
  threadId: z.string().max(100).optional(),
  modelRole:textRole.optional(),modelName:z.string().trim().max(200).optional(),
  style:z.string().trim().max(3000).optional(),mute:ids.optional(),
  memoIds:ids.optional(),
});
export type AssistInput = z.infer<typeof AssistRequest>;
export type Anchor = { from: number; to: number; body: string };
export interface ContextItem {
  sourceId: string; sourceType: string; section: string; body: string; reason: string; tokens: number;
  essential?: boolean; manual?: boolean;
}
export interface AssistPreview {
  stamp: string;
  items: ContextItem[];
  dropped: Array<{ section: string; reason: string; preview: string }>;
  model: string | null; asOf: number; budgetTokens: number; estTokens: number;
  inputTokens: number; outputTokens: number; cost: number | null;
  target: { before: string; selection: string; after: string };
  turns: number; totalTurns: number;
  note?: string;
  variants?: Array<{text:string;note:string}>;
}
export interface AssistCatalog {
  chapters: Array<{ id: string; seq: number; title: string; summary: string; chars: number }>;
  entities: Array<{ id: string; name: string; description: string; type: string }>;
  notes: Array<{ id: string; body: string; createdAt: string }>;
}
export interface AssistListItem {
  id: string; chapterId: string; seq: number; jobId: string; threadId: string;
  mode: AssistMode; instruction: string; createdAt: string;
  favorite: number; applied: Placement | null; appliedVersion: number | null;
  status: string; error: string | null; excerpt: string; model: string | null;
  inputTokens: number | null; outputTokens: number | null; cost: number | null;
}
export interface AssistRecord extends AssistListItem {
  input: AssistInput; preview: AssistPreview; result: string; edited: string | null;
}
export type AssistList = { rows: AssistListItem[]; total: number };
export type AssistChange = { body: string; version: number; revision: number; applied: Placement | null };

export function scopeText(body: string, input: AssistInput): AssistPreview['target'] {
  const { from, to, scope } = input;
  if (scope === 'none') return { before: '', selection: '', after: '' };
  if (scope === 'chapter') return { before: '', selection: body, after: '' };
  if (scope === 'tail') return { before: body.slice(-1800), selection: '', after: '' };
  if (scope === 'cursor') return { before: body.slice(Math.max(0, to - 1200), to), selection: '', after: body.slice(to, to + 600) };
  const readPadding = input.mode === 'chat' ? 0 : 500;
  return { before: body.slice(Math.max(0, from - readPadding), from), selection: body.slice(from, to), after: body.slice(to, to + readPadding) };
}

export function canUseRange(body: string, from: number, to: number): boolean {
  return from >= 0 && from <= to && to <= body.length && [from, to].every(i =>
    !(i > 0 && /[\ud800-\udbff]/.test(body[i - 1]!) && /[\udc00-\udfff]/.test(body[i] ?? '')));
}

// 预览与写回共用纯文本坐标，保留段落边界，不把模型输出解释为 HTML。
export function applyCandidate(body: string, text: string, placement: Placement, from: number, to: number): string {
  const added = normalizeBody(text);
  if (!added || !canUseRange(body, from, to)) return '';
  if (placement === 'append') return normalizeBody([body, added].filter(Boolean).join('\n'));
  if (placement === 'replace' && from === to) return '';
  return normalizeBody(body.slice(0, placement === 'insert' ? to : from) + added + body.slice(to));
}

export function taskDescription(input: AssistInput): string {
  const size = `约 ${input.target} 字`;
  switch (input.mode) {
    case 'chat': return '和作者讨论创作问题，结合已知原文给出具体建议。区分既有设定与建议，不能声称已经修改正文或写入事实。';
    case 'continue': return `紧跟前文续写${size}。有后文时严密衔接，不抄回已有内容。按作者指定的情节停点收住，只返回应插入的新正文。`;
    case 'expand': return `将选段扩写至${size}，保留原有信息和叙事视角，补足场景与动作细节。只返回可完整替换选区的正文。`;
    case 'rewrite': return `根据作者要求润色选段，目标${size}。不得改动段外内容，只返回可完整替换选区的正文。`;
    case 'draft': return '按本章已确认的细纲和写手材料分场起草。';
  }
}

export function targetCaption(preview: AssistPreview): string {
  const t = preview.target;
  return `选文 ${countChars(t.selection)} 字 · 相邻原文 ${countChars(t.before+t.after)} 字`;
}
export function costLabel(cost: number | null | undefined): string {
  if (cost == null || !Number.isFinite(cost)) return '未计价';
  return cost > 0 && cost < 0.0001 ? '< 0.0001' : cost.toFixed(4);
}
