const SEGMENT_RE = /[\p{Script=Han}]+|[A-Za-z0-9]+/gu;
const HAN_RE = /^\p{Script=Han}+$/u;

/**
 * 双字切分（设计文档 7.2 节）：
 * - 用 `/[\p{Script=Han}]+|[A-Za-z0-9]+/gu` 提取片段
 * - 英文/数字片段转小写，整体作为一个词
 * - 汉字片段只有 1 字时原样输出；2 字及以上输出所有相邻两字
 */
export function toBigrams(input: string): string[] {
  const tokens: string[] = [];
  const matches = input.match(SEGMENT_RE);
  if (!matches) return tokens;

  for (const seg of matches) {
    if (HAN_RE.test(seg)) {
      const chars = Array.from(seg);
      if (chars.length === 1) {
        tokens.push(chars[0]!);
      } else {
        for (let i = 0; i < chars.length - 1; i++) {
          tokens.push(`${chars[i]!}${chars[i + 1]!}`);
        }
      }
    } else {
      tokens.push(seg.toLowerCase());
    }
  }
  return tokens;
}

export function toBigramText(input: string): string {
  return toBigrams(input).join(' ');
}

export type SearchPlan =
  | { mode: 'empty' }
  | { mode: 'single_char'; char: string }
  | { mode: 'fts'; match: string };

/**
 * 根据查询串生成安全的检索计划，查询词严格只来自 toBigrams 输出，杜绝 FTS5 语法错误。
 */
export function buildSearchPlan(query: string): SearchPlan {
  const trimmed = query.trim();
  if (!trimmed) return { mode: 'empty' };

  const segments = trimmed.match(SEGMENT_RE);
  if (!segments || segments.length === 0) return { mode: 'empty' };

  // 单汉字直接扫描正文，避免词尾单字被双字切分遗漏
  if (segments.length === 1 && HAN_RE.test(segments[0]!)) {
    const chars = Array.from(segments[0]!);
    if (chars.length === 1) {
      return { mode: 'single_char', char: chars[0]! };
    }
    const tokens = toBigrams(segments[0]!);
    if (chars.length <= 6) {
      return { mode: 'fts', match: `"${tokens.join(' ')}"` };
    }
    return { mode: 'fts', match: Array.from(new Set(tokens)).join(' OR ') };
  }

  const allTokens = toBigrams(trimmed);
  if (allTokens.length === 0) return { mode: 'empty' };

  const totalHanChars = segments
    .filter((s) => HAN_RE.test(s))
    .reduce((sum, s) => sum + Array.from(s).length, 0);

  if (segments.length === 1 && totalHanChars <= 6) {
    return { mode: 'fts', match: `"${allTokens.join(' ')}"` };
  }

  return { mode: 'fts', match: Array.from(new Set(allTokens)).join(' OR ') };
}
