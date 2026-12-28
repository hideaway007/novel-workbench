import { useQuery, useQueryClient } from '@tanstack/react-query';
import { diffChars, diffLines } from 'diff';
import { ArrowLeftRight, Pencil, RotateCcw, Save, Star } from 'lucide-react';
import { useMemo, useState } from 'react';
import { assistLabels, type AssistChange, type AssistList, type AssistRecord } from '../../shared/writing-assist';
import type { VersionChange, VersionItem } from '../../shared/studio';
import { countChars } from '../../shared/text';
import { apiFetch, formatLocalTime } from '../api/client';
import { useUiStore } from '../store/ui';
import { Modal, message, number, post } from './common';

interface Props{
  bookId:string;chapterId:string;seq:number;source:string;version:number|null;restoreId?:string;
  change:(r:AssistChange)=>void;refresh:()=>void;close:()=>void;
}
type Side={id:string;text:string;original:string};
function revisionName(r:VersionItem){
  return `${r.starred?'★ ':''}版本 ${r.revNo} · ${r.name||({author:'手稿',draft:'初稿',final:'定稿',autofix:'修订'} as Record<string,string>)[r.kind]||r.kind} · ${formatLocalTime(r.createdAt)}`;
}
export function VersionRoom({bookId,chapterId,seq,source,version,restoreId,change,refresh,close}:Props){
  const base=`/api/chapters/${chapterId}/versions`,history=`/api/books/${bookId}/assists`;
  const qc=useQueryClient(),toast=useUiStore(s=>s.pushToast);
  const [initial]=useState({body:source,version});
  const current={id:'now',text:initial.body,original:initial.body};
  const [a,setA]=useState<Side>(current),[b,setB]=useState<Side|null>(null);
  const [kind,setKind]=useState<'chars'|'lines'>('chars'),[edit,setEdit]=useState<''|'A'|'B'>('');
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[label,setLabel]=useState('');
  const [starred,onlyStars]=useState(false),[offset,setOffset]=useState(0),[q,search]=useState('');
  const query=useQuery({queryKey:['chapter-versions',chapterId],queryFn:()=>apiFetch<{versions:VersionItem[]}>(base),staleTime:0});
  const logs=useQuery({queryKey:['assist-history',bookId,chapterId,'compare',offset,q],
    queryFn:()=>apiFetch<AssistList>(history+'?'+new URLSearchParams({chapter:chapterId,offset:String(offset),q}))});
  const versions=query.data?.versions??[],shown=versions.filter(v=>!starred||v.starred);
  const first=versions.find(v=>v.id===restoreId)??versions.find(v=>v.body!==initial.body)??versions[0];
  const right=b??(first?{id:first.id,text:first.body,original:first.body}:{...current,id:'manual'});
  const changes=useMemo(()=>{
    if(a.text.length+right.text.length>140000&&kind==='chars')return;
    const opts={timeout:120,maxEditLength:6000};
    return kind==='chars'?diffChars(a.text,right.text,opts):diffLines(a.text,right.text,opts);
  },[a.text,right.text,kind]);
  const changed=source!==initial.body||version!==initial.version;
  const editable=!!version&&!changed;
  const saved=versions.find(v=>v.id===right.id&&v.body===right.text);
  function dismiss(){
    if((a.text!==a.original||right.text!==right.original)&&!window.confirm('还有未另存的手动调整。确定关闭对比吗？'))return;
    close();
  }
  async function choose(id:string,which:'A'|'B'){
    const previous=which==='A'?a:right;
    if(previous.text!==previous.original&&!window.confirm('切换来源将丢弃此栏未另存的修改，继续吗？'))return;
    setBusy(true);setError('');
    try{
      let text=id==='now'?initial.body:id==='manual'?'':versions.find(r=>r.id===id)?.body??'';
      if(id.startsWith('ai:')){
        const row=await apiFetch<AssistRecord>(history+'/'+id.slice(3));
        text=row.edited??row.result;
      }
      (which==='A'?setA:setB)({id,text,original:text});
      setEdit(id==='manual'?which:'');
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  async function modify(req:VersionChange){
    if(busy)return;
    setBusy(true);setError('');
    try{
      if(req.action==='restore'){
        const result=await post<AssistChange>(base,req);
        change(result);toast(`已恢复指定稿，恢复前的正文存为版本 ${result.revision}。`,'ok');
        close();return;
      }
      const result=await post<{revision?:VersionItem}>(base,req);
      await qc.invalidateQueries({queryKey:['chapter-versions',chapterId]});
      if(req.action==='branch'&&result.revision){
        const rev=result.revision;
        setB({id:rev.id,text:rev.body,original:rev.body});setLabel('');setEdit('');
        toast('已另存为独立版本，当前正文没有改动。','ok');
      }
      refresh();
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  function column(which:'A'|'B',side:Side){
    const ai=logs.data?.rows.filter(r=>r.mode!=='chat'&&r.status==='succeeded')??[];
    const picking=edit===which;
    return <div className="nk-box compact" style={{padding:12}}>
      <div className="nk-row">
        <b>{which}</b>
        <select aria-label={which+' 稿来源'} className="fill" disabled={busy} value={side.id} onChange={e=>void choose(e.target.value,which)}>
          <option value="now">当前正文</option><option value="manual">手动输入或粘贴</option>
          <optgroup label="版本">
            {versions.filter(v=>!starred||v.starred||v.id===side.id).map(v=><option key={v.id} value={v.id}>{revisionName(v)}</option>)}
          </optgroup>
          <optgroup label="生成历史">
            {side.id.startsWith('ai:')&&!ai.some(r=>'ai:'+r.id===side.id)&&<option value={side.id}>已选历史候选</option>}
            {ai.map(r=><option key={r.id} value={'ai:'+r.id}>{assistLabels[r.mode]} · {formatLocalTime(r.createdAt)} · {r.excerpt.slice(0,28)}</option>)}
          </optgroup>
        </select>
        <button aria-pressed={picking} disabled={busy} onClick={()=>setEdit(picking?'':which)}><Pencil size={13}/>{picking?'看对比':'微调'}</button>
      </div>
      <small>{number(countChars(side.text))} 字 {side.original!==side.text?' · 有未另存修改':''}</small>
      {picking?<textarea autoFocus rows={9} aria-label={'微调 '+which+' 稿'} className="prose" style={{height:'32vh'}} value={side.text}
        onChange={e=>(which==='A'?setA:setB)({...side,text:e.target.value})}/>:
        <div aria-label={which+' 稿差异'} className="prose nk-scroll" style={{height:'32vh',padding:'9px 6px'}}>
          {!changes?side.text:changes.map((p,i)=>p.added?(which==='B'?<ins key={i}>{p.value}</ins>:null):
            p.removed?(which==='A'?<del key={i}>{p.value}</del>:null):p.value)}
          {!side.text&&<small>此栏为空。点「微调」可输入文字。</small>}
        </div>}
    </div>;
  }
  return <Modal title={`第 ${seq} 章 · 版本对比与恢复`} close={dismiss} busy={busy} size="wider">
    <div className="nk-body nk-stack">
      <div className="nk-row between">
        <div className="nk-tabs"><button aria-pressed={kind==='chars'} onClick={()=>setKind('chars')}>逐字</button>
          <button aria-pressed={kind==='lines'} onClick={()=>setKind('lines')}>逐段</button></div>
        <button onClick={()=>{setA(right);setB(a);setEdit('');}}><ArrowLeftRight size={14}/>交换 A / B</button>
        <div className="nk-row"><input type="search" placeholder="搜索本章 AI 候选" value={q} onChange={e=>{search(e.target.value);setOffset(0);}}/>
          {!!logs.data&&logs.data.total>30&&<>
            <button disabled={!offset} onClick={()=>setOffset(offset-30)}>上一页</button>
            <button disabled={offset+30>=logs.data.total} onClick={()=>setOffset(offset+30)}>下一页</button></>}
        </div>
      </div>
      <div className="nk-grid">{column('A',a)}{column('B',right)}</div>
      {changes?<div className="nk-row between"><small>从 A 到 B　<del>删除 {number(changes.reduce((n,p)=>n+(p.removed?countChars(p.value):0),0))} 字</del>　<ins>新增 {number(changes.reduce((n,p)=>n+(p.added?countChars(p.value):0),0))} 字</ins></small>
        <small>手动调整只保留在对比区，另存后才成为独立版本。</small></div>:
        <small className="warn">两稿篇幅或差异较大，已改为并排展示原文。可尝试逐段比较。</small>}
      <div className="nk-row between"><h3>版本记录 · {shown.length}</h3>
        <button aria-pressed={starred} onClick={()=>onlyStars(!starred)}><Star size={14}/>只看星标</button></div>
      <div className="nk-scroll" style={{maxHeight:170}}>
        {shown.map(r=><div key={r.id} className="nk-row" style={{padding:'3px 0'}}>
          <button disabled={busy} aria-label={`星标版本 ${r.revNo}`} className="flat" onClick={()=>void modify({action:'label',id:r.id,name:r.name,starred:!r.starred})}>
            <Star size={15} fill={r.starred?'currentColor':'none'}/></button>
          <span className="fill cut">{revisionName(r)}</span><small>{number(countChars(r.body))} 字</small>
          <button className="flat" disabled={busy} onClick={()=>{
            const name=window.prompt('版本名称（留空恢复默认）',r.name);
            if(name!==null)void modify({action:'label',id:r.id,name,starred:!!r.starred});
          }}>命名</button>
          <button onClick={()=>void choose(r.id,'A')}>放入 A</button><button onClick={()=>void choose(r.id,'B')}>放入 B</button>
        </div>)}
      </div>
      {(error||query.isError||logs.isError)&&<div className="error">{error||'部分历史记录暂时无法读取。'}</div>}
      {changed&&<div className="warn">正文已更新。请重新打开对比后再恢复。</div>}
    </div>
    <footer className="nk-row between">
      <div className="nk-row"><input placeholder="为新版本命名" maxLength={100} value={label} onChange={e=>setLabel(e.target.value)}/>
        <button disabled={busy||!right.text.trim()} onClick={()=>void modify({action:'branch',name:label,body:right.text})}><Save size={14}/>另存 B 稿</button>
      </div>
      {version?<div className="nk-row">
        {a.id!=='now'||a.text!==initial.body?<button onClick={()=>void choose('now','A')}>用当前正文作 A</button>:null}
        <button className="ink" disabled={!editable||busy||!saved||a.id!=='now'||a.text!==initial.body||saved.body===initial.body}
          onClick={()=>{if(saved&&window.confirm(`将当前正文替换为版本 ${saved.revNo}。恢复前自动保留快照，继续吗？`))
            void modify({action:'restore',id:saved.id,source:initial.body,version});}}><RotateCcw size={14}/>恢复 B 稿</button>
      </div>:<small>本章只读，可对比和另存。</small>}
    </footer>
  </Modal>;
}

