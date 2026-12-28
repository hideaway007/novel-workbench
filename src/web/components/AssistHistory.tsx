import { useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Star } from 'lucide-react';
import { useState } from 'react';
import { assistLabels, costLabel, type AssistList, type AssistRecord } from '../../shared/writing-assist';
import { apiFetch } from '../api/client';

export function AssistHistory({bookId,chapterId,open,compare,canCompare}:{
  bookId:string;chapterId:string;open:(r:AssistRecord)=>void;compare:(r:AssistRecord)=>void;canCompare:boolean;
}){
  const [only,setOnly]=useState(true),[favorite,setFavorite]=useState(false);
  const [mode,setMode]=useState(''),[q,setQ]=useState(''),[offset,setOffset]=useState(0);
  const [error,setError]=useState(''),[opening,setOpening]=useState(false);
  const params=new URLSearchParams({chapter:only?chapterId:'',mode,q,offset:String(offset),favorite:favorite?'1':'0'});
  const base=`/api/books/${encodeURIComponent(bookId)}/assists`;
  const {data,isFetching,isError}=useQuery({queryKey:['assist-history',bookId,params.toString()],
    queryFn:()=>apiFetch<AssistList>(`${base}?${params}`),
    refetchInterval:q=>q.state.data?.rows?.some(r=>['running','queued'].includes(r.status))?1500:false,
  });
  async function view(id:string,asCompare=false){
    setOpening(true);setError('');
    try{
      const row=await apiFetch<AssistRecord>(`${base}/${id}`);
      if(asCompare)compare(row);else open(row);
    }catch(e){setError(e instanceof Error?e.message:'记录读取失败');}
    finally{setOpening(false);}
  }
  return <div className="wa-stack">
    <input type="search" aria-label="搜索生成历史" value={q} placeholder="搜索原要求、结果或微调内容" onChange={e=>{setQ(e.target.value);setOffset(0);}}/>
    <div className="wa-row">
      <select value={only?'chapter':'book'} aria-label="历史记录范围" onChange={e=>{setOnly(e.target.value==='chapter');setOffset(0);}}>
        <option value="chapter">本章</option><option value="book">全书</option>
      </select>
      <select aria-label="筛选任务" value={mode} onChange={e=>{setMode(e.target.value);setOffset(0);}}>
        <option value="">全部任务</option>{Object.entries(assistLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </select>
      <button aria-pressed={favorite} onClick={()=>{setFavorite(!favorite);setOffset(0);}}><Star size={13}/>收藏</button>
    </div>
    <small>共 {data?.total??0} 条 · 多稿共用同一任务用量</small>
    {(error||isError)&&<p className="wa-warn">{error||'暂时无法读取生成历史。'}</p>}
    {!data?.rows?.length&&<p className="wa-empty">{isFetching?'正在读取…':'暂无匹配的生成记录。'}</p>}
    {data?.rows?.map(row=><div key={row.id} className="wa-block">
      <div className="wa-row spread"><strong>{row.favorite?'★ ':''}第 {row.seq} 章 · {assistLabels[row.mode]}</strong>
        <small>{new Date(row.createdAt).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</small></div>
      <p className="wa-quiet">{row.instruction.slice(0,100)||'按当前材料生成'}</p>
      <p className="wa-excerpt">{row.excerpt||row.error||({cancelled:'已取消',failed:'生成失败',interrupted:'已中断'} as Record<string,string>)[row.status]||'正在生成…'}</p>
      <small>{row.applied?'已采纳 · ':''}{row.model??'—'} · {row.mode==='draft'?'整次任务 ':''}输入 {row.inputTokens??'—'} / 输出 {row.outputTokens??'—'} token · {costLabel(row.cost)}</small>
      <div className="wa-row">
        <button disabled={opening} onClick={()=>void view(row.id)}>{row.mode==='chat'?'查看对话':'打开记录'} <ChevronRight size={12}/></button>
        {canCompare&&row.status==='succeeded'&&row.mode!=='chat'&&<button disabled={opening} onClick={()=>void view(row.id,true)}>设为对比稿</button>}
      </div>
    </div>)}
    {data&&data.total>30&&<div className="wa-row spread">
      <button disabled={!offset} onClick={()=>setOffset(offset-30)}><ChevronLeft size={14}/>上一页</button>
      <span>{offset+1}–{Math.min(offset+30,data.total)}</span>
      <button disabled={data.total<=offset+30} onClick={()=>setOffset(offset+30)}>下一页<ChevronRight size={14}/></button>
    </div>}
  </div>;
}

export function Conversation({bookId,record}:{bookId:string;record:AssistRecord}) {
  const {data,isError}=useQuery({
    queryKey:['assist-thread',bookId,record.id],
    queryFn:()=>apiFetch<{turns:Array<{id:string;instruction:string;result:string}>}>(`/api/books/${encodeURIComponent(bookId)}/assists/${record.id}/thread`),
  });
  return <div className="wa-chat">
    {isError&&<p>正在显示单条回答，暂时无法读取其他轮次。</p>}
    {(data?.turns??[record]).map(turn=><div className="wa-turn" key={turn.id}>
      <p className="wa-question">{turn.instruction}</p>
      <div className="wa-pre">{turn.result}</div>
    </div>)}
  </div>;
}
