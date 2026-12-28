import { useAssets } from '../studio/common';
import { SessionChoices, GlobalRefs } from '../lab/SessionChoices';
import { Transfer } from '../lab/Transfer';
import { findPin, pinTitle, PinTools, safeRefs, WriterKit, type KitMode } from '../studio/WriterKit';
import type { Asset } from '../../shared/studio';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, ChevronLeft, Copy, History, Loader2, MessageCircle, NotebookPen, Plus, RotateCcw, Sparkles, Star, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { countChars, normalizeBody } from '../../shared/text';
import { applyCandidate, assistLabels, blankReferences, costLabel, placementLabels, scopeText, targetCaption,
  type Anchor, type References, type AssistCatalog, type AssistChange, type AssistInput, type AssistMode,
  type AssistPreview, type AssistRecord, type Placement } from '../../shared/writing-assist';
import { apiFetch, createJobEventStream } from '../api/client';
import { computeInlineEditDiff } from '../editor/inlineEditDiff';
import { useUiStore } from '../store/ui';
import { AssistHistory, Conversation } from './AssistHistory';
import { Estimate, Materials, ReferencePicker } from './ReferencePicker';

export interface AssistantStart {
  id: number;
  mode: AssistMode;
  kit?:KitMode;
  ideaSeed?:string;
  job?:{id:string;jobId:string};
  tab?: 'history'|'references'|'notes';
  anchor: Anchor;
  instruction?: string;
  scope?: AssistInput['scope'];
}
interface Props {
  bookId:string;chapterId:string;seq:number;source:string;version:number|null;targetChars:number;ready:boolean;
  locked:boolean;canWrite:boolean;busy:boolean;start:AssistantStart;
  readAnchor:()=>Anchor;mark:(a:Anchor|null)=>void;
  flush:()=>Promise<{version:number;body:string}|null>;
  onChange:(c:AssistChange)=>void;onRefresh:()=>void;onClose:()=>void;
  onLock:(busy:boolean)=>void;
}
type Tab='compose'|'history'|'references'|'result';
function initialInput(start:AssistantStart,goal:number):AssistInput{
  const {mode,anchor}=start;
  const n=countChars(anchor.body.slice(anchor.from,anchor.to));
  const target=mode==='draft'?goal:mode==='chat'?500:mode==='continue'?200:
    Math.min(20000,Math.max(mode==='expand'?100:10,mode==='expand'?n*2:n||200));
  const scope=start.scope??(mode==='draft'?'none':mode==='continue'?'tail':mode==='chat'&&n===0?(anchor.body?'chapter':'none'):'selection');
  return {mode,target,scope,instruction:start.instruction??'',from:anchor.from,to:anchor.to,refs:blankReferences()};
}
const msg=(e:unknown)=>e instanceof Error?e.message:'请求没有完成，请稍后重试。';
const post=(body:unknown)=>({method:'POST',body:JSON.stringify(body)});
const examples:Record<AssistMode,string>={
  continue:'写到电话响起就停，别揭晓来电人。',expand:'保留事件顺序，用动作和声音放慢这一刻。',rewrite:'对白更克制，删去重复的心理解释。',
  chat:'这段人物动机成立吗？哪里可能提前泄露了真相？',draft:'只在这一章使用的写作要求，可留空。',
};
function defaultPlacement(i:AssistInput):Placement {
  return i.scope==='selection'?'replace':i.scope==='cursor'?'insert':'append';
}

