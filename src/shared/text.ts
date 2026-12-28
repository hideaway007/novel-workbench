const ZERO_WIDTH_RE = /[\u200B-\u200D\uFEFF]/g;
const MARKDOWN_HEADING_RE = /^#{1,6}\s+/;
/**
 * 仅匹配独立章标题行，避免误删如“第四日，药堂拆了夹板”或含“章”字的普通正文句。
 */
const CHAPTER_TITLE_LINE_RE =
  /^第[零一二三四五六七八九十百千万两0-9]+\s*章(?:\s*$|[\s：:、—\-·《【（(].{0,40})$/;

const TRIM_EDGE_WHITESPACE_RE = /^[\s\u3000]+|[\s\u3000]+$/g;
const ALL_WHITESPACE_RE = /[\s\u3000]+/g;

/**
 * 严格按设计文档 5.2 节五步规范化正文：
 * 1. Unicode NFC + CRLF/CR 转 LF
 * 2. 删除零宽字符 U+200B~U+200D、U+FEFF
 * 3. 每行去掉首尾空白（含全角空格 U+3000）
 * 4. 删除空行
 * 5. 若首行是 Markdown 标题或独立章标题行，删除首行
 */
export function normalizeBody(raw: string): string {
  const step1 = raw.normalize('NFC').replace(/\r\n?/g, '\n');
  const step2 = step1.replace(ZERO_WIDTH_RE, '');
  const lines = step2
    .split('\n')
    .map((line) => line.replace(TRIM_EDGE_WHITESPACE_RE, ''))
    .filter((line) => line.length > 0);

  if (lines.length > 0) {
    const first = lines[0]!;
    if (MARKDOWN_HEADING_RE.test(first) || CHAPTER_TITLE_LINE_RE.test(first)) {
      lines.shift();
    }
  }

  return lines.join('\n');
}

/**
 * 正文字数统计（含标点）：去掉空白字符与独立场景分隔行 `***` 后的 Unicode 码点数。
 */
export function countChars(body: string): number {
  const lines = normalizeBodyLines(body);
  let total = 0;
  for (const line of lines) {
    if (line === '***') continue;
    const stripped = line.replace(ALL_WHITESPACE_RE, '');
    total += Array.from(stripped).length;
  }
  return total;
}

/**
 * 仅按行切分而不剥离章标题（用于已规范化文本统计或分段）。
 */
export function normalizeBodyLines(body: string): string[] {
  return body
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(ZERO_WIDTH_RE, '')
    .split('\n')
    .map((line) => line.replace(TRIM_EDGE_WHITESPACE_RE, ''))
    .filter((line) => line.length > 0);
}

const CJK_OR_PUNCT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303F\uFF00-\uFFEF\u2014\u2018\u2019\u201C\u201D\u2026]/u;

/**
 * 保守估算 token：ceil(CJK 字符数 * 1.5 + 其他字符数 / 4)
 * CJK 包含汉字、日文假名与中文标点。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    if (CJK_OR_PUNCT_RE.test(ch)) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }
  return Math.ceil(cjkCount * 1.5 + otherCount / 4);
}

/**
 * 转义作品材料中的同名闭合标签，防止提示词标签逃逸（设计文档 11.7 节）。
 */
export function escapePromptTag(content: string, tagName: string): string {
  const escapedName = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const closeTagRe = new RegExp(`</\\s*${escapedName}\\s*>`, 'gi');
  return content.replace(closeTagRe, (match) => match.replace('/', '／'));
}

/**
 * 将规范化纯文本渲染为可复制到网文平台后台的排版格式，不污染数据库原文。
 */
export function formatForPlatform(
  body: string,
  options: { indentFirstLine?: boolean; blankLineBetweenParas?: boolean } = {},
): string {
  const { indentFirstLine = true, blankLineBetweenParas = false } = options;
  const lines = normalizeBodyLines(body);
  const rendered = lines.map((line) => {
    if (line === '***') return '***';
    return indentFirstLine ? `\u3000\u3000${line}` : line;
  });
  return rendered.join(blankLineBetweenParas ? '\n\n' : '\n');
}

/**
 * 为提示词中的正文加上 `[段号] 内容` 前缀。
 */
