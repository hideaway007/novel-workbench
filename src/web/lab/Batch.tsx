import { useState, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { type TextRole, usageFor } from '../../shared/lab';
import { Modal, message, number, uid } from '../studio/common';
import { demo, Estimate, ModelPicker, runTask, useModels } from './kit';
export type BatchItem={id:string;title:string;prompt:string;chapterId?:string};
type Props={items:BatchItem[];label:string;bookId:string;role?:TextRole;receive:(item:BatchItem,text:string)=>Promise<boolean>|void;disabled?:boolean};
export function Batch({items,label,bookId,role='writer',receive,disabled}:Props){
  const [queue,setQueue]=useState<BatchItem[]>([]);
  return <><button disabled={disabled||!items.length} onClick={()=>setQueue(items)}>{label}</button>
    {!!queue.length&&<Queue {...{bookId,items:queue,label,role,receive}} close={()=>setQueue([])}/>}</>;
}
function Queue({items,label,bookId,role='writer',receive,close}:Props&{close:()=>void}){
  const [which,choose]=useState(role),[index,select]=useState(0),[progress,move]=useState(0);
  const [busy,setBusy]=useState(false),[error,problem]=useState('');
  const [continuous,together]=useState(false),[last,setLast]=useState('');
  const pause=useRef(false);
  const qc=useQueryClient();
  const {models}=useModels(),model=models.find(m=>m.role===which),item=items[index]!;
  const uses=model?items.slice(progress).map(it=>usageFor(it.prompt,model)):[];
  async function go(){
    if(!model||busy)return;
    setBusy(true);pause.current=false;problem('');
    try{
      for(let i=progress;i<items.length;i++){
        const row=items[i]!;select(i);
        const answer=await runTask(bookId,{key:uid(),role:which,title:row.title.slice(0,178),prompt:row.prompt,expected:model.identity,chapterId:row.chapterId});
        setLast(answer);
        const saved=await receive(row,answer);
        move(i+1);
        if(saved===false){problem('结果已存入工具历史，当前资料写入失败。队列已暂停。');break;}
        if(!continuous||pause.current)break;
      }
    }catch(e){problem(message(e));}
    finally{setBusy(false);void qc.invalidateQueries({queryKey:['lab-history',bookId]});}
  }
  return <Modal title={label+' · 发送预览'} close={close} busy={busy}>
    <div className="nk-body nk-stack">
      <div className="nk-row between"><ModelPicker models={models} role={which} select={choose} disabled={busy}/>
        <b>已完成 {progress} / {items.length}</b></div>
      <select value={index} onChange={e=>select(+e.target.value)} aria-label="查看发送项">{items.map((v,i)=><option value={i} key={v.id}>{i+1} · {v.title}{i<progress?' · 完成':''}</option>)}</select>
      <div className="lab-preview lab-text" style={{maxHeight:260,overflow:'auto'}}>{item.prompt}</div>
      <Estimate text={item.prompt} model={model}/>
      <label><input type="checkbox" disabled={busy} checked={continuous} onChange={e=>together(e.target.checked)}/> 连续处理剩余 {items.length-progress} 项</label>
      <small>{uses.length?'剩余输入约 '+number(uses.reduce((s,x)=>s+x.input,0))+' token，单次输出上限合计 '+number(uses.reduce((s,x)=>s+x.output,0))+
        (uses.every(x=>x.cost!=null)?'，按上限估算 '+uses.reduce((s,x)=>s+x.cost!,0).toFixed(4):'，单价未配置。'):''}　每项独立保存。中途停止不撤回已完成调用。</small>
      {last&&<details open={!continuous}><summary>最近一次结果</summary><p className="lab-text">{last}</p></details>}
      {error&&<div className="error">{error}</div>}
    </div>
    <footer className="nk-row between"><button disabled={busy} onClick={close}>{progress===items.length?'完成':'关闭'}</button>
      {busy?<button onClick={()=>{pause.current=true;problem('当前项完成后暂停。');}}>本项后暂停</button>:progress<items.length&&
        <button className="ink" disabled={!model||(continuous?uses.some(u=>u.over):uses[0]?.over)} onClick={()=>void go()}>
          {demo()?'运行示例':continuous?'确认连续发送':'确认发送第 '+(progress+1)+' 项'}</button>}</footer>
  </Modal>;
}