export function WritingAssistant(props:Props){
  const {start,chapterId,bookId,source,locked,canWrite,ready,busy,mark}=props;
  const toast=useUiStore(s=>s.pushToast),qc=useQueryClient();
  const navigate=useUiStore(s=>s.navigate);
  const assets=useAssets(bookId,chapterId);
  const [kit,setKit]=useState<KitMode|null>(start.kit??null);
  const [pinNote,setPinNote]=useState('');
  const initialized=useRef(!!start.job||start.tab==='history');
  const base=`/api/chapters/${encodeURIComponent(chapterId)}/assist`;
  const history=`/api/books/${encodeURIComponent(bookId)}/assists`;
  const [tab,setTab]=useState<Tab>(start.job?'result':start.tab==='notes'?'references':start.tab??'compose');
  const [anchor,setAnchor]=useState<Anchor>(start.anchor);
  const [input,setInput]=useState(()=>initialInput(start,props.targetChars));
  const [preview,setPreview]=useState<AssistPreview|null>(null),[previewErr,setPreviewErr]=useState('');
  const [refresh,setRefresh]=useState(0),[issue,setIssue]=useState(''),[pending,setPending]=useState(false);
  const [record,setRecord]=useState<AssistRecord|null>(null),[text,setText]=useState(''),[alt,setAlt]=useState<AssistRecord|null>(null);
  const [placement,setPlacement]=useState<Placement>('append'),[compare,setCompare]=useState(false);
  const [running,setRunning]=useState<{id:string;jobId:string}|null>(start.job??null),[live,setLive]=useState('');
  const [thread,setThread]=useState<AssistRecord|null>(null);
  const [noteTab,setNoteTab]=useState(start.tab==='notes');
  const [persisting,setPersisting]=useState('');
  const active=useRef(true),pass=useRef(0),editQueue=useRef(Promise.resolve()),mounting=useRef(false);
  const stored=useRef({id:'',value:''});
  const scroll=useRef<HTMLDivElement>(null);
  const latest=useRef(props);
  latest.current=props;
  const {data:catalog,isError:catalogError,refetch}=useQuery({
    queryKey:['assist-catalog',chapterId],queryFn:()=>apiFetch<AssistCatalog>(base+'/catalog'),
  });
  const stale=anchor.body!==source;
  const selection=anchor.body.slice(anchor.from,anchor.to);
  const needsSelection=input.scope==='selection'&&!selection.trim();
  const own=record?.chapterId===chapterId;
  const inCompose=tab==='compose'||tab==='references';
  const refCount=(input.memoIds?.length??0)+input.refs.chapters.length+input.refs.entityIds.length+input.refs.noteIds.length+(input.refs.cardIds?.length??0);
  const runningHere=!!running;
  function allowedRefs(refs:References,label:string){
    if(!catalog){setPinNote('资料尚未读取，请重新选择。');return blankReferences();}
    const {valid,skipped}=safeRefs(refs,catalog,assets.items);
    setPinNote(label+(skipped?' · '+skipped+' 项资料已失效或不在本章可见范围，已跳过。':''));
    return valid;
  }
  function pinRefs(row:Asset) {
    const refs=allowedRefs(row.value.refs??blankReferences(),'沿用 '+pinTitle(row));
    changeInput({refs});
  }
  useEffect(()=>{
    if(initialized.current||!assets.loaded||!catalog)return;
    initialized.current=true;
    const row=findPin(assets.items,start.mode);
    if(row)pinRefs(row);
  },[assets.loaded,assets.items,catalog,start.mode]);
  function useTemplate(mode:AssistMode,instruction:string,target:number,refs:References) {
    initialized.current=true;
    const a=props.readAnchor(),next=initialInput({id:0,mode,anchor:a,instruction},props.targetChars);
    next.refs=allowedRefs(refs,'已带入任务要求与引用');
    if(!['chat','draft'].includes(mode))next.target=target;
    setAnchor(a);setInput(next);setPreview(null);setThread(null);setIssue('');setTab('compose');setAlt(null);
  }
  const canApply=own&&canWrite&&record?.mode!=='chat'&&record?.status==='succeeded';
  useEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
  useEffect(()=>{scroll.current?.scrollTo({top:0});},[tab,record?.id]);
  useEffect(()=>{
    const pos=tab==='result'?placement:defaultPlacement(input);
    if(tab==='history'||stale||!canWrite||(!inCompose&&!own&&!runningHere)||
        (inCompose&&['none','chapter'].includes(input.scope))||(!inCompose&&record?.mode==='chat')){
      mark(null);return;
    }
    const to=pos==='append'?source.length:anchor.to;
    mark({body:source,from:pos==='replace'?anchor.from:to,to});
    return ()=>mark(null);
  },[anchor,stale,tab,placement,source,canWrite,mark,input,own,runningHere,inCompose,record?.mode]);
  useEffect(()=>{
    setPreview(null);setPreviewErr('');
    if(!inCompose||stale||needsSelection)return;
    let ignored=false;
    const timer=setTimeout(()=>{
      void apiFetch<AssistPreview>(base+'/preview',post({input,source})).then(p=>{
        if(!ignored)setPreview(p);
      },e=>{if(!ignored)setPreviewErr(msg(e));});
    },240);
    return ()=>{ignored=true;clearTimeout(timer);};
  },[base,input,source,stale,inCompose,needsSelection,refresh]);

  function changeInput(changes:Partial<AssistInput>){
    setPreview(null);setIssue('');setInput(old=>({...old,...changes}));
  }
  function locate(){
    const a=props.readAnchor();
    setAnchor(a);
    changeInput({from:a.from,to:a.to});
    if(tab==='result'&&placement==='replace'&&a.from===a.to)setPlacement('insert');
    setIssue('');
  }
  function openRefs(notes=false){setNoteTab(notes);setTab('references');}
  function startMode(mode:AssistMode, fresh=false, instruction=''){
    const a=props.readAnchor();
    const next=initialInput({id:0,mode,anchor:a,instruction},props.targetChars);
    setPinNote('');
    const pin=findPin(assets.items,mode);
    if(pin&&catalog)next.refs=allowedRefs(pin.value.refs??blankReferences(),'沿用 '+pinTitle(pin));
    else if(!fresh&&!findPin(assets.items,input.mode))next.refs=input.refs;
    setAnchor(a);setInput(next);setPreview(null);setThread(null);
    setTab('compose');setIssue('');setAlt(null);
  }
  async function saveNote(body:string){
    try{
      await apiFetch(base+'/notes',post({body}));void refetch();toast('已存入本书便笺，未加入故事记忆。','ok');return true;
    }catch(e){setIssue(msg(e));return false;}
  }
  async function deleteNote(id:string){
    try{
      await apiFetch(base+'/notes/'+id,{method:'DELETE'});
      changeInput({refs:{...input.refs,noteIds:input.refs.noteIds.filter(k=>k!==id)}});void refetch();
    }catch(e){setIssue(msg(e));}
  }

  // 微调和原始输出分开持久化。切换视图时也提交最后一次停笔。
  function persistEdit(id:string,value:string,original:string){
    if(stored.current.id!==id||stored.current.value===value)return;
    stored.current={id,value};
    setPersisting('保存微调中…');
    editQueue.current=editQueue.current.then(async()=>{
      try{
        await apiFetch(history+'/'+id,{method:'PATCH',body:JSON.stringify({edited:value===original?null:value})});
        if(active.current&&stored.current.id===id&&stored.current.value===value)setPersisting('微调已保存');
      }catch(e){
        if(active.current)setPersisting('微调保存失败，请复制保留');
        toast(msg(e),'error');
      }
    });
  }
  const currentEdit=useRef<null|{id:string;value:string;original:string}>(null);
  function edit(value:string){
    if(!record)return;
    currentEdit.current={id:record.id,value,original:record.result};
    setText(value);setPersisting('待保存');
  }
  function commitEdit(){
    const e=currentEdit.current;
    if(!e)return;
    persistEdit(e.id,e.value,e.original);
    currentEdit.current=null;
  }
  useEffect(()=>{
    const handle=setTimeout(commitEdit,550);
    return ()=>clearTimeout(handle);
  },[text]);
  useEffect(()=>()=>commitEdit(),[]);
  async function favorite(){
    if(!record)return;
    try{
      const item=await apiFetch<AssistRecord>(history+'/'+record.id,{method:'PATCH',body:JSON.stringify({favorite:!record.favorite})});
      setRecord(old=>old&&old.id===item.id?{...old,favorite:item.favorite}:old);
    }catch(e){setIssue(msg(e));}
  }
  function openRecord(row:AssistRecord,original?:Anchor){
    commitEdit();setIssue('');setRecord(row);
    const current=latest.current.source;
    const value=row.edited??row.result;
    stored.current={id:row.id,value};setText(value);setPersisting(row.edited!==null?'微调已保存':'');
    setAlt(null);setCompare(false);setPlacement(defaultPlacement(row.input));
    if(row.chapterId===chapterId && row.mode==='draft'){
      setAnchor({body:current,from:0,to:current.length});
      setPlacement(current?'replace':'append');
    }else if(row.chapterId===chapterId){
      const inputAt=row.input;
      const matches=row.applied?row.appliedVersion===latest.current.version:inputAt.to<=current.length&&JSON.stringify(scopeText(current,inputAt))===JSON.stringify(row.preview.target);
      setAnchor(original??{body:matches?current:current+'\u0000',from:inputAt.from,to:inputAt.to});
      if(!locked||row.mode==='chat')setInput(inputAt);
      if(row.applied)setAnchor({body:current,from:current.length,to:current.length});
    }
    if(row.status==='running'||row.status==='queued'){
      setLive('');setRunning({id:row.id,jobId:row.jobId});
    }
    setTab('result');
  }
  async function generate(){
    if(!preview||pending||running||busy||stale||mounting.current)return;
    mounting.current=true;setPending(true);setIssue('');commitEdit();
    const n=++pass.current;
    try{
      const saved=await props.flush();
      if(!saved||saved.body!==anchor.body)throw new Error('正文未同步，请先解决保存冲突，再重新定位。');
      if(!active.current||n!==pass.current)return;
      const r=await apiFetch<{jobId:string;id:string|null}>(base+'/generate',post({source:saved.body,input,stamp:preview.stamp}));
      props.onRefresh();
      if(!active.current)return;
      if(!r.id){props.onClose();return;}
      setLive('');setRecord(null);setText('');setPlacement(defaultPlacement(input));
      setTab('result');setRunning({id:r.id,jobId:r.jobId});
    }catch(e){setIssue(msg(e));setRefresh(v=>v+1);}
    finally{mounting.current=false;if(active.current)setPending(false);}
  }
  useEffect(()=>{
    if(!running)return;
    let stop=false,fetching=false;
    async function finish(){
      if(!running||stop||fetching)return;
      fetching=true;
      try{
        const row=await apiFetch<AssistRecord>(history+'/'+running.id);
        if(stop||['running','queued'].includes(row.status))return;
        stop=true;setRunning(null);setLive('');openRecord(row,anchor);
        latest.current.onRefresh();
        void qc.invalidateQueries({queryKey:['book-usage',bookId]});
        if(row.status!=='succeeded')setIssue(row.error||'任务已停止，原文没有改动。');
      }catch(e){if(!stop){setIssue(msg(e));setRunning(null);}}
      finally{fetching=false;}
    }
    const off=createJobEventStream(running.jobId,{
      onText:delta=>{if(!stop)setLive(prev=>prev+delta);},
      onFinished:()=>void finish(),
    });
    const timer=setInterval(()=>void finish(),1400);
    void finish();
    return ()=>{stop=true;off();clearInterval(timer);};
  },[running,history,qc,bookId]);
  async function apply(undo=false){
    if(!record||!canApply||stale||busy||pending||mounting.current)return;
    mounting.current=true;setPending(true);setIssue('');props.onLock(true);
    try{
      commitEdit();await editQueue.current;
      const saved=await props.flush();
      if(!saved||saved.body!==anchor.body)throw new Error('正文已变化，未改动原文。请重新定位。');
      if(!active.current)return;
      const res=await apiFetch<AssistChange>(base+'/'+record.id+(undo?'/undo':'/apply'),post({
        version:saved.version,source:saved.body,placement,from:anchor.from,to:anchor.to,text,
      }));
      if(!active.current)return;
      props.onChange(res);
      setRecord({...record,applied:res.applied,appliedVersion:undo?null:res.version,edited:text});
      setAnchor({body:res.body,from:res.body.length,to:res.body.length});setPlacement('append');
      setIssue('');toast(undo?'已撤销采纳，候选仍在历史里。':`已写入草稿 · 采纳前保留为版本 ${res.revision}`,'ok');
    }catch(e){setIssue(msg(e));}
    finally{mounting.current=false;props.onLock(false);setPending(false);}
  }
  function follow(row:AssistRecord){
    setThread(row);setInput({...row.input,threadId:row.threadId,instruction:''});
    setPreview(null);setTab('compose');setIssue('');
  }
  function reuse(row:AssistRecord) {
    const a=props.readAnchor();
    const same=row.chapterId===chapterId&&!stale;
    const pick=same?anchor:a;
    setAnchor(pick);setThread(null);
    changeInput({...row.input,threadId:undefined,from:pick.from,to:pick.to,refs:row.chapterId===chapterId?row.input.refs:blankReferences()});
    setTab('compose');
  }
  function goTab(t:Tab){commitEdit();setIssue('');setTab(t);}
  async function copy(){
    try{await navigator.clipboard.writeText(text);toast('已复制到剪贴板','ok');}
    catch{setIssue('剪贴板不可用，请选中文字复制。');}
  }
  const isChat=input.mode==='chat';
  const task=input.mode==='draft';
  const valid=!!preview?.model&&!busy&&!pending&&!stale&&!needsSelection&&!running&&(!isChat||!!input.instruction.trim())&&(isChat||canWrite||task&&ready);
  const scopes:Array<[AssistInput['scope'],string]>=isChat?[['selection','当前选段'],['chapter','本章正文'],['none','不带正文']]:
    input.mode==='continue'?[['tail','从章末'],['cursor','从光标或选区后']]:[];
  const eligible=input.mode==='draft'?ready:!locked;
  const changed=record?.applied!=null;
  const newerEdit=stale||changed&&record?.appliedVersion!==props.version;
  const placeFrom=placement==='append'?source.length:placement==='insert'?anchor.to:anchor.from;
  const placeTo=placement==='append'?source.length:anchor.to;
  const compareBase=alt?.edited??alt?.result??(record?.mode==='draft'&&own?source:record?.input.scope==='selection'?record.preview.target.selection:'');
  const diff=compare&&text.length+compareBase.length<=18000?computeInlineEditDiff(compareBase,text):null;
  const turns=thread&&input.threadId===thread.threadId?thread:null;
  const submitLabel=task?'确认引用，开始写正文':isChat?'发送问题':input.mode==='expand'?'生成扩写稿':input.mode==='rewrite'?'生成润色稿':'生成续写稿';

  return <><aside className="wa-desk nw-fade-in" aria-label="写作助手">
    <div className="wa-head">
      <div className="wa-row spread">
        <h2 className="wa-row"><Sparkles size={16}/>写作助手 <small>第 {props.seq} 章</small></h2>
        <button className="text" disabled={pending} aria-label="关闭写作助手" title="关闭，已生成内容保留在历史" onClick={()=>{commitEdit();props.onClose();}}><X size={17}/></button>
      </div>
      <div className="wa-tabs">
        <button aria-pressed={tab==='compose'} disabled={pending||runningHere} onClick={()=>goTab('compose')}>写与问</button>
        <button aria-pressed={tab==='references'} disabled={pending||runningHere} onClick={()=>openRefs()}><BookOpen size={13}/>引用{refCount?` · ${refCount}`:''}</button>
        {(record||runningHere)&&<button aria-pressed={tab==='result'} disabled={pending} onClick={()=>goTab('result')}>结果</button>}
        <button aria-pressed={tab==='history'} disabled={pending||runningHere} onClick={()=>goTab('history')}><History size={13}/>历史</button>
      </div>
    </div>
    <div ref={scroll} className="wa-scroll">
      {tab==='compose'&&<div className="wa-stack">
        {(!locked || ready) && <label className="wa-mode">
          <strong>写作任务</strong>
          <select aria-label="写作任务" value={input.mode} disabled={pending}
            onChange={e => startMode(e.target.value as AssistMode)}>
            {(Object.keys(assistLabels) as AssistMode[]).filter(m => m==='draft' ? ready : !locked || m==='chat')
              .map(m => <option value={m} key={m}>{assistLabels[m]}</option>)}
          </select>
        </label>}
        {pinNote&&<p className="wa-quiet">{pinNote}</p>}
        {locked&&<p className="wa-block">本章已锁定。讨论和查看历史不会更改定稿。</p>}
        {turns&&<>
          <div className="wa-row spread"><strong>继续讨论</strong><button onClick={()=>startMode('chat',true)}><Plus size={13}/>新对话</button></div>
          <Conversation bookId={bookId} record={turns}/>
        </>}
        <div className="wa-row spread">
          <strong>{task?'按已确认细纲分场起草':isChat?'只讨论，不改正文':'处理位置'}</strong>
          {!task&&canWrite&&<button className="text" onClick={locate}><RotateCcw size={12}/>重新取选区 / 光标</button>}
        </div>
        {scopes.length>0&&<div className="wa-row wa-scopes">{scopes.map(([k,label])=>
          <button key={k} aria-pressed={input.scope===k} disabled={locked&&k==='selection'} onClick={()=>{
            const a=props.readAnchor();setAnchor(a);changeInput({scope:k,from:a.from,to:a.to});
          }}>{label}</button>)}</div>}
        {input.scope==='selection'&&selection&&<details className="wa-block">
          <summary>{countChars(selection)} 字　{selection.slice(0,36)}{selection.length>36?'…':''}</summary><p className="wa-pre">{selection}</p></details>}
        {input.scope==='cursor'&&<div className="wa-block wa-pre">{anchor.body.slice(Math.max(0,anchor.to-50),anchor.to)}<b className="wa-mark">续写处</b>{anchor.body.slice(anchor.to,anchor.to+40)}</div>}
        {!task&&preview&&<details className="wa-quiet">
          <summary>{targetCaption(preview)} · 查看将发送的正文</summary>
          <div className="wa-pre">{preview.target.before}<mark className="wa-mark">{preview.target.selection}</mark>{preview.target.after||(!preview.target.before&&!preview.target.selection?'本次不引用当前正文。':'')}</div>
        </details>}
        {needsSelection&&<p className="wa-warn">先在左侧正文中选中一段，再点「重新取选区 / 光标」。</p>}
        <label className="wa-stack"><strong>{isChat?'想和 AI 讨论什么？':'本次要求'}</strong>
          <textarea autoFocus={!turns} rows={isChat?3:4} value={input.instruction} disabled={pending} maxLength={5000}
            onKeyDown={e=>{if((e.metaKey||e.ctrlKey)&&!e.nativeEvent.isComposing&&e.key==='Enter'&&valid){e.preventDefault();void generate();}}}
            onChange={e=>changeInput({instruction:e.target.value})} placeholder={examples[input.mode]}/></label>
        {!task&&!isChat&&<div className="wa-row">
          <label>目标约 <input type="number" aria-label="目标字数" min={10} max={20000} value={input.target||''}
            onChange={e=>changeInput({target:Number(e.target.value)})}/> 字</label>
          {[100,300,600].map(n=><button key={n} aria-pressed={input.target===n} onClick={()=>changeInput({target:n})}>{n}</button>)}
        </div>}
        <details className="wa-extras">
          <summary>{task?'构思、模板与知识卡':'快捷要求、模板与知识卡'}{input.refs.cardIds?.length ? ` · 已选 ${input.refs.cardIds.length} 张` : ''}</summary>
          {!task&&<div className="wa-row">
          {(isChat?['检查动机','找出矛盾','想三个转折']:input.mode==='continue'?['只推一个情节','对白推进','保留悬念']:['保留原意','增加动作细节','压缩解释','改成对白']).map(t=>
            <button className="wa-tag" key={t} onClick={()=>changeInput({instruction:[input.instruction,t].filter(Boolean).join('。')})}>+ {t}</button>)}
        </div>}
          <div className="wa-row">
            <button onClick={()=>setKit('ideas')}>单项构思</button>
            <button onClick={()=>setKit('templates')}>任务模板</button>
            <button onClick={()=>setKit('cards')}>知识卡 {input.refs.cardIds?.length||''}</button>
          </div>
        </details>
        <SessionChoices bookId={bookId} input={input} onChange={changeInput}/>
        <button className="wa-ref-open" onClick={()=>openRefs()}>
          <span><BookOpen size={15}/> {preview?`已引用 ${preview.items.length} 条资料`:'查看与调整参考资料'}</span>
          <span>{preview?.dropped.length?`${preview.dropped.length} 条未纳入 · `:''}调整 ›</span>
        </button>
        {preview&&<div className="wa-mini">
          {preview.items.slice(0,4).map((m,i)=><span key={i} title={m.body}>{m.manual?'手选 · ':''}{m.reason}</span>)}
          {preview.items.length>4&&<span>另 {preview.items.length-4} 条</span>}
        </div>}
        <div className="wa-row spread">
          <button className="text" onClick={()=>openRefs(true)}><NotebookPen size={13}/>本书便笺 · {catalog?.notes.length??0}</button>
          <small>{isChat ? '讨论不会更改正文' : '仅写入草稿，定稿后另行确认'}</small>
        </div>
      </div>}
      {tab==='references'&&<>
        {catalogError&&<p className="wa-warn">本书资料暂时不可用。</p>}
        {pinNote&&<p className="wa-quiet">{pinNote}</p>}
        {task&&<SessionChoices bookId={bookId} input={input} onChange={changeInput}/>}
        <GlobalRefs bookId={bookId} input={input} onChange={changeInput}/>
        <PinTools assets={assets} chapterId={chapterId} input={input} apply={pinRefs} openCards={()=>setKit('cards')}/>
        <ReferencePicker catalog={catalog} refs={input.refs} preview={preview??undefined}
          initialTab={noteTab?3:0} saveNote={saveNote} deleteNote={id=>void deleteNote(id)}
          setRefs={refs=>{initialized.current=true;setPinNote('已调整本次引用');changeInput({refs});}}/>
      </>}
      {tab==='history'&&<AssistHistory bookId={bookId} chapterId={chapterId} open={r=>openRecord(r)}
        canCompare={!!record?.result&&record.mode!=='chat'} compare={r=>{setAlt(r);setCompare(true);setTab('result');}}/>}
      {tab==='result'&&runningHere&&<div className="wa-stack">
        <strong className="wa-row"><Loader2 size={15} className="animate-spin"/>正在生成 · {countChars(live)} 字</strong>
        <p className="wa-pre wa-prose">{live||'等待写手响应…'}</p>
      </div>}
      {tab==='result'&&!runningHere&&record&&<div className="wa-stack">
        <div className="wa-row spread"><strong>第 {record.seq} 章 · {assistLabels[record.mode]}</strong>
          <button aria-pressed={!!record.favorite} onClick={()=>void favorite()}><Star size={13} fill={record.favorite?'currentColor':'none'}/>{record.favorite?'已收藏':'收藏'}</button></div>
        <small>{record.model??record.preview.model} · {new Date(record.createdAt).toLocaleString('zh-CN')}</small>
        <details className="wa-block">
          <summary>本次要求与 {record.preview.items.length} 条引用</summary>
          <p className="wa-pre">{record.instruction||'按已有资料创作'}</p>
          {record.mode!=='draft'&&<small>{targetCaption(record.preview)}</small>}
          <p className="wa-pre">{record.preview.target.before}<mark className="wa-mark">{record.preview.target.selection}</mark>{record.preview.target.after}</p>
          {record.preview.note&&<small>{record.preview.note}</small>}
          {(record.mode!=='draft'||record.preview.items.length>0)&&<Materials preview={record.preview}/>}
        </details>
        <small>{record.mode==='draft'?'整次任务 · ':''}输入 {record.inputTokens??'—'} / 输出 {record.outputTokens??'—'} token · 费用估算 {costLabel(record.cost)}</small>
        {!record.result?<p className="wa-warn">{record.error||'本次未生成可用内容，原文保持不变。'}</p>:
          record.mode==='chat'?<Conversation record={record} bookId={bookId}/>:<>
            <div className="wa-row spread">
              <strong>候选稿 · {countChars(text)} 字</strong>
              <button onClick={()=>setCompare(!compare)} aria-pressed={compare}>对比</button>
              <button onClick={()=>goTab('history')}>选历史稿对比</button>
            </div>
            {record.preview.variants?.length&&<div className="wa-stack">
              {record.preview.variants.map((v,i)=><div className="wa-block" key={i}>
                <div className="wa-row spread"><strong>写法 {i+1}</strong>
                  <button disabled={pending} aria-pressed={text===v.text} onClick={()=>{edit(v.text);setCompare(true);}}>选入微调区</button>
                </div>
                <p className="wa-pre">{v.text}</p><small>{v.note}</small>
              </div>)}
            </div>}
            {compare&&<div className="wa-block">
              <div className="wa-row spread"><strong>{alt?`对比第 ${alt.seq} 章历史稿`:compareBase?(record.mode==='draft'?'对比当前正文':'对比原选段'):'原文与新增段落'}</strong>
                {alt&&<button className="text" onClick={()=>setAlt(null)}>改用原文</button>}</div>
              <div className="wa-pre wa-prose">
                {!compareBase&&!alt&&record.preview.target.before.slice(-130)}
                {diff?diff.map((p,i)=>p.kind==='equal'?p.value:p.kind==='removed'?<del key={i}>{p.value}</del>:<ins key={i}>{p.value}</ins>):compareBase}
                {!compareBase&&!alt&&record.preview.target.after.slice(0,120)}
              </div>
              <small>{diff?'红色删除 · 绿色新增':'原稿较长，以下方微调区逐段对照'}</small>
            </div>}
            <textarea rows={9} aria-label="微调候选稿" className="wa-prose" value={text} disabled={pending} maxLength={200000} onChange={e=>edit(e.target.value)} onBlur={commitEdit}/>
            <div className="wa-row spread"><small>{persisting||'可直接微调，原始输出保留'}</small>
              <button className="text" disabled={text===record.result||pending} onClick={()=>edit(record.result)}>恢复原始输出</button></div>
          </>}
        {record.result&&<div className="wa-row">
          <button onClick={()=>void copy()}><Copy size={13}/>复制</button>
          <button onClick={()=>void saveNote(text)}><NotebookPen size={13}/>留便笺</button>
          <Transfer bookId={bookId} seq={record.seq} body={text||record.result} title={`第 ${record.seq} 章 · ${assistLabels[record.mode]}`}/>
          {record.mode!=='chat'&&own&&<button onClick={()=>startMode('chat',false,`请讨论这份未采纳的候选稿：\n${text.slice(0,4500)}\n`)}><MessageCircle size={13}/>追问</button>}
          {record.mode==='chat'&&own&&canWrite&&<button onClick={()=>startMode('continue',false,`参考以下讨论续写，只保留适合当前剧情的建议：\n${text.slice(0,4500)}`)}>据此续写</button>}
        </div>}
        {!own&&<small>这是另一章的记录，可复制或存便笺。写回请回到第 {record.seq} 章。</small>}
        {own&&record.mode!=='chat'&&record.mode!=='draft'&&<button disabled={pending||locked} onClick={()=>reuse(record)}>复用本次要求与引用</button>}
      </div>}
    </div>

    <div className="wa-bottom">
      {issue&&<p role="alert" className="wa-warn">{issue}</p>}
      {stale&&(inCompose||tab==='result'&&own&&!changed&&record?.mode!=='chat')&&!runningHere&&<div className="wa-row">
        <span className="wa-warn">原文或落点有变化，请重新定位。</span><button onClick={locate}>读取当前光标 / 选区</button>
      </div>}
      {inCompose&&<>
        {previewErr&&<div className="wa-row"><p role="alert" className="wa-warn">{previewErr}</p>
          <button className="text" onClick={()=>setRefresh(n=>n+1)}>更新预览</button></div>}
        {preview?<Estimate preview={preview}/>:!stale&&!previewErr&&!needsSelection&&<small>正在整理参考资料…</small>}
        {preview&&!preview.model&&<div className="wa-row spread">
          <small className="wa-warn">本次选择的模型尚未配置。</small>
          <button type="button" disabled={busy||pending} onClick={async()=>{
            if(!await props.flush()){setIssue('请先解决正文保存冲突，再打开模型设置。');return;}
            if(active.current)navigate({page:'settings',tab:'providers'});
          }}>去连接模型</button>
        </div>}
        {tab==='references'?<button className="primary wide" onClick={()=>goTab('compose')}><ChevronLeft size={14}/>回到{assistLabels[input.mode]}</button>:
          <button className="primary wide" disabled={!valid||!eligible&&!isChat} onClick={()=>void generate()}>
            {pending?<Loader2 className="animate-spin" size={14}/>:<Sparkles size={14}/>}{submitLabel}
          </button>}
      </>}
      {running&&<button className="wide" onClick={()=>void apiFetch('/api/jobs/'+running.jobId+'/cancel',post({})).catch(e=>setIssue(msg(e)))}>停止生成，保留原文</button>}
      {tab==='result'&&!running&&record&&own&&record.mode==='chat'&&<div className="wa-row">
        <button onClick={()=>startMode('chat',true)}>新对话</button>
        <button className="primary grow" onClick={()=>record.result?follow(record):reuse(record)}>{record.result?'继续追问':'编辑问题'}</button>
      </div>}
      {tab==='result'&&!running&&canApply&&record&&<>
        {changed?<div className="wa-row spread">
          <strong>已采纳 · {placementLabels[record.applied!]}</strong>
          <button disabled={pending||busy||newerEdit} onClick={()=>void apply(true)}><RotateCcw size={13}/>撤销采纳</button>
          {newerEdit&&<small>采纳后有新修改，可在版本栏找回之前的快照。</small>}
        </div>:<>
          <div className="wa-row spread"><strong>写入位置</strong><button className="text" onClick={locate}>按当前选区重新定位</button></div>
          <div className="wa-tabs">{(Object.keys(placementLabels) as Placement[]).map(p=>
            <button key={p} disabled={p==='replace'&&!selection} aria-pressed={p===placement} onClick={()=>setPlacement(p)}>{p==='replace'&&record.mode==='draft'&&selection===source?'替换整章':placementLabels[p]}</button>)}</div>
          {!stale&&<div className="wa-placement" aria-label="写入落点预览">
            {source.slice(Math.max(0,placeFrom-40),placeFrom)}{placement==='replace'&&<del>{selection.slice(0,28)}{selection.length>28?'…':''}</del>}
            <ins>{placement==='append'?'↵ ':''}{normalizeBody(text).slice(0,36)}{text.length>36?'…':''}</ins>{source.slice(placeTo,placeTo+40)}
          </div>}
          <div className="wa-row">
            <button onClick={()=>{setRecord(null);setTab('compose');setIssue('');}} disabled={pending}>暂不采用</button>
            <button className="primary grow" disabled={stale||busy||pending||!normalizeBody(text)||!applyCandidate(source,text,placement,anchor.from,anchor.to)||applyCandidate(source,text,placement,anchor.from,anchor.to)===source} onClick={()=>void apply()}>
              采纳 · {placement==='replace'&&record.mode==='draft'&&selection===source?'替换整章':placementLabels[placement]}
            </button>
          </div>
        </>}
      </>}
    </div>
  </aside>
  {kit&&<WriterKit input={input} assets={assets} initial={kit} ideaSeed={start.ideaSeed} locked={locked} ready={ready} chapterId={chapterId}
    close={()=>setKit(null)} use={useTemplate} setRefs={refs=>{setPinNote('知识卡已更新');changeInput({refs});}}/>}
  </>;
}
