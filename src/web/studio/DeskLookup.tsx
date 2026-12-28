import { useQuery } from '@tanstack/react-query';
import { PanelRight, PictureInPicture2, Plus, X } from 'lucide-react';
import { useState } from 'react';
import type { Asset } from '../../shared/studio';
import { api } from '../api/client';
import { eventText, sourceChapter, stateLabel, stateValue } from '../memoryText';
import type { SourceInspectTarget } from '../components/SourceDrawer';
import { badge, Modal, useManuscript, type Assets } from './common';

interface Props{bookId:string;seq:number;initial:string;assets:Assets;close:()=>void;inspect:(s:SourceInspectTarget,asOf:number,view:'writer'|'author')=>void;
  create:(text:string)=>void;floating:boolean;toggle:()=>void}
const groups:Record<string,string>={character:'人物',location:'地点',item:'物品',faction:'势力',skill:'能力',other:'其他'};
const empty=()=>({id:'',name:'',alias:'',body:'',image:'',owner:''});
export function DeskLookup({bookId,seq,initial,assets,close,inspect:showSource,create,floating,toggle}:Props) {
  const [q,search]=useState(initial),[selected,setSelected]=useState(''),[asOf,setAsOf]=useState(seq),[limit,more]=useState(35);
  const [form,edit]=useState<ReturnType<typeof empty>|null>(null),[issue,setIssue]=useState('');
  const [showMentions,mentions]=useState(false),[busy,setBusy]=useState(false);
  const [author,setAuthor]=useState(false),view=author?'author':'writer';
  const inspect=(target:SourceInspectTarget)=>showSource(target,asOf,view);
  const people=useQuery({queryKey:['desk-lookup',bookId,asOf,view],queryFn:()=>api.getEntities(bookId,asOf,view)});
  const matrix=useQuery({queryKey:['desk-knowledge',bookId,asOf,view],queryFn:()=>api.getKnowledgeMatrix(bookId,asOf,view)});
  const entries=assets.items.filter(a=>a.kind==='entry');
  const characters=(people.data?.entities??[]).map(e=>({id:e.id,name:e.name,type:e.type,
    aliases:(e.aliases??[]).map(a=>typeof a==='string'?a:a.alias),description:e.description,first:e.first_seq,
    extra:entries.find(n=>n.value.purpose===e.id),own:false}));
  const custom=entries.filter(a=>!a.value.purpose).map(a=>({id:a.id,name:a.name,type:'custom',aliases:a.value.alias.split(/[，、,]/g).filter(Boolean),
    description:a.value.body,first:null,extra:a,own:true}));
  const list=[...characters,...custom].filter(row=>[row.name,row.description,...row.aliases,row.extra?.value.alias??''].some(v=>v?.toLowerCase().includes(q.trim().toLowerCase())));
  const current=list.find(e=>e.id===selected)??list[0];
  const entity=current?.own?'':current?.id??'';
  const state=useQuery({queryKey:['desk-states',bookId,entity,asOf,view],queryFn:()=>api.getBookState(bookId,asOf,view,entity),enabled:!!entity});
  const data=useManuscript(bookId,showMentions);
  const names=[current?.name,...current?.aliases??[],...(current?.extra?.value.alias.split(/[，、,]/g)??[])].filter((s):s is string=>!!s?.trim());
  const hits=showMentions?(data.data?.rows??[]).filter(c=>c.status==='committed'&&c.seq<=asOf).flatMap(c=>{
    const paragraph=c.body.split('\n').findIndex(p=>names.some(n=>p.includes(n)));
    return paragraph===-1?[]:[{seq:c.seq,para:paragraph+1,quote:c.body.split('\n')[paragraph]!,title:c.title}];
  }):[];
  function open(a?:Asset,owner='',name=''){
    setIssue('');
    edit(a?{id:a.id,name:a.name,body:a.value.body,alias:a.value.alias,owner:a.value.purpose,image:a.value.image}:
      {...empty(),owner,name:name||q.slice(0,100)});
  }
  const known=matrix.data?.rows.filter(r=>r.holders[entity]&&r.holders[entity]?.stance!=='unknown')??[];
  const facts=state.data?.states.filter(s=>s.subjectId===entity)??[];
  const active=people.isFetching||matrix.isFetching||state.isFetching;
  async function save(){
    if(!form)return;
    setBusy(true);
    const ok=await assets.save({kind:'entry',id:form.id||undefined,name:form.name,chapterId:null,value:{
      body:form.body,alias:form.alias,purpose:form.owner,image:form.image}});
    setBusy(false);
    if(ok){search(form.name);setSelected(form.owner||form.id);edit(null);}else setIssue('保存失败，请检查输入或浏览器空间。');
  }
  return <aside className={'nk nk-stack nk-lookup'+(floating?' float':'')} aria-label="随写随查">
    <div className="nk-row between"><h2>人物与词条</h2><div className="nk-row compact">
      <button className="flat" onClick={toggle}>{floating?<PanelRight size={14}/>:<PictureInPicture2 size={14}/>}{floating?'停靠':'浮动'}</button>
      <button className="flat" aria-label="关闭资料栏" onClick={close}><X size={16}/></button>
    </div></div>
    <div className="nk-row"><input type="search" className="fill" placeholder="输入人名、别名或词条" value={q} onChange={e=>{search(e.target.value);setSelected('');}}/>
      <button onClick={()=>open()}><Plus size={14}/>新词条</button></div>
    <div className="nk-row between">
      <label>截至第 <input aria-label="资料截至章" type="number" value={asOf} min={0} max={seq} onChange={e=>setAsOf(Math.max(0,Math.min(seq,Math.floor(+e.target.value))))}/> 章</label>
      <select aria-label="词条视角" value={view} onChange={e=>{setAuthor(e.target.value==='author');setSelected('');}}>
        <option value="writer">写手视角</option><option value="author">作者视角</option></select>
    </div>
    <small>{author?'作者可见隐藏身份与真相。':'写手视角隐去尚未揭晓的秘密。'} 私人词条与补充不会自动发送。</small>
    <div className="nk-scroll nk-stack fill">
      <div className="nk-row compact">{list.slice(0,limit).map(r=><button key={r.id} aria-pressed={r.id===current?.id} onClick={()=>setSelected(r.id)}>{r.name}</button>)}
        {list.length>limit&&<button onClick={()=>more(n=>n+50)}>更多</button>}</div>
      {people.isError&&<p className="warn">资料读取失败，请重新选择章节或视角。</p>}
      {current?<div className="nk-box compact" key={current.id}>
        <div className="nk-row"><h2>{current.name}</h2>{badge(groups[current.type]??'私人词条','jade')}
          {current.first!=null&&current.first>0&&<small>初见第 {current.first} 章</small>}</div>
        {current.extra?.value.image&&<img src={current.extra.value.image} alt={current.name} style={{width:'100%',maxHeight:180,objectFit:'contain'}}/>}
        {current.aliases.length>0&&<small>别名 · {current.aliases.join('、')}</small>}
        <p style={{whiteSpace:'pre-wrap'}}>{current.description||'尚未填写介绍'}</p>
        {!current.own&&current.extra&&<div className="ok">私人补充　{current.extra.value.alias}　{current.extra.value.body}</div>}
        <div className="nk-row">
          <button onClick={()=>open(current.extra,entity,current.name)}>{current.own?'编辑词条':'私人补充与图片'}</button>
          <button disabled={author&&!current.own} onClick={()=>create(current.name)}>单项构思</button>
        </div>
        {!current.own&&<>
          <h3 className="rule">此刻的状态</h3>
          {facts.map(r=><button key={r.id} className="item" onClick={()=>inspect({seq:r.seq,para:r.para,quote:r.quote,title:r.summary,historyParams:{subjectId:entity,attribute:r.attribute}})}>
            <b>{stateLabel(r)}　{stateValue(r)}</b><small>{sourceChapter(r.seq)} · {r.quote||eventText(r.seq,r.summary)} ›</small></button>)}
          {!facts.length&&<small>{active?'读取中…':'这一时间点还没有已确认的状态。'}</small>}
          {current.type==='character'&&<>
            <h3 className="rule">此人知道什么</h3>
            {known.map(k=>{
              const info=k.holders[entity]!;
              return <button key={k.proposition.id} className="item" onClick={()=>inspect({seq:info.seq,para:null,quote:'',title:k.proposition.text,historyParams:{subjectId:entity,propositionId:k.proposition.id}})}>
                <span>{k.proposition.text}</span><small>{info.label} · {info.seq?'第 '+info.seq+' 章':'开书设定'}　查看依据 ›</small></button>;
            })}
            {!known.length&&<small>{active?'正在读取…':'未见本视角可确认的知情记录。'}</small>}
          </>}
        </>}
        <button onClick={()=>mentions(!showMentions)} aria-pressed={showMentions}>提及章节 {showMentions?'· '+hits.length:''}</button>
        {showMentions&&<><small>按名称和别名查已入库原文。提及和知情分开记录。</small>
          {hits.map(hit=><button className="item" key={hit.seq} onClick={()=>inspect(hit)}><b>第 {hit.seq} 章</b><span>{hit.quote.slice(0,90)}</span></button>)}</>}
      </div>:<div className="nk-empty">{active?'正在查询…':'暂无匹配项，可先添加私人词条。'}</div>}
    </div>
    {form&&<Modal title={form.owner?'补充人物资料':'私人词条'} close={()=>edit(null)} busy={busy} size="slim">
      <div className="nk-body nk-stack">
        <small>仅保存作者手边的参考，不修改账本、人物关系或模型材料。</small>
        <label>名称<input className="wide" aria-label="词条名称" value={form.name} disabled={!!form.owner} onChange={e=>edit({...form,name:e.target.value})} maxLength={120}/></label>
        <label>别名<input className="wide" value={form.alias} placeholder="用逗号分隔" onChange={e=>edit({...form,alias:e.target.value})}/></label>
        <textarea aria-label="词条说明" rows={5} value={form.body} onChange={e=>edit({...form,body:e.target.value})} placeholder="人物关系、描写细节或个人备注"/>
        <label>本地参考图（PNG / JPG / WebP，最多 280 KB）<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{
          const f=e.target.files?.[0];if(!f)return;
          if(f.size>280*1024||!['image/jpeg','image/png','image/webp'].includes(f.type)){setIssue('图片过大或类型不支持。');return;}
          const reader=new FileReader();reader.onload=()=>{setIssue('');edit(old=>old?{...old,image:String(reader.result)}:null);};reader.readAsDataURL(f);
        }}/></label>
        {form.image&&<div className="nk-row"><img src={form.image} alt="资料图预览" style={{maxHeight:100}}/><button onClick={()=>edit({...form,image:''})}>移除图片</button></div>}
        {issue&&<div className="warn">{issue}</div>}
      </div>
      <footer className="nk-row between"><button className="danger flat" disabled={!form.id||busy} onClick={async()=>{if(window.confirm('只删除这份私人资料？')&&await assets.remove(form.id))edit(null);}}>删除私人资料</button>
        <button className="ink" disabled={busy||!form.name.trim()} onClick={()=>void save()}>保存词条</button></footer>
    </Modal>}
  </aside>;
}

