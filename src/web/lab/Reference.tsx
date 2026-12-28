import { useMemo, useState } from 'react';
import { BookOpenCheck, FileUp } from 'lucide-react';
import { analysisText, dissect } from '../../shared/editorial';
import { withNumber } from '../../shared/studio';
import { countChars } from '../../shared/text';
import { message, number, uid } from '../studio/common';
import { decodeText, readWord, splitChapters, uploadLimit } from '../studio/files';
import { Batch } from './Batch';
import { SaveState, TextDownload, useNotebook, type LabProps } from './kit';
import { Transfer } from './Transfer';
type Section={title:string;body:string;id:string};
type Study={id:string;title:string;sections:Section[];reports:Record<string,string>;note:string;time:string};
export function Reference({bookId,data,seed}:LabProps){
  const doc=useNotebook<Study[]>(bookId,'studies',[]);
  const [raw,edit]=useState(seed),[title,name]=useState(''),[key,choose]=useState(''),[issue,warn]=useState('');
  const [source,mode]=useState<'text'|'book'>('text'),[from,start]=useState(1),[to,end]=useState(Math.min(50,Math.max(1,data.rows.length)));
  const [draft,preview]=useState<Section[]>([]),[selected,select]=useState<string[]>([]);
  const [combined,merge]=useState(false),[showInput,toggle]=useState(false),[item,focus]=useState(0);
  const [axis,ask]=useState('人物动机、阻力、节拍切换、叙述视角、结尾悬念');
  const study=doc.value.find(r=>r.id===key)??doc.value[0];
  const active=study?.sections,studyTitle=study?.title;
  const list=useMemo(()=>{
    if(!active)return [];
    const items=combined?[{id:'all',title:studyTitle+' · 合并',body:active}]:active;
    return items.map(({id,title,body})=>{
      const facts=dissect(body);
      return {id,title,facts,local:analysisText(title,body,facts)};
    });
  },[active,studyTitle,combined]);
  const section=list[item]??list[0],facts=section?.facts;
  function prepare(){
    warn('');
    const choices=source==='text'?splitChapters(raw,'numbered',title||'参考稿').filter(r=>r.body.trim()).map(x=>({...x,id:uid()})):
      data.rows.filter(r=>r.seq>=from&&r.seq<=to&&r.body).map(r=>({title:withNumber(r.seq,r.title),body:r.body,id:r.id}));
    if(!choices.length){warn('没有可用的正文，请检查文本或范围。');return;}
    preview(choices);select(choices.slice(0,50).map(r=>r.id));
  }
  function create(){
    const sections=draft.filter(x=>selected.includes(x.id));
    if(!sections.length||sections.length>50){warn('请选 1 到 50 章。');return;}
    if(sections.reduce((s,x)=>s+x.body.length,0)>5000000){warn('本次草稿较大，请按 500 万字符以内分批建档。');return;}
    const id=uid();
    doc.set(v=>[{id,title:title||sections[0]!.title,sections,reports:{},note:'',time:new Date().toISOString()},...v]);
    choose(id);toggle(false);preview([]);edit('');name('');warn('');focus(0);
  }
  const prompts=list.map(c=>({id:c.id,title:'拆书 · '+c.title,prompt:
    `只分析以下参考文本，按「${axis}」逐项拆解。引用短语并使用行首方括号内的正文段号作为证据，区分观察和推断。结尾提炼两个可迁移的写作方法，不复写原作。\n\n${c.facts.numbered}`}));
  const report=(s:typeof list[number])=>[s.local,study?.reports[s.id]||''].filter(Boolean).join('\n\n');
  return <div className="nk-stack">
    <div className="nk-row between"><div className="nk-row">
      <button className="ink" onClick={()=>toggle(!showInput)}><FileUp size={14}/>新建拆书</button>
      {study&&<select aria-label="分析记录" value={study.id} onChange={e=>{choose(e.target.value);focus(0);toggle(false);}}>
        {doc.value.map(s=><option key={s.id} value={s.id}>{s.title} · {s.sections.length} 章</option>)}</select>}
    </div><SaveState doc={doc}/></div>
    {(showInput||!study)&&<div className="nk-box">
      <div className="nk-row"><div className="nk-tabs">
        <button aria-pressed={source==='text'} onClick={()=>{mode('text');preview([]);}}>外部参考稿</button>
        <button disabled={!data.rows.length} aria-pressed={source==='book'} onClick={()=>{mode('book');preview([]);}}>从本书取材</button></div>
        <input className="fill" value={title} onChange={e=>name(e.target.value)} placeholder="分析项目名称"/></div>
      {source==='text'?<>
        <input type="file" accept=".docx,.txt,.md" aria-label="参考稿文件" onChange={async e=>{
          const f=e.target.files?.[0];if(!f)return;
          try{if(f.size>uploadLimit)throw new Error('请选择 20 MB 以内的文件。');
            const bytes=new Uint8Array(await f.arrayBuffer());
            edit(/\.docx$/i.test(f.name)?readWord(bytes):decodeText(bytes));name(f.name.replace(/\.[^.]+$/,''));preview([]);warn('');
          }catch(err){warn(message(err));}
        }}/>
        <textarea aria-label="参考稿原文" rows={6} placeholder="粘贴参考稿，或按章分段。" value={raw} onChange={e=>{edit(e.target.value);preview([]);}}/>
      </>:<div className="nk-row">从第 <input type="number" min={1} value={from} onChange={e=>{start(+e.target.value);preview([]);}}/> 章到第
        <input type="number" min={from} value={to} onChange={e=>{end(+e.target.value);preview([]);}}/> 章，按当前正文建副本</div>}
      <div className="nk-row between"><small>分析副本只存本机，不写入本书事实或模型记忆。每次最多 50 章。</small><button onClick={prepare}>预览分章</button></div>
      {!!draft.length&&<>
        <div className="nk-row"><b>选择 {selected.length} / {draft.length} 章</b><button onClick={()=>select([])}>全不选</button>
          <button onClick={()=>select(draft.slice(0,50).map(c=>c.id))}>前 50 章</button></div>
        <div className="nk-stack compact nk-scroll" style={{maxHeight:250}}>{draft.map(c=><label key={c.id}>
          <input type="checkbox" disabled={selected.length>=50&&!selected.includes(c.id)} checked={selected.includes(c.id)}
            onChange={e=>select(e.target.checked?[...selected,c.id]:selected.filter(id=>id!==c.id))}/> {c.title} · {number(countChars(c.body))} 字</label>)}</div>
        <button className="ink" disabled={!doc.ready||!selected.length} onClick={create}><BookOpenCheck size={15}/>建立分析副本</button>
      </>}
      {issue&&<p className="error">{issue}</p>}
    </div>}
    {study&&section&&facts&&<div className="lab-rail">
      <div className="nk-stack lab-list">
        <div className="nk-tabs"><button aria-pressed={!combined} onClick={()=>{merge(false);focus(0);}}>逐章</button><button aria-pressed={combined} onClick={()=>{merge(true);focus(0);}}>合并分析</button></div>
        {list.map((r,i)=><button className="item" key={r.id} aria-pressed={section.id===r.id} onClick={()=>focus(i)}><b>{r.title}</b><small>{number(r.facts.size)} 字 {study.reports[r.id]?' · 已有分析':''}</small></button>)}
        <button className="danger flat" onClick={()=>{if(window.confirm('删除这份分析副本和手记？不会删除源文件和本书章节。'))doc.set(v=>v.filter(s=>s.id!==study.id));}}>删除分析副本</button>
      </div>
      <div className="nk-stack">
        <div className="nk-box">
          <h2>{section.title}</h2>
          <div className="nk-metrics"><div>字数<b>{number(facts.size)}</b></div><div>段落<b>{facts.lines}</b></div><div>直接引语占比<b>{facts.talk}%</b></div>
            <div>我 / 咱 · 他 / 她 / 它<b>{facts.first} / {facts.third}</b></div></div>
          <small>{combined&&'正文连续编号，不计章名或空行。括号中标出原章与章内段号。'}本地按词句定位，每类最多列 5 处，代词和悬念提示仅供回查。</small>
          <div className="nk-grid">{facts.clues.map(x=><div key={x.title}>
            <h3>{x.title}</h3>{x.hits.map(h=><details key={h.para}><summary>第 {h.para} 段{h.source}　{h.quote.slice(0,38)}{h.hint&&<small>　{h.hint}</small>}</summary><p className="lab-text">{h.quote}</p></details>)}
            {!x.hits.length&&<small>{x.empty}</small>}
          </div>)}</div>
          <details><summary>查看原文</summary><div className="lab-preview lab-text">{facts.numbered}</div></details>
        </div>
        <div className="nk-box">
          <label>分析要求<input className="wide" value={axis} onChange={e=>ask(e.target.value)}/></label>
          <div className="nk-row">
            <Batch items={prompts} bookId={bookId} role="reader" label={combined?'合并拆解':'按章拆解 · '+list.length+' 项'}
              disabled={!axis.trim()} receive={async(row,answer)=>{
                doc.set(v=>v.map(s=>s.id!==study.id?s:{...s,reports:{...s.reports,[row.id]:answer}}));return doc.save();
              }}/>
            <Transfer bookId={bookId} title={section.title+' 拆书'} body={report(section)} initial="memo"/>
          </div>
          {study.reports[section.id]&&<p className="lab-text">{study.reports[section.id]}</p>}
          <label>我的手记<textarea value={study.note} rows={4} onChange={e=>doc.set(v=>v.map(s=>s.id===study.id?{...s,note:e.target.value}:s))}/></label>
          <div className="nk-row"><TextDownload name={study.title+'-分析'} text={list.map(report).join('\n\n')+'\n\n'+study.note}/>
            <button disabled={!study.note.trim()} onClick={()=>open('radar',study.note)}>用手记找选题</button></div>
        </div>
      </div>
    </div>}
  </div>;
}

