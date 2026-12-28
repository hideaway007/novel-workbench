import {useRef,useState} from 'react';
import {useQuery} from '@tanstack/react-query';
import {Plus,Clapperboard,MoveUp,MoveDown,FileDown} from 'lucide-react';
import {formats,episode,scriptProject,fromProse,formatShot,storyboardCsv,newShot,makeShots,diagnose,revised,editEpisode,
  type FilmType,type Shot,type Episode,type ScriptProject} from '../../shared/script';
import {safeName} from '../../shared/lab';
import type {AssistCatalog} from '../../shared/writing-assist';
import {api,apiFetch,formatLocalTime} from '../api/client';
import {useUiStore} from '../store/ui';
import {uid,Modal,number,statusText} from '../studio/common';
import {timelineReference} from '../memoryText';
import {decodeText,readWord,splitChapters,uploadLimit,saveFile} from '../studio/files';
import {Clipboard,download,SaveState,TaskButton,useFile,useNotebook,type LabProps} from './kit';
import {Transfer} from './Transfer';
import {Batch} from './Batch';

function arrangement<T>(rows:T[],from:number,to:number){
  const list=rows.slice();list.splice(to,0,...list.splice(from,1));return list;
}
const adapt=(p:ScriptProject,ep:Episode,previous?:Episode)=>[
  '把本集素材改成可直接排演的'+p.format+'剧本。场次用「场 1 · 日/夜 · 地点」，可见动作用 △，对白按「人物：台词」。保持原著信息揭示顺序，结尾留明确动作，仅输出剧本。',
  '项目 '+p.title+'　'+p.brief,p.cast&&'角色与设定\n'+p.cast,previous?.outline&&'上一集集纲\n'+previous.outline,
  '本集 '+ep.title+'\n'+ep.outline,'素材\n'+(ep.source||ep.body)].filter(Boolean).join('\n\n');
