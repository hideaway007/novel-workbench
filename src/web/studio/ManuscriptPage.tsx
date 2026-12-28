import { useQueryClient } from '@tanstack/react-query';
import { Popover } from 'radix-ui';
import { ArrowDown, ArrowUp, Check, ChevronRight, ChevronDown, FileUp, PenLine, Plus, Search } from 'lucide-react';
import { useState } from 'react';
import { colors, flags, positionPlan, studioTabs, withNumber, type ChapterRow, type Manuscript, type PositionChange, type StudioChange, type StudioTab } from '../../shared/studio';
import { chapterPlanLocks } from '../../shared/chapter-plan';
import { useUiStore } from '../store/ui';
import { ImportFlow } from './ImportFlow';
import { badge, message, Modal, number, post, statusText, useManuscript } from './common';
import { ReplacePanel } from './ReplacePanel';
import { SummaryPanel, PublishPanel, SuggestText } from './Handoff';
import type { SummaryExport } from './delivery';

export interface StudioProps {
  data:Manuscript;busy:boolean;run:(change:StudioChange,notice:string)=>Promise<boolean>;
  tab:(tab:StudioTab,preset?:SummaryExport)=>void;open:(r:ChapterRow)=>void;
}
export function ManuscriptPage({bookId,tab}:{bookId:string;tab:StudioTab}){
  const query=useManuscript(bookId),qc=useQueryClient();
  const navigate=useUiStore(s=>s.navigate),toast=useUiStore(s=>s.pushToast);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[blank,setBlank]=useState(false);
  const [preset,setPreset]=useState<SummaryExport>();
  const data=query.data;
  function go(tab:StudioTab,summary?:SummaryExport){
    setError('');setPreset(summary);navigate({page:'manuscript',bookId,tab});
  }
  async function run(change:StudioChange,notice:string){
    if(busy)return false;
    setBusy(true);setError('');
    try{
      await post(`/api/books/${bookId}/manuscript`,change);
      await Promise.all(['manuscript','chapter-desk','books','book','library','outline','assist-catalog','chapter-versions'].map(k=>qc.invalidateQueries({queryKey:[k]})));
      toast(notice,'ok');return true;
    }catch(e){setError(message(e));toast(message(e),'error');return false;}
    finally{setBusy(false);}
  }
  if(!data)return <section className="nk nk-page">{query.isError?<p className="error">{message(query.error)} <button onClick={()=>void query.refetch()}>重新读取</button></p>:'正在读取目录…'}</section>;
  const props:StudioProps={data,busy,run,tab:go,open:r=>navigate({page:'writing',bookId,seq:r.seq})};
  return <div className="nk nk-stack nk-page ws-manuscript">
    <header className="nk-row between">
      <div><p className="quiet">{data.title}　/　{data.rows.length} 章　·　{number(data.rows.reduce((n,r)=>n+r.chars,0))} 字</p>
        <h1>目录与交稿</h1></div>
      <div className="nk-row">
        <button onClick={()=>go('append')} disabled={busy}><FileUp size={15}/>追加章节</button>
        <button className="ink" onClick={()=>setBlank(true)} disabled={busy}><Plus size={15}/>书末新章</button>
      </div>
    </header>
    <div className="nk-tabs" style={{alignSelf:'flex-start'}}>{(['chapters','summaries','replace','publish'] as const).map(k=>
      <button key={k} aria-pressed={k===tab||k==='chapters'&&tab==='append'} disabled={busy} onClick={()=>go(k)}>{studioTabs[k]}</button>)}</div>
    {error&&<p role="alert" className="error">{error}</p>}
    {!data.rows.length?<div className="nk-empty">从空白章或已有稿件开始。</div>:tab==='summaries'?<SummaryPanel {...props}/>:tab==='publish'?<PublishPanel {...props} preset={preset}/>:tab==='replace'?<ReplacePanel {...props}/>:<Catalog {...props}/>}
    {(blank||tab==='append')&&<ImportFlow blank={blank} existing={data} close={()=>{setBlank(false);if(tab==='append')go('chapters');}}/>}
  </div>;
}
// 提交后重新读取的目录可能先于弹窗关闭到达。失效的计划只禁用确认，不打断整个页面。
function previewPosition(rows:ChapterRow[],move:PositionChange|null){
  if(!move||move.title?.trim()==='')return {impact:null,problem:''};
  try{return {impact:positionPlan(rows,move),problem:''};}
  catch(e){return {impact:null,problem:message(e)};}
}
function Catalog({data,open,busy,run}:StudioProps){
  const [chosen,setChosen]=useState<string[]>([]),[q,setQ]=useState(''),[filter,setFilter]=useState('');
  const [volume,setVolume]=useState(''),[limit,setLimit]=useState(80);
  const [beat,setBeat]=useState('');
  const [edit,setEdit]=useState<ChapterRow|null>(null),[name,setName]=useState(''),[note,setNote]=useState('');
  const locks=edit&&chapterPlanLocks(edit.status,!!edit.published,!!edit.hasOutline);
  const [move,setMove]=useState<PositionChange|null>(null),[error,setError]=useState('');
  const rows=data.rows,visible=rows.filter(r=>(!filter||r.flag===filter)&&(!volume||r.volumeId===volume)&&
    (r.title+r.note+r.beat+'第'+r.seq+'章').toLowerCase().includes(q.trim().toLowerCase()));
  const ids=visible.filter(r=>chosen.includes(r.id)).map(r=>r.id);
  function stage(at:string,after:boolean,selected:string[],insert=false){
    setMove({action:'position',original:rows.map(r=>r.id),selected,at,after,title:insert?'未命名章节':undefined});setError('');
  }
  const {impact,problem}=previewPosition(rows,busy?null:move);
  async function save(change:StudioChange,notice:string){
    if(await run(change,notice)){setChosen([]);setEdit(null);setMove(null);setError('');}
    else setError('保存未完成，请关闭窗口，查看提示并重新读取目录。');
  }
  return <>
    <div className="nk-stack compact sticky-tools">
      <div className="nk-row">
        <Search size={15}/><input className="fill" type="search" value={q} onChange={e=>setQ(e.target.value)} placeholder="搜索章名、章号、批注或计划"/>
        <select value={volume} onChange={e=>setVolume(e.target.value)} aria-label="按卷筛选"><option value="">全书</option>{data.volumes.map(v=><option value={v.id} key={v.id}>{v.title}</option>)}</select>
        <select value={filter} onChange={e=>setFilter(e.target.value)} aria-label="筛选标记"><option value="">全部标记</option>{flags.map(f=><option key={f}>{f}</option>)}</select>
        <label><input type="checkbox" checked={!!visible.length&&ids.length===visible.length} onChange={()=>setChosen(ids.length===visible.length?[]:visible.map(r=>r.id))}/> 全选 {visible.length} 章</label>
      </div>
      {ids.length>0&&<div className="nk-row ok">
        <b>已选 {ids.length} 章</b>
        <select aria-label="批量标记" value="-" disabled={busy} onChange={e=>void save({action:'mark',ids,flag:e.target.value as typeof flags[number]|''},'章节标记已保存。')}>
          <option value="-" disabled>设置标记</option>{flags.map(f=><option key={f}>{f}</option>)}<option value="">清除标记</option></select>
        <select aria-label="设置颜色" value="-" disabled={busy} onChange={e=>void save({action:'mark',ids,color:e.target.value as keyof typeof colors|''},'章节颜色已保存。')}>
          <option value="-" disabled>着色</option>{Object.entries(colors).map(([key,label])=><option key={key} value={key}>{label}</option>)}<option value="">清除颜色</option></select>
        <button disabled={busy||ids.length===rows.length} onClick={()=>stage(rows.find(r=>!ids.includes(r.id))!.id,false,ids)}>批量移动</button>
        <button className="flat" onClick={()=>setChosen([])}>取消</button></div>}
    </div>
    <div className="nk-stack compact">{visible.slice(0,limit).map((r,i)=><div key={r.id} className="nk-stack compact">
      {(!i||visible[i-1]?.unitId!==r.unitId)&&<div className="nk-row" style={{margin:'10px 0 4px'}}><b>{r.volumeTitle}</b><ChevronRight size={12}/><small>{r.unitTitle}</small></div>}
      <div className="nk-box nk-row between ws-catalog-row" data-tone={r.color} style={{padding:'10px 14px',borderLeftWidth:r.color?4:1,borderLeftColor:r.color?'var(--tint)':undefined}}>
        <div className="nk-row fill" style={{minWidth:200,flexWrap:'nowrap'}}>
          <input type="checkbox" aria-label={`选择第 ${r.seq} 章`} checked={ids.includes(r.id)} onChange={()=>setChosen(old=>old.includes(r.id)?old.filter(id=>id!==r.id):[...old,r.id])}/>
          <div className="fill"><div className="nk-row">
            <button className="flat" style={{fontWeight:550,fontSize:14,color:'var(--text-primary)',maxWidth:'100%'}} onClick={()=>open(r)}><span className="cut">{withNumber(r.seq,r.title)}</span></button>
            {r.flag&&badge(r.flag,r.color||'gold')}{badge(r.published?'已发布':statusText[r.status]??r.status)}
          </div>
          {(r.note||r.beat)&&<p className="quiet cut" title={r.note||r.beat} style={{paddingLeft:6}}>{r.note?'批注 · '+r.note:r.beat}</p>}</div>
        </div>
        <div className="nk-row compact"><small>{number(r.chars)} 字</small>
          <Popover.Root>
            <Popover.Trigger asChild>
              <button className="flat ws-row-trigger" disabled={busy} aria-label={`第 ${r.seq} 章操作`}>章节操作<ChevronDown size={14}/></button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content className="ws-row-menu" align="end" sideOffset={4} collisionPadding={12}
                aria-label={`管理第 ${r.seq} 章`}>
                <Popover.Close asChild>
                  <button onClick={()=>{setEdit(r);setBeat(r.beat);setName(r.title);setNote(r.note);setError('');}}><PenLine size={15}/>章名与批注</button>
                </Popover.Close>
                <Popover.Close asChild>
                  <button title="向前插入空白章" onClick={()=>stage(r.id,false,[],true)}><ArrowUp size={15}/>在本章前插入空白章</button>
                </Popover.Close>
                <Popover.Close asChild>
                  <button title="向后插入空白章" onClick={()=>stage(r.id,true,[],true)}><ArrowDown size={15}/>在本章后插入空白章</button>
                </Popover.Close>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        </div>
      </div>
    </div>)}
      {!visible.length&&<p className="nk-empty">没有符合条件的章节。</p>}
      {limit<visible.length&&<button onClick={()=>setLimit(n=>n+100)}>再显示 100 章</button>}
    </div>
    {move&&<Modal title={move.title!=null?'插入空白章':'批量移动章节'} size="slim" busy={busy} close={()=>setMove(null)}>
      <div className="nk-body nk-stack">
        {move.title!=null?<label>新章标题<input aria-label="新章标题" className="wide" value={move.title} onChange={e=>setMove({...move,title:e.target.value})}/></label>:<small>按原始顺序移动 {move.selected.length} 章到目标单元。</small>}
        <div className="nk-row">
          <select className="fill" aria-label="参照章节" value={move.at} onChange={e=>setMove({...move,at:e.target.value})}>{rows.filter(r=>!move.selected.includes(r.id)).map(r=><option key={r.id} value={r.id}>{withNumber(r.seq,r.title)}</option>)}</select>
          <select aria-label="插入位置" value={+move.after} onChange={e=>setMove({...move,after:e.target.value==='1'})}><option value="0">之前</option><option value="1">之后</option></select>
        </div>
        {problem&&<p role="alert" className="warn">{problem} 请关闭此窗口后重新选择章节。</p>}
        {impact&&<><b>新位置从第 {impact.offset+1} 章起　·　影响 {impact.changed.length} 个已有章节</b>
          {!!impact.blocked.length&&<div className="warn">有 {impact.blocked.length} 章已定稿、已绑定细纲或涉及后续事实。为保护章序与证据，本次调整不可执行。</div>}
          <div className="nk-scroll" style={{maxHeight:240}}>{impact.changed.map(c=><div className="nk-row between" key={c.id}><span>{withNumber(c.seq,c.title)}</span><small>{c.movable?'→ 第 '+impact.positions.get(c.id)+' 章':'章序受保护'}</small></div>)}</div>
        </>}
        {error&&<p className="error">{error}</p>}
      </div>
      <footer className="nk-row between"><button onClick={()=>setMove(null)}>取消</button><button className="ink" disabled={busy||!impact||!!impact.blocked.length||!move.title?.trim()&&!impact.changed.length||move.title!=null&&!move.title.trim()} onClick={()=>void save(move,'目录已更新。')}>确认调整</button></footer>
    </Modal>}
    {edit&&<Modal title={`第 ${edit.seq} 章 · 章名与批注`} size="slim" busy={busy} close={()=>setEdit(null)}>
      <div className="nk-body nk-stack">
        <label>章名<input className="wide" value={name} maxLength={350} disabled={locks?.titleLocked} onChange={e=>setName(e.target.value)}/></label>
        {!locks?.titleLocked&&<SuggestText bookId={data.bookId} row={edit} kind="title" onText={setName}/>}
        <label>本章节拍<textarea aria-label="本章节拍" disabled={locks?.beatLocked}
          rows={3} maxLength={10000} value={beat} placeholder="只调整本章的行动、阻力与转折" onChange={e=>setBeat(e.target.value)}/></label>
        <small>已绑定细纲或已定稿的章节会保留原计划。</small>
        <label>作者批注<textarea value={note} rows={5} onChange={e=>setNote(e.target.value)} placeholder="记下修改方向、日期或待回收的伏笔"/></label>
        <small>仅作者可见。批注不会写入正文、调用材料或正式导出。</small>
        {error&&<p className="error">{error}</p>}
      </div>
      <footer className="nk-row between"><button onClick={()=>setEdit(null)}>取消</button><button className="ink" disabled={busy||!name.trim()&&name!==edit.title} onClick={async()=>{
        if(beat!==edit.beat)try{await post('/api/lab/'+data.bookId+'/beat',{chapterId:edit.id,beat,prior:edit.beat});setEdit({...edit,beat});}
        catch(e){setError(message(e));return;}
        if(name!==edit.title&&!await run({action:'name',id:edit.id,title:name},'章名已更新。')){setError('章名未能保存。');return;}
        await save({action:'mark',ids:[edit.id],note},'目录已保存。');
      }}><Check size={14}/>保存</button></footer>
    </Modal>}
  </>;
}

