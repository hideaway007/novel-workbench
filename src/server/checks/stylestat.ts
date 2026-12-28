/**
 * Ported & modified from voocel/ainovel-cli (Apache-2.0)
 * Commit: 25bd75ccf9a413c86d8ee853a6406ff7914d7b51
 * Source: internal/stylestat/stylestat.go
 * Changes: Ported to TypeScript for C06 cross-chapter repetition stats.
 */

export const MIN_CHAPTERS_FOR_STYLE_STAT = 5;
const PHRASE_WINDOW = 20;
const SHORT_ENDING_RUNES = 30;
const GRAM_EDGE_STOP = new Set(Array.from('的了着是在和与就也都还又把被他她它我你这那'));

export interface PatternStat {
  name: string;
  total: number;
  perChapter: number;
}

export interface PhraseStat {
  text: string;
  count: number;
}

export interface RepeatedSentenceStat {
  text: string;
  chapters: number;
  count: number;
}

export interface StyleStatsResult {
  chapters: number;
  patterns: PatternStat[];
  topPhrases: PhraseStat[];
  repeatedSentences: RepeatedSentenceStat[];
  ending: { shortRatio: number; medianRunes: number };
  openingTimeRate: number;
}

const PATTERN_DEFS: Array<{ name: string; re: RegExp }> = [
  { name: '矫正句『不是…(而)是…』', re: /不是[^。！？\n]{1,24}?[，、]?(?:而)?是/g },
  { name: '计时量词『X息/X瞬』', re: /[一两二三四五六七八九十几数半][息瞬]/g },
  { name: '明喻『像一/仿佛/如同/宛如』', re: /像一|仿佛|如同|宛如/g },
  { name: '沉默节拍『沉默了/没有说话/没有回头』', re: /沉默了|没有说话|没有回头/g },
  { name: '神态模板『眼中闪过/嘴角勾起/咬了咬唇』', re: /眼[中底]闪过|目光一凝|瞳孔一缩|眼眶微红|嘴角[微轻一]?[勾扬翘]|咬了咬唇|不可置信/g },
  { name: '躯体反应『心头一紧/身子一颤/倒吸凉气』', re: /心头一[紧沉颤]|身子一[颤震僵]|倒吸(?:了)?一口凉气/g },
  { name: '思维标记『心想/意识到/感到/觉得』', re: /心想|意识到|感到|觉得/g },
  { name: '抽象套话『一种说不出的/的意义在于』', re: /一种说不出的|说不清[的道]|的意义在于|真正的[^。！？\n]{1,10}是/g },
];

const OPENING_TIME_RE = /夜|清晨|黎明|天亮|醒来|晨光|一整夜/;
const SENTENCE_SPLIT_RE = /[。！？\n]+/;

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

function isHanCode(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return code >= 0x4e00 && code <= 0x9fff;
}

function stopwordBigrams(stopwords: string[]): string[] {
  const out: string[] = [];
  for (const w of stopwords) {
    const chars = Array.from(w.trim());
    if (chars.length < 2) continue;
    for (let i = 0; i + 2 <= chars.length; i++) {
      out.push(chars[i]! + chars[i + 1]!);
    }
  }
  return out;
}

