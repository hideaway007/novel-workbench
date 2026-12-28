type Passage = { text: string; para: number };

// 短句只对照紧邻的前一句，避免把相隔很远的口头禅当成重复输入。
// 保留原句作为引文，比较时允许引号、句末语气和缩进不同。
export function createRepetitionCheck() {
  const longParagraphs = new Map<string, number>();
  let lastLine: Passage | undefined;
  let lastSentence: Passage | undefined;
  return (raw: string, para: number): Passage[] => {
    const text = raw.trim();
    if (!text) return [];
    const repeated: Passage[] = [];
    const previous = lastLine?.text === text ? lastLine.para : longParagraphs.get(text);
    const sameParagraph = previous !== undefined && /[\p{L}\p{N}]/u.test(text);
    if (sameParagraph) repeated.push({text, para:previous});
    if (text.length > 9) longParagraphs.set(text, para);
    lastLine = {text, para};

    const compare = (part: string) => {
      const quote = part.trim();
      const key = quote.replace(/[\s“”‘’「」『』"']+/gu, '').replace(/[。！？!?；;….]+$/u, '');
      if (!/[\p{L}\p{N}]/u.test(key)) return;
      if (!sameParagraph && key === lastSentence?.text && repeated.length < 500) {
        repeated.push({text:quote, para:lastSentence.para});
      }
      lastSentence = {text:key, para};
    };
    let offset = 0;
    for (const m of text.matchAll(/[。！？!?；;…]+[”’」』"']*|\.(?![.0-9])[”’」』"']*|[：:](?=[“「『"])|[”」』]/gu)) {
      const end = m.index + m[0].length;
      compare(text.slice(offset, end));
      offset = end;
    }
    compare(text.slice(offset));
    if (!/[\p{L}\p{N}]/u.test(text)) lastSentence = undefined;
    return repeated;
  };
}