export function numberParagraphs(body: string): string {
  if (!body) return '';
  return body
    .split('\n')
    .map((line, idx) => `[${idx + 1}] ${line}`)
    .join('\n');
}

/**
 * 按设计文档 7.3 节切块：每块 150~400 字，不跨 `***` 场景分隔，单段超 400 字自成一块。
 */
export interface TextChunkSlice {
  paraStart: number;
  paraEnd: number;
  body: string;
}

export function chunkNormalizedBody(
  body: string,
  minChars = 150,
  maxChars = 400,
): TextChunkSlice[] {
  const lines = body ? body.split('\n') : [];
  const chunks: TextChunkSlice[] = [];
  let buf: string[] = [];
  let bufChars = 0;
  let startPara = 1;

  const flush = (endPara: number) => {
    if (buf.length === 0) return;
    chunks.push({
      paraStart: startPara,
      paraEnd: endPara,
      body: buf.join('\n'),
    });
    buf = [];
    bufChars = 0;
  };

  for (let i = 0; i < lines.length; i++) {
    const paraNo = i + 1;
    const line = lines[i]!;
    if (line === '***') {
      flush(paraNo - 1);
      startPara = paraNo + 1;
      continue;
    }

    const lineChars = Array.from(line.replace(ALL_WHITESPACE_RE, '')).length;
    if (lineChars > maxChars) {
      flush(paraNo - 1);
      chunks.push({ paraStart: paraNo, paraEnd: paraNo, body: line });
      startPara = paraNo + 1;
      continue;
    }

    if (buf.length > 0 && bufChars + lineChars > maxChars) {
      flush(paraNo - 1);
      startPara = paraNo;
    }

    if (buf.length === 0) {
      startPara = paraNo;
    }
    buf.push(line);
    bufChars += lineChars;

    if (bufChars >= minChars) {
      // 尽量在达到 minChars 后遇到下一段超出 maxChars 再切，这里先累积
    }
  }

  flush(lines.length);
  return chunks;
}

/**
 * 按模型实际上下文窗口动态计算「全书精读」每段可用的安全 token 预算，避免十几章后超出窗口报错。
 */
export function computeFullreadSegmentBudget(opts: {
  contextWindow: number;
  maxOutputTokens: number;
  targetTokens: number;
  overheadTokens?: number;
}): number {
  const overhead = opts.overheadTokens ?? 4500;
  const available = opts.contextWindow - opts.maxOutputTokens - opts.targetTokens - overhead;
  return Math.max(2500, Math.floor(available * 0.72));
}

/**
 * 按 token 上限把前文章节打包为多个分段（每段不超过 maxChaptersPerSegment 且估算 token 不超 maxSegmentTokens）。
 */
export function packChapterSegments<T extends { seq: number; title: string; body: string }>(
  chapters: T[],
  maxSegmentTokens: number,
  maxChaptersPerSegment = 20,
): Array<{ chapters: T[]; rendered: string; estTokens: number }> {
  const limit = Math.max(2000, maxSegmentTokens);
  const segments: Array<{ chapters: T[]; rendered: string; estTokens: number }> = [];
  let curChapters: T[] = [];
  let curParts: string[] = [];
  let curTokens = 0;

  const flush = () => {
    if (curChapters.length === 0) return;
    segments.push({
      chapters: curChapters,
      rendered: curParts.join('\n\n'),
      estTokens: curTokens,
    });
    curChapters = [];
    curParts = [];
    curTokens = 0;
  };

  for (const ch of chapters) {
    let block = `【第 ${ch.seq} 章《${ch.title}》】\n${ch.body}`;
    let tk = estimateTokens(block);
    if (tk > limit) {
      // 单章本身超出预算时按比例安全截断，保证不触发上下文超限
      const ratio = Math.max(0.1, (limit - 120) / tk);
      const keepChars = Math.max(300, Math.floor(ch.body.length * ratio));
      block = `【第 ${ch.seq} 章《${ch.title}》】\n${ch.body.slice(0, keepChars)}\n[本章过长，后半段已自动略去]`;
      tk = estimateTokens(block);
    }

    if (curChapters.length > 0 && (curChapters.length >= maxChaptersPerSegment || curTokens + tk > limit)) {
      flush();
    }
    curChapters.push(ch);
    curParts.push(block);
    curTokens += tk;
  }
  flush();
  return segments;
}
