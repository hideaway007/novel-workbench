import { countChars, normalizeBody } from '../../shared/text.js';
import { getModelsSettings } from '../db/settings.js';
import { AppError } from '../errors.js';
import type { JobExecutionContext } from '../jobs/executor.js';
import type { CallTextRequest, LlmGateway } from '../llm/gateway.js';
import { loadPrompt } from '../llm/prompts.js';

export function chapterBand(goal: number, tolerance: number) {
  // 按整数计算边界，避免 3000 * 1.15 的浮点误差把第 3450 字排除在外。
  const margin = Math.floor(goal * tolerance + 1e-8);
  return { minChars: goal - margin, maxChars: goal + margin };
}

export interface SceneBudget {
  chapterTarget: number;
  usedChars: number;
  targetChars: number;
  minChars: number;
  maxChars: number;
  finalScene: boolean;
}

/** 已写部分按实际落稿字数计数，余量按剩余场次权重分配。 */
export function sceneBudget(
  goal: number, tolerance: number, used: number, weight: number, remainingWeight: number,
): SceneBudget {
  const { minChars, maxChars } = chapterBand(goal, tolerance);
  const future = Math.max(0, remainingWeight - weight);
  const share = Math.round((goal - used) * weight / Math.max(1, remainingWeight));
  // 上一场已透支时，仍给转折留出最小空间。不得为字数删除整个场景。
  const floor = Math.max(1, Math.round(weight * 0.35));
  const target = Math.max(floor, share);
  const min = future ? Math.round(target * 0.8) : minChars - used;
  // 收尾场不能独占全章的容差，否则一场 800 字的戏会被放宽到 1250 字。
  const max = future
    ? Math.min(Math.floor(target * 1.22), maxChars - used - Math.ceil(future * 0.8))
    : Math.min(chapterBand(target, tolerance).maxChars, maxChars - used);
  return {
    chapterTarget: goal,
    usedChars: used,
    targetChars: target,
    minChars: Math.max(1, Math.min(min, target)),
    maxChars: Math.max(target, max),
    finalScene: !future,
  };
}

export interface WritingStep {
  ctx: JobExecutionContext;
  gateway: LlmGateway;
  variant: number;
  sceneIdx: number;
  done: number;
  total: number;
  modelSlot?: CallTextRequest['modelSlot'];
  modelName?: string;
}

/**
 * 请求成功先落 job_steps，之后再做篇幅纠偏。若此时取消、限额或模型中断，
 * 可复用已生成的第一版。逐场最终版仍由 scene_drafts 负责断点、展示和拼稿。
 */
export function requestSceneText(
  step: WritingStep, promptId: 'write_scene' | 'continue_scene' | 'fit_scene',
  vars: Record<string, string>, label: string, pass?: number,
) {
  const { ctx, variant, sceneIdx, gateway, modelSlot = 'writer', modelName } = step;
  const stepKey = [promptId, variant, sceneIdx, pass].filter(v => v !== undefined).join(':');
  return ctx.runStep({
    stepKey, label, doneIndex: step.done, totalSteps: step.total,
    hashInput: { vars, modelSlot, modelName: modelName ?? '', config: getModelsSettings(ctx.db).roles[modelSlot] },
    promptVersion: loadPrompt(promptId).version,
    compute: () => gateway.callText({
      role: 'writer', modelSlot, modelName, promptId, vars,
      signal: ctx.signal, jobId: ctx.job.id, bookId: ctx.job.bookId, chapterId: ctx.job.chapterId,
      // 精简过程不混到正在显示的正文中。核验通过后发布这一场的完整替换。
      onDelta: promptId === 'fit_scene' ? undefined : delta => ctx.emitText(variant, sceneIdx, delta),
    }),
  });
}

export function publishScene(step: WritingStep, body: string, label: string) {
  const { ctx, variant, sceneIdx } = step;
  ctx.emitProgress(`scene_replace:${variant}:${sceneIdx}`, label, step.done, step.total);
  ctx.emitText(variant, sceneIdx, body);
}

export function endsCleanly(body: string) {
  return /[。！？?!….][’”」』"'）)】》]*$/u.test(body.trimEnd());
}

/** 保护短末段落点和正文中的待确认标记，拒绝格式错误、半句话或突然缩成梗概的改稿。 */
export function suitableEdit(body: string, target: number, anchors: string[]) {
  if (countChars(body) < Math.round(target * 0.55) || !endsCleanly(body)) return false;
  if (/^\s*(?:```|<[^>]+>|(?:以下是|修改说明|精简后|改写后|字数统计)[：:])/mu.test(body)) return false;
  return anchors.every(quote => body.includes(quote));
}

/**
 * 只调本场新生成的文字，不改上一场、作者原文或已经入库的章节。
 * 每场最多两次调整。优先选择完整、保留固定引文且更接近目标的版本。
 */
export async function fitScene(
  step: WritingStep, raw: string, budget: SceneBudget,
  materials: { writer_packet: string; writer_contract: string; scene: string },
  allowExpansion: boolean,
): Promise<string> {
  const original = normalizeBody(raw);
  if (!countChars(original)) throw new AppError('MODEL_BAD_OUTPUT', '这一场没有可用正文，未写入章节。');
  const originalChars = countChars(original);
  const { minChars, targetChars, maxChars } = budget;
  const needsCompletion = !endsCleanly(original);
  const short = originalChars < minChars;
  if (!needsCompletion && originalChars <= maxChars && (!short || !allowExpansion)) return original;

  const lastLine = original.split('\n').at(-1)!;
  const anchors = Array.from(original.matchAll(/【待确认[：:][^】]*】/gu), m => m[0]);
  if (!needsCompletion && countChars(lastLine) <= Math.min(90, targetChars * 0.2)) anchors.push(lastLine);
  let best = needsCompletion ? '' : original;
  let previous = '';
  for (let pass = 1; pass <= 2; pass++) {
    const candidate = normalizeBody(await requestSceneText(step, 'fit_scene', {
      ...materials,
      source: original,
      original_chars: String(originalChars),
      target_chars: String(targetChars),
      bounds: JSON.stringify({ minChars, maxChars }),
      anchors: JSON.stringify(anchors),
      previous,
    }, `正在调整第 ${step.variant} 稿第 ${step.sceneIdx} 场篇幅（${originalChars} → 约 ${targetChars} 字，第 ${pass} 次）`, pass));
    const size = countChars(candidate);
    const safe = suitableEdit(candidate, targetChars, anchors);
    const dist = Math.abs(size - targetChars);
    if (safe && size >= minChars && size <= maxChars) return candidate;
    if (safe && (!best || dist < Math.abs(countChars(best) - targetChars))) best = candidate;
    previous = `上版实测 ${size} 字。${!safe ? '注意原样保留指定引文并用完整句子收尾。' : ''}${size > targetChars ? '压缩重复动作和试探，减少约' : '补足未演出的因果和交接，增加约'}${dist} 字。`;
  }
  if (!best) throw new AppError('MODEL_TRUNCATED', '这一场仍在半句中断。原始输出已保存，请检查模型输出上限后继续。');
  return best;
}
