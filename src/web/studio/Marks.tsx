import { useState } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, Highlighter } from 'lucide-react';
import { diffChars } from 'diff';
import { colors, type Asset, type Hue } from '../../shared/studio';
import { normalizeBody } from '../../shared/text';
import type { Anchor, AssistChange, AssistMode } from '../../shared/writing-assist';
import { useUiStore } from '../store/ui';
import { Modal, badge, message, post, type Assets } from './common';

export type MarkTab='comment'|'phrase'|'format'|'arrange';
export interface MarkRange {from:number;to:number;kind:'comment'|'phrase';color:string;title:string}
export function findQuote(text:string,a:Asset){
  const {quote,before,after,from}=a.value;
  if(!quote)return -1;
  if(text.slice(from,from+quote.length)===quote)return from;
  const first=text.indexOf(quote);
  if(first<0||text.indexOf(quote,first+quote.length)<0)return first;
  const needle=before+quote+after,exact=text.indexOf(needle);
  return exact>=0&&text.indexOf(needle,exact+1)<0?exact+before.length:-1;
}
export function ranges(body:string,items:Asset[]):MarkRange[]{
  const all:MarkRange[]=[];
  for(const a of items){
    const color=a.value.color||'gold';
    if(a.kind==='comment'){
      const from=findQuote(body,a);
      if(from>=0)all.push({from,to:from+a.value.quote.length,kind:a.kind,title:a.value.body,color});
    }else if(a.kind==='phrase'&&a.name){
      let from=body.indexOf(a.name);
      while(from>=0&&all.length<5000){
        all.push({from,to:from+a.name.length,kind:a.kind,title:a.value.body||a.name,color});
        from=body.indexOf(a.name,from+a.name.length);
      }
    }
  }
  return all.sort((a,b)=>a.from-b.from);
}
export function MarkedLine({line,start,items}:{line:string;start:number;items:MarkRange[]}){
  const parts=[];
  let k=0;
  for(const r of items){
    if(r.from>=start+line.length)break;
    const from=Math.max(k,r.from-start),to=Math.min(line.length,r.to-start);
    if(to<=from)continue;
    parts.push(line.slice(k,from),<span key={from} className={'nk-mark '+r.kind} data-tone={r.color} title={r.title}>{line.slice(from,to)}</span>);
    k=to;
  }
  return <>{parts}{line.slice(k)}</>;
}
const commands={expand:'扩写这段',rewrite:'润色',continue:'从这里续写',chat:'讨论选段',comment:'批注',phrase:'词组着色',format:'清理排版',lookup:'查词条',ideas:'构思人物',review:'选区挑错'};
type Command=keyof typeof commands;
export type SelectionTool=MarkTab|'lookup'|'ideas'|'review';
const defaults:Command[]=['expand','rewrite','continue','chat'];
function getCommandList():Command[]{
  try{
    const item=JSON.parse(localStorage.getItem('nw-selection-menu')??'null');
    if(Array.isArray(item)&&item.length>0)return item.filter(v=>Object.hasOwn(commands,v)).slice(0,4);
  }catch{/* 使用默认值 */}
  return defaults;
}
export function SelectionMenu({assist,tool}:{assist:(mode:AssistMode)=>void;tool:(mode:SelectionTool)=>void}){
  const fixed=getCommandList();
  function start(cmd:Command){
    if(cmd==='continue'||cmd==='expand'||cmd==='rewrite'||cmd==='chat')assist(cmd);
    else tool(cmd);
  }
  return <div className="wa-inline">
    {fixed.map(key=><button key={key} onClick={()=>start(key)}>{commands[key]}</button>)}
    <details className="nk-pop" style={{position:'relative'}}><summary>更多<ChevronDown size={12}/></summary>
      <div className="nk-box" style={{maxHeight:'44vh',overflowY:'auto'}} onClick={e=>e.currentTarget.parentElement?.removeAttribute('open')}>
        {(Object.keys(commands) as Command[]).filter(k=>!fixed.includes(k)).map(k=><button key={k} onClick={()=>start(k)}>{commands[k]}</button>)}
        <button onClick={()=>tool('arrange')}>自定选区菜单</button>
      </div>
    </details>
  </div>;
}
const marks=['comment','phrase','format','arrange'] as const;
const labels={comment:'原文批注',phrase:'词组着色',format:'清理排版',arrange:'选区菜单'};
function punctuation(s:string){
  const punctuationMap:Record<string,string>={',':'，',':':'：',';':'；','!':'！','?':'？','.':'。'};
  return s.replace(/\.{3,}/gu,'……').replace(/([一-鿿”’）】])([,;:!?.])/gu,(_,prev:string,k:string)=>prev+punctuationMap[k])
    .replace(/"([^"\n]+)"/g,'“$1”').replace(/([，：；。！？])\s*(?=[一-鿿])/gu,(s)=>s.includes('\n')?s:s[0]!);
}
export function MarkRoom({chapterId,assets,anchor,initial,close,jump,version,change}:{
  chapterId:string;assets:Assets;anchor:Anchor;initial:MarkTab;close:()=>void;jump:(para:number)=>void;
  version:number|null;change:(update:AssistChange)=>void;
}){
  const [tab,setTab]=useState(initial),[chosen,setChosen]=useState(getCommandList);
  const [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const toast=useUiStore(s=>s.pushToast);
  const {body,from,to}=anchor,target=body.slice(from,to);
  const [quote,selectQuote]=useState(target),[pos,setPos]=useState(from);
  const [word,setWord]=useState(target.trim().slice(0,100)),[text,setText]=useState(''),[color,setColor]=useState<Hue>('gold');
  const [editing,setEditing]=useState('');
  const [clean,setClean]=useState(true),[punct,setPunct]=useState(true),[full,setFull]=useState(!target);
  const [split,setSplit]=useState(false);
  function sort(cmd:Command,delta:number){
    const next=[...chosen],idx=next.indexOf(cmd);next.splice(idx,1);next.splice(idx+delta,0,cmd);setChosen(next);
  }
  function reset(){
    setEditing('');setText('');setColor('gold');setError('');setWord(target.slice(0,100));setPos(from);selectQuote(target);
  }
  function edit(item:Asset){
    setEditing(item.id);setText(item.value.body);setColor(item.value.color||'gold');setWord(item.name);
    selectQuote(item.value.quote);setPos(findQuote(body,item));
  }
  async function save(){
    if(tab!=='comment'&&tab!=='phrase')return;
    if(tab==='comment'&&(!quote.trim()||pos<0||!text.trim())){setError('需要选择原文并写下批注。');return;}
    if(tab==='phrase'&&(!word.trim()||word.includes('\n'))){setError('请填写单行词组。');return;}
    const existing=assets.items.find(a=>a.kind==='phrase'&&a.name===word.trim()&&a.id!==editing);
    if(tab==='phrase'&&existing){setError('词组已存在，可直接编辑原来的颜色和说明。');return;}
    setBusy(true);
    const ok=await assets.save({id:editing||undefined,kind:tab,name:tab==='phrase'?word.trim():quote.slice(0,66).trim(),
      chapterId:tab==='phrase'?null:chapterId,value:{body:text,color,...(tab==='comment'?{
        quote,from:pos,before:body.slice(Math.max(0,pos-25),pos),after:body.slice(pos+quote.length,pos+quote.length+25)}:{})}});
    if(ok){reset();toast('标记已保存，正文未改变。','ok');}
    else setError('保存失败，请缩短内容后重试。');
    setBusy(false);
  }
  const list=assets.items.filter(x=>x.kind===tab);
  const input=full?body:target;
  let result=input;
  if(clean)result=result.replace(/\s*[\u200B\uFEFF]\s*/g,'').replace(/[ \u3000\t]+/g,' ').replace(/([一-鿿]) +(?=[一-鿿])/gu,'$1');
  if(punct)result=punctuation(result);
  if(split)result=result.replace(/([。！？]”?)\s*(?=“)/g,'$1\n');
  const next=normalizeBody(full?result:body.slice(0,from)+result+body.slice(to));
  const diff=tab==='format'&&body.length<75000?diffChars(body,next,{timeout:100}):null;
  async function format(){
    if(!version||next===body||busy)return;
    setBusy(true);
    try{
      const saved=await post<AssistChange>(`/api/chapters/${chapterId}/versions`,{action:'format',version,source:body,body:next});
      change(saved);toast(`已整理排版，原文保留在版本 ${saved.revision}。`,'ok');close();
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <Modal title="批注与编辑工具" close={close} busy={busy}>
    <div className="nk-body nk-stack">
      <div className="nk-tabs" style={{alignSelf:'start'}}>{marks.map(t=><button key={t} aria-pressed={t===tab} onClick={()=>{setTab(t);reset();}}>{labels[t]}</button>)}</div>
      {(tab==='phrase'||tab==='comment')&&<div className="nk-grid">
        <div className="nk-box">
          <h3>{editing?'编辑':'添加'}{labels[tab]}</h3>
          {tab==='phrase'?<label>本书词组<input className="wide" maxLength={100} placeholder="如，旧门环" value={word} onChange={e=>setWord(e.target.value)}/></label>:
            quote?<div className="quiet nk-scroll" style={{whiteSpace:'pre-wrap',maxHeight:160}}>{quote}</div>:
            <><small>可从正文选取，也可指定段落。</small><select aria-label="批注段落" value="" onChange={e=>{
              const i=Number(e.target.value),lines=body.split('\n');selectQuote(lines[i]!);setPos(lines.slice(0,i).reduce((n,l)=>n+l.length+1,0));
            }}><option value="" disabled>选择要批注的段落</option>{body.split('\n').map((line,i)=><option key={i} value={i}>{i+1} · {line.slice(0,45)}</option>)}</select></>}
          {tab==='comment'&&pos<0&&<div className="warn">原文已更改。请重新选一段文字定位。</div>}
          {tab==='comment'&&quote&&<button className="flat" onClick={()=>{selectQuote('');setPos(0);}}>重新指定段落</button>}
          <div className="nk-row">{(Object.keys(colors) as Hue[]).map(k=><button className="flat" aria-pressed={color===k} key={k} onClick={()=>setColor(k)}>{badge(colors[k],k)}</button>)}</div>
          <textarea rows={4} aria-label="批注内容" maxLength={5000} value={text} onChange={e=>setText(e.target.value)} placeholder={tab==='phrase'?'给自己留个提示（可选）':'这句话有什么值得记下的地方？'}/>
          <div className="nk-row"><button className="ink" disabled={busy} onClick={()=>void save()}><Highlighter size={14}/>{tab==='phrase'?'保存词组':'保存批注'}</button>{editing&&<button onClick={reset}>取消编辑</button>}</div>
          <small>独立保存，不修改原文，也不进入模型引用和导出。</small>
        </div>
        <div className="nk-stack nk-scroll" style={{maxHeight:'55vh'}}>
          <h3>{tab==='phrase'?'全书词组':'本章批注'} · {list.length}</h3>
          {!list.length&&<div className="nk-empty">还没有{labels[tab]}</div>}
          {list.map(a=>{
            const hit=tab==='phrase'?body.indexOf(a.name):findQuote(body,a);
            return <div className="nk-box compact" key={a.id}>
              <div className="nk-row">{badge(tab==='phrase'?a.name.slice(0,30):a.value.quote.slice(0,28),a.value.color)}
                <small>{tab==='phrase'?`本章 ${body.split(a.name).length-1} 处`:hit<0?'原文已更改 · 待定位':'第 '+body.slice(0,hit).split('\n').length+' 段'}</small></div>
              <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{a.value.body}</p>
              <div className="nk-row"><button disabled={hit<0} onClick={()=>{jump(body.slice(0,hit).split('\n').length);close();}}>定位原文</button>
                <button onClick={()=>edit(a)}>编辑</button>
                <button className="flat danger" onClick={async()=>{if(window.confirm('确定删除此标记？')&&await assets.remove(a.id)&&editing===a.id)reset();}}>删除</button></div>
            </div>;
          })}
        </div>
      </div>}
      {tab==='arrange'&&<div className="nk-grid">
        <div className="nk-box"><h3>固定在选区上方 · {chosen.length} / 4</h3>
          {chosen.map((c,i)=><div className="nk-row" key={c}><b className="fill">{i+1}.　{commands[c]}</b>
            <button disabled={!i} onClick={()=>sort(c,-1)}><ArrowUp size={14}/></button>
            <button disabled={i===chosen.length-1} onClick={()=>sort(c,1)}><ArrowDown size={14}/></button>
            <button disabled={chosen.length===1} onClick={()=>setChosen(chosen.filter(k=>k!==c))}>移入更多</button></div>)}
          <div className="nk-row"><button onClick={()=>setChosen(defaults)}>默认顺序</button><button className="ink" onClick={()=>{
            try{localStorage.setItem('nw-selection-menu',JSON.stringify(chosen));close();}catch{setError('本地偏好未能保存。');}
          }}>保存选区菜单</button></div>
        </div>
        <div className="nk-box"><h3>更多动作</h3><div className="nk-row">{(Object.keys(commands) as Command[]).filter(c=>!chosen.includes(c)).map(c=>
          <button key={c} disabled={chosen.length>=4} onClick={()=>setChosen([...chosen,c])}>＋ {commands[c]}</button>)}</div>
          <small>选择正文时显示最多四个常用操作，其他动作收进“更多”。</small></div>
      </div>}
      {tab==='format'&&<>
        <div className="nk-row">
          <div className="nk-tabs"><button aria-pressed={!full} disabled={!target} onClick={()=>setFull(false)}>当前选段</button><button aria-pressed={full} onClick={()=>setFull(true)}>本章全文</button></div>
          <label><input type="checkbox" checked={clean} onChange={e=>setClean(e.target.checked)}/> 清理多余空格</label>
          <label><input type="checkbox" checked={punct} onChange={e=>setPunct(e.target.checked)}/> 中文标点</label>
          <label><input type="checkbox" checked={split} onChange={e=>setSplit(e.target.checked)}/> 对白另起一段</label>
        </div>
        <div className="prose nk-box nk-scroll" style={{display:'block',maxHeight:'45vh'}}>{diff?diff.map((r,i)=>r.added?<ins key={i}>{r.value}</ins>:r.removed?<del key={i}>{r.value}</del>:r.value):next}</div>
        <div className="nk-row between"><small>{!version?'当前只读，无法修改排版。':body===next?'没有需要整理的内容。':'应用前会保存原文版本。'}</small>
          <button className="ink" disabled={!version||!next||busy||next===body} onClick={()=>void format()}>应用排版</button></div>
      </>}
      {error&&<div className="error">{error}</div>}
    </div>
  </Modal>;
}

