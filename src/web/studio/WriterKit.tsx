import { useMemo, useState } from 'react';
import { ArrowRight, Pin, Plus, Save, Trash2 } from 'lucide-react';
import { type Asset, type AssetInput } from '../../shared/studio';
import { assistLabels, type AssistCatalog, type AssistInput, type AssistMode, type References } from '../../shared/writing-assist';
import { useUiStore } from '../store/ui';
import { badge, Modal, type Assets } from './common';

export type KitMode='ideas'|'templates'|'cards';
export const pinTitle=(item:Asset)=>(item.chapterId?'本章':'本书')+' · '+(item.value.mode==='all'?'全部工具':assistLabels[item.value.mode]);
export function findPin(items:Asset[],mode:AssistMode) {
  const priority=(r:Asset)=>(r.chapterId?2:0)+(r.value.mode===mode?1:0);
  return items.filter(r=>r.kind==='pin'&&(r.value.mode==='all'||r.value.mode===mode)).sort((a,b)=>priority(b)-priority(a))[0];
}
export function safeRefs(refs:References,catalog:AssistCatalog,assets:Asset[]){
  const valid:References={...refs,
    chapters:refs.chapters.filter(ch=>catalog.chapters.some(v=>v.id===ch.id&&(ch.form==='full'||v.summary))),
    noteIds:refs.noteIds.filter(id=>catalog.notes.some(n=>n.id===id)),
    entityIds:refs.entityIds.filter(id=>catalog.entities.some(e=>e.id===id)),
    cardIds:refs.cardIds?.filter(id=>assets.some(a=>a.kind==='card'&&a.id===id))};
  const count=(r:References)=>r.chapters.length+r.entityIds.length+r.noteIds.length+(r.cardIds?.length??0);
  return {valid,skipped:count(refs)-count(valid)};
}
export function PinTools({assets,chapterId,input,apply,openCards}:{assets:Assets;chapterId:string;input:AssistInput;
  apply:(row:Asset)=>void;openCards:()=>void}){
  const [scope,setScope]=useState('book'),[shared,setShared]=useState(false),[busy,setBusy]=useState(false);
  const toast=useUiStore(s=>s.pushToast);
  const pins=assets.items.filter(a=>a.kind==='pin');
  async function pin(){
    if(busy)return;setBusy(true);
    const mode=shared?'all':input.mode;
    const existing=pins.find(p=>p.value.mode===mode&&!!p.chapterId===(scope==='chapter'));
    const ok=await assets.save({id:existing?.id,chapterId:scope==='chapter'?chapterId:null,kind:'pin',
      name:'固定引用',value:{mode,refs:input.refs}});
    if(ok)toast('已固定当前手选、补查和排除项。每次生成仍会重新检查可见范围。','ok');
    setBusy(false);
  }
  return <div className="wa-stack" style={{marginBottom:12}}>
    <div className="wa-row spread"><button onClick={openCards}>组合知识卡 · {input.refs.cardIds?.length??0}</button><small>未固定时仅本次有效</small></div>
    <details className="wa-block">
      <summary>固定与沿用引用 · {pins.length} 组</summary>
      <div className="wa-stack">
        <div className="wa-row"><select aria-label="引用固定范围" value={scope} onChange={e=>setScope(e.target.value)}><option value="book">本书</option><option value="chapter">仅本章</option></select>
          <select aria-label="引用工具范围" value={shared?'all':'here'} onChange={e=>setShared(e.target.value==='all')}><option value="here">{assistLabels[input.mode]}</option><option value="all">全部工具</option></select>
          <button disabled={busy||!assets.loaded} onClick={()=>void pin()}><Pin size={13}/>固定当前</button>
        </div>
        <small>本章优先于本书，指定工具优先于全部。重复固定会更新同一组，手选项失效时跳过并提示。</small>
        {pins.map(r=><div className="wa-row spread" key={r.id}><span>{pinTitle(r)}</span>
          <button onClick={()=>apply(r)}>本次沿用</button>
          <button className="text" onClick={()=>void assets.remove(r.id)}>取消固定</button></div>)}
      </div>
    </details>
  </div>;
}
const ideas=[
  ['脑洞','构思三条方向','根据{{故事种子}}提出三个互不相似的开局。分别列出人物欲望、阻力、代价和可持续矛盾。'],
  ['人物','设计有动机的配角','围绕{{身份或作用}}，给出两款新人物。分别写出目标、秘密、行为习惯和与主角的第一次冲突。'],
  ['起名','名字与称呼','结合{{时代和人物气质}}，起六个易区分的名字，说明姓氏、昵称与人物气质的联系，避免与已有角色重名。'],
  ['金手指','能力与失控代价','为{{主角困境}}设计三种破局能力，每种都给出限制、成长方式、代价和一次失效的场景。'],
  ['世界观','世界规则','围绕{{核心设想}}提出三条互相牵制的世界规则，每条说明谁受益、如何违反、违反的后果。'],
  ['词条','场景、器物或组织','为{{词条主题}}写一张设定卡。包含名称、外形、用法、禁忌和可触发的一场戏。'],
  ['开篇','第一场戏','根据{{开篇情境}}拟三种开篇，每种 120 字以内，各自给出一个让人继续读的悬念。'],
] as const;
type Form={name:string;purpose:string;body:string;constraint:string;format:string;mode:AssistMode;target:number;keepRefs:boolean;chapter:boolean;id?:string;refs?:References};
const variables=(value:string)=>[...new Set(Array.from(value.matchAll(/\{\{\s*([^{}\n]{1,50}?)\s*\}\}/g),m=>m[1]!.trim()).filter(Boolean))];
type Props={assets:Assets;chapterId:string;input:AssistInput;initial:KitMode;ideaSeed?:string;close:()=>void;locked:boolean;ready:boolean;
  use:(mode:AssistMode,instruction:string,target:number,refs:References)=>void;setRefs:(refs:References)=>void};
