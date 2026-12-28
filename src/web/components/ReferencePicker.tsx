import { BookOpen, Check, ChevronRight, Plus, Search, X } from 'lucide-react';
import { useState } from 'react';
import { costLabel, type AssistCatalog, type AssistPreview, type References } from '../../shared/writing-assist';
import { countChars } from '../../shared/text';

export function Estimate({preview,onOpen}:{preview:AssistPreview;onOpen?:()=>void}){
  return <div className="wa-estimate">
    <div className="wa-row spread"><span className="wa-model" title={preview.model??''}>写手 · {preview.model??'未配置'}</span>
      <span>估算 {costLabel(preview.cost)}</span></div>
    <div className="wa-row spread"><span>输入约 {preview.inputTokens.toLocaleString()} · 输出约 {preview.outputTokens.toLocaleString()} token</span>
      {onOpen&&<button className="text" onClick={onOpen}>引用 {preview.items.length} <ChevronRight size={13}/></button>}</div>
    {preview.note&&<small>{preview.note}</small>}
  </div>;
}

export function Materials({preview,exclude}:{preview:AssistPreview;exclude?:(id:string)=>void}){
  return <div className="wa-stack">
    <div className="wa-row spread"><strong>写手可见 · 截至第 {preview.asOf} 章</strong>
      <small>约 {preview.estTokens.toLocaleString()}{preview.budgetTokens>0?' / '+preview.budgetTokens.toLocaleString():''} token</small></div>
    {preview.budgetTokens>0&&<div className="wa-meter"><span style={{width:`${Math.min(100,100*preview.estTokens/Math.max(1,preview.budgetTokens))}%`}}/></div>}
    {preview.dropped.length>0&&<details className="wa-warn"><summary>有 {preview.dropped.length} 条未纳入本次引用</summary>
      {preview.dropped.map((m,i)=><div key={i} className="wa-rule"><strong>{m.section} · {m.reason}</strong><p>{m.preview}</p></div>)}</details>}
    {preview.items.length===0&&<small>尚无前文或额外材料，可添加便笺和本次要求。</small>}
    {preview.items.map((m,i)=><div className="wa-material" key={m.sourceType+m.sourceId+i}>
      <details><summary>{m.manual?'手选 · ':''}{m.body.slice(0,44)}{m.body.length>44?'…':''}</summary>
        <p className="wa-pre">{m.body}</p></details>
      <div className="wa-row spread"><small>{m.reason} · {m.tokens} token</small>
        {m.essential?<small>{m.manual?'手选保留':'必需'}</small>:exclude&&<button className="text" onClick={()=>exclude(m.sourceId)}>排除</button>}</div>
    </div>)}
  </div>;
}

type RefProps={
  catalog:AssistCatalog|undefined;
  refs:References;
  setRefs:(refs:References)=>void;
  preview?:AssistPreview;
  saveNote:(s:string)=>Promise<boolean>;
  deleteNote:(id:string)=>void;
  initialTab?:number;
};

