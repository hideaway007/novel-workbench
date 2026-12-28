import { ArrowDown, ArrowUp, Plus, Save, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { checkFlow, choices, fieldLabels, fillTemplate, newField, newStep, type Flow, type FlowField, type FlowStep } from '../../shared/flows';
import { textRoles, type TextRole } from '../../shared/lab';
import { useModels } from './kit';

type Options=Partial<Record<FlowField['kind'],{id:string;label:string;text:string}[]>>;
type Values=Record<string,string>;
export function Inputs({fields,options,values,change}:{fields:FlowField[];options:Options;values:Values;change:(v:Values)=>void}){
  return <>{fields.map((f,i)=>{
    const v=Object.hasOwn(values,f.name)?values[f.name]!:'';
    const set=(text:string)=>change({...values,[f.name]:text});
    const items=choices(f),active=v.split('\n').filter(Boolean);
    const source=options[f.kind]??[];
    return <label key={i} className="nk-stack tight"><span>{f.label||'字段 '+(i+1)} {f.required&&<span style={{color:'var(--accent)'}}>*</span>}</span>
      {f.kind==='text'?<textarea aria-label={f.label} value={v} rows={4} onChange={e=>set(e.target.value)}/>:
        f.kind==='number'?<input aria-label={f.label} type="number" value={v} onChange={e=>set(e.target.value)}/>:
        f.kind==='multi'?<span className="nk-row">{items.map(item=><button key={item} type="button" aria-pressed={active.includes(item)}
          onClick={e=>{e.preventDefault();set((active.includes(item)?active.filter(c=>c!==item):[...active,item]).join('\n'));}}>{item}</button>)}</span>:
        <select value={v} aria-label={f.label} onChange={e=>set(e.target.value)}>
          <option value="">请选择{fieldLabels[f.kind]}</option>
          {f.kind==='single'?items.map(t=><option key={t}>{t}</option>):source.map(o=><option value={o.id} key={o.id}>{o.label}</option>)}
        </select>}
      {options[f.kind]&&<small>{source.length?(source.find(s=>s.id===v)?.text??'只会携带所选条目。').slice(0,100):'暂无可用材料，可先关联作品或切换所在章。'}</small>}
    </label>;
  })}</>;
}
export function asValues(fields:FlowField[],input:Values,options:Options,relaxed=false){
  const values:Values={};let error='';
  for(const field of fields){
    const key=field.name;
    const v=Object.hasOwn(input,key)?input[key]!.trim():'';
    const opts=options[field.kind];
    const value=opts?opts.find(o=>o.id===v)?.text??'':v;
    const invalid=!value&&field.required||field.kind==='number'&&v!==''&&!Number.isFinite(Number(v))||
      ['single','multi'].includes(field.kind)&&v!==''&&v.split('\n').some(s=>!choices(field).includes(s));
    if(invalid&&!error&&!relaxed)error='请检查「'+field.label+'」的输入。';
    values[key]=value;
  }
  return {values,error};
}
export function initialFields(spec:Flow,seed=''){
  const first=spec.fields.find(f=>f.kind==='text');
  return Object.fromEntries(spec.fields.map(f=>[f.name,first===f&&seed?seed:f.initial]));
}
function ordered<T>(list:T[],i:number,d:number){
  const out=[...list];out.splice(i+d,0,...out.splice(i,1));return out;
}
function Order({index,n,move,remove}:{index:number;n:number;move:(d:number)=>void;remove:()=>void}){
  return <div className="nk-row compact">
    <button className="flat" title="上移" disabled={!index} onClick={()=>move(-1)}><ArrowUp size={13}/></button>
    <button className="flat" title="下移" disabled={index===n-1} onClick={()=>move(1)}><ArrowDown size={13}/></button>
    <button className="flat danger" title="移除" onClick={remove}><Trash2 size={13}/></button>
  </div>;
}
export function Markdown({body}:{body:string}){
  return <div className="lab-text">{body.split('\n').map((l,i)=>{
    const h=l.match(/^(#{1,4})\s+(.+)/);
    return h?<h3 style={{fontSize:h[1]!.length===1?19:16,margin:'10px 0 6px'}} key={i}>{h[2]}</h3>:
      <div key={i}>{(l||' ').replace(/^[-*]\s+/,'• ').split(/(\*\*[^*]+\*\*)/).map((s,i)=>i%2?<b key={i}>{s.slice(2,-2)}</b>:s)}</div>;
  })}</div>;
}
export function FlowEditor({base,options,save,close,prompts}:{base:Flow;options:Options;save:(spec:Flow)=>void;close:()=>void;prompts:{id:string;name:string;text:string}[]}){
  const [f,set]=useState(base),[values,change]=useState<Values>(initialFields(base));
  const [kind,useKind]=useState<FlowField['kind']>('text');
  const {models}=useModels();
  const patch=(p:Partial<Flow>)=>set(old=>({...old,...p}));
  const field=(i:number,p:Partial<FlowField>)=>patch({fields:f.fields.map((v,j)=>i===j?{...v,...p}:v)});
  const step=(i:number,p:Partial<FlowStep>)=>patch({steps:f.steps.map((v,j)=>i===j?{...v,...p}:v)});
  const names=(n:number)=>[...f.fields.map(f=>f.name),...f.steps.slice(0,n).map(s=>s.out)].filter(Boolean);
  const error=checkFlow(f);
  const sample={...asValues(f.fields,values,options,true).values,...Object.fromEntries(f.steps.map(x=>[x.out,'〔'+x.label+' 的输出〕']))};
  return <div className="lab-split">
    <div className="nk-stack">
      <div className="nk-box">
        <input aria-label="工作流名称" value={f.title} maxLength={140} onChange={e=>patch({title:e.target.value})}/>
        <input value={f.desc} placeholder="描述用途和预期结果" maxLength={2000} onChange={e=>patch({desc:e.target.value})}/>
        <label><input type="checkbox" checked={f.auto} onChange={e=>patch({auto:e.target.checked})}/> 默认连续执行，仍可在步骤之间停下</label>
      </div>
      <div className="nk-box">
        <div className="nk-row between"><h3>01　输入表单</h3><div className="nk-row">
          <select aria-label="字段类型" value={kind} onChange={e=>useKind(e.target.value as FlowField['kind'])}>
            {Object.entries(fieldLabels).map(([k,v])=><option key={k} value={k}>{v}</option>)}</select>
          <button disabled={f.fields.length>=30} onClick={()=>{
            let i=f.fields.length+1;while(names(f.steps.length).includes('input_'+i))i++;
            patch({fields:[...f.fields,newField(i,kind)]});
          }}><Plus size={13}/>添加字段</button>
        </div></div>
        {f.fields.map((v,i)=><div key={i} className="nk-stack compact rule">
          <div className="nk-row between"><b>{fieldLabels[v.kind]}</b>
            <label><input type="checkbox" checked={v.required} onChange={e=>field(i,{required:e.target.checked})}/> 必填</label>
            <Order index={i} n={f.fields.length} move={d=>patch({fields:ordered(f.fields,i,d)})} remove={()=>patch({fields:f.fields.filter(x=>x!==v)})}/></div>
          <div className="nk-fields"><label>显示标题<input value={v.label} maxLength={140} onChange={e=>field(i,{label:e.target.value})}/></label>
            <label>变量名<input value={v.name} maxLength={50} onChange={e=>field(i,{name:e.target.value})}/></label></div>
          {['single','multi'].includes(v.kind)&&<input value={v.choices} placeholder="用逗号分隔选项" onChange={e=>field(i,{choices:e.target.value})}/>}
          {['text','number','single','multi'].includes(v.kind)&&<input placeholder="默认输入，可留空" value={v.initial} onChange={e=>field(i,{initial:e.target.value})}/>}
        </div>)}
      </div>
      <div className="nk-box">
        <div className="nk-row between"><h3>02　处理步骤</h3><button disabled={f.steps.length>=15} onClick={()=>{
          let n=f.steps.length+1;while(names(f.steps.length).includes('output_'+n))n++;
          patch({steps:[...f.steps,newStep(n)]});
        }}>＋ 添加步骤</button></div>
        {f.steps.map((v,i)=><div key={i} className="nk-stack compact rule">
          <div className="nk-row between"><b>第 {i+1} 步</b><Order index={i} n={f.steps.length} move={d=>patch({steps:ordered(f.steps,i,d)})} remove={()=>patch({steps:f.steps.filter(x=>x!==v)})}/></div>
          <div className="nk-fields">
            <label>步骤名<input value={v.label} onChange={e=>step(i,{label:e.target.value})}/></label>
            <label>输出变量<input value={v.out} onChange={e=>step(i,{out:e.target.value})}/></label></div>
          <label>处理方式<select value={v.local?'local':v.role} onChange={e=>step(i,e.target.value==='local'?{local:true}:{role:e.target.value as TextRole,local:false})}>
            <option value="local">本地拼接 · 不调用模型</option>
            {Object.entries(textRoles).map(([k,t])=><option key={k} value={k}>{t} · {models.find(m=>m.role===k)?.model??'未配置'}</option>)}</select></label>
          {!!prompts.length&&<select aria-label="插入任务模板" value="" onChange={e=>{
            const item=prompts.find(p=>p.id===e.target.value);if(item)step(i,{prompt:v.prompt+'\n'+item.text});
          }}><option value="">从本书任务模板插入指令</option>{prompts.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select>}
          <textarea aria-label={'第 '+(i+1)+' 步要求'} value={v.prompt} rows={4} onChange={e=>step(i,{prompt:e.target.value})}/>
          <div className="nk-row compact"><small>插入变量</small>{names(i).map((k,n)=><button key={n} className="flat" onClick={()=>step(i,{prompt:v.prompt+' @'+k+' '})}>@{k}</button>)}</div>
          <details><summary>另附参考材料 · {v.refs.length}</summary><div className="nk-row">{names(i).map((k,n)=><label key={n}>
            <input type="checkbox" checked={v.refs.includes(k)} onChange={e=>step(i,{refs:e.target.checked?[...v.refs,k]:v.refs.filter(n=>n!==k)})}/> {k}</label>)}</div></details>
          <label><input type="checkbox" checked={v.pause} onChange={e=>step(i,{pause:e.target.checked})}/> 本步结束后暂停校对</label>
        </div>)}
      </div>
      <div className="nk-box"><h3>03　最终排版</h3>
        <textarea rows={6} aria-label="输出模板" value={f.layout} onChange={e=>patch({layout:e.target.value})}/>
        <div className="nk-row">{names(f.steps.length).map((k,i)=><button className="flat" key={i} onClick={()=>patch({layout:f.layout+'\n@'+k})}>@{k}</button>)}</div>
      </div>
    </div>
    <aside className="nk-box lab-preview-pane">
      <div className="nk-row between"><h3>实时表单预览</h3><div className="nk-row">
        <button onClick={()=>{if(f===base||window.confirm('放弃本次未保存的编辑？'))close();}}>取消</button>
        <button className="ink" disabled={!!error} onClick={()=>save(flowSchemaCopy(f))}><Save size={14}/>保存工作流</button></div></div>
      {error&&<p className="warn">{error}</p>}
      <Inputs fields={f.fields} options={options} values={values} change={change}/>
      <h3 className="rule">排版预览</h3><small>支持 @变量、双花括号、标题、粗体和列表。输入仅供预览。</small>
      <Markdown body={fillTemplate(f.layout,sample)}/>
    </aside>
  </div>;
}
function flowSchemaCopy(value:Flow){return JSON.parse(JSON.stringify(value)) as Flow;}

