import { describe, expect, it } from 'vitest';
import { buildSearchPlan, toBigrams, toBigramText } from '../../src/shared/bigram.js';
import { createFixedClock, createUlidGenerator } from '../../src/shared/ids.js';
import {
  chunkNormalizedBody,
  countChars,
  escapePromptTag,
  estimateTokens,
  formatForPlatform,
  normalizeBody,
} from '../../src/shared/text.js';
import { listPromptIds, loadPrompt, renderPrompt } from '../../src/server/llm/prompts.js';

describe('文本规范化与基础工具', () => {
  it('normalizeBody 按 5 步规范化，并避免误删“第四日…”正文', () => {
    const raw = '\uFEFF  # 第六章 对质之前  \r\n\r\n　　林凡\u200B左臂疼。\n\n第四日，药堂拆了夹板。　\n';
    expect(normalizeBody(raw)).toBe('林凡左臂疼。\n第四日，药堂拆了夹板。');

    // 独立章标题会被剥离
    expect(normalizeBody('第12章 破局\n他推开门。')).toBe('他推开门。');
    expect(normalizeBody('第三百零五章：黑袍再现\n风雪大作。')).toBe('风雪大作。');
    // 普通正文包含“第…日”不会被误删
    expect(normalizeBody('第四日，药堂拆了夹板。\n天亮了。')).toBe('第四日，药堂拆了夹板。\n天亮了。');
  });

  it('countChars 剔除空白与 ***，保留标点', () => {
    const body = '林凡笑了。\n***\n“走吧！”　';
    expect(countChars(body)).toBe(Array.from('林凡笑了。“走吧！”').length);
  });

  it('estimateTokens 保守估算中英文混排', () => {
    expect(estimateTokens('')).toBe(0);
    // 4 个汉字（含标点）=> 4 * 1.5 = 6；4 个英文字母 => 4 / 4 = 1
    expect(estimateTokens('玉佩疑云test')).toBe(7);
  });

  it('escapePromptTag 转义同名闭合标签，不影响普通内容', () => {
    expect(escapePromptTag('他说</正文>然后走了', '正文')).toBe('他说<／正文>然后走了');
    expect(escapePromptTag('他说</别的>然后走了', '正文')).toBe('他说</别的>然后走了');
  });

  it('formatForPlatform 仅生成展示文本，支持首行缩进两格', () => {
    const formatted = formatForPlatform('第一段。\n***\n第二段。', {
      indentFirstLine: true,
      blankLineBetweenParas: false,
    });
    expect(formatted).toBe('\u3000\u3000第一段。\n***\n\u3000\u3000第二段。');
  });

  it('chunkNormalizedBody 不跨 *** 场景分隔', () => {
    const body = '甲段内容。'.repeat(10) + '\n***\n' + '乙段内容。'.repeat(10);
    const slices = chunkNormalizedBody(body, 150, 400);
    expect(slices).toHaveLength(2);
    expect(slices[0]?.paraStart).toBe(1);
    expect(slices[0]?.paraEnd).toBe(1);
    expect(slices[1]?.paraStart).toBe(3);
    expect(slices[1]?.paraEnd).toBe(3);
  });

  it('可注入固定时钟与 ULID 生成器', () => {
    const clock = createFixedClock('2026-12-22T00:00:00.000Z');
    const ids = createUlidGenerator(clock, () => 0.5);
    const a = ids.next();
    const b = ids.next();
    expect(a).toHaveLength(26);
    expect(b).toHaveLength(26);
    expect(b > a).toBe(true);
  });
});

describe('双字切分与检索计划', () => {
  it('按设计文档 7.2 切分汉字、英文数字和单字', () => {
    expect(toBigrams('师娘的遗物')).toEqual(['师娘', '娘的', '的遗', '遗物']);
    expect(toBigrams('玉佩')).toEqual(['玉佩']);
    expect(toBigrams('林凡 HP 100')).toEqual(['林凡', 'hp', '100']);
    expect(toBigrams('岳')).toEqual(['岳']);
    expect(toBigramText('师娘的遗物')).toBe('师娘 娘的 的遗 遗物');
  });

  it('buildSearchPlan 正确区分空、单字、短语和长查询，并防御 FTS 语法符号', () => {
    expect(buildSearchPlan('   ')).toEqual({ mode: 'empty' });
    expect(buildSearchPlan('岳')).toEqual({ mode: 'single_char', char: '岳' });
    expect(buildSearchPlan('玉佩')).toEqual({ mode: 'fts', match: '"玉佩"' });
    expect(buildSearchPlan('师娘的遗物')).toEqual({ mode: 'fts', match: '"师娘 娘的 的遗 遗物"' });
    expect(buildSearchPlan('师娘的遗物在什么地方被找到了')).toEqual({
      mode: 'fts',
      match: expect.stringContaining(' OR '),
    });
    // 特殊 FTS 字符不会泄漏进 match
    expect(buildSearchPlan('玉佩*"():^')).toEqual({ mode: 'fts', match: '"玉佩"' });
  });
});

describe('提示词加载与变量校验', () => {
  it('写作助手和其余提示词均可正常解析', () => {
    const ids = listPromptIds();
    expect(ids).toContain('assist');
    expect(ids).toContain('creative_task');
    expect(ids).toEqual(expect.arrayContaining(['check_delivery', 'mend_delivery', 'fit_scene']));
    expect(ids).toContain('plan_delivery');
    expect(ids).toHaveLength(41);
    for (const id of ids) {
      const p = loadPrompt(id);
      expect(p.id).toBe(id);
      expect(p.version).toHaveLength(12);
      expect(p.systemTemplate.length).toBeGreaterThan(10);
      expect(p.userTemplate.length).toBeGreaterThan(5);
    }
  });

  it('缺变量或有多余变量时必须报错', () => {
    expect(() => renderPrompt('gap_check', { question: 'q' })).toThrow(/变量不匹配/);
    expect(() =>
      renderPrompt('gap_check', { question: 'q', evidence: 'e', extra_field: 'x' }),
    ).toThrow(/变量不匹配/);

    const ok = renderPrompt('gap_check', { question: '谁知道？', evidence: '前文</查到的资料>原句' });
    expect(ok.prompt).toContain('<／查到的资料>');
  });
});
