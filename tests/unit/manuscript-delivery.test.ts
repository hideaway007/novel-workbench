import {describe,expect,it} from 'vitest';
import type {ChapterRow,Manuscript} from '../../src/shared/studio';
import {buildDelivery,rangeName} from '../../src/web/studio/delivery';

const chapter=(seq:number,vol:string,committed=true):ChapterRow=>({
  id:'chapter-'+seq,seq,title:'章名'+seq,beat:'',unitId:'unit',unitTitle:'',volumeId:vol,volumeTitle:vol,
  goal:3000,status:committed?'committed':'in_review',published:null,version:1,body:'原文'+seq,chars:3,
  flag:'',color:'',note:'私密批注',summary:'概要'+seq,digest:'',summaryStale:false,movable:!committed
});
const a=chapter(1,'甲'),b=chapter(2,'甲',false),c=chapter(3,'乙'),d=chapter(4,'乙');
const data:Manuscript={bookId:'fixture',title:'隔离交稿测试',rows:[a,b,c,d],threads:[],names:[],
  volumes:['甲','乙'].map(id=>({id,title:id+'卷',outline:'原纲'+id,summary:'卷校订'+id}))};
describe('交稿选择与内容',()=>{
  it('勾选的顺序只用于交稿，关标题不泄露章名且保留草稿提示',()=>{
    const rows=[c,b,a],out=buildDelivery(data,rows,'body',true,false);
    expect(out.map(x=>x.section)).toEqual([{title:'',text:'原文3'},{title:'【草稿 · 待确认】',text:'原文2'},{title:'',text:'原文1'}]);
    expect(data.rows.map(r=>r.seq)).toEqual([1,2,3,4]);
    expect(rangeName(rows)).toBe('自选第3、2、1章');
  });
  it('默认跳过草稿、过期概要与空正文，不把批注拼入文件',()=>{
    const stale={...c,summaryStale:true};
    expect(buildDelivery(data,[b,stale],'digest',false,true).map(p=>p.why)).toEqual(['尚未入库','概要待复核']);
    expect(buildDelivery(data,[{...a,body:''}],'body',true,true)[0].why).toBe('暂无正文');
    const explicit=buildDelivery(data,[stale],'digest',true,false)[0];
    expect(explicit.section).toEqual({title:'【草稿 · 待确认】',text:'概要3'});
  });
  it('完整卷使用校订稿、主动倒序按选定次序汇集章概要',()=>{
    expect(buildDelivery(data,[c,d],'volume',false,true)[0].section.text).toBe('卷校订乙');
    expect(buildDelivery(data,[d,c],'volume',false,false)[0].section.text).toBe('概要4\n概要3');
    const safe=buildDelivery(data,[a,b],'volume',false,true)[0];
    expect(safe.section.text).toContain('概要1');
    expect(safe.section.text).not.toContain('概要2');
    expect(safe.skipped[0]).toContain('尚未入库');
  });
  it('跨卷往返不隐式重排，不带出未选择的章',()=>{
    const sections=buildDelivery(data,[c,b,d],'volume',true,false).map(x=>x.section);
    expect(sections.map(s=>s.text)).toEqual(['概要3','【草稿 · 待确认】　概要2','概要4']);
    expect(JSON.stringify(sections)).not.toMatch(/章名|私密批注|概要1|卷校订/);
  });
});
