import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState, type Dispatch, type SetStateAction } from 'react';
import { ArrowRight, BrainCircuit, Check, Copy, Download, Loader2, Sparkles } from 'lucide-react';
import { safeName, textRoles, usageFor, type Doc, type LabTab, type ModelOption, type Run, type LabEntry, type TextRole } from '../../shared/lab';
import type { Manuscript } from '../../shared/studio';
import { api, apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';
import { Modal, message, number, uid } from '../studio/common';

export type LabProps={bookId:string;data:Manuscript;seq:number;seed:string;open:(tool:LabTab,seed?:string)=>void};
export const labUrl=(id:string,s:string)=>'/api/lab/'+encodeURIComponent(id)+'/'+s;
export const demo=()=>Boolean(window.__STANDALONE_HTML__);
export function download(name:string,body:string|Uint8Array|Blob,type='text/plain;charset=utf-8'){
  const blob=body instanceof Blob?body:new Blob([typeof body==='string'?body:new Uint8Array(body)],{type});
  const a=document.createElement('a'),url=URL.createObjectURL(blob);
  a.href=url;a.download=name.replace(/[\\/:*?"<>|]/g,'_');a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
}
export function saveJson(name:string,value:unknown){download(safeName(name)+'.json',JSON.stringify(value,null,2),'application/json');}
export function Clipboard({text,label='复制'}:{text:string;label?:string}){
  const toast=useUiStore(s=>s.pushToast);
  return <button disabled={!text} onClick={async()=>{
    try{await navigator.clipboard.writeText(text);toast('已复制到剪贴板。','ok');}
    catch{toast('无法访问剪贴板，请手动选取。','error');}
  }}><Copy size={14}/>{label}</button>;
}
export function useShelf(){
  return useQuery({queryKey:['books'],queryFn:api.listBooks,staleTime:0});
}

// 按书与工具共享一个写入队列。快速切换页面时也会等上次写入完成，不把旧稿当成最新版本。
class Sheet<T>{
  value:T;
  ready=false;
  saving=false;
  dirty=false;
  error='';
  rev=0;
  timer?:number;
  pending?:Promise<boolean>;
  loading?:Promise<void>;
  listeners=new Set<()=>void>();
  url:string;
  start:T;
  constructor(url:string,value:T){this.url=url;this.start=value;this.value=value;}
  emit(){for(const f of this.listeners)f();}
  async read(){
    if(this.loading)return this.loading;
    this.loading=(async()=>{
      try{
        const doc=await apiFetch<Doc>(this.url);
        if(!this.dirty){
          this.value=doc.rev?JSON.parse(doc.raw) as T:this.start;
          this.rev=doc.rev;this.ready=true;this.error='';
        }
      }catch(e){this.error=message(e);}
      finally{this.loading=undefined;this.emit();}
    })();return this.loading;
  }
  update:Dispatch<SetStateAction<T>>=(v)=>{
    if(!this.ready)return;
    this.value=typeof v==='function'?(v as (current:T)=>T)(this.value):v;
    this.dirty=true;this.emit();window.clearTimeout(this.timer);
    this.timer=window.setTimeout(()=>{void this.flush();},400);
  };
  flush=async():Promise<boolean>=>{
    window.clearTimeout(this.timer);
    if(this.pending)return this.pending;
    if(!this.dirty)return this.ready;
    this.pending=(async()=>{
      this.saving=true;this.emit();
      try{
        while(this.dirty){
          const writing=this.value;
          const result=await apiFetch<{rev:number}>(this.url,{method:'PUT',body:JSON.stringify({rev:this.rev,raw:JSON.stringify(writing)})});
          this.rev=result.rev;this.error='';this.dirty=this.value!==writing;
        }return true;
      }catch(e){this.error=message(e);useUiStore.getState().pushToast('未保存。'+this.error,'error');return false;}
      finally{this.saving=false;this.pending=undefined;this.emit();}
    })();return this.pending;
  };
  reload=async()=>{
    if(this.pending||this.loading)return;
    if(this.dirty&&!window.confirm('重新载入将舍弃此窗口还未保存的内容。已下载副本并确认重新载入吗？'))return;
    this.dirty=false;this.ready=false;this.emit();await this.read();
  };
}
const books=new Map<string,Sheet<unknown>>();
if(typeof window!=='undefined')window.addEventListener('beforeunload',e=>{
  if([...books.values()].some(x=>x.dirty||x.saving)){e.preventDefault();e.returnValue=true;}
});
export async function flushLab(){
  return (await Promise.all([...books.values()].filter(x=>x.dirty||x.saving).map(x=>x.flush()))).every(Boolean);
}
export function useNotebook<T>(bookId:string,key:string,initial:T){
  const url=labUrl(bookId,'docs/'+key);
  const doc=useMemo(()=>{
    if(!books.has(url))books.set(url,new Sheet(url,initial) as Sheet<unknown>);
    return books.get(url) as Sheet<T>;
  },[url]);
  const [,update]=useState(0);
  useEffect(()=>{
    const rerender=()=>update(t=>t+1);
    const first=!doc.listeners.size;
    doc.listeners.add(rerender);
    if(first&&!doc.dirty&&!doc.pending)void doc.read();
    else rerender();
    return ()=>{doc.listeners.delete(rerender);if(doc.dirty)void doc.flush();};
  },[doc]);
  return {value:doc.value,set:doc.update,ready:doc.ready,saving:doc.saving,dirty:doc.dirty,error:doc.error,save:doc.flush,reload:doc.reload};
}
type SaveProps=Pick<ReturnType<typeof useNotebook<unknown>>,'ready'|'saving'|'error'|'dirty'|'save'|'value'|'reload'>;
export function SaveState({doc}:{doc:SaveProps}){
  return doc.error?<div role="alert" className="nk-row error">{doc.error}
    <button onClick={()=>saveJson('未保存副本',doc.value)}>下载本地副本</button>
    <button onClick={()=>void doc.reload()}>重新载入</button></div>:
    <button type="button" className="flat" disabled={!doc.ready||doc.saving||!doc.dirty}
      onClick={()=>void doc.save()}>{!doc.ready?'正在读取…':doc.saving?'正在保存…':doc.dirty?'立即保存':<><Check size={13}/>已存本机</>}</button>;
}

export function useModels(){
  const query=useQuery({queryKey:['lab-models'],queryFn:()=>apiFetch<{items:ModelOption[]}>('/api/lab/models'),staleTime:0});
  return {models:query.data?.items??[],pending:query.isPending,error:query.error,refresh:query.refetch};
}
export function ModelPicker({models,role,select,disabled=false}:{models:ModelOption[];role:TextRole;select:(v:TextRole)=>void;disabled?:boolean}){
  return <select aria-label="本次模型" value={role} onChange={e=>select(e.target.value as TextRole)} disabled={disabled}>
    {!models.some(m=>m.role===role)&&<option disabled value={role}>{textRoles[role]} · 未配置</option>}
    {models.map(m=><option key={m.role} value={m.role}>{textRoles[m.role]} · {m.model} · {m.provider}</option>)}</select>;
}
export function Estimate({model,text}:{model?:ModelOption;text:string}){
  const navigate=useUiStore(s=>s.navigate);
  if(!model)return <div className="warn">当前角色没有可用模型，请选择已配置的角色。
    {!demo()&&<button type="button" onClick={()=>navigate({page:'settings',tab:'providers'})}>连接模型</button>}</div>;
  const use=usageFor(text,model);
  return <div className={use.over?'warn':'lab-estimate'}>
    {demo()?'离线版只演示流程，使用示例回复，不发送材料。':
      <>接收方　{model.provider} · {model.host}　输入约 {number(use.input)} token　单次输出上限 {number(use.output)}
      {use.cost!==null?'　按输出上限估算 '+use.cost.toFixed(4)+'（依服务商计价单位）':'　单价未配置'}
      {use.over?'　超出上下文长度，请删减材料。':'　自动补全和重试可能产生额外用量。'}</>}
  </div>;
}
export async function runTask(bookId:string,task:Run,signal?:AbortSignal){
  const result=await apiFetch<LabEntry>(labUrl(bookId,'run'),{method:'POST',body:JSON.stringify(task),signal});
  if(result.state!=='ready')throw new Error(result.state==='running'?'本次调用仍在进行，请从历史查看。':result.answer);
  return result.answer;
}
export function TaskButton({bookId,title,prompt,onResult,label='AI 辅助',disabled=false,chapterId,role='writer'}:{
  bookId:string;title:string;prompt:string;onResult:(text:string)=>void;label?:string;disabled?:boolean;chapterId?:string;role?:TextRole;
}){
  const [show,setShow]=useState(false);
  return <><button disabled={disabled||!prompt.trim()} onClick={()=>setShow(true)}><Sparkles size={14}/>{label}</button>
    {show&&<TaskDialog bookId={bookId} title={title} prompt={prompt} role={role} chapterId={chapterId} close={()=>setShow(false)}
      apply={text=>{onResult(text);setShow(false);}}/>}</>;
}
function TaskDialog({bookId,title,prompt,role,close,apply,chapterId}:{
  bookId:string;title:string;prompt:string;role:TextRole;close:()=>void;apply:(text:string)=>void;chapterId?:string;
}){
  const [input,edit]=useState(prompt),[out,write]=useState(''),[modelRole,choose]=useState(role);
  const [controller,start]=useState<AbortController|null>(null),[error,issue]=useState('');
  const {models,pending,error:loadError,refresh}=useModels(),model=models.find(m=>m.role===modelRole);
  const qc=useQueryClient();
  const run=async()=>{
    if(!model||controller)return;
    const ac=new AbortController();start(ac);issue('');
    try{write(await runTask(bookId,{title,prompt:input,role:modelRole,expected:model.identity,chapterId,key:uid()},ac.signal));}
    catch(e){issue(ac.signal.aborted?'已停止等候。请核对历史记录和服务商用量。':message(e));}
    finally{start(null);void qc.invalidateQueries({queryKey:['lab-history',bookId]});}
  };
  return <Modal title={title} close={close} busy={!!controller}>
    <div className="nk-body nk-stack">
      <div className="nk-row between"><ModelPicker models={models} select={choose} role={modelRole} disabled={!!controller||!!out}/>
        <small>{out?'已存入工具历史，只在选用后带回。':'仅对本次生效，输入与回复保存在本机。'}</small></div>
      {!out?<><label>本次发送内容<textarea aria-label="本次发送内容" value={input} disabled={!!controller}
        onChange={e=>edit(e.target.value)} rows={12}/></label>{loadError?<div className="error" role="alert">
          模型列表读取失败。{message(loadError)} <button type="button" onClick={()=>void refresh()}>重新读取</button>
        </div>:!pending&&<Estimate model={model} text={input}/>}</>:
        <label>候选结果<textarea aria-label="工具候选结果" rows={12} value={out} onChange={e=>write(e.target.value)}/></label>}
      {error&&<p className="error">{error}</p>}
    </div>
    <footer className="nk-row between">
      {controller?<><small><Loader2 className="animate-spin inline" size={14}/> 正在生成…</small><button onClick={()=>controller.abort()}>停止</button></>:
        out?<><Clipboard text={out}/><button className="ink" disabled={!out.trim()} onClick={()=>apply(out)}>使用候选<ArrowRight size={14}/></button></>:
          <><button onClick={close}>取消</button><button className="ink" disabled={!!loadError||!model||!input.trim()||usageFor(input,model).over}
            onClick={()=>void run()}><BrainCircuit size={15}/>{demo()?'运行离线示例':'确认发送'}</button></>}
    </footer>
  </Modal>;
}
export function useFile(){
  const toast=useUiStore(s=>s.pushToast);
  return useCallback(async(fn:()=>Promise<void>)=>{try{await fn();}catch(e){toast(message(e),'error');}},[toast]);
}
export function TextDownload({name,text}:{name:string;text:string}){
  return <button disabled={!text} onClick={()=>download(safeName(name)+'.txt',text)}><Download size={14}/>导出 TXT</button>;
}

