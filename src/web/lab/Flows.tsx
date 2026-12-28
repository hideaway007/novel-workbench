import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { FileUp, Pencil, Play, Plus, RotateCcw, Wand2 } from 'lucide-react';
import { emptyMemo, safeName, textRoles, usageFor } from '../../shared/lab';
import { buildStep, checkFlow, exampleFlows, fillTemplate, flowSchema, inputsAt, newFlow, type Flow, type FlowRun } from '../../shared/flows';
import type { AssistCatalog } from '../../shared/writing-assist';
import { withNumber } from '../../shared/studio';
import { apiFetch,formatLocalTime } from '../api/client';
import { useUiStore } from '../store/ui';
import { message, number, uid, useAssets } from '../studio/common';
import { asValues, FlowEditor, initialFields, Inputs, Markdown } from './FlowEditor';
import { Clipboard, demo, download, Estimate, runTask, saveJson, SaveState, useModels, useNotebook, type LabProps } from './kit';
import { Transfer } from './Transfer';

export function Flows({bookId,seq,seed,data,open}:LabProps){
  const store=useNotebook<Flow[]>('global','flow-library',[]),runs=useNotebook<FlowRun[]>(bookId,'flow-runs',[]);
  const memo=useNotebook('global','notes',emptyMemo),toast=useUiStore(s=>s.pushToast);
  const [tab,show]=useState<'use'|'edit'|'history'>('use'),[spec,edit]=useState<Flow|null>(null);
  const [selected,choose]=useState(''),[runId,view]=useState(''),[chapterId,chooseChapter]=useState('');
  const [q,find]=useState(''),[error,issue]=useState(''),[fields,change]=useState<Record<string,string>|null>(null);
  const [copy,copyMode]=useState(false);
  const all=[...store.value,...exampleFlows],matches=all.filter(f=>(f.title+f.desc).includes(q));
  const current=all.find(s=>s.id===selected)??all[0]!;
  const run=runs.value.find(x=>x.id===runId)??runs.value[0];
  const row=data.rows.find(x=>x.id===chapterId)??data.rows.find(x=>x.seq===seq)??data.rows[0];
  const assets=useAssets(bookId,row?.id??'');
  const catalog=useQuery({queryKey:['assist-catalog',row?.id],enabled:!!row,
    queryFn:()=>apiFetch<AssistCatalog>('/api/chapters/'+row!.id+'/assist/catalog')});
  const parts=catalog.data;
  const options={
    note:[...memo.value.items.map(n=>({id:n.id,label:'全局 · '+n.name,text:n.body})),...parts?.notes.map(n=>({id:n.id,label:'本书 · '+n.body.slice(0,38),text:n.body}))??[]],
    chapter:(parts?.chapters??[]).map(c=>({id:c.id,label:withNumber(c.seq,c.title),text:data.rows.find(r=>r.id===c.id&&r.status==='committed'&&r.seq<row!.seq)?.body??''})),
    role:(parts?.entities??[]).filter(e=>e.type==='character').map(e=>({id:e.id,label:e.name,text:e.name+'　'+e.description})),
    card:assets.items.filter(a=>a.kind==='card').map(a=>({id:a.id,label:a.name,text:a.value.body})),
    entry:[...(parts?.entities??[]).filter(e=>e.type!=='character').map(e=>({id:e.id,label:e.name,text:e.name+'　'+e.description})),
      ...assets.items.filter(a=>a.kind==='entry'&&!a.value.purpose).map(a=>({id:a.id,label:'私人 · '+a.name,text:a.name+'　'+a.value.body}))],
  };
  const prompts=assets.items.filter(a=>a.kind==='template').map(a=>({id:a.id,name:a.name,text:[a.value.body,a.value.constraint,a.value.format].filter(Boolean).join('\n')}));
  const activeValues=fields??initialFields(current,seed);
  const form=asValues(current.fields,activeValues,options),problem=checkFlow(current)||form.error;
  function select(id:string){choose(id);change(null);issue('');show('use');}
  function design(base:Flow,makeCopy=false){copyMode(makeCopy);edit(makeCopy?{...base,id:uid(),title:base.title+' · 副本'}:base);show('edit');issue('');}
  async function save(flow:Flow){
    if(!store.ready||store.error){issue('工作流列表未就绪。');return;}
    store.set(v=>[flow,...v.filter(x=>x.id!==flow.id)]);
    if(await store.save()){toast('工作流已存入个人库。','ok');select(flow.id);edit(null);}
  }
  async function loadFile(file:File){
    try{
      if(file.size>2000000)throw new Error('工作流文件过大。');
      const entry=flowSchema.parse(JSON.parse(await file.text()));
      const err=checkFlow(entry);if(err)throw new Error(err);
      design(entry,true);
    }catch{issue('工作流文件格式、变量或版本不正确。');}
  }
  async function launch(){
    if(problem||!runs.ready)return;
    const item:FlowRun={id:uid(),created:new Date().toISOString(),chapterId:row?.id,chapterSeq:row?.seq,spec:current,
      fields:form.values,results:[],final:''};
    runs.set(v=>[item,...v]);if(!await runs.save())return;
    view(item.id);show('history');issue('');
  }
  function discard(id:string){
    if(window.confirm('移除这次工作流的输入和输出？已另存和转入作品的内容不变。')){
      runs.set(v=>v.filter(x=>x.id!==id));view('');
    }
  }
  const canEdit=store.value.some(x=>x.id===current.id);
  return <div className="nk-stack">
    <div className="nk-row between">
      {tab!=='edit'?<div className="nk-row">
        <div className="nk-tabs"><button aria-pressed={tab==='use'} onClick={()=>show('use')}>我的工作流</button>
          <button aria-pressed={tab==='history'} onClick={()=>show('history')}>运行历史 · {runs.value.length}</button></div>
        <button className="ink" disabled={!store.ready} onClick={()=>design(newFlow(uid()))}><Plus size={14}/>新建工作流</button>
        <label className="nk-link"><FileUp size={14}/>导入 JSON<input type="file" hidden accept=".json" onChange={e=>{const file=e.target.files?.[0];if(file)void loadFile(file);e.target.value='';}}/></label>
      </div>:<h2>{copy?'复制并编辑':'编辑工作流'}</h2>}
      <SaveState doc={tab==='history'?runs:store}/>
    </div>
    {row&&tab!=='history'&&<div className="nk-row"><label>材料视角　<select value={row.id} aria-label="工作流所在章" onChange={e=>{chooseChapter(e.target.value);change(null);}}>
      {data.rows.map(c=><option key={c.id} value={c.id}>{withNumber(c.seq,c.title)}</option>)}</select></label>
      <small>可选本章以前的已入库正文和写手可见设定。只发送下方明确选取的材料。</small></div>}
    {error&&<p className="error">{error}</p>}
    {tab==='edit'&&spec?<FlowEditor base={spec} close={()=>show('use')} save={v=>void save(v)} options={options} prompts={prompts}/>:
    tab==='use'?<div className="lab-rail">
      <aside className="nk-stack lab-list">
        <input type="search" value={q} onChange={e=>find(e.target.value)} placeholder="搜索工作流"/>
        {matches.map(f=><button key={f.id} className="item" aria-pressed={f===current} onClick={()=>select(f.id)}>
          <b>{f.title}</b><small>{f.steps.length} 步 · {f.auto?'连续':'分步'} · {exampleFlows.includes(f)?'示例':'我的'}</small></button>)}
        <button className="flat" onClick={()=>open('market')}>在灵感广场发现模板</button>
      </aside>
      <div className="nk-box">
        <div className="nk-row between"><h2>{current.title}</h2><div className="nk-row compact">
          <button onClick={()=>design(current,!canEdit)}><Pencil size={13}/>{canEdit?'编辑':'复制编辑'}</button>
          {canEdit&&<button onClick={()=>design(current,true)}>复制</button>}
          <button onClick={()=>saveJson(current.title,current)}>导出 JSON</button>
          {canEdit&&<button className="flat danger" onClick={()=>{
            if(window.confirm('删除此工作流？历史记录仍可查看。')){store.set(v=>v.filter(x=>x!==current));select('');}
          }}>删除</button>}
        </div></div>
        <p>{current.desc}</p>
        <div className="nk-row">{current.steps.map((s,i)=><span key={s.out} className="lab-pill">{i+1}　{s.label} · {s.local?'本地':textRoles[s.role]}{s.pause?' · 停':''}</span>)}</div>
        <Inputs fields={current.fields} options={options} values={activeValues} change={change}/>
        <div className="nk-row between"><small>{problem||'先建立运行副本，核对每个步骤和引用。此处不会自动调用模型。'}</small>
          <button className="ink" disabled={!runs.ready||!!problem||!!runs.error} onClick={()=>void launch()}><Play size={14}/>进入运行预览</button></div>
      </div>
    </div>:!run?<section className="nk-box lab-empty">选择工作流，填完表单后即可保存第一次运行。</section>:
    <div className="lab-rail">
      <div className="nk-stack lab-list">{runs.value.map(r=><button key={r.id} className="item" aria-pressed={r.id===run.id} onClick={()=>view(r.id)}>
        <b>{r.spec.title}</b><small>{r.results.length} / {r.spec.steps.length} 步 · {formatLocalTime(r.created)}</small></button>)}</div>
      <Execute key={run.id} run={run} bookId={bookId} discard={()=>discard(run.id)} update={async next=>{
        runs.set(v=>v.map(r=>r.id===next.id?next:r));return runs.save();
      }}/>
    </div>}
  </div>;
}

