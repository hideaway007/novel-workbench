/**
 * Ported & modified from voocel/ainovel-cli (Apache-2.0)
 * Commit: 25bd75ccf9a413c86d8ee853a6406ff7914d7b51
 * Source: internal/rules/snapshot.go (SystemDefaults) & checker.go
 * Changes: Ported to TypeScript for C05 forbidden phrase & fatigue word checks.
 */
import type { BookSettings } from '../../shared/contracts.js';

export const DEFAULT_FORBIDDEN_PHRASES: readonly string[] = [
  '某种程度上',
  '值得注意的是',
  '不知为何',
  '五味杂陈',
];

export const DEFAULT_FATIGUE_WORDS: Readonly<Record<string, number>> = {
  不禁: 1,
  竟然: 1,
  仿佛: 2,
  此外: 1,
  然而: 2,
  一丝: 2,
  一抹: 2,
  一缕: 2,
  宛如: 1,
  不由得: 1,
  像一: 3,
  沉默了: 2,
  没有说话: 2,
  几息: 3,
  一息: 3,
  数息: 2,
};

export interface WordCheckIssue {
  category: 'forbidden_phrase' | 'fatigue_word';
  severity: 'warning' | 'info';
  message: string;
  quote: string;
  para: number;
  suggestion: string;
  autofixable: boolean;
}

/**
 * C05：检查禁用短语（warning，可自动改）和疲劳词超限（info，不自动改）。
 */
export function runForbiddenAndFatigueChecks(
  body: string,
  settings: Partial<BookSettings>,
): WordCheckIssue[] {
  const issues: WordCheckIssue[] = [];
  const lines = body ? body.split('\n') : [];
  const forbidden =
    settings.forbiddenPhrases && settings.forbiddenPhrases.length > 0
      ? settings.forbiddenPhrases
      : DEFAULT_FORBIDDEN_PHRASES;
  const fatigue: Record<string, number> = {
    ...DEFAULT_FATIGUE_WORDS,
    ...(settings.fatigueWords ?? {}),
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    for (const phrase of forbidden) {
      const p = phrase.trim();
      if (!p) continue;
      if (line.includes(p)) {
        issues.push({
          category: 'forbidden_phrase',
          severity: 'warning',
          message: `出现了禁用词「${p}」，建议换成具体动作或细节。`,
          quote: p,
          para: i + 1,
          suggestion: `删去或替换「${p}」，直接描写人物动作与反应。`,
          autofixable: true,
        });
      }
    }
  }

  for (const [word, limit] of Object.entries(fatigue)) {
    const w = word.trim();
    if (!w || limit <= 0) continue;
    let total = 0;
    let firstPara = 1;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      let pos = 0;
      while (pos < line.length) {
        const hit = line.indexOf(w, pos);
        if (hit === -1) break;
        if (total === 0) firstPara = i + 1;
        total += 1;
        pos = hit + w.length;
      }
    }
    if (total > limit) {
      issues.push({
        category: 'fatigue_word',
        severity: 'info',
        message: `「${w}」在本章出现了 ${total} 次（建议不超过 ${limit} 次）。`,
        quote: w,
        para: firstPara,
        suggestion: `酌情替换掉部分「${w}」，让行文更利落。`,
        autofixable: false,
      });
    }
  }

  return issues;
}
