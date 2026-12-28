import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ShieldCheck, TextSearch } from 'lucide-react';
import { useMemo, useState } from 'react';
import { dialogues } from '../../shared/editorial';
import { createRepetitionCheck } from '../../shared/review-repetition';
import { countChars } from '../../shared/text';
import { withNumber } from '../../shared/studio';
import { useUiStore } from '../store/ui';
import { apiFetch } from '../api/client';
import { badge, statusText, uid } from '../studio/common';
import { demo, SaveState, TaskButton, TextDownload, useModels, useNotebook, type LabProps } from './kit';
import { Transfer } from './Transfer';

interface Rule{id:string;name:string;test:string;suggest:string;enabled:boolean;only:'any'|'dialogue'|'action'}
interface Config{rules:Rule[];brief:string;limit:number}
const initial:Config={rules:[],brief:'核对动机和逻辑承接。逐项列出段号、短引文、问题与建议，没有依据的地方写「待确认」。',limit:160};
type Slice={text:string;para:number};
type Check={key:string;quote:string;why:string;para:number;hint:string};
const reviews = [
  {role:'checker',title:'专项审校',label:'请审校检查',instruction:'以审校编辑的身份检查文稿，区分明确错误与有意重复。'},
  {role:'reader',title:'读者试读',label:'读者试读',instruction:'你是第一次接触作品的读者，说明何处读不懂、何处想继续读。'},
] as const;
function check(lines:Slice[],cfg:Config,ban:string[],single:string){
  const issues:Check[]=[];const repetitions=createRepetitionCheck();
  for(const {text,para} of lines){
    const hit=(why:string,quote:string,hint:string)=>{
      if(issues.length<500)issues.push({why,quote,hint,para,key:para+'-'+issues.length});
    };
    const terms=single?[single]:ban;
    for(const word of terms)if(word&&text.includes(word))hit('指定表达',word,'核对是否有意使用');
    if(single)continue;
    if(countChars(text)>cfg.limit)hit('长段落',text.slice(0,51)+'…','考虑在动作或话题转换处换段');
    if(/([，。！？；,.!?])\1{1,}|[。？！][。]/gu.test(text))hit('重复标点',text.slice(0,80),'确认语气后再精简');
    if((text.match(/“/g)??[]).length!==(text.match(/”/g)??[]).length)hit('引号不配对',text.slice(0,80),'核实是否为跨段对白');
    for(const match of text.matchAll(/([\u4e00-\u9fff]{2,6})\1/gu))hit('连用词组',match[0],'可能是重复输入或有意强调');
    for(const prior of repetitions(text,para)){
      const where=prior.para===para?'与本段前一句重复':'与第 '+prior.para+' 段有重复';
      hit('重复句段',prior.text.slice(0,90),where+'，请确认是否有意强调');
    }
    for(const r of cfg.rules)if(r.enabled){
      const area=r.only==='any'?text:r.only==='dialogue'?dialogues(text).join('\n'):dialogues(text).reduce((s,d)=>s.replace(d,' '),text);
      if(r.test&&area.includes(r.test))hit(r.name,r.test,r.suggest||'按作者规则检查');
    }
    if(issues.length>=500)break;
  }
  return issues;
}
export function Review({bookId,seq,seed,data,open}:LabProps){
  const doc=useNotebook(bookId,'review',initial),navigate=useUiStore(s=>s.navigate);
  const [id,choose]=useState(data.rows.find(r=>r.seq===seq)?.id||data.rows[0]?.id||'');
  const row=data.rows.find(r=>r.id===id),[custom,edit]=useState(seed),[scope,setScope]=useState(seed||!row?'selection':'whole');
  const [single,search]=useState(''),[hidden,ignore]=useState<string[]>([]),[showAll,show]=useState(false);
  const [answers,reply]=useState<Partial<Record<'checker'|'reader',string>>>({});
  const {models,pending,error,refresh}=useModels();
  const [draft,setDraft]=useState<Rule>({id:'',name:'',test:'',suggest:'',enabled:true,only:'any'});
  const setup=useQuery({queryKey:['book-setup',bookId],enabled:bookId!=='global',queryFn:()=>apiFetch<{book:{settings:{forbiddenPhrases:string[]}}}>('/api/books/'+bookId+'/setup')});
  const section=scope==='selection'?custom:row?.body??'';
  const first=scope==='selection'?row?.body.indexOf(section)??-1:0;
  const offset=first<0?0:(row?.body.slice(0,first).split('\n').length??1)-1;
  const lines=useMemo(()=>section.split('\n').flatMap((raw,i)=>{const para=i+offset+1;
    return scope==='dialogue'?dialogues(raw).map(text=>({text,para})):raw.trim()?[{text:raw,para}]:[];
  }),[section,scope,offset]);
  const relevant=lines.map(x=>x.text).join('\n');
  const issues=useMemo(()=>check(lines,doc.value,setup.data?.book.settings.forbiddenPhrases??[],single.trim()),
    [lines,doc.value,setup.data,single]);
  const result=issues.filter(i=>showAll||!hidden.includes(i.key));
  const reset=()=>{reply({});ignore([]);};
  const asText=result.map(i=>'第 '+i.para+' 段　'+i.why+' · '+i.quote+'　'+i.hint).join('\n');
  const modelText=reviews.flatMap(({role,title})=>answers[role]?[title+'\n'+answers[role]]:[]).join('\n\n');
  const ruleArea={any:'全文',dialogue:'仅对白',action:'仅叙述'};
  const prompt=doc.value.brief+'\n'+(single.trim()?'本次仅查「'+single.trim()+'」。':doc.value.rules.filter(r=>r.enabled)
    .map(r=>'【'+ruleArea[r.only]+'】'+r.name+'　'+r.test+' '+r.suggest).join('\n'))+
    '\n请使用方括号中的原段号定位反馈，附上文中的原句。保留原意，不作事实推定。'+
    (scope==='dialogue'?'本次仅提供对白，同段的不同发言共用一个段号。':'')+
    '\n下列为审阅对象。\n'+lines.map(x=>'['+x.para+'] '+x.text).join('\n');
  return <div className="nk-stack">
    <div className="nk-row between"><div className="nk-row">
      {row&&<select aria-label="审稿章节" value={id} onChange={e=>{choose(e.target.value);setScope('whole');reset();}}>
        {data.rows.map(x=><option key={x.id} value={x.id}>{withNumber(x.seq,x.title)}</option>)}</select>}
      <div className="nk-tabs">{Object.entries({whole:'整章',selection:'选段 / 粘贴',dialogue:'只看对白'}).map(([k,v])=>
        <button key={k} aria-pressed={scope===k} disabled={!row&&k!=='selection'} onClick={()=>{setScope(k);reset();}}>{v}</button>)}</div>
      {row&&badge(statusText[row.status]??row.status)}
    </div><SaveState doc={doc}/></div>
    <div className="lab-split"><div className="nk-stack">
      <div className="nk-box">
        <div className="nk-row between"><h3>检查范围</h3><small>{countChars(relevant)} 字 · {lines.length} 项</small></div>
        {scope==='selection'?<textarea aria-label="审稿选段" rows={7} value={custom} onChange={e=>{edit(e.target.value);reset();}}/>:
          <div className="lab-preview">{lines.map((v,i)=><p key={i} className="lab-text"><small>{v.para}　</small>{v.text}</p>)}{!lines.length&&'没有匹配的正文。'}</div>}
        <div className="nk-row"><TextSearch size={15}/><input type="search" placeholder="只检查指定表达，清空恢复全部规则" value={single} className="fill" onChange={e=>{search(e.target.value);reset();}}/></div>
        <small>本地即时检查用词、标点、重复段落与相邻短句。{row?'沿用本书禁词，已定稿章节只读。':'可在上方选择关联作品。'}</small>
      </div>
      <div className="nk-box">
        <div className="nk-row between"><h3>我的规则 · {doc.value.rules.length}</h3><label>段长上限　<input min={20} max={3000} type="number" value={doc.value.limit} onChange={e=>{doc.set({...doc.value,limit:Math.max(1,Math.min(3000,+e.target.value))});ignore([]);}}/></label></div>
        {doc.value.rules.map(r=><div className="nk-row" key={r.id}><label className="fill">
          <input type="checkbox" checked={r.enabled} onChange={()=>{reset();doc.set(v=>({...v,rules:v.rules.map(x=>x.id===r.id?{...x,enabled:!x.enabled}:x)}));}}/> {r.name} · {r.test}</label>
          <button onClick={()=>setDraft(r)}>编辑</button><button onClick={()=>{if(window.confirm('移除此项规则？')){reset();doc.set(v=>({...v,rules:v.rules.filter(x=>x.id!==r.id)}));}}}>移除</button></div>)}
        <div className="nk-row"><input className="fill" value={draft.name} placeholder="规则名称" onChange={e=>setDraft({...draft,name:e.target.value})}/>
          <select aria-label="规则适用范围" value={draft.only} onChange={e=>setDraft({...draft,only:e.target.value as Rule['only']})}>
            <option value="any">全文</option><option value="dialogue">仅对白</option><option value="action">仅叙述</option></select></div>
        <input placeholder="要查找的词句" value={draft.test} onChange={e=>setDraft({...draft,test:e.target.value})}/>
        <input placeholder="修改建议或推荐写法" value={draft.suggest} onChange={e=>setDraft({...draft,suggest:e.target.value})}/>
        <button disabled={!doc.ready||!draft.name.trim()||!draft.test.trim()} onClick={()=>{
          doc.set(v=>({...v,rules:[...v.rules.filter(r=>r.id!==draft.id),{...draft,id:draft.id||uid()}]}));
          setDraft({id:'',name:'',test:'',suggest:'',enabled:true,only:'any'});reset();
        }}>{draft.id?'保存规则':'添加规则'}</button>
      </div>
    </div>
    <section className="nk-stack">
      <div className="nk-box">
        <div className="nk-row between"><h3 className="lab-heading"><ShieldCheck size={16}/>本地提示 · {result.length}{issues.length===500?'（仅显示前 500 条）':''}</h3>
          <label><input type="checkbox" checked={showAll} onChange={e=>show(e.target.checked)}/> 含忽略项</label></div>
        <div className="nk-stack nk-scroll" style={{maxHeight:450}}>
          {!result.length&&<div className="nk-empty">{!lines.length?'请先指定审阅对象。':'此范围内未命中当前规则。AI 审稿与故事矛盾另行检查。'}</div>}
          {result.map(i=><div key={i.key} className="rule">
            <div className="nk-row between"><b>第 {i.para} 段 · {i.why}</b>
              <button className="flat" onClick={()=>ignore(h=>h.includes(i.key)?h.filter(k=>k!==i.key):[...h,i.key])}>{hidden.includes(i.key)?'取消忽略':'忽略本次'}</button>
            </div>
            <p className="lab-text">{i.quote}</p>
            <div className="nk-row between"><small>{i.hint}</small>
              {row&&first>=0&&<button onClick={()=>navigate({page:'writing',bookId,seq:row.seq,para:i.para})}>回到原段<ArrowUpRight size={13}/></button>}</div>
          </div>)}
        </div>
        <div className="nk-row"><TextDownload name="专项审稿" text={[asText,modelText].join('\n\n').trim()}/>
          {row&&<button onClick={()=>navigate({page:'health',bookId})}>长篇体检</button>}</div>
      </div>
      <div className="nk-box">
        <h3>{demo()?'离线演示':'AI'} · 审校与读者反馈</h3>
        {demo()?<small>此版本使用示例回复，不向模型发送文稿。</small>:
          pending?<small>正在读取模型配置…</small>:error?<div role="alert" className="nk-row error">
            暂时无法读取模型配置。<button onClick={()=>void refresh()}>重新读取</button></div>:
          <div className="nk-row">
            {reviews.map(({role,title})=><small key={role}>{title} · {models.find(m=>m.role===role)?.model||
              (models.length?'发送前请选择已配置模型':'尚未配置')}</small>)}
            {!reviews.every(item=>models.some(m=>m.role===item.role))&&
              <button onClick={()=>navigate({page:'settings',tab:models.length?'models':'providers'})}>配置模型</button>}
          </div>}
        <textarea rows={3} aria-label="审校任务" value={doc.value.brief} onChange={e=>{reply({});doc.set({...doc.value,brief:e.target.value});}}/>
        <div className="nk-row">
          {reviews.map(({role,title,label,instruction})=><TaskButton key={role} bookId={bookId} title={title} role={role}
            disabled={!relevant.trim()||!models.length} chapterId={row?.id} prompt={instruction+'\n'+prompt}
            onResult={text=>reply(last=>({...last,[role]:text}))} label={label}/>)}
          <button disabled={!relevant.trim()} onClick={()=>open('reference',relevant)}>另作拆解</button>
        </div>
        {modelText?reviews.map(({role,title})=>{
          const answer=answers[role];
          return answer?<section key={role}><h4>{title}</h4><p className="lab-text">{answer}</p>
            <Transfer bookId={bookId} body={answer} title={title} initial={bookId==='global'?'memo':'note'} seq={row?.seq}/></section>:null;
        }):<small>审校和试读可分别选用，旧回复可在工具历史中查看。反馈不会自动修改正文。</small>}
      </div>
    </section></div>
  </div>;
}