export function ReferencePicker({catalog,refs,setRefs,preview,saveNote,deleteNote,initialTab=0}:RefProps){
  const [tab,setTab]=useState(initialTab),[q,setQ]=useState(''),[memo,setMemo]=useState(''),[term,setTerm]=useState('');
  const [limit,setLimit]=useState(50);
  const terms=q.trim().toLowerCase();
  const chapters=catalog?.chapters.filter(c=>`${c.seq} 第${c.seq}章 ${c.title} ${c.summary}`.toLowerCase().includes(terms))??[];
  const people=catalog?.entities.filter(e=>(e.name+e.description).toLowerCase().includes(terms))??[];
  const toggle=(k:'entityIds'|'noteIds',id:string)=>{
    const set=new Set(refs[k]);
    if(set.has(id))set.delete(id);else set.add(id);
    setRefs({...refs,[k]:[...set],excluded:refs.excluded.filter(x=>x!==id)});
  };
  function pick(id:string, form:'full'|'digest'){
    const previous=refs.chapters.find(c=>c.id===id);
    const next=refs.chapters.filter(c=>c.id!==id);
    if(previous?.form!==form)next.push({id,form});
    setRefs({...refs,chapters:next,excluded:refs.excluded.filter(x=>x!==id)});
  }
  function addTerm(){
    const word=term.trim();
    if(!word||refs.queries.length>=8)return;
    setRefs({...refs,queries:[...new Set([...refs.queries,word])]});
    setTerm('');
  }
  const count=refs.chapters.length+refs.entityIds.length+refs.noteIds.length+(refs.cardIds?.length??0);
  return <div className="wa-stack">
    <div className="wa-row spread"><small>手选 {count} 条 · 可在上方固定</small>
      <button className="text" onClick={()=>setRefs({chapters:[],entityIds:[],noteIds:[],excluded:[],queries:[]})}>恢复自动引用</button></div>
    <div className="wa-tabs">{['将会引用','前文','人物设定','便笺'].map((label,i)=>
      <button key={i} aria-pressed={i===tab} onClick={()=>{setQ('');setLimit(50);setTab(i);}}>{label}</button>)}</div>
    {tab===0&&<>
      <div className="wa-row"><input className="grow" placeholder="补查关键词，如旧怀表" maxLength={80} value={term} onChange={e=>setTerm(e.target.value)}
        onKeyDown={e=>{if(!e.nativeEvent.isComposing&&e.key==='Enter')addTerm();}}/>
        <button disabled={!term.trim()||refs.queries.length>=8} onClick={addTerm}><Search size={13}/>补查</button></div>
      {refs.queries.length>0&&<div className="wa-row">{refs.queries.map(t=><button key={t} onClick={()=>setRefs({...refs,queries:refs.queries.filter(v=>v!==t)})}>{t}<X size={12}/></button>)}</div>}
      {refs.excluded.length>0&&<button onClick={()=>setRefs({...refs,excluded:[]})}>恢复本次排除的 {refs.excluded.length} 项</button>}
      {preview&&<Materials preview={preview} exclude={id=>setRefs({...refs,excluded:[...new Set([...refs.excluded,id])]})}/>}
    </>}
    {tab!==0&&!catalog&&<small>正在读取本书资料…</small>}
    {tab===1&&catalog&&<>
      <input placeholder="搜索章号、标题或概要" value={q} onChange={e=>setQ(e.target.value)}/>
      <div className="wa-row">{[3,5,10].map(n=><button key={n} disabled={!catalog.chapters.length} onClick={()=>{
        const picked=catalog.chapters.slice(0,n).map(c=>({id:c.id,form:c.summary?'digest' as const:'full' as const}));
        setRefs({...refs,chapters:picked,excluded:refs.excluded.filter(id=>!picked.some(c=>c.id===id))});
      }}>近 {n} 章</button>)}<button onClick={()=>setRefs({...refs,chapters:[]})}>清空手选</button></div>
      <small>仅限之前已入库的定稿。快速选择优先概要，缺少概要时使用正文。</small>
      {!chapters.length&&<div className="wa-empty"><BookOpen size={20}/>暂无符合条件的前章</div>}
      {chapters.slice(0,limit).map(c=>{
        const picked=refs.chapters.find(x=>x.id===c.id);
        return <div className="wa-rule" key={c.id}>
          <strong>第 {c.seq} 章　{c.title}</strong>
          {c.summary&&<p className="wa-quiet">{c.summary.slice(0,90)}{c.summary.length>90?'…':''}</p>}
          <div className="wa-row"><button aria-pressed={picked?.form==='digest'} disabled={!c.summary} onClick={()=>pick(c.id,'digest')}>概要 {c.summary?countChars(c.summary)+' 字':'缺失'}</button>
            <button aria-pressed={picked?.form==='full'} onClick={()=>pick(c.id,'full')}>正文 {c.chars} 字</button>
            {picked&&<button className="text" onClick={()=>pick(c.id,picked.form)}>移除</button>}</div>
        </div>;
      })}
      {chapters.length>limit&&<button onClick={()=>setLimit(limit+50)}>更多章节</button>}
    </>}
    {tab===2&&catalog&&<>
      <input placeholder="搜索人物、物件、地点或设定" value={q} onChange={e=>setQ(e.target.value)}/>
      <small>只引用本章写手可见的资料，不带入作者秘密。</small>
      {!people.length&&<div className="wa-empty">没有可选资料</div>}
      {people.slice(0,limit).map(e=><button className="wa-choice" key={e.id} aria-pressed={refs.entityIds.includes(e.id)} onClick={()=>toggle('entityIds',e.id)}>
        {refs.entityIds.includes(e.id)?<Check size={14}/>:<Plus size={14}/>}<span><strong>{e.name}</strong>　{e.description}</span>
      </button>)}
      {people.length>limit&&<button onClick={()=>setLimit(limit+50)}>更多人物与设定</button>}
    </>}
    {tab===3&&catalog&&<>
      <textarea rows={3} placeholder="留一句对白、一个猜想或备用结局…" value={memo} maxLength={50000} onChange={e=>setMemo(e.target.value)}/>
      <div className="wa-row spread"><small>只在手选后交给 AI，永不自动入账。</small><button disabled={!memo.trim()} onClick={()=>void saveNote(memo).then(ok=>{if(ok)setMemo('');})}>存为本书便笺</button></div>
      {catalog.notes.map(n=><div className="wa-rule" key={n.id}>
        <p className="wa-pre">{n.body}</p>
        <div className="wa-row spread"><button aria-pressed={refs.noteIds.includes(n.id)} onClick={()=>toggle('noteIds',n.id)}>{refs.noteIds.includes(n.id)?'已引用 · 移除':'引用这条'}</button>
          <button className="text" onClick={()=>{if(window.confirm('确定删除这条便笺吗？已生成的历史记录会保留。'))deleteNote(n.id);}}>删除</button></div></div>)}
    </>}
  </div>;
}
