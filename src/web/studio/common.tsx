import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';
import { apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';
import type { Asset, AssetInput, Manuscript } from '../../shared/studio';

export const message=(e:unknown)=>e instanceof Error?e.message:'操作未完成，请稍后重试。';
export const post=<T,>(url:string,body:unknown)=>apiFetch<T>(url,{method:'POST',body:JSON.stringify(body)});
export function Modal({title,close,children,size='',busy=false}:{title:string;close:()=>void;children:ReactNode;size?:string;busy?:boolean}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const el=ref.current;el?.showModal();return()=>el?.close();},[]);
  return <dialog ref={ref} onCancel={e=>{e.preventDefault();if(!busy)close();}} onKeyDown={e=>e.stopPropagation()}
    className={`nk nk-modal ${size}`} aria-label={title}>
    <header className="nk-row between"><h2>{title}</h2><button type="button" className="flat" aria-label="关闭窗口" disabled={busy} onClick={close}><X size={18}/></button></header>
    {children}
  </dialog>;
}
export function useManuscript(bookId:string,enabled=true){
  return useQuery({queryKey:['manuscript',bookId],queryFn:()=>apiFetch<Manuscript>(`/api/books/${bookId}/manuscript`),enabled,staleTime:0});
}
export function useAssets(bookId:string,chapterId:string){
  const base=`/api/books/${bookId}/assets`;
  const qc=useQueryClient(),toast=useUiStore(s=>s.pushToast);
  const query=useQuery({queryKey:['author-assets',bookId,chapterId],enabled:!!chapterId&&!!bookId,
    queryFn:()=>apiFetch<{items:Asset[]}>(base+'?chapter='+encodeURIComponent(chapterId)),staleTime:15000});
  async function change(op:()=>Promise<unknown>){
    try{await op();await qc.invalidateQueries({queryKey:['author-assets',bookId]});return true;}
    catch(e){toast(message(e),'error');return false;}
  }
  return {items:query.data?.items??[],loaded:query.isSuccess,error:query.isError,
    save:(input:AssetInput)=>change(()=>post(base,input)),
    remove:(id:string)=>change(()=>apiFetch(base+'/'+id,{method:'DELETE'}))};
}
export type Assets=ReturnType<typeof useAssets>;
export const number=(n:number)=>n.toLocaleString('zh-CN');
export const uid=()=>typeof crypto!=='undefined'&&crypto.randomUUID?crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);
export const statusText:Record<string,string>={planned:'待写',outline_ready:'构思中',outline_confirmed:'已选细纲',
  questions_pending:'待回答',ready_to_write:'待起草',in_review:'草稿',finalized:'已定稿',facts_review:'待入库',committed:'已入库'};
export const badge=(label:string,color?:string)=><span data-tone={color??''} className="nk-badge">{label}</span>;