function Execute({run,bookId,update,discard}:{run:FlowRun;bookId:string;update:(r:FlowRun)=>Promise<boolean>;discard:()=>void}){
  const [auto,setAuto]=useState(run.spec.auto),[busy,waiting]=useState(false),[issue,error]=useState('');
  const [stopping,stop]=useState(false),[changes,revise]=useState<Record<number,string>>({});
  const halt=useRef(false);
  useEffect(()=>{halt.current=false;return()=>{halt.current=true;};},[]);
  const {models}=useModels(),qc=useQueryClient();
  const {spec,results}=run;
  const n=results.length,next=spec.steps[n],prompt=next?buildStep(run,n):'';
  const selected=next&&models.find(m=>m.role===next.role);
  const remaining=spec.steps.slice(n);
  const plan=auto?remaining.slice(0,remaining.findIndex(s=>s.pause)<0?undefined:remaining.findIndex(s=>s.pause)+1):remaining.slice(0,1);
  const calls=plan.filter(s=>!s.local),missing=calls.some(s=>!models.some(m=>m.role===s.role));
  const raw=Object.keys(changes).length>0;
  async function go(){
    if(busy||raw||missing)return;
    if(auto&&calls.length&& !demo()&&!window.confirm('将依次执行 '+plan.length+' 步，其中 '+calls.length+' 步调用模型。后续步骤会收到上一步结果，实际用量随生成长度变化。继续吗？'))return;
    halt.current=false;waiting(true);stop(false);error('');
    let copy=run;
    try{
      for(const step of plan){
        if(halt.current)break;
        const request=buildStep(copy,copy.results.length);
        if(!request.trim())throw new Error('步骤输入为空，请补充表单内容。');
        if(request.length>700000)throw new Error('步骤输入太长，请拆分章节或缩短前一步输出。');
        const model=models.find(m=>m.role===step.role);
        if(!step.local&&(!model||usageFor(request,model).over))throw new Error('当前步骤没有可用模型或超出上下文，已保留之前的结果。');
        const answer=step.local?request:await runTask(bookId,{key:uid(),title:(spec.title+' · '+step.label).slice(0,178),
          prompt:request,expected:model!.identity,role:step.role,chapterId:copy.chapterId});
        copy={...copy,results:[...copy.results,answer],failure:undefined};
        if(copy.results.length===spec.steps.length)copy.final=fillTemplate(spec.layout,inputsAt(copy,copy.results.length));
        if(!await update(copy))throw new Error('写入失败，已中止后续步骤。使用工具历史可找回模型结果。');
      }
    }catch(e){error(message(e));}
    finally{waiting(false);stop(false);void qc.invalidateQueries({queryKey:['lab-history',bookId]});}
  }
  async function restart(i:number,keep:boolean){
    if(busy)return;
    if((!keep||i<results.length-1)&&!window.confirm('本次运行的后续结果将清空。已发送过的请求仍保留在工具历史，继续吗？'))return;
    const values=results.slice(0,i);if(keep)values.push(changes[i]!);
    const updated={...run,results:values,final:''};
    if(values.length===spec.steps.length)updated.final=fillTemplate(spec.layout,inputsAt(updated,values.length));
    if(await update(updated))revise({});
  }
  return <section className="nk-stack">
    <div className="nk-box">
      <div className="nk-row between"><h2>{spec.title}</h2><span>{run.chapterSeq?'第 '+run.chapterSeq+' 章 · ':''}完成 {n} / {spec.steps.length} 步</span></div>
      <details><summary>输入、步骤与引用</summary>
        {spec.fields.map(f=><div key={f.name}><b>{f.label}</b><p className="lab-preview">{run.fields[f.name]}</p></div>)}
        {spec.steps.map((s,i)=><div key={s.out} className="rule"><b>{i+1} · {s.label}　{s.local?'本地':textRoles[s.role]+' · '+(models.find(m=>m.role===s.role)?.model??'未设置')}</b>
          <p className="lab-text">{s.prompt}</p><small>附带 {s.refs.join('、')||'无'}　输出 @{s.out}</small></div>)}
      </details>
      {results.map((r,i)=><details key={i} className="rule" open={i===n-1&&!auto}>
        <summary>完成 · {spec.steps[i]!.label}　@{spec.steps[i]!.out}</summary>
        <textarea aria-label={'校对步骤 '+(i+1)} rows={5} value={changes[i]??r} disabled={busy||raw&&!Object.hasOwn(changes,i)} onChange={e=>revise({[i]:e.target.value})}/>
        <div className="nk-row">{Object.hasOwn(changes,i)?<>
          <button disabled={!changes[i]?.trim()} onClick={()=>void restart(i,true)}>保存校对</button><button onClick={()=>revise({})}>取消修改</button></>:
          <button disabled={busy||raw} onClick={()=>void restart(i,false)}><RotateCcw size={13}/>从此步重新开始</button>}
          <Transfer bookId={bookId} seq={run.chapterSeq} body={r} title={spec.steps[i]!.label}/></div>
      </details>)}
      {next?<><div className="rule"><h3>第 {n+1} 步 · {next.label}</h3><div className="lab-preview">{prompt}</div></div>
        {!next.local&&<Estimate model={selected} text={prompt}/>}
        <div className="nk-row between">
          <label><input type="checkbox" disabled={busy} checked={auto} onChange={e=>setAuto(e.target.checked)}/> 连续执行到停点</label>
          <small>本次 {plan.length} 步 · {calls.length} 次模型任务 · 当前输入 {number(prompt.length)} 字符</small>
          {busy?<button disabled={stopping} onClick={()=>{halt.current=true;stop(true);}}>{stopping?'将暂停':'本步完成后暂停'}</button>:
            <button className="ink" disabled={raw||missing||!prompt.trim()} onClick={()=>void go()}><Wand2 size={14}/>{auto?'执行到停点':'执行本步'}</button>}
        </div>
        {missing&&<p className="warn">步骤所需模型尚未配置。可回设置配置后从本记录继续。</p>}
      </>:<><h3>最终排版</h3><div className="lab-preview"><Markdown body={run.final}/></div>
        <div className="nk-row"><Clipboard text={run.final}/><button onClick={()=>download(safeName(spec.title)+'.md',run.final)}>导出 Markdown</button>
          <Transfer body={run.final} title={spec.title} bookId={bookId} seq={run.chapterSeq}/></div></>}
      {issue&&<div className="error">{issue}</div>}
      <div className="nk-row between"><small>离开页面时在当前步骤后停下，回到运行历史继续。</small><button disabled={busy} className="danger flat" onClick={discard}>移除运行记录</button></div>
    </div>
  </section>;
}

