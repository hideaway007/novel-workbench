import {describe,expect,it} from 'vitest';
import {checkImport,withNumber} from '../../src/shared/studio';
import {splitChapters} from '../../src/web/studio/files';

describe('交稿文件重新导入',()=>{
  const marker='【草稿 · 待确认】';
  const chapters=[
    {title:'潮汐站',body:'潮水漫过钟面。\n灯影\n月台上没有人。'},
    {title:'——回程',body:'纸票的背面画着海。'},
    {title:'下一站',body:'汽笛在海沟里响起。'},
  ];
  for(const format of ['txt','md','docx'] as const){
    it(format+' 的交稿标题只拆掉最外层章号和草稿标签',()=>{
      const rendered=chapters.map(({title,body},i)=>{
        const heading=(format==='md'?'## ':'')+(i===1?'':marker)+withNumber(i+1,title);
        const lines=body.split('\n').map(line=>format==='docx'?line:'　　'+line);
        return [heading,...lines].join(format==='md'?'\n\n':'\n');
      }).join('\n\n');
      // DOCX 的输入为 Word 段落提取后的文本；实际 DOCX 解压与样式解析由浏览器回读用例覆盖。
      const input=(format==='txt'?'\uFEFF':'')+rendered;
      for(const mode of ['auto','numbered'] as const){
        const parsed=splitChapters(input,mode);
        expect(checkImport({title:'海底车站',genre:'',synopsis:'',batch:'abc',blank:false,chapters:parsed},0)).toEqual(chapters);
      }
    });
  }
  it('无副标题时保留章号，长标题及标题里面的标签原样保留',()=>{
    const long=marker+'海'.repeat(340);
    expect(splitChapters(marker+withNumber(7,'第七章')+'\n雾起。\n'+marker+withNumber(8,long)+'\n雾散。')).toEqual([
      {title:'第 7 章',body:'雾起。'},{title:long,body:'雾散。'},
    ]);
  });
  it('普通稿的序言、常规章节及正文里相似的字样不被误删',()=>{
    const body='便签上写着'+marker+'第 2 章　回程\n'+marker+'留给自己看的便条';
    const raw='序言\n很久以前。\n第二章：回程\n'+body+'\nChapter IV — 雨\n他推开门。';
    expect(splitChapters(raw)).toEqual([
      {title:'序言',body:'很久以前。'},{title:'回程',body},{title:'雨',body:'他推开门。'},
    ]);
    expect(splitChapters(raw,'single','不拆分')).toEqual([{title:'不拆分',body:raw}]);
  });
});
