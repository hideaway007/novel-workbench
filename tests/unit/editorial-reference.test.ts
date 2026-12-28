import {describe,expect,it} from 'vitest';
import {analysisText,dissect,readRanks,splitRow} from '../../src/shared/editorial';

describe('选题榜单的记录和分隔符',()=>{
  it('同一 CSV 中保留中文标点、竖线、双引号和换行，右边的分数不能错列',()=>{
    const rows=readRanks('\uFEFF标题,简介,热度\r\n灯塔守夜人,清晨停电，只有旧塔还亮着。|续,200\r\n"船,灯","他喊：""别走,等等""。\r\n船靠岸。",82');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({name:'灯塔守夜人',intro:'清晨停电，只有旧塔还亮着。|续',score:'200'});
    expect(rows[1]).toMatchObject({name:'船,灯',intro:'他喊："别走,等等"。\n船靠岸。',score:'82'});
  });
  it('保留全角、竖线和制表符分隔的榜单',()=>{
    expect(readRanks('标题，简介\n名字，今天，明天')[0].intro).toBe('今天，明天');
    expect(readRanks('标题|简介\n名字|今天，明天,后天')[0].intro).toBe('今天，明天,后天');
    expect(splitRow('名字\t"船,灯"\t沿海')).toEqual(['名字','船,灯','沿海']);
  });
  it('未闭合的引号不吞掉下一行，列数不匹配时给出提示',()=>{
    expect(()=>readRanks('标题,简介\n旧船,"缺少结束引号\n新船,在港')).toThrow('未闭合');
    expect(()=>readRanks('标题,简介,热度\n旧船,一,二,80')).toThrow('列数超过表头');
  });
});

describe('拆书正文和证据',()=>{
  const parts=[{title:'我要的答案？',body:'我决定出海。\n\n“到岸了。”'},{title:'他却下船',body:'她为了接应我，独自撑船入海。\r\n她推开门，看见了两小时前已经下葬的老钟。'}];
  it('合并剔除标题，保留连续段号、原章和章内段号',()=>{
    const v=dissect(parts);
    expect(v.size).toBe(parts.reduce((sum,p)=>sum+dissect(p.body).size,0));
    expect(v.opening).toBe('我决定出海。');
    expect([v.lines,v.first,v.third]).toEqual([4,2,2]);
    expect(v.numbered).toBe('[1] 我决定出海。\n[2] “到岸了。”\n[3] 她为了接应我，独自撑船入海。\n[4] 她推开门，看见了两小时前已经下葬的老钟。');
    expect(v.clues[1].hits).toHaveLength(0);
    expect(analysisText('汇总',parts)).toContain('第 3 段（他却下船 · 章内第 1 段）');
  });
  it('无显式问号的人物再现只作为待核对线索，普通章末不自动推断',()=>{
    const end=dissect(parts).clues[3].hits[0];
    expect(end.para).toBe(4);
    expect(end.hint).toContain('误认');
    expect(dissect('他买了船票，走向码头。').clues[3].hits).toHaveLength(0);
    expect(dissect('是谁？\n'.repeat(8)+parts[1].body).clues[3].hits.at(-1)?.para).toBe(10);
  });
});
