import { useState } from 'react';
import { Download, Sparkles } from 'lucide-react';
import { shortDigest, withNumber, type ChapterRow } from '../../shared/studio';
import { blankReferences, costLabel, type AssistInput, type AssistPreview, type AssistRecord } from '../../shared/writing-assist';
import { countChars } from '../../shared/text';
import { apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';
import { badge, message, Modal, number, post, statusText } from './common';
import { saveFile, type Section } from './files';
import type { StudioProps } from './ManuscriptPage';
import { buildDelivery, delivery, rangeName, value, whole, type ChapterRange, type DeliveryType, type SummaryExport } from './delivery';

function useRange(rows:ChapterRow[],initial?:ChapterRange,onChange?:()=>void){
  const [range,setRange]=useState<ChapterRange>(initial??{from:'',to:'',vol:''});
  const {from,to,vol}=range;
  function change(next:ChapterRange){setRange(next);onChange?.();}
  const low=rows[0]?.seq??1,high=rows.at(-1)?.seq??1;
  const a=Number(from||low),b=Number(to||high);
  const valid=Number.isInteger(a)&&Number.isInteger(b)&&a>=low&&b<=high&&a<=b;
  const filtered=valid?rows.filter(r=>r.seq>=a&&r.seq<=b&&(!vol||r.volumeId===vol)):[];
  const volumes=new Map(rows.map(r=>[r.volumeId,r.volumeTitle]));
  const toolbar=<div className="nk-stack compact">
    <div className="nk-row">
      <select value={vol} onChange={e=>change({vol:e.target.value,from:'',to:''})} aria-label="选择卷"><option value="">全部卷</option>{[...volumes].map(([id,t])=><option key={id} value={id}>{t}</option>)}</select>
      <label>第 <input type="number" aria-label="起始章" min={low} max={high} placeholder={String(low)} value={from} onChange={e=>change({...range,from:e.target.value})}/></label>
      <label>至 <input type="number" aria-label="结束章" min={low} max={high} placeholder={String(high)} value={to} onChange={e=>change({...range,to:e.target.value})}/> 章</label>
      <button onClick={()=>change({vol:'',from:'',to:''})}>全书</button>
      <button onClick={()=>change({vol:'',from:String(Math.max(low,high-9)),to:String(high)})}>最近 10 章</button>
      <small>{onChange?'范围内':'选中'} {number(filtered.length)} 章</small>
    </div>
    {!valid&&<div className="warn">起止章应在第 {low} 至 {high} 章之间，且起始章不大于结束章。</div>}
  </div>;
  return {toolbar,filtered,range};
}
export function SuggestText({bookId,row,onText,kind}:{bookId:string;row:ChapterRow;onText:(s:string)=>void;kind:'title'|'digest'}){
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const label=kind==='digest'?'拟概要':'拟章名';
  async function generate(){
    setWorking(true);setError('');
    try{
      const base=`/api/chapters/${row.id}/assist`;
      const input:AssistInput={mode:'chat',scope:'chapter',from:0,to:0,target:kind==='title'?20:180,refs:blankReferences(),
        instruction:kind==='digest'?'只按本章正文概括约 150 字。交代谁做了什么、状态改变与结尾悬念。不要加入前文推断和未来事件。只返回概要。':
          '为本章拟定一个不超过 16 字的章名。只返回纯标题，不要章号、书名号或说明。'};
      const content={input,source:row.body};
      const preview=await post<AssistPreview>(base+'/preview',content);
      if(!preview.model)throw new Error('请先配置写手模型，或使用本地摘录。');
      if(!window.confirm(`使用 ${preview.model} 为第 ${row.seq} 章${label}？\n读取本章和 ${preview.items.length} 条写手材料。输入约 ${preview.inputTokens}，输出约 ${preview.outputTokens} token。费用估算 ${costLabel(preview.cost)}。\n结果保留在生成历史，确认保存后才用于本书。`))return;
      const {id}=await post<{id:string}>(base+'/generate',{...content,stamp:preview.stamp});
      for(let attempt=0;attempt<240;attempt++){
        const record=await apiFetch<AssistRecord>(`/api/books/${bookId}/assists/${id}`);
        if(record.status==='succeeded'){
          onText(kind==='title'?record.result.split('\n')[0]!.trim().slice(0,350):record.result.trim());return;
        }
        if(!['running','queued'].includes(record.status))throw new Error(record.error||'生成已结束，未取得可用结果。');
        await new Promise(resolve=>setTimeout(resolve,900));
      }
      throw new Error('任务仍在运行，可稍后去生成历史查看。');
    }catch(e){setError(message(e));}finally{setWorking(false);}
  }
  return <><button disabled={!row.body||working} onClick={()=>void generate()}><Sparkles size={14}/>{working?'正在生成…':'AI '+label}</button>{error&&<small className="warn">{error}</small>}</>;
}
export function SummaryPanel({data,run,open,busy,tab}:StudioProps){
  const {toolbar,filtered,range}=useRange(data.rows);
  const [drafts,setDrafts]=useState(false);
  const [q,setQ]=useState(''),[only,setOnly]=useState(''),[reverse,setReverse]=useState(false),[limit,setLimit]=useState(45);
  const [edits,setEdits]=useState<Record<string,string>>({}),[volume,setVolume]=useState(''),[volumeText,setVolumeText]=useState('');
  const [preview,setPreview]=useState<ChapterRow|null>(null);
  const text=(r:ChapterRow)=>edits[r.id]??value(r);
  const current=filtered.filter(r=>text(r).trim()).length;
  const matches=filtered.filter(r=>(only==='gap'?!text(r):only==='stale'?r.summaryStale:true)&&
    [r.title,text(r),r.beat,String(r.seq)].join(' ').toLowerCase().includes(q.toLowerCase().trim()));
  const visible=reverse?[...matches].reverse():matches;
  const draftCount=visible.filter(r=>(!whole(r)||r.summaryStale)&&text(r).trim()).length;
  const gaps=visible.filter(r=>!text(r).trim()&&r.body);
  const pending=data.rows.filter(r=>Object.hasOwn(edits,r.id));
  async function save(list:ChapterRow[]){
    if(await run({action:'summary',items:list.map(r=>({id:r.id,version:r.version,summary:text(r)}))},'已保存作者概要，正式事实保持不变。')){
      setEdits(prev=>{const next={...prev};for(const r of list)delete next[r.id];return next;});
    }
  }
  function edit(r:ChapterRow,s:string){setEdits(old=>({...old,[r.id]:s}));}
  return <>
    <div className="nk-box">{toolbar}
      <div className="nk-metrics">{[['已有概要',current],['待补充',filtered.length-current],['正文有更新',filtered.filter(r=>r.summaryStale).length],['未收线索',data.threads.length]].map(([label,n])=><div key={label}>{label}<b>{n}</b></div>)}</div>
      <div className="nk-row">
        <input className="fill" type="search" placeholder="查找章节标题、计划、概要" value={q} onChange={e=>setQ(e.target.value)}/>
        <select aria-label="概要状态" value={only} onChange={e=>setOnly(e.target.value)}><option value="">全部</option><option value="gap">待补充</option><option value="stale">待复核</option></select>
        <button onClick={()=>setReverse(!reverse)}>{reverse?'新章在前':'顺序阅读'}</button>
        <button disabled={!gaps.length||busy} onClick={()=>setEdits({...edits,...Object.fromEntries(gaps.map(r=>[r.id,shortDigest(r.body)]))})}>摘录补齐 {gaps.length} 章</button>
        <button disabled={busy||!!pending.length||!visible.length}
          onClick={()=>tab('publish',{range,ids:visible.map(r=>r.id),drafts:drafts&&draftCount>0})}>导出概要</button>
      </div>
      <div className="nk-row">
        <small>按当前筛选顺序交接 {visible.length} 章概要，交稿前可再勾选。</small>
        {draftCount>0&&<label><input type="checkbox" checked={drafts} onChange={e=>setDrafts(e.target.checked)}/> 同时导出草稿与待复核稿</label>}
        {draftCount>0&&<small>{drafts?'将标记为待确认':'默认跳过'} {draftCount} 章草稿或待复核概要</small>}
      </div>
      <p className="quiet">本地摘录选择原文的开头、转折附近和结尾，供人工校订。已入库章的校订稿可手选引用，原始事实与自动摘要保留。</p>
      {!!data.threads.length&&<details><summary>全书未收伏笔与承诺 · {data.threads.length}</summary>
        {data.threads.map(t=><div className="nk-row between" key={t.code}><span>{t.code}　{t.title}</span><small>{t.last?`上次第 ${t.last} 章`:'尚未埋设'} · {t.from||t.to?`预计第 ${t.from??'…'}–${t.to??'…'} 章`:'未指定期限'}</small></div>)}
      </details>}
      <details><summary>卷概要 · 已校订 {data.volumes.filter(v=>v.summary).length} / {data.volumes.length}</summary>
        <div className="nk-stack" style={{marginTop:10}}>{data.volumes.map(v=><div className="nk-row between" key={v.id}><div className="fill"><b>{v.title}</b><p className="quiet">{v.summary||v.outline||'待补充'}</p></div>
          <button onClick={()=>{setVolume(v.id);setVolumeText(v.summary||v.outline);}}>校订卷概要</button></div>)}</div>
      </details>
    </div>
    {pending.length>0&&<div className="nk-row between sticky-tools"><span>{pending.length} 条待保存，离开页面前请先保存。</span>
      <button className="ink" disabled={busy} onClick={()=>void save(pending)}>保存全部校订</button></div>}
    {!visible.length&&<p className="nk-empty">当前范围没有符合条件的章节。</p>}
    {visible.slice(0,limit).map(r=>{
      const threads=data.threads.filter(t=>t.last===r.seq||(t.from!=null||t.to!=null)&&(t.from??t.to??0)<=r.seq&&(t.to??t.from??0)>=r.seq);
      return <div className="nk-box" key={r.id}>
        <div className="nk-row between">
          <div className="nk-row"><h3>{withNumber(r.seq,r.title)}</h3>{badge(statusText[r.status]||r.status)}{r.summaryStale&&badge('正文更新 · 待复核','gold')}
            {badge(Object.hasOwn(edits,r.id)?'待保存':r.summary?'作者校订':r.digest?'入库摘要':'待补充',value(r)?'jade':'gold')}</div>
          <div className="nk-row compact">
            <button disabled={!r.body} className="flat" onClick={()=>setPreview(r)}>对照正文</button>
            <button onClick={()=>open(r)} disabled={!!pending.length}>去写作台</button>
          </div>
        </div>
        <div className="nk-twin">
          <div className="nk-stack compact"><small>原计划</small><p>{r.beat||'还没有情节计划'}</p>
            {threads.map(t=><small key={t.code} style={{color:'var(--warning)'}}>{t.code}　{t.title} · 待回收</small>)}
            {r.digest&&r.summary&&<details><summary>入库时摘要</summary>{r.digest}</details>}
          </div>
          <div className="nk-stack compact"><textarea aria-label={`第 ${r.seq} 章概要`} value={text(r)} onChange={e=>edit(r,e.target.value)} placeholder="写下本章实际发生的事件、人物变化与未解线索" maxLength={10000} rows={3}/>
            <div className="nk-row"><small className="fill">{countChars(text(r))} 字</small>
              <button className="flat" disabled={!r.body} onClick={()=>edit(r,shortDigest(r.body))}>原文摘录</button>
              <SuggestText kind="digest" bookId={data.bookId} row={r} onText={s=>edit(r,s)}/>
              <button disabled={busy||!Object.hasOwn(edits,r.id)&&!r.summaryStale} onClick={()=>void save([r])}>{r.summaryStale?'确认校订':'保存概要'}</button>
            </div></div>
        </div>
      </div>;
    })}
    {visible.length>limit&&<button onClick={()=>setLimit(n=>n+60)}>显示更多章节</button>}
    {preview&&<Modal title={withNumber(preview.seq,preview.title)} close={()=>setPreview(null)}>
      <div className="nk-body nk-grid"><div className="nk-scroll prose" style={{maxHeight:'65vh'}}>{preview.body}</div>
        <textarea aria-label="校订概要" rows={12} value={text(preview)} onChange={e=>edit(preview,e.target.value)}/></div>
      <footer className="nk-row between"><small>只调整概要，不改变正文。</small><button className="ink" onClick={()=>setPreview(null)}>返回总览</button></footer></Modal>}
    {volume&&<Modal title="校订卷概要" close={()=>setVolume('')} busy={busy}>
      <div className="nk-body nk-stack"><textarea aria-label="本卷概要" value={volumeText} maxLength={20000} rows={9} onChange={e=>setVolumeText(e.target.value)}/>
        <button onClick={()=>setVolumeText(data.rows.filter(r=>r.volumeId===volume&&text(r)).map(r=>withNumber(r.seq,r.title)+'　'+text(r)).join('\n').slice(0,20000))}>从本卷章概要汇集</button>
      </div><footer className="nk-row between"><small>{volumeText.length} / 20000 字</small>
        <button className="ink" disabled={busy} onClick={async()=>{if(await run({action:'volume',id:volume,summary:volumeText},'卷概要已保存。'))setVolume('');}}>保存卷概要</button></footer>
    </Modal>}
  </>;
}


function useSelection(rows:ChapterRow[],preset?:SummaryExport){
  const [order,setOrder]=useState<string[]|null>(preset?.ids??null);
  const [picked,setPicked]=useState<Set<string>|null>(()=>preset?new Set(preset.ids):null);
  const [expanded,setExpanded]=useState(false);
  const {toolbar,filtered:candidates}=useRange(rows,preset?.range,()=>{setOrder(null);setPicked(null);});
  const positions=new Map(order?.map((id,i)=>[id,i] as const));
  const rank=(row:ChapterRow)=>positions.get(row.id)??Infinity;
  const ordered=order?[...candidates].sort((a,b)=>rank(a)-rank(b)):candidates;
  const filtered=picked?ordered.filter(r=>picked.has(r.id)):ordered;
  const indices=new Map(filtered.map((r,i)=>[r.id,i]));
  function move(index:number,step:number){
    const row=ordered[index]!,current=indices.get(row.id);
    if(current==null)return;
    const other=filtered[current+step];
    if(!other)return;
    const ids=ordered.map(r=>r.id);
    ids[ids.indexOf(other.id)]=row.id;ids[index]=other.id;
    setOrder(ids);
  }
  function check(id:string,chosen:boolean){
    const next=new Set(picked??ordered.map(r=>r.id));
    if(chosen)next.add(id);else next.delete(id);
    setPicked(next);
  }
  const picker=<details onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary>自选章节与顺序 · 已选 {number(filtered.length)} / {number(candidates.length)} 章</summary>
    {expanded&&<div className="nk-stack compact" style={{marginTop:8}}>
      <div className="nk-row">
        <button onClick={()=>setPicked(null)}>全选范围</button>
        <button onClick={()=>setPicked(new Set())}>全不选</button>
        <button onClick={()=>setOrder(null)}>按章号正序</button>
        <button onClick={()=>setOrder(candidates.map(r=>r.id).reverse())}>按章号倒序</button>
      </div>
      <small>可跳章勾选、上移或下移。顺序只用于本次导出，原书目录不变。更换卷或章号范围后重新全选。</small>
      <div className="nk-scroll" style={{maxHeight:280}}>
        {ordered.map((r,i)=>{
          const n=indices.get(r.id),name='第 '+r.seq+' 章';
          return <div className="nk-row compact" key={r.id} style={{paddingBlock:4}}>
            <small style={{minWidth:32}}>{n==null?'—':n+1}</small>
            <label className="fill">
              <input type="checkbox" aria-label={'导出'+name} checked={n!=null} onChange={e=>check(r.id,e.target.checked)}/>
              <span className="cut">{withNumber(r.seq,r.title)}</span>
            </label>
            {badge(r.published?'已发布':statusText[r.status]??'草稿')}
            <button aria-label={name+'上移'} disabled={n==null||n===0} onClick={()=>move(i,-1)}>上移</button>
            <button aria-label={name+'下移'} disabled={n==null||n===filtered.length-1} onClick={()=>move(i,1)}>下移</button>
          </div>;
        })}
      </div>
    </div>}
  </details>;
  return {toolbar,picker,filtered};
}

export function PublishPanel({data,preset}:StudioProps&{preset?:SummaryExport}){
  const {toolbar,picker,filtered}=useSelection(data.rows,preset);
  const [type,setType]=useState<DeliveryType>(preset?'digest':'body'),[drafts,setDrafts]=useState(preset?.drafts??false);
  const [titles,setTitles]=useState(true),[indent,setIndent]=useState(true);
  const [busy,setBusy]=useState(false);
  const toast=useUiStore(s=>s.pushToast);
  const list=buildDelivery(data,filtered,type,drafts,titles);
  const ready=list.filter(it=>!it.why),sections:Section[]=ready.map(x=>x.section);
  const total=filtered.reduce((n,r)=>n+r.chars,0),committed=filtered.filter(whole);
  const published=filtered.filter(r=>r.published),hasDraft=ready.some(x=>x.draft);
  const chars=sections.reduce((n,r)=>n+countChars(r.text),0);
  const target=filtered.reduce((n,r)=>n+r.goal,0);
  async function download(format:'txt'|'md'|'docx'){
    if(!filtered.length||!ready.length||busy)return;
    setBusy(true);
    try{
      const suffix=hasDraft?'-含草稿':'';
      const file=`${data.title.slice(0,80)}-${rangeName(filtered)}-${delivery[type]}${suffix}`;
      saveFile(file,sections,format,indent);
      toast(`已生成 ${delivery[type]} · ${ready.length} ${type==='volume'?'卷':'章'}，跳过 ${list.length-ready.length} 项。`,'ok');
    }catch(e){toast(message(e),'error');}finally{setBusy(false);}
  }
  const unit=type==='volume'?'段卷概要':'章';
  const skippedParts=list.reduce((n,r)=>n+r.skipped.length,0);
  return <div className="nk-stack">
    <div className="nk-box">
      <h2>区间统计</h2>{toolbar}{picker}
      {!filtered.length&&<p className="warn">当前未选中章节，请调整范围或勾选要导出的章节。</p>}
      <div className="nk-metrics">
        <div>正文总字数<b>{number(total)}</b></div>
        <div>入库字数<b>{number(committed.reduce((n,r)=>n+r.chars,0))}</b></div>
        <div>平均章长<b>{number(Math.round(total/Math.max(filtered.length,1)))}</b></div>
        <div>定稿入库<b>{committed.length} / {filtered.length}</b></div>
        <div>已发布<b>{published.length} 章</b></div>
      </div>
      <div className="nk-row between"><span>目标进度　{target?Math.round(total/target*100):0}%</span><small>离目标还差 {number(Math.max(0,target-total))} 字 · 统计包含标点，不计空格与分场线</small></div>
      <div className="nk-track"><div style={{width:Math.min(100,100*total/Math.max(1,target))+'%'}}/></div>
      <details><summary>逐章字数与发布进度</summary><div className="nk-scroll" style={{maxHeight:280}}>
        {filtered.map(r=><div className="nk-row between" key={r.id} style={{paddingBlock:5}}>
          <span className="fill cut">{withNumber(r.seq,r.title)}</span>
          <div className="nk-track" style={{width:'24%'}}><div style={{width:Math.min(100,100*r.chars/Math.max(r.goal,1))+'%'}}/></div>
          <span>{number(r.chars)} / {number(r.goal)} 字</span>{badge(r.published?'已发布':statusText[r.status]??'草稿')}
        </div>)}
      </div></details>
    </div>
    <div className="nk-box">
      <div className="nk-row between"><h2>导出交稿文件</h2>
        <div className="nk-tabs">{(Object.keys(delivery) as (keyof typeof delivery)[]).map(k=><button key={k} aria-pressed={type===k} onClick={()=>setType(k)}>{delivery[k]}</button>)}</div></div>
      <div className="nk-row">
        <label><input type="checkbox" checked={titles} onChange={e=>setTitles(e.target.checked)}/> {type==='volume'?'带卷名和章名':'带章名'}</label>
        <label><input type="checkbox" checked={indent} onChange={e=>setIndent(e.target.checked)}/> 首行缩进</label>
        <label><input type="checkbox" checked={drafts} onChange={e=>setDrafts(e.target.checked)}/> 同时导出草稿与待复核稿</label>
      </div>
      {drafts&&<p className="warn">含草稿的文件名会注明“含草稿”。{titles?'草稿标题前会标记“待确认”。':'已关闭标题，草稿只保留【草稿 · 待确认】提示。'}</p>}
      {!drafts&&type==='digest'&&filtered.some(r=>(!whole(r)||r.summaryStale)&&value(r).trim())&&
        <p className="warn">当前仅交付已入库且无待复核标记的概要。如需包含其余概要，请明确勾选“同时导出草稿与待复核稿”。</p>}
      {type==='volume'&&<small>按原序选中完整卷时优先使用校订卷概要和原卷纲。跳章或调序时按勾选顺序汇集章概要，跨卷处分段。</small>}
      <div className="nk-box" style={{background:'var(--bg-canvas)'}}>
        <div className="nk-row between"><b>可导出 {ready.length} {unit} · {number(chars)} 字</b><small>跳过 {list.length-ready.length} {unit}{skippedParts>0?' · 未汇集 '+skippedParts+' 章':''}</small></div>
        <details><summary>核对内容和跳过原因</summary><div className="nk-scroll" style={{maxHeight:280}}>{list.map((row,i)=>
          <div key={i}>
            <div className="nk-row between"><span>{row.label}</span>{badge(row.why||number(countChars(row.section.text))+' 字',row.why?'gold':'jade')}</div>
            {row.skipped.map((reason,j)=><p className="quiet" key={j}>{reason}</p>)}
          </div>)}</div></details>
        {!!sections.length&&<details><summary>阅读导出开头</summary><div className="nk-scroll prose" style={{maxHeight:260}}>{sections.slice(0,3).map((r,i)=><div key={i}>
          {r.title&&<h3 style={{textAlign:'center'}}>{r.title}</h3>}<p>{r.text.slice(0,1500).split('\n').map((line,j)=><span key={j} style={{display:'block',textIndent:indent?'2em':0}}>{line}</span>)}</p>
        </div>)}</div></details>}
      </div>
      <div className="nk-row">
        {(['docx','txt','md'] as const).map(k=><button key={k} className={k==='docx'?'ink':''} disabled={!ready.length||busy} onClick={()=>void download(k)}><Download size={14}/>{k==='docx'?'导出 Word':k==='txt'?'导出 TXT':'导出 Markdown'}</button>)}
        <small>颜色、批注和作者便笺不会合入正文。</small>
      </div>
    </div>
  </div>;
}

