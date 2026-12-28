import {useQuery} from '@tanstack/react-query';
import {useState} from 'react';
import {api} from '../api/client';
import {useUiStore} from '../store/ui';
import {SourceDrawer,type SourceInspectTarget} from '../components/SourceDrawer';
import {useManuscript} from '../studio/common';

export function PlanningThreads({bookId,seq,inspect}:{bookId:string;seq:number;inspect:(x:SourceInspectTarget)=>void}){
  const asOf=Math.max(0,seq-1);
  const q=useQuery({queryKey:['planning-threads',bookId,asOf],queryFn:()=>api.getThreads(bookId,asOf,'writer'),staleTime:0});
  const items=(q.data?.threads??[]).filter(x=>x.state==='open'&&
    (x.is_overdue||x.is_stale_long||(x.due_from_seq??x.due_to_seq??Infinity)<=seq))
    .sort((a,b)=>(a.due_to_seq??Infinity)-(b.due_to_seq??Infinity)||b.importance-a.importance);
  if(!items.length)return null;
  return <div className="nk"><details className="nk-box" open>
    <summary>本章可推进的旧线索 · {items.length}</summary>
    <div className="nk-stack compact">{items.slice(0,4).map(x=>
      <button key={x.id} className="item" onClick={()=>inspect({title:x.title,seq:x.last_seq,para:null,quote:'',historyParams:{threadId:x.id}})}>
        <b>{x.title}</b><small>{x.due_to_seq!==null?(x.due_to_seq<seq?'已过计划回收章':'计划至第 '+x.due_to_seq+' 章'):'较久未推进'}
          {x.last_seq?' · 上次出现在第 '+x.last_seq+' 章':''}　查看出处</small></button>)}
      <small>按本章之前写手可见的记录筛选，仅供挑细纲时参考。</small></div>
  </details></div>;
}
type Check={checkId:string;status:string;errorMessage:string|null};
export function CheckCoverage({runs,names,important,edited}:{runs:Check[];names:Record<string,string>;important:boolean;edited:boolean}){
  const checks=Object.keys(names).filter(k=>k!=='C13'||important||runs.some(r=>r.checkId===k)).map(k=>{
    const r=runs.find(x=>x.checkId===k);
    const state=r?.status==='succeeded'?'已完成':r?.status==='skipped'?'已跳过':r?.status==='failed'?'未完成':r?.status==='running'?'执行中':'未运行';
    return {name:names[k],state,message:r?.errorMessage};
  });
  const n=checks.filter(x=>x.state==='已完成').length;
  return <details className="rounded-lg border p-3 text-xs" style={{borderColor:'var(--border)',color:'var(--text-secondary)'}}>
    <summary className="cursor-pointer">{!runs.length?'尚未运行':n===checks.length?'检查已完成':'检查不完整'} · {n} / {checks.length}{edited?' · 正文有修改':''}</summary>
    <div className="pt-2 space-y-2">{checks.map(x=><div key={x.name}>
      <div className="flex justify-between"><span>{x.name}</span><span>{x.state}</span></div>{x.message&&<small>{x.message}</small>}</div>)}
      <p>按当前底稿的最近一次记录统计。编辑后请重查，跳过项不计为通过。</p></div>
  </details>;
}
export type ReviewItem={id:string;label:string;ok:boolean;seq?:number;para?:number|null;quote?:string;name?:string};
export interface Report{
  seqFrom:number;seqTo:number;
  metrics:{staleThreads?:{code:string;title:string;lastSeq:number}[];overdueThreads?:{code:string;title:string;dueToSeq:number}[];
    consecutiveRepeats?:{field:string;value:string;seqFrom:number;seqTo:number}[];topPhrases?:{text:string;count:number}[]};
  audit:{samples?:ReviewItem[];notes?:string;repeatedTropes?:{trope:string;seqs:number[];note:string}[];
    voiceReport?:{skipped:boolean;reason:string;results:{name:string;samples:number;accuracy:number|null;insufficient:boolean}[]}};
}
export function FindingsLinks({bookId,report}:{bookId:string;report:Report}){
  const [show,expand]=useState(false);
  const [focus,inspect]=useState<SourceInspectTarget|null>(null),[person,choose]=useState('');
  const {metrics:m,audit:a,seqTo:to,seqFrom:from}=report;
  const query=useManuscript(bookId,show),nav=useUiStore(s=>s.navigate);
  const persons=useQuery({queryKey:['report-entities',bookId,to],queryFn:()=>api.getEntities(bookId,to,'author'),enabled:show&&!!person});
  const entity=persons.data?.entities.find(x=>x.name===person);
  const states=useQuery({queryKey:['report-state',bookId,to,entity?.id],enabled:show&&!!entity,queryFn:()=>api.getBookState(bookId,to,'author',entity?.id)});
  const rows=(query.data?.rows??[]).filter(x=>x.seq>=from&&x.seq<=to);
  function link(seq?:number,para?:number|null,quote?:string,title='回看原文'){
    if(!seq)return null;
    return <button key={seq+'-'+para} className="flat" onClick={()=>inspect({title,seq,para:para??null,quote:quote??''})}>
      第 {seq} 章{para?' · 第 '+para+' 段':''} ↗</button>;
  }
  const voice=a.voiceReport;
  return <div className="nk">
    <details onToggle={e=>expand(e.currentTarget.open)}>
      <summary>回到原章、依据与人物</summary>
      {show&&<div className="nk-stack mt-3">
        {!!rows.length&&<div className="nk-row"><b>报告范围</b><select aria-label="跳到报告章节" value="" onChange={e=>{
          if(+e.target.value)nav({page:'writing',bookId,seq:+e.target.value});
        }}><option value="">选择章节回看</option>{rows.map(x=><option value={x.seq} key={x.id}>{x.seq}　{x.title}</option>)}</select></div>}
        {a.notes&&<p>{a.notes}</p>}
        {a.samples?.map(x=><div className="nk-row" key={x.id}><span className="lab-pill">{x.ok?'已认可':'待核实'}</span>
          {x.label}{link(x.seq,x.para,x.quote,x.label)}{x.name&&<button onClick={()=>choose(x.name!)}>看人物 {x.name}</button>}</div>)}
        {m.consecutiveRepeats?.map((x,i)=><div className="nk-row" key={i}>连续使用{x.field} · {x.value} {link(x.seqFrom)}{link(x.seqTo)}</div>)}
        {a.repeatedTropes?.map((x,i)=><div className="nk-row" key={i}><b>{x.trope}</b>{x.note}{[...new Set(x.seqs)].map(s=>link(s))}</div>)}
        {m.staleThreads?.map(x=><div className="nk-row" key={x.code}>久未推进 · {x.title}{link(x.lastSeq)}</div>)}
        {m.overdueThreads?.map(x=><div className="nk-row" key={x.code}>逾期 · {x.title}　原计划 {link(x.dueToSeq)}
          <button onClick={()=>nav({page:'memory',bookId,tab:'threads'})}>到伏笔表</button></div>)}
        {!!m.topPhrases?.length&&<div className="nk-box"><h3>高频表达在本段的首次出现</h3>{m.topPhrases.slice(0,15).map(x=>{
          const row=rows.find(r=>r.body.includes(x.text)),n=row?.body.split('\n').findIndex(l=>l.includes(x.text));
          return <div key={x.text} className="nk-row">{x.text} · 报告共 {x.count} 次
            {row?link(row.seq,n===undefined||n<0?null:n+1,x.text):'　当前范围未匹配'}</div>;
        })}</div>}
        {voice&&<div className="nk-row"><b>对白辨识</b>{voice.skipped?voice.reason||'未运行':voice.results.map(x=>
          <button key={x.name} aria-pressed={person===x.name} onClick={()=>choose(x.name)}>{x.name} · {x.samples} 句 · {x.insufficient||x.accuracy==null?'样本不足':x.accuracy+'%'}</button>)}</div>}
        {person&&<div className="nk-box"><h3>{person} · 截至第 {to} 章</h3><p>{entity?.description||'暂无匹配的人物说明'}</p>
          {states.data?.states.filter(x=>x.subjectId===entity?.id).map(x=><div key={x.id} className="nk-row">{x.summary}{link(x.seq,x.para,x.quote,x.summary)}</div>)}
          <button onClick={()=>nav({page:'memory',bookId,tab:'entities'})}>查看人物账本</button>
        </div>}
        <small>只有找到明确章节、段落或原句时才附相应定位。打开依据不会修改大纲或正文。</small>
      </div>}
    </details>
    {focus&&<SourceDrawer bookId={bookId} asOf={to} view="author" target={focus} onClose={()=>inspect(null)}
      onJumpSeq={(seq,para)=>nav({page:'writing',bookId,seq,para:para??undefined})}/>}
  </div>;
}