function minePhrases(chapters: string[], stopwords: string[]): PhraseStat[] {
  const joined = chapters.join('\n');
  const chars = Array.from(joined);
  const threshold = Math.max(8, Math.floor(chapters.length / 2));
  const counts = new Map<string, number>();

  for (let size = 3; size <= 6; size++) {
    for (let i = 0; i + size <= chars.length; i++) {
      let valid = true;
      for (let k = 0; k < size; k++) {
        if (!isHanCode(chars[i + k]!)) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;
      if (GRAM_EDGE_STOP.has(chars[i]!) || GRAM_EDGE_STOP.has(chars[i + size - 1]!)) continue;
      const g = chars.slice(i, i + size).join('');
      counts.set(g, (counts.get(g) ?? 0) + 1);
    }
  }

  const stopBigrams = stopwordBigrams(stopwords);
  const cands: PhraseStat[] = [];
  for (const [text, count] of counts.entries()) {
    if (count < threshold) continue;
    if (stopBigrams.some((bg) => text.includes(bg))) continue;
    cands.push({ text, count });
  }

  cands.sort((a, b) => {
    if (a.count !== b.count) return b.count - a.count;
    if (a.text.length !== b.text.length) return b.text.length - a.text.length;
    return a.text.localeCompare(b.text);
  });

  const out: PhraseStat[] = [];
  for (const c of cands) {
    if (out.length >= 8) break;
    const dup = out.some((p) => p.text.includes(c.text) || c.text.includes(p.text));
    if (!dup) out.push(c);
  }
  return out;
}

function trimQuotes(s: string): string {
  return s.trim().replace(/^["“”‘’「」『』]+|["“”‘’「」『』]+$/g, '');
}

function findRepeatedSentences(chapters: string[]): RepeatedSentenceStat[] {
  const seen = new Map<string, { count: number; chapters: Set<number> }>();
  chapters.forEach((text, ci) => {
    for (const raw of text.split(SENTENCE_SPLIT_RE)) {
      const s = trimQuotes(raw);
      if (Array.from(s).length < 12) continue;
      let rec = seen.get(s);
      if (!rec) {
        rec = { count: 0, chapters: new Set() };
        seen.set(s, rec);
      }
      rec.count += 1;
      rec.chapters.add(ci);
    }
  });

  const out: RepeatedSentenceStat[] = [];
  for (const [text, rec] of seen.entries()) {
    if (rec.chapters.size < 3) continue;
    const chars = Array.from(text);
    const display = chars.length > 40 ? `${chars.slice(0, 40).join('')}…` : text;
    out.push({ text: display, chapters: rec.chapters.size, count: rec.count });
  }
  out.sort((a, b) => (b.count !== a.count ? b.count - a.count : a.text.localeCompare(b.text)));
  return out.slice(0, 5);
}

/**
 * 计算全书/近 20 章文风统计。不足 5 章返回 null（C06 记为 skipped）。
 */
export function computeStyleStats(chapters: string[], stopwords: string[] = []): StyleStatsResult | null {
  const n = chapters.length;
  if (n < MIN_CHAPTERS_FOR_STYLE_STAT) return null;

  const all = chapters.join('\n');
  const patterns: PatternStat[] = [];
  for (const def of PATTERN_DEFS) {
    const matches = all.match(def.re);
    const total = matches ? matches.length : 0;
    if (total > 0) {
      patterns.push({ name: def.name, total, perChapter: round1(total / n) });
    }
  }

  const recent = chapters.length > PHRASE_WINDOW ? chapters.slice(-PHRASE_WINDOW) : chapters;
  const topPhrases = minePhrases(recent, stopwords);
  const repeatedSentences = findRepeatedSentences(chapters);

  const endingLengths: number[] = [];
  let shortCount = 0;
  let openTimeCount = 0;
  for (const ch of chapters) {
    const lines = ch
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && l !== '***');
    if (lines.length === 0) continue;
    if (OPENING_TIME_RE.test(lines[0]!)) openTimeCount += 1;
    const endLen = Array.from(lines[lines.length - 1]!).length;
    endingLengths.push(endLen);
    if (endLen <= SHORT_ENDING_RUNES) shortCount += 1;
  }
  endingLengths.sort((a, b) => a - b);
  const medianRunes = endingLengths.length > 0 ? endingLengths[Math.floor(endingLengths.length / 2)]! : 0;

  return {
    chapters: n,
    patterns,
    topPhrases,
    repeatedSentences,
    ending: {
      shortRatio: endingLengths.length > 0 ? round2(shortCount / endingLengths.length) : 0,
      medianRunes,
    },
    openingTimeRate: round2(openTimeCount / n),
  };
}
