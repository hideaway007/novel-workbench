import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { emptyMemo, textRoles, type LabBook } from '../../shared/lab';
import type { AssistInput } from '../../shared/writing-assist';
import { apiFetch } from '../api/client';
import { PreferenceExamples } from '../components/PreferenceExamples';
import { ModelPicker, labUrl, useModels, useNotebook } from './kit';

type Preference={id:string;status:string;rule:string;supportChapters?:number[];examples?:unknown[]};
type Props={bookId:string;input:AssistInput;onChange:(updates:Partial<AssistInput>)=>void};
export function SessionChoices({bookId,input,onChange}:Props){
  const {models}=useModels(),role=input.modelRole??'writer',selected=models.find(x=>x.role===role);
  const [expanded,toggle]=useState(false);
  const settings=useQuery({queryKey:['lab-book',bookId],queryFn:()=>apiFetch<LabBook>(labUrl(bookId,'info'))});
  const preferences=useQuery({queryKey:['session-preferences',bookId],queryFn:()=>apiFetch<{preferences:Preference[]}>('/api/books/'+bookId+'/preferences'),
    enabled:expanded,staleTime:0});
  const current=preferences.data?.preferences.filter(r=>r.status==='active')??[];
  const muted=input.mute??[],temporaryStyle=input.style?.trim(),style=temporaryStyle||settings.data?.style;
  return <details className="wa-block" onToggle={e=>toggle(e.currentTarget.open)}>
    <summary>本次模型与文风 · {textRoles[role]}{muted.length?' · 静音 '+muted.length+' 条':''}
      {style&&<small className="block truncate max-w-[300px]">{temporaryStyle?'临时文风':'本书文风'}　{style}</small>}</summary>
    {expanded&&<div className="wa-stack">
      <div className="wa-row"><ModelPicker models={models} role={role} select={r=>onChange({modelRole:r,modelName:''})}/></div>
      <small>服务商　{selected?.provider??'未设置'} · {selected?.host}　仅借用所选模型配置，本次仍执行写手任务。</small>
      <label>临时指定同服务商的模型<input className="wide" value={input.modelName??''} maxLength={200}
        placeholder={selected?.model??'使用默认模型'} onChange={e=>onChange({modelName:e.target.value})}/></label>
      <label>本次文风<textarea rows={3} value={input.style??''} maxLength={3000} placeholder={settings.data?.style||'留空沿用本书文风'} onChange={e=>onChange({style:e.target.value})}/></label>
      {temporaryStyle&&<small>本次不引用本书文风说明和收藏样例。清空上方文字即可恢复，写作习惯仍可单独勾选。</small>}
      <strong>本次参考的写作习惯</strong>
      {current.map(r=><div key={r.id} className="wa-rule">
        <label><input type="checkbox" checked={!muted.includes(r.id)} onChange={e=>onChange({mute:e.target.checked?muted.filter(k=>k!==r.id):[...muted,r.id]})}/> {r.rule}</label>
        <small className="block">{r.supportChapters?.length?'来自第 '+r.supportChapters.join('、')+' 章改稿':'手动或已确认偏好'}</small>
        <PreferenceExamples samples={r.examples}/>
      </div>)}
      {!current.length&&<small>暂无生效的偏好。</small>}
      <button onClick={()=>onChange({modelName:'',modelRole:'writer',style:'',mute:[]})}>恢复默认模型和文风</button>
    </div>}
  </details>;
}
export function GlobalRefs({input,onChange}:Props){
  const memo=useNotebook('global','notes',emptyMemo),ids=input.memoIds??[];
  const [q,search]=useState('');
  return <details className="wa-block"><summary>全局笔记 · 已选 {ids.length} 条</summary>
    <div className="wa-stack">
      <small>仅用于本次，不会跟随固定引用或任务模板。</small>
      <input type="search" value={q} onChange={e=>search(e.target.value)} placeholder="搜索笔记或目录"/>
      {memo.value.items.filter(x=>(x.folder+x.name+x.body).includes(q)).map(x=><label key={x.id} className="wa-rule">
        <input type="checkbox" disabled={!!memo.error||memo.dirty} checked={ids.includes(x.id)} onChange={e=>onChange({memoIds:e.target.checked?[...ids,x.id]:ids.filter(k=>k!==x.id)})}/>
        {x.folder&&' '+x.folder+' · '}{x.name}<small className="block">{x.body.slice(0,80)}</small></label>)}
      {!memo.value.items.length&&<small>可以在创作中心的全局笔记中整理素材。</small>}
      {!!ids.length&&<button onClick={()=>onChange({memoIds:[]})}>取消笔记引用</button>}
    </div></details>;
}

