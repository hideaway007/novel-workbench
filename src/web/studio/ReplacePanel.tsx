import { useMemo, useState } from 'react';
import { ArrowRight, Plus, Search, Trash2 } from 'lucide-react';
import { lockReason, matchOffsets, withNumber, type ReplaceRule } from '../../shared/studio';
import type { StudioProps } from './ManuscriptPage';
import { Modal, badge, number } from './common';

export function ReplacePanel({data,busy,run,open}:StudioProps){
  const [rules,setRules]=useState<ReplaceRule[]>([{find:'',replace:''}]),[only,setOnly]=useState('');
  const [active,setActive]=useState<ReplaceRule[]>([]),[show,setShow]=useState(false);
  const [chosen,setChosen]=useState(new Set<string>()),[limit,setLimit]=useState(60),[failed,setFailed]=useState(false);
  const reset=()=>{setActive([]);setChosen(new Set());setLimit(60);};
  function changeRule(index:number,patch:Partial<ReplaceRule>){reset();setRules(old=>old.map((r,i)=>index===i?{...r,...patch}:r));}
  const result=useMemo(()=>{
    if(!active.length)return [];
    let remaining=100000;
    return data.rows.filter(r=>!only||r.id===only).flatMap(r=>{
      const hits=matchOffsets(r.body,active,remaining+1),why=lockReason(r);
      remaining-=hits.length;
      return hits.map(hit=>{
        const rule=active[hit.rule]!;
        return {r,rule,at:hit.at,key:r.id+':'+hit.at,why:why||(rule.find===rule.replace?'无变化':'')};
      });
    });
  },[data,active,only]);
  const aliases=data.names.filter(n=>active.some(rule=>[n.name,n.alias].some(name=>name&&(name.includes(rule.find)||rule.find.includes(name)))));
  const editable=result.filter(x=>!x.why);
  const picked=editable.filter(x=>chosen.has(x.key));
  const seqs=new Set(picked.map(h=>h.r.seq));
  const duplicates=new Set(rules.map(r=>r.find)).size!==rules.length;
  function mark(keys:string[],value:boolean){
    const next=new Set(chosen);
    for(const k of keys)if(value)next.add(k);else next.delete(k);
    setChosen(next);
  }
  async function apply(){
    const ids=new Map<string,{id:string;version:number;positions:number[]}>();
    for(const {r,at} of picked){
      const current=ids.get(r.id)??{id:r.id,version:r.version,positions:[]};
      current.positions.push(at);ids.set(r.id,current);
    }
    if(await run({action:'replace',rules:active,changes:[...ids.values()]},`已更新 ${ids.size} 章，替换前的版本已保留。`)){
      setShow(false);reset();
    }else setFailed(true);
  }
  return <div className="nk-stack">
    <div className="nk-box">
      <div className="nk-row between"><h2>查找与替换</h2>
        <select aria-label="替换范围" value={only} style={{maxWidth:'60%'}} onChange={e=>{reset();setOnly(e.target.value);}}>
          <option value="">全书正文</option>{data.rows.map(r=><option key={r.id} value={r.id}>{withNumber(r.seq,r.title)}</option>)}</select></div>
      {rules.map((r,i)=><div className="nk-row" key={i}>
        <input className="fill" placeholder="查找原文" aria-label={`查找文本 ${i+1}`} maxLength={400} value={r.find} onChange={e=>changeRule(i,{find:e.target.value})}/>
        <ArrowRight size={14}/>
        <input className="fill" placeholder="替换为，留空即删除" aria-label={`替换为 ${i+1}`} maxLength={2000} value={r.replace} onChange={e=>changeRule(i,{replace:e.target.value})}/>
        {rules.length>1&&<button aria-label="移除此规则" onClick={()=>{reset();setRules(rules.filter((_,j)=>i!==j));}}><Trash2 size={13}/></button>}
      </div>)}
      <div className="nk-row between">
        <button disabled={rules.length>=16} onClick={()=>{reset();setRules([...rules,{find:'',replace:''}]);}}><Plus size={13}/>联合替换</button>
        <small className="fill">{duplicates?'查找词重复，请先合并规则。':'按原文逐字匹配。同一位置优先长词，不对替换结果二次替换。'}</small>
        <button className="ink" disabled={duplicates||rules.some(r=>!r.find)} onClick={()=>{reset();setActive(rules);}}><Search size={14}/>预览命中</button>
      </div>
    </div>
    {!!active.length&&<>
      {aliases.length>0&&<div className="warn"><b>涉及人物或词条</b>　{aliases.slice(0,12).map(n=>n.name+(n.alias?'（'+n.alias+(n.secret?' · 隐藏身份':'')+'）':'')).join('、')}
        <div>仅更新草稿正文。别名、关系和已确认事实请在故事记忆中另行处理。</div></div>}
      {result.length>100000&&<p className="warn">命中超过十万处，请限制到单章或使用更具体的词。</p>}
      <div className="nk-row between sticky-tools">
        <div className="nk-stack tight"><b>{number(result.length)} 处命中 · {new Set(result.map(x=>x.r.id)).size} 章</b><small>可改 {number(editable.length)} 处 · 已选 {number(picked.length)} 处</small></div>
        <div className="nk-row">
          <button disabled={!editable.length||result.length>100000} onClick={()=>setChosen(new Set(editable.map(h=>h.key)))}>选择全部可改项</button>
          <button onClick={()=>setChosen(new Set())}>取消选择</button>
          <button className="ink" disabled={busy||!picked.length||result.length>100000} onClick={()=>{setFailed(false);setShow(true);}}>替换所选 {picked.length} 处</button>
        </div>
      </div>
      {!result.length&&<p className="nk-empty">没有匹配的正文。</p>}
      {result.slice(0,limit).map(({r,key,at,rule,why},i)=><div className="nk-stack compact" key={key}>
        {result[i-1]?.r.id!==r.id&&<div className="nk-row between" style={{paddingTop:10}}>
          <button className="flat" onClick={()=>open(r)}><b>{withNumber(r.seq,r.title)}</b></button>
          {lockReason(r)?badge(lockReason(r),'gold'):<button onClick={()=>mark(editable.filter(m=>m.r.id===r.id).map(m=>m.key),true)}>选择本章</button>}
        </div>}
        <label className="nk-box nk-row" style={{padding:'11px 15px'}}>
          <input type="checkbox" disabled={!!why} aria-label={`勾选命中 ${i+1}`} checked={!why&&chosen.has(key)} onChange={e=>mark([key],e.target.checked)}/>
          <span className="fill prose">{at>34?'…':''}{r.body.slice(Math.max(0,at-34),at)}<del>{rule.find}</del><ins>{rule.replace||'〔删除〕'}</ins>{r.body.slice(at+rule.find.length,at+rule.find.length+36)}{at+rule.find.length+36<r.body.length?'…':''}</span>
          {why?<small>{why}</small>:<button className="flat" onClick={e=>{e.preventDefault();setChosen(new Set([key]));setFailed(false);setShow(true);}}>只改此处</button>}
        </label>
      </div>)}
      {limit<result.length&&<button onClick={()=>setLimit(limit+100)}>显示更多结果</button>}
    </>}
    {show&&<Modal title="确认批量替换" size="slim" busy={busy} close={()=>setShow(false)}>
      <div className="nk-body nk-stack">
        <h3>将修改 {seqs.size} 章内的 {picked.length} 处正文</h3>
        {active.map(r=><div key={r.find}><del>{r.find}</del> → <ins>{r.replace||'〔删除〕'}</ins>　{picked.filter(p=>p.rule===r).length} 处</div>)}
        <p className="quiet">仅写入已勾选的草稿。每章保留“批量替换前”快照。如果任何一章发生变化，整批不会执行。</p>
        {failed&&<p className="error">未能执行，原稿保持不变。请关闭确认框查看提示。</p>}
      </div>
      <footer className="nk-row between"><button disabled={busy} onClick={()=>setShow(false)}>取消</button><button className="ink" disabled={busy||!picked.length} onClick={()=>void apply()}>确认替换并存版</button></footer>
    </Modal>}
  </div>;
}