export function WriterKit({assets,chapterId,input,initial,ideaSeed,close,locked,ready,use,setRefs}:Props) {
  const toast=useUiStore(s=>s.pushToast);
  const [tab,setTab]=useState(initial),[busy,setBusy]=useState(false),[problem,setProblem]=useState('');
  const create=():Form=>({name:'',purpose:'',mode:input.mode,body:input.instruction,target:input.target,format:'',constraint:'',keepRefs:true,chapter:false,refs:input.refs});
  const [form,setForm]=useState<Form>(()=>initial==='ideas'?ideaForm(ideaSeed?1:0):create());
  const [values,setValues]=useState<Record<string,string>>(ideaSeed?{'身份或作用':ideaSeed}:{});
  const [card,setCard]=useState({id:'',name:'',text:'',chapter:false});
  const [chosen,setChosen]=useState(input.refs.cardIds??[]),[q,setQ]=useState('');
  const cards=assets.items.filter(a=>a.kind==='card');
  const templates=assets.items.filter(a=>a.kind==='template');
  const matches=(r:Asset)=>(r.name+r.value.purpose+r.value.body).toLowerCase().includes(q.toLowerCase());
  const validCards=chosen.filter(id=>cards.some(c=>c.id===id));
  const source=[form.body,form.constraint&&'限制条件：'+form.constraint,form.format&&'输出格式：'+form.format].filter(Boolean).join('\n');
  const fields=useMemo(()=>variables(source),[source]);
  const preview=source.replace(/\{\{\s*([^{}\n]{1,50}?)\s*\}\}/g,(whole,n:string)=>Object.hasOwn(values,n.trim())?values[n.trim()]!.trim()||whole:whole);
  const canUse=!!form.body.trim()&&!fields.some(k=>!Object.hasOwn(values,k)||!values[k]?.trim())&&preview.length<=5000&&
    (!locked||form.mode==='chat')&&(form.mode!=='draft'||ready)&&Number.isInteger(form.target)&&form.target>=10&&form.target<=20000;
  function ideaForm(i:number):Form{
    const it=ideas[i]!;
    return {name:it[0],purpose:it[1],body:it[2],mode:'chat',target:500,format:'区分既有事实和构思建议。',constraint:'',keepRefs:true,chapter:false,refs:input.refs};
  }
  function patch(p:Partial<Form>){setForm(f=>({...f,...p}));setProblem('');}
  function load(f:Form){setValues({});setProblem('');setForm(f);setChosen(f.refs?.cardIds??[]);}
  function choose(a:Asset){
    const v=a.value;
    load({name:a.name,purpose:v.purpose,body:v.body,constraint:v.constraint,format:v.format,mode:v.mode==='all'?'chat':v.mode,
      target:v.target??200,keepRefs:!!v.refs,refs:v.refs??input.refs,chapter:!!a.chapterId,id:a.id});
  }
  function switchTab(t:KitMode){
    setTab(t);setQ('');setProblem('');
    if(t==='ideas')load(ideaForm(0));
    if(t==='templates')load(create());
  }
  function linked():References{
    const r=form.keepRefs?form.refs??input.refs:input.refs;
    return {...r,cardIds:validCards};
  }
  async function save(copy=false){
    const isCard=tab==='cards';
    const value:AssetInput=isCard?{id:card.id||undefined,kind:'card',name:card.name,chapterId:card.chapter?chapterId:null,value:{body:card.text.trim()}}:
      {id:copy?undefined:form.id,kind:'template',chapterId:form.chapter?chapterId:null,name:form.name,
        value:{body:form.body,purpose:form.purpose,constraint:form.constraint,format:form.format,mode:form.mode,target:form.target,
          refs:form.keepRefs?linked():undefined}};
    if(!value.name.trim()||!value.value.body?.trim()){setProblem('请填写名称和内容。');return;}
    if(isCard&&cards.some(c=>c.id!==card.id&&c.value.body.replace(/\s+/g,'')===card.text.replace(/\s+/g,''))){setProblem('相同内容已存在，可以直接勾选原卡。');return;}
    setBusy(true);setProblem('');
    const ok=await assets.save(value);
    if(ok){
      if(isCard)setCard({id:'',name:'',text:'',chapter:false});
      else{setTab('templates');}
      setProblem(isCard?'知识卡已保存，可在列表勾选。':'任务模板已保存，可从左边选择后填写。');
      toast('已保存在本机。','ok');
    }else setProblem('保存失败，请检查名称、字数和目标设置。');
    setBusy(false);
  }
  function cardSelector(){
    return <div className="nk-stack compact nk-scroll" style={{maxHeight:230}}>
      {cards.filter(matches).map(c=><div key={c.id} className="nk-row" style={{flexWrap:'nowrap'}}>
        <label className="nk-row fill" style={{flexWrap:'nowrap'}}><input type="checkbox" aria-label={'选择知识卡'+c.name} checked={chosen.includes(c.id)}
          onChange={()=>setChosen(old=>old.includes(c.id)?old.filter(id=>id!==c.id):[...old,c.id])}/><span className="cut" title={c.value.body}>{c.name} · {c.value.body.slice(0,45)}</span></label>
        {tab==='cards'&&<button className="flat" onClick={()=>{setCard({id:c.id,name:c.name,text:c.value.body,chapter:!!c.chapterId});setProblem('');}}>编辑</button>}
      </div>)}
      {!cards.length&&<small>还没有知识卡。先保存文风、常用要求或个人资料。</small>}
    </div>;
  }
  return <Modal title="创意与任务模板" close={close} busy={busy}>
    <div className="nk-body nk-stack">
      <div className="nk-row between"><div className="nk-tabs">{(['ideas','templates','cards'] as const).map(k=>
        <button key={k} aria-pressed={tab===k} onClick={()=>switchTab(k)}>{{ideas:'单项构思',templates:'任务模板',cards:'知识卡'}[k]}</button>)}</div>
        <small>先填要求并查看引用，回到写作助手后再生成。</small></div>
      {assets.error&&<div className="error">未能载入本书资料。</div>}
      {tab==='cards'?<div className="nk-grid">
        <div className="nk-box"><h3>组合知识卡 · 已选 {validCards.length} 张</h3>
          <input type="search" value={q} placeholder="搜索知识卡" onChange={e=>setQ(e.target.value)}/>{cardSelector()}
          <small>选中的卡片将以参考材料送给写手。相同内容只带一次，未选的卡片保持私有。</small>
          <button onClick={()=>setChosen([])}>清空本次选择</button>
        </div>
        <div className="nk-box">
          <div className="nk-row between"><h3>{card.id?'编辑知识卡':'新建知识卡'}</h3><button className="flat" onClick={()=>setCard({id:'',name:'',text:'',chapter:false})}><Plus size={13}/>新卡片</button></div>
          <input value={card.name} placeholder="名称，如对白习惯" maxLength={150} onChange={e=>setCard({...card,name:e.target.value})}/>
          <textarea rows={6} placeholder="常用要求、专用词汇、技法或设定" value={card.text} maxLength={30000} onChange={e=>setCard({...card,text:e.target.value})}/>
          <label><input type="checkbox" checked={card.chapter} onChange={e=>setCard({...card,chapter:e.target.checked})}/> 仅本章可用</label>
          <div className="nk-row">
            <button onClick={()=>void save()} disabled={busy}><Save size={14}/>保存知识卡</button>
            {card.id&&<button className="danger flat" disabled={busy} onClick={async()=>{
              if(window.confirm('删除这张知识卡？既有生成历史仍会保留。')&&await assets.remove(card.id))setCard({id:'',name:'',text:'',chapter:false});
            }}>删除</button>}
          </div>
        </div>
      </div>:<div className="nk-twin">
        <div className="nk-stack compact nk-scroll" style={{maxHeight:'51vh'}}>
          {tab==='ideas'?ideas.map((it,i)=><button className="item" key={it[0]} aria-pressed={form.name===it[0]} onClick={()=>load(ideaForm(i))}>
            <b>{it[0]}</b><small>{it[1]}</small></button>):<>
            <button className="item" aria-pressed={!form.id} onClick={()=>load(create())}><b>＋ 从本次要求创建</b><small>带入用途、目标字数和已选资料</small></button>
            <input type="search" value={q} placeholder="搜索模板" onChange={e=>setQ(e.target.value)}/>
            {templates.filter(matches).map(t=><button className="item" key={t.id} aria-pressed={form.id===t.id} onClick={()=>choose(t)}>
              <b>{t.name}</b><small>{t.chapterId?'本章':'本书'} · {t.value.mode==='all'?'通用':assistLabels[t.value.mode]}</small>
              {t.value.purpose&&<small>{t.value.purpose}</small>}</button>)}
          </>}
        </div>
        <div className="nk-box">
          {tab==='templates'?<>
            <div className="nk-row"><input value={form.name} className="fill" placeholder="模板名称" maxLength={100} onChange={e=>patch({name:e.target.value})}/>
              <select aria-label="模板用途" value={form.mode} onChange={e=>patch({mode:e.target.value as AssistMode})}>
                {Object.entries(assistLabels).map(([k,v])=><option value={k} key={k}>{v}</option>)}</select></div>
            <input placeholder="简短说明，方便以后查找" maxLength={80} value={form.purpose} onChange={e=>patch({purpose:e.target.value})}/>
          </>:<div className="nk-row between"><h3>{form.purpose}</h3>{badge('先讨论，不写入故事记忆','jade')}</div>}
          <label>任务要求<textarea rows={3} value={form.body} maxLength={5000} onChange={e=>patch({body:e.target.value})}
            placeholder="例如，让{{人物}}发现{{线索}}。用双花括号声明要填写的变量。"/></label>
          {tab==='templates'&&<>
            <small>用双花括号标出变量，如 {'{{人物}}'}。相同变量填写一次即可。</small>
            <div className="nk-fields">
              <label>限制条件<input placeholder="保留原意，不写心理旁白" value={form.constraint} onChange={e=>patch({constraint:e.target.value})}/></label>
              <label>输出格式<input placeholder="分三段，每段一件事" value={form.format} onChange={e=>patch({format:e.target.value})}/></label>
            </div>
            <div className="nk-row">
              {!['draft','chat'].includes(form.mode)&&<label>目标 <input type="number" min={10} max={20000} value={form.target||''} onChange={e=>patch({target:Number(e.target.value)})}/> 字</label>}
              <label><input type="checkbox" checked={form.chapter} onChange={e=>patch({chapter:e.target.checked})}/> 仅本章可用</label>
              <label><input type="checkbox" checked={form.keepRefs} onChange={e=>patch({keepRefs:e.target.checked})}/> 保存默认引用</label>
              <button className="flat" onClick={()=>{patch({refs:input.refs,keepRefs:true});setChosen(input.refs.cardIds??[]);}}>改用当前引用</button>
            </div>
            <details><summary>附带知识卡 · {validCards.length}</summary>{cardSelector()}</details>
          </>}
          {fields.length>0&&<div className="nk-fields">{fields.map(k=><label key={k}>{k}
            <input placeholder={'填写'+k} value={Object.hasOwn(values,k)?values[k]:''} maxLength={1000} onChange={e=>setValues({...values,[k]:e.target.value})}/></label>)}</div>}
          <details open={fields.length>0}><summary>实时预览 · {preview.length} / 5000 字符</summary><div style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}} className="quiet">{preview}</div></details>
          {(locked&&form.mode!=='chat'||form.mode==='draft'&&!ready)&&<p className="warn">本章当前状态不支持该任务，可切换为剧情讨论。</p>}
        </div>
      </div>}
      {problem&&<div className="warn">{problem}</div>}
    </div>
    <footer className="nk-row between">
      {tab==='cards'?<><small>知识卡默认不随章节自动发送</small><button className="ink" disabled={busy} onClick={()=>{setRefs({...input.refs,cardIds:validCards});close();}}>使用所选 {validCards.length} 张</button></>:<>
        <div className="nk-row">
          <button onClick={()=>void save()} disabled={busy||!form.name.trim()||!form.body.trim()}><Save size={14}/>{form.id?'更新模板':'保存为模板'}</button>
          {form.id&&<><button disabled={busy} onClick={()=>void save(true)}>另存一份</button>
            <button className="flat danger" title="删除模板" onClick={async()=>{if(form.id&&window.confirm('删除此模板？')&&await assets.remove(form.id))load(create());}}><Trash2 size={14}/></button></>}
        </div>
        <button className="ink" disabled={busy||!canUse} onClick={()=>{use(form.mode,preview,form.target,linked());close();}}>带入{assistLabels[form.mode]}<ArrowRight size={14}/></button>
      </>}
    </footer>
  </Modal>;
}

