import { describe, expect, it } from 'vitest';
import { createRepetitionCheck } from '../../src/shared/review-repetition';

describe('专项审稿的重复提示', () => {
  it('定位回归样本中相邻的两句短问句，保留前一段段号', () => {
    const check = createRepetitionCheck();
    expect(check('谁在塔上等我？', 5)).toEqual([]);
    expect(check('  谁在塔上等我？', 6)).toEqual([{text:'谁在塔上等我？', para:5}]);
  });
  it('同段对白、段落交界和只看对白模式均保留引文与段号', () => {
    const check = createRepetitionCheck();
    expect(check('他问：“谁在塔上等我？”「谁在塔上等我？」', 3))
      .toEqual([{text:'「谁在塔上等我？」', para:3}]);
    expect(check('谁在塔上等我！没有人回答。', 4)).toEqual([{text:'谁在塔上等我！', para:3}]);
    expect(check('“返航。”', 9)).toEqual([]);
    expect(check('"返航。"', 9)).toEqual([{text:'"返航。"', para:9}]);
  });
  it('长段不重复计数，隔段口头禅和纯标点不误报', () => {
    const check = createRepetitionCheck();
    const long = '我决定去灯塔取回那本账本。';
    expect(check(long, 1)).toEqual([]);
    expect(check(long, 2)).toEqual([{text:long, para:1}]);
    expect(check('返航。', 3)).toEqual([]);
    expect(check('他没有回答。', 4)).toEqual([]);
    expect(check('返航。', 5)).toEqual([]);
    expect(check('……', 6)).toEqual([]);
    expect(check('……', 7)).toEqual([]);
    expect(check(long, 8)).toEqual([{text:long, para:2}]);
  });
});
