import { describe, expect, it } from 'vitest';
import { normalizeAssistResult, applyCandidate } from '../../src/shared/writing-assist';
import { normalizeBody } from '../../src/shared/text';
import { splitChapters } from '../../src/web/studio/files';

const source = '第一章 门缝\n铁门开了。\n第二章 铜牌\n她接住铜牌。';

describe('写作助手的多章候选', () => {
  it('首章名随历史与转存候选保留，拆章不产生“卷首文字”', () => {
    const model = '\uFEFF　第一章 门缝 \r\n\r\n　铁门开了。\r\n第二章 铜牌\r\n她接住铜牌。\u200B';
    const result = normalizeAssistResult('continue', model);
    expect(result).toBe(source);
    expect(splitChapters(result)).toEqual([
      { title: '门缝', body: '铁门开了。' }, { title: '铜牌', body: '她接住铜牌。' },
    ]);
  });

  it('Markdown 章名和交稿格式也使用同一自动拆章规则', () => {
    const model = '## 第一章 门缝\n铁门开了。\n## 第 2 章　铜牌\n她接住铜牌。';
    expect(normalizeAssistResult('expand', model)).toBe(model);
    expect(splitChapters(model).map(c => c.title)).toEqual(['门缝', '铜牌']);
  });

  it('单章正文、普通 Markdown 首行与正式整章写作沿用正文规则', () => {
    for (const value of ['第一章 门缝\n铁门开了。', '# 今日\n门开了。\n第二章，明天再写。', '第一章 门缝\n第二章，轮到她值班。']) {
      expect(normalizeAssistResult('continue', value)).toBe(normalizeBody(value));
    }
    expect(normalizeAssistResult('draft', source)).toBe(normalizeBody(source));
    expect(normalizeAssistResult('chat', '# 标题\n\n解释')).toBe('# 标题\n\n解释');
    expect(normalizeAssistResult('continue', ' \uFEFF第一章 门缝\n')).toBe('');
  });

  it('写回当前单章时不把候选第一行当正文插入', () => {
    const candidate = normalizeAssistResult('continue', source);
    expect(applyCandidate('旧段。', candidate, 'append', 0, 0)).toBe('旧段。\n铁门开了。\n第二章 铜牌\n她接住铜牌。');
    expect(normalizeBody(source)).toBe('铁门开了。\n第二章 铜牌\n她接住铜牌。');
  });
});