export function ScriptRoom(props:LabProps){
  const {bookId,seq,data,open}=props;
  const doc=useNotebook<ScriptProject[]>(bookId,'scripts',[]),toast=useUiStore(s=>s.pushToast);
  const [project,select]=useState(''),[id,choose]=useState(''),[newBook,prepare]=useState(false);
  const [tab,go]=useState(0),[candidate,propose]=useState<string|null>(null),[out,show]=useState(false);
  const input=useRef<HTMLTextAreaElement>(null);
  const p=doc.value.find(v=>v.id===project)??doc.value[0],ep=p?.episodes.find(v=>v.id===id)??p?.episodes[0];
  if(!doc.ready)return <SaveState doc={doc}/>;
  function create(item:ScriptProject){
    doc.set(rows=>[item,...rows]);select(item.id);choose(item.episodes[0]!.id);prepare(false);go(0);
  }
  const modal=newBook&&<Create {...props} close={()=>prepare(false)} create={create}/>;
  if(!p||!ep)return <div className="nk-box lab-empty">
    <Clapperboard size={35}/><h2>把故事写成一场戏</h2><p>新建分集项目，导入一份剧本，或从书中选取不超过 20 万字的原著。改编与小说分开保存。</p>
    <div className="nk-row"><button className="ink" onClick={()=>prepare(true)}>新建或改编剧本</button>
      <button onClick={()=>open('video')}>从视频开始</button></div>{modal}</div>;
  const episodes=p.episodes,idx=episodes.indexOf(ep),last=episodes[idx-1];
  const patch=(v:Partial<ScriptProject>)=>doc.set(rows=>rows.map(row=>row.id===p.id?{...row,...v}:row));
  function change(v:Partial<Episode>,episodeId=ep.id){
    doc.set(rows=>rows.map(row=>row.id===p.id?{...row,episodes:row.episodes.map(x=>x.id===episodeId?editEpisode(x,v):x)}:row));
  }
  function add(){
    const item=episode(uid(),'新的一集');patch({episodes:[...episodes,item]});choose(item.id);go(0);
  }
  function split(){
    const at=input.current?.selectionStart??0;
    if(!ep.body.slice(0,at).trim()||!ep.body.slice(at).trim()){toast('把光标放到正文中间，后半段将移到下一集。','info');return;}
    const part=episode(uid(),ep.title+' · 下',{body:ep.body.slice(at).trim()});
    patch({episodes:[...episodes.slice(0,idx),revised(ep,ep.body.slice(0,at).trim(),'分集前'),part,...episodes.slice(idx+1)]});
    choose(part.id);
  }
  function version(){
    change({versions:[{at:new Date().toISOString(),text:ep.body,label:'手动留稿'},...ep.versions]});
  }
  const warnings=diagnose(ep,last);
  const allChecks=episodes.map((x,i)=>({ep:x,notes:diagnose(x,episodes[i-1])}));
  return <>
    <div className="nk-row between">
      <div className="nk-row"><select aria-label="选择剧本项目" value={p.id} onChange={e=>{select(e.target.value);choose('');go(0);}}>
        {doc.value.map(v=><option key={v.id} value={v.id}>{v.title} · {v.episodes.length} 集</option>)}</select>
        <button onClick={()=>prepare(true)}><Plus size={14}/>新建或改编剧本</button></div>
      <div className="nk-row"><SaveState doc={doc}/><button onClick={()=>open('video')}>视频转剧本</button>
        <button className="ink" onClick={()=>show(true)}><FileDown size={14}/>导出剧本</button></div>
    </div>
    <div className="lab-rail">
      <aside className="nk-stack">
        <details className="nk-box"><summary>项目设定 · {p.format}</summary>
          <div className="nk-stack"><input aria-label="项目名" value={p.title} onChange={e=>patch({title:e.target.value})}/>
            <select value={p.format} onChange={e=>patch({format:e.target.value as FilmType})}>{formats.map(f=><option key={f}>{f}</option>)}</select>
            <textarea rows={4} value={p.brief} placeholder="故事线、调性、单集目标时长" onChange={e=>patch({brief:e.target.value})}/>
            <textarea rows={5} value={p.cast} placeholder="人物、时间线和连续性要求" onChange={e=>patch({cast:e.target.value})}/>
            <button className="flat danger" onClick={()=>{if(window.confirm('从本机删除剧本《'+p.title+'》及其分集和分镜？小说原文不会改变。')){
              doc.set(doc.value.filter(x=>x.id!==p.id));select('');choose('');
            }}}>删除本项目</button>
          </div>
        </details>
        <div className="nk-row between"><h3>集目 · {episodes.length}</h3><button onClick={add}><Plus size={14}/>新建集</button></div>
        <div className="lab-list nk-stack compact">{episodes.map((x,i)=><button key={x.id} className="item" aria-pressed={x.id===ep.id}
          onClick={()=>choose(x.id)}><b>第 {i+1} 集　{x.title||'未命名'}</b><small>{x.stage} · {x.shots.length} 镜 · {x.body.length} 字</small></button>)}</div>
        <Batch bookId={bookId} label="逐集改编原著" items={episodes.filter(x=>x.source.trim()).map(x=>({
          id:x.id,title:'剧本改编 · '+x.title.slice(0,90),prompt:adapt(p,x,episodes[episodes.indexOf(x)-1]),chapterId:x.chapterId
        }))} receive={async(row,answer)=>{
          const src=episodes.find(x=>x.id===row.id)!;
          change(revised(src,answer,'批量改编前'),src.id);return doc.save();
        }}/>
        <small>批量只处理有原始素材的集。每集保存改前版本，分镜仍由你调整。</small>
      </aside>
      <section className="nk-stack">
        <div className="nk-row">
          <b>第 {idx+1} 集</b><input className="fill" aria-label="集名" value={ep.title} onChange={e=>change({title:e.target.value})}/>
          <select aria-label="校对状态" value={ep.stage} onChange={e=>change({stage:e.target.value as Episode['stage']})}>{['草稿','校对中','已核对'].map(s=><option key={s}>{s}</option>)}</select>
          <button aria-label="上移本集" disabled={!idx} onClick={()=>patch({episodes:arrangement(episodes,idx,idx-1)})}><MoveUp size={14}/></button>
          <button aria-label="下移本集" disabled={idx===episodes.length-1} onClick={()=>patch({episodes:arrangement(episodes,idx,idx+1)})}><MoveDown size={14}/></button>
          <button className="flat danger" disabled={episodes.length===1} onClick={()=>{if(window.confirm('移除本集及其分镜与历史？')){patch({episodes:episodes.filter(x=>x.id!==ep.id)});choose('');}}}>移除本集</button>
        </div>
        <div className="nk-tabs">{['集纲与正文','分场与镜头','剧本医生','全剧集纲','留稿 '+ep.versions.length].map((label,i)=>
          <button key={label} aria-pressed={tab===i} onClick={()=>go(i)}>{label}</button>)}</div>
        {tab===0&&<div className="nk-box">
          <div className="nk-row between"><h3>本集集纲</h3>
            <TaskButton bookId={bookId} role="planner" label={ep.outline?'续写集纲':'拟本集集纲'} title="创作集纲" chapterId={ep.chapterId}
              prompt={['拟或续写本集集纲，交代场景、冲突、选择和结尾悬念。只输出新增部分。',p.brief,p.cast,last?.outline,ep.title,ep.outline,ep.body||ep.source].filter(Boolean).join('\n')}
              onResult={t=>change({outline:[ep.outline,t].filter(Boolean).join('\n')})}/></div>
          <textarea aria-label="本集集纲" placeholder="开场 → 障碍 → 选择 → 尾钩" value={ep.outline} rows={3} onChange={e=>change({outline:e.target.value})}/>
          {ep.source&&<details><summary>原始素材 · {ep.reference} · {number(ep.source.length)} 字</summary>
            <div className="lab-preview">{ep.source}</div></details>}
          <div className="nk-row between"><div className="nk-row">
            {ep.source&&<button onClick={()=>propose(fromProse(ep.source,p.format))}>本地拆动作与对白</button>}
            <TaskButton bookId={bookId} title="本集剧本候选" chapterId={ep.chapterId} prompt={adapt(p,ep,last)} label={ep.source?'AI 改编本集':'按集纲写剧本'} onResult={propose}/>
            <button disabled={!ep.body.trim()} onClick={version}>留一稿</button></div>
            <small>正文 {number(ep.body.length)} 字</small></div>
          <textarea ref={input} aria-label="本集正文" rows={16} className="prose" placeholder={'场 1 · 夜 · 码头\n△ 一盏渔灯忽明忽暗。\n阿七：谁在那儿？'} value={ep.body}
            onChange={e=>change({body:e.target.value,stage:'草稿'})}/>
          <div className="nk-row between"><div className="nk-row"><button disabled={!ep.body.trim()} onClick={split}>在光标处分集</button><Clipboard text={ep.body}/>
            <Transfer body={ep.body} bookId={bookId} seq={seq} title={'第'+(idx+1)+'集 '+ep.title}/></div>
            <button onClick={()=>go(1)}>排分镜</button></div>
        </div>}
        {tab===1&&<Shots ep={ep} change={change} propose={propose}/>}
        {tab===2&&<div className="nk-box"><div className="nk-row between"><h2>本集检查 · {warnings.length} 处提醒</h2>
          <TaskButton bookId={bookId} title="剧本医生" role="checker" label="诊断人物与节奏" disabled={!ep.body.trim()} chapterId={ep.chapterId}
            prompt={['检查剧本。逐条给原句、场次、人物动机、节奏和连续性问题、最小修改建议。区分有依据与存疑项。',p.brief,p.cast,
            last?'上一集结尾：'+last.body.slice(-900):'',ep.outline,ep.body,ep.shots.map(formatShot).join('\n')].join('\n\n')} onResult={review=>change({review})}/></div>
          <small>本地检查对白长度、场次、重复行、待认领台词、空镜头资料及相邻集重复。AI 诊断由你另行发起。</small>
          {warnings.slice(0,150).map((w,i)=><button key={i} className="item" onClick={()=>{
            go(0);requestAnimationFrame(()=>{const el=input.current;if(!el)return;el.focus();
              const parts=ep.body.split('\n'),a=parts.slice(0,w.line-1).reduce((s,v)=>s+v.length+1,0);if(w.line)el.setSelectionRange(a,a+(parts[w.line-1]?.length??0));});
          }}>{w.line?'第 '+w.line+' 行　':'本集　'}{w.text}</button>)}
          {warnings.length>150&&<small>先列前 150 处，随修改更新。</small>}
          <textarea aria-label="诊断记录" rows={6} placeholder="诊断记录与改法" value={ep.review} onChange={e=>change({review:e.target.value})}/>
          <TaskButton bookId={bookId} title="按诊断改剧本" chapterId={ep.chapterId} disabled={!ep.review.trim()||!ep.body.trim()}
            prompt={'根据以下诊断意见修改剧本，只返回完整剧本。\n'+ep.review+'\n'+ep.body} label="按诊断出候选" onResult={propose}/>
        </div>}
        {tab===3&&<div className="nk-stack">{allChecks.map(({ep:x,notes},i)=><div key={x.id} className="nk-box">
          <div className="nk-row between"><b>第 {i+1} 集　{x.title}</b><button onClick={()=>{choose(x.id);go(2);}}>{notes.length} 处提醒 · 去检查</button></div>
          <textarea rows={3} value={x.outline} placeholder="补充集纲" onChange={e=>change({outline:e.target.value},x.id)}/></div>)}</div>}
        {tab===4&&<div className="nk-stack">
          {!ep.versions.length&&<div className="nk-box lab-empty">留稿后可以对照和恢复。采用整集候选时也会保留上一稿。</div>}
          {ep.versions.map((v,i)=><div key={i} className="nk-box"><div className="nk-row between"><b>{v.label} · {formatLocalTime(v.at)}</b>
            <button onClick={()=>propose(v.text)}>对照当前稿</button></div><p className="lab-preview">{v.text}</p></div>)}
        </div>}
      </section>
    </div>
    {modal}
    {candidate!==null&&<Modal title="对照本集剧本" close={()=>propose(null)} size="wider">
      <div className="nk-body nk-grid"><div className="nk-box"><h3>当前正文</h3><div className="lab-text">{ep.body||'空白'}</div></div>
        <div className="nk-box"><h3>可编辑候选</h3><textarea rows={19} value={candidate} onChange={e=>propose(e.target.value)}/></div></div>
      <footer className="nk-row between"><small>非空正文会先留稿，已有分镜不变。</small><button className="ink" disabled={!candidate.trim()}
        onClick={()=>{change(revised(ep,candidate,'选用候选前'));propose(null);go(0);}}>采用到本集</button></footer></Modal>}
    {out&&<ExportScript p={p} ep={ep} close={()=>show(false)}/>}
    {data.rows.length>0&&<small>本项目只保留选材时的原著副本。修改剧本不会改变《{data.title}》里的情节、人物和事实。</small>}
  </>;
}

function Create({bookId,data,seed,seq,create,close}:LabProps&{create:(v:ScriptProject)=>void;close:()=>void}){
  const [mode,set]=useState(seed?1:data.rows.some(x=>x.body)?2:0),[title,name]=useState(bookId==='global'?'新剧本':data.title+' · 改编');
  const [format,pick]=useState<FilmType>('真人剧'),[draft,edit]=useState(seed),[one,join]=useState(false);
  const [first,from]=useState(1),[end,to]=useState(Math.max(1,data.rows.at(-1)?.seq??seq));
  const [cast,castEdit]=useState(''),[note,noteEdit]=useState(''),[stage,include]=useState(false),attempt=useFile();
  const chosen=data.rows.filter(v=>v.seq>=first&&v.seq<=end),valid=chosen.filter(x=>x.body.trim()&&(stage||x.status==='committed'));
  const raw=mode===2?valid.map(x=>({title:x.title,body:x.body,id:x.id,reference:'第 '+x.seq+' 章 '+x.title+' · '+(statusText[x.status]??x.status)})):
    mode===1?splitChapters(draft,one?'single':'auto',title).map(x=>({title:x.title,body:x.body,id:undefined,reference:'导入剧本'})):[];
  const length=raw.reduce((n,x)=>n+x.body.length,0),last=valid.at(-1);
  const catalog=useQuery({queryKey:['assist-catalog',last?.id],enabled:mode===2&&!!last,
    queryFn:()=>apiFetch<AssistCatalog>('/api/chapters/'+last!.id+'/assist/catalog')});
  const timeline=useQuery({queryKey:['mem-timeline',bookId,last?.seq,'writer'],enabled:mode===2&&!!last,
    queryFn:()=>api.getTimeline(bookId,last!.seq,'writer')});
  const entities=catalog.data?.entities.filter(x=>x.type==='character')??[];
  const events=timeline.data?.events.filter(x=>!x.authorOnly&&x.seq>=first&&x.seq<=end)??[];
  const build=()=>{
    const episodes=raw.map(x=>episode(uid(),x.title,{chapterId:x.id,source:x.body,reference:x.reference,body:mode===1?x.body:fromProse(x.body,format)}));
    const next=scriptProject(uid(),title,episodes.length?episodes:[episode(uid(),'开场')],format);
    create({...next,cast,brief:note});
  };
  return <Modal title="新建或改编剧本" close={close}>
    <div className="nk-body nk-stack">
      <div className="nk-tabs">{['空白剧本','导入分集稿','选取小说'].map((label,i)=><button key={i} aria-pressed={mode===i} disabled={i===2&&!data.rows.length}
        onClick={()=>set(i)}>{label}</button>)}</div>
      <div className="nk-fields"><label>项目名<input value={title} maxLength={150} onChange={e=>name(e.target.value)}/></label>
        <label>改编类型<select value={format} onChange={e=>pick(e.target.value as FilmType)}>{formats.map(f=><option key={f}>{f}</option>)}</select></label></div>
      {mode===1&&<>
        <label>读取 TXT 或 DOCX　<input type="file" accept=".txt,.docx,.md" onChange={e=>{
          const f=e.target.files?.[0];e.target.value='';if(!f)return;
          void attempt(async()=>{if(f.size>uploadLimit)throw new Error('文档不得超过 20 MB。');
            const bytes=new Uint8Array(await f.arrayBuffer());edit(/\.docx$/i.test(f.name)?readWord(bytes):decodeText(bytes));name(f.name.replace(/\.[^.]+$/,''));});
        }}/></label>
        <textarea aria-label="分集稿" rows={6} value={draft} onChange={e=>edit(e.target.value)} placeholder="用「第1集」「第2集」或章、幕、话等独立标题分集"/>
        <label><input type="checkbox" checked={one} onChange={e=>join(e.target.checked)}/> 全文作为一集</label>
      </>}
      {mode===2&&<>
        <div className="nk-row"><label>起始章　<input type="number" min={1} value={first} onChange={e=>from(+e.target.value)}/></label>
          <label>结束章　<input type="number" min={1} value={end} onChange={e=>to(+e.target.value)}/></label>
          <label><input type="checkbox" checked={stage} onChange={e=>include(e.target.checked)}/> 也选未入库草稿</label></div>
        <small>一章一集，在本地按段落和引号拆出动作与对白。说话人需核实，无法确认的台词标为「待认领」。未选或缺正文 {chosen.length-valid.length} 章。AI 改编单独发起。</small>
        <details><summary>按需带入人物和时间线 · 截至第 {last?.seq??'—'} 章</summary>
          <div className="nk-row">{entities.map(x=><button key={x.id} onClick={()=>castEdit([cast,x.name+'　'+x.description].filter(Boolean).join('\n'))}>{x.name} ＋</button>)}
            {!entities.length&&<small>暂无可见人物</small>}</div>
          <div className="nk-stack lab-list">{events.map(x=><button key={x.id} className="item" onClick={()=>castEdit([cast,timelineReference(x)].filter(Boolean).join('\n'))}>
            {timelineReference(x)} ＋</button>)}{!events.length&&<small>当前范围暂无写手可见的事件。</small>}</div>
        </details>
      </>}
      {mode!==0&&<div className="nk-box"><div className="nk-row between"><b>预计 {raw.length} 集</b>
        <span className={length>200000?'warn':''}>{number(length)} / 200,000 字</span></div>
        {raw.length>0&&<details><summary>核对集目与开头</summary>{raw.map((x,i)=><p key={i}>第 {i+1} 集　{x.title}　{x.body.slice(0,55)}</p>)}</details>}</div>}
      <div className="nk-fields"><label>角色与时间线<textarea rows={4} value={cast} onChange={e=>castEdit(e.target.value)}/></label>
        <label>风格、制作与时长要求<textarea rows={4} value={note} onChange={e=>noteEdit(e.target.value)}/></label></div>
    </div>
    <footer className="nk-row between"><small>新项目只保存在当前资料区，不会提交给模型。</small>
      <button className="ink" disabled={!title.trim()||(mode!==0&&(!length||length>200000))} onClick={build}>建立分集项目</button></footer>
  </Modal>;
}
function Shots({ep,change,propose}:{ep:Episode;change:(v:Partial<Episode>)=>void;propose:(t:string)=>void}){
  const [index,go]=useState(0);
  const rows=ep.shots,current=Math.min(index,Math.max(0,Math.ceil(rows.length/20)-1));
  function update(id:string,v:Partial<Shot>){change({shots:rows.map(s=>s.id===id?{...s,...v}:s),stage:'草稿'});}
  return <div className="nk-stack">
    <div className="nk-row between"><b>{rows.length} 镜 · 预计 {rows.reduce((n,x)=>n+x.seconds,0)} 秒</b>
      <div className="nk-row"><button disabled={!ep.body.trim()} onClick={()=>{
        if(rows.length&&!window.confirm('从当前正文重新拆分镜头，替换已有分镜？'))return;
        change({shots:makeShots(ep.body,uid),stage:'草稿'});go(0);
      }}>从正文拆分镜</button>
        <button onClick={()=>{change({shots:[...rows,newShot(uid())]});go(Math.floor(rows.length/20));}}>添加镜头</button>
        <button disabled={!rows.length} onClick={()=>propose(rows.map(formatShot).join('\n\n'))}>拼成剧本候选</button></div>
    </div>
    <small>按台词与动作行生成分镜草案，秒数按文本长度估算。分镜与正文互不覆盖，改动后本集回到草稿状态。</small>
    {rows.length>20&&<div className="nk-row"><button disabled={!current} onClick={()=>go(current-1)}>上一页</button>
      {current+1} / {Math.ceil(rows.length/20)}<button disabled={(current+1)*20>=rows.length} onClick={()=>go(current+1)}>下一页</button></div>}
    {rows.slice(current*20,current*20+20).map((s,n)=>{
      const i=n+current*20;
      const field=(key:Exclude<keyof Shot,'seconds'|'id'>,label:string,area=false)=><label>{label}{area?
        <textarea rows={2} value={s[key]} onChange={e=>update(s.id,{[key]:e.target.value})}/>:
        <input value={s[key]} onChange={e=>update(s.id,{[key]:e.target.value})}/>}</label>;
      return <article className="nk-box" key={s.id}>
        <div className="nk-row between"><b>镜头 {String(i+1).padStart(2,'0')}</b><div className="nk-row">
          <label>秒　<input type="number" min={0} max={3600} value={s.seconds} onChange={e=>update(s.id,{seconds:Math.min(3600,Math.max(0,+e.target.value))})}/></label>
          <button disabled={!i} onClick={()=>change({shots:arrangement(rows,i,i-1)})}>上移</button>
          <button disabled={i===rows.length-1} onClick={()=>change({shots:arrangement(rows,i,i+1)})}>下移</button>
          <button onClick={()=>change({shots:[...rows.slice(0,i+1),{...s,id:uid()},...rows.slice(i+1)]})}>复制</button>
          <button className="danger flat" onClick={()=>{if(window.confirm('删除本镜头？'))change({shots:rows.filter(x=>x.id!==s.id)});}}>删除</button>
        </div></div>
        <div className="nk-fields">{field('place','地点')}{field('time','时间')}{field('cast','出场人物')}</div>
        <div className="nk-fields">{field('action','动作 / 画面',true)}{field('line','对白',true)}</div>
        <div className="nk-fields">{field('camera','景别与运镜')}{field('sound','声音设计')}</div>
      </article>;
    })}
  </div>;
}
function ExportScript({p,ep,close}:{p:ScriptProject;ep:Episode;close:()=>void}){
  const [only,pick]=useState(false),[part,set]=useState('剧本');
  const episodes=only?[ep]:p.episodes;
  const sections=episodes.map(x=>({title:'第'+(p.episodes.indexOf(x)+1)+'集 '+x.title+' · '+x.stage,
    text:part==='剧本'?x.body:part==='集纲'?x.outline:part==='分镜'?x.shots.map(formatShot).join('\n\n'):
      [x.outline,x.body,x.shots.map(formatShot).join('\n\n')].filter(Boolean).join('\n\n')}));
  const file=safeName(p.title+(only?'-'+ep.title:'')+'-'+part);
  return <Modal title="导出剧本" close={close} size="slim"><div className="nk-body nk-stack">
    <div className="nk-row"><select aria-label="剧本导出范围" value={only?'one':'all'} onChange={e=>pick(e.target.value==='one')}>
      <option value="all">全部剧集</option><option value="one">当前一集</option></select>
      <select aria-label="剧本导出内容" value={part} onChange={e=>set(e.target.value)}>{['剧本','集纲','分镜','全集资料'].map(x=><option key={x}>{x}</option>)}</select></div>
    <p>{episodes.length} 集，其中 {episodes.filter(x=>x.stage!=='已核对').length} 集未核对。文件保留各集状态。</p>
    <div className="nk-row">{(['txt','md','docx'] as const).map(t=><button key={t} onClick={()=>saveFile(file,sections,t,false)}>导出 {t.toUpperCase()}</button>)}
      <button disabled={!episodes.some(x=>x.shots.length)} onClick={()=>download(safeName(p.title+(only?'-第'+(p.episodes.indexOf(ep)+1)+'集':''))+'-分镜.csv',storyboardCsv(p,only?ep.id:undefined),'text/csv;charset=utf-8')}>分镜表 CSV</button></div>
  </div></Modal>;
}
