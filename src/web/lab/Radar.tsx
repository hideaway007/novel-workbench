import { useMemo, useState } from 'react';
import { BookmarkPlus, ExternalLink, Rss, ScanSearch } from 'lucide-react';
import { keywords, readRanks, type RankItem } from '../../shared/editorial';
import { message, uid } from '../studio/common';
import { decodeText } from '../studio/files';
import { Clipboard, SaveState, TaskButton, type LabProps, useNotebook } from './kit';
import { Transfer } from './Transfer';

const platforms=['番茄','红果','抖音','快手','起点','七猫','综合热搜','其他'];
type Board={id:string;platform:string;category:string;metric:string;date:string;source:string;items:RankItem[]};
type Concept={id:string;name:string;draft:string;source:string};
function link(v:string){try{const u=new URL(v);if(['http:','https:'].includes(u.protocol)&&!u.username&&!u.password)return u.href;}catch{/* 纯文本来源 */}return '';}
function parseFeed(text:string){
  if(!text.trim().startsWith('<'))return readRanks(text);
  if(/<!DOCTYPE|<!ENTITY/iu.test(text))throw new Error('请使用普通 RSS 或 Atom 订阅。');
  const doc=new DOMParser().parseFromString(text,'application/xml');
  const rows=[...doc.querySelectorAll('item,entry')];
  return readRanks(JSON.stringify(rows.map(r=>({title:r.querySelector('title')?.textContent,link:r.querySelector('link')?.getAttribute('href')||r.querySelector('link')?.textContent,
    intro:(r.querySelector('description,summary')?.textContent??'').replace(/<[^>]+>/gu,'').slice(0,600)}))));
}
const day=()=>new Date().toLocaleDateString('sv-SE');
export function Radar({bookId,seed,open}:LabProps){
  const doc=useNotebook<{boards:Board[];ideas:Concept[]}>('global','radar',{boards:[],ideas:[]});
  const [source,url]=useState(''),[platform,change]=useState('番茄'),[category,genre]=useState('新书'),[date,setDate]=useState(day),[metric,unit]=useState('在读');
  const [expanded,show]=useState(false),[loading,busy]=useState(false),[raw,edit]=useState(''),[issue,alert]=useState('');
  const [channel,setChannel]=useState('全部'),[key,choose]=useState(''),[focus,setFocus]=useState(''),[custom,watch]=useState('');
  const [entry,select]=useState(''),[size,more]=useState(40),[desc,write]=useState(seed),[title,name]=useState(''),[from,origin]=useState('');
  const [q,ask]=useState(''),[answer,setAnswer]=useState('');
  const boards=doc.value.boards,filtered=boards.filter(b=>channel==='全部'||b.platform===channel);
  const board=filtered.find(b=>b.id===key)??filtered[0];
  const items=board?.items??[];
  const words=useMemo(()=>keywords(items.map(b=>b.name+' '+b.tags),custom),[board,custom]);
  const results=items.filter(item=>(item.name+item.tags+item.intro).includes(focus.trim()));
  const selected=results.find(b=>b.name===entry)??results[0];
  const refs=filtered.flatMap(b=>b.items.filter(x=>focus&&(x.name+x.tags).includes(focus)).map(x=>({b,x})));
  const fallback=`${board?.platform??''} ${board?.category??''} ${board?.date??''}`;
  function importRows(text:string,sourceName:string){
    const rows=parseFeed(text).sort((a,b)=>a.rank-b.rank);
    if(!rows.length)throw new Error('没有读到标题。可直接粘贴，每行一条。');
    const item:Board={platform,category,date,metric,source:sourceName,id:uid(),items:rows};
    doc.set(v=>({...v,boards:[item,...v.boards]}));choose(item.id);setChannel(platform);setFocus('');select('');edit('');show(false);alert('');
  }
  async function read(feed=false){
    busy(true);alert('');
    try{
      if(!feed){importRows(raw,source||'手动整理');return;}
      const u=link(source);if(!u.startsWith('https://'))throw new Error('请填写可公开访问的 HTTPS 数据源。');
      const res=await fetch(u,{credentials:'omit',referrerPolicy:'no-referrer',signal:AbortSignal.timeout(18000)});
      if(!res.ok||Number(res.headers.get('content-length')||0)>5e6)throw new Error('数据源没有响应或超过 5 MB。');
      const data=await res.text();if(data.length>5e6)throw new Error('来源内容过大。');
      importRows(data,u);
    }catch(e){alert(e instanceof TypeError?'来源不允许浏览器直接读取。可导入已取得的榜单文件，或粘贴文本。':message(e));}
    finally{busy(false);}
  }
  function start(what:string){
    const keyword=focus||what;
    const evidence=selected&&board?fallback+' · '+what+(selected.tags?' · '+selected.tags:''):'自选题材';
    name(keyword);origin(evidence);ask('');setAnswer('');
    write(['故事核心　'+keyword,'人物目标　谁最想得到它，为什么非得现在？','冲突　对手也需要它，双方只够成全一个人。','代价　每次靠近目标，要放弃什么？','落笔　先写一次失败，结尾露出改变局面的证据。'].join('\n'));
  }
  const question=`只提炼故事机制，不改写上榜作品。用「核心冲突、主角选择、代价、三种开头」给出落笔建议。不得编造市场表现。
选题来源：${from}
已有构思：${desc}
${answer?'上次讨论：'+answer:''}
${q?'本次追问：'+q:''}`;
  return <div className="nk-stack">
    <div className="nk-row between"><div className="nk-row"><button className="ink" onClick={()=>show(!expanded)}><Rss size={15}/>{expanded?'收起导入':'导入榜单'}</button>
      <select aria-label="筛选平台" value={channel} onChange={e=>{setChannel(e.target.value);setFocus('');}}>{['全部',...platforms].map(x=><option key={x}>{x}</option>)}</select>
      {board&&<select aria-label="切换榜单" value={board.id} onChange={e=>{choose(e.target.value);setFocus('');}}>
        {filtered.map(b=><option key={b.id} value={b.id}>{b.platform} · {b.category} · {b.date}</option>)}</select>}
      </div><SaveState doc={doc}/></div>
    {(expanded||!boards.length)&&<section className="nk-box">
      <h3>从榜单、热搜或一条灵感开始</h3>
      <div className="nk-fields">
        <label>平台<select value={platform} onChange={e=>change(e.target.value)}>{platforms.map(x=><option key={x}>{x}</option>)}</select></label>
        <label>频道与分类<input placeholder="女频 · 悬疑 · 阅读榜" value={category} onChange={e=>genre(e.target.value)}/></label>
        <label>指标口径<input value={metric} onChange={e=>unit(e.target.value)}/></label>
        <label>统计日期<input type="date" value={date} onChange={e=>setDate(e.target.value)}/></label>
      </div>
      <div className="nk-row"><input className="fill" placeholder="来源名称或允许跨域读取的 HTTPS 数据源" value={source} onChange={e=>url(e.target.value)}/>
        <button disabled={!doc.ready||!source||loading} onClick={()=>void read(true)}>读取订阅</button></div>
      <textarea aria-label="榜单文本" rows={4} value={raw} onChange={e=>edit(e.target.value)} placeholder={'每行一个标题，或粘贴表格\\n标题,热度,题材,原文,简介'}/>
      <div className="nk-row between"><input type="file" accept=".csv,.tsv,.txt,.json,.xml,.rss" onChange={async e=>{
        const f=e.target.files?.[0];if(!f)return;
        try{if(f.size>5e6)throw new Error('单份资料限制 5 MB。');edit(decodeText(new Uint8Array(await f.arrayBuffer())));url(f.name);alert('');}catch(err){alert(message(err));}
      }}/>
      <button className="ink" disabled={!doc.ready||loading||!raw.trim()||!date||!category.trim()} onClick={()=>void read()}>保存榜单</button></div>
      <small>支持 CSV、TSV、TXT、JSON、RSS 和 Atom。CSV 中含英文逗号或换行的内容请用英文双引号包住。按来源分榜保存，指标不跨榜相加。未接入来源时不会展示虚构排名。</small>
      {issue&&<p className="error">{issue}</p>}
    </section>}
    <div className="lab-split"><section className="nk-stack">
      {board?<div className="nk-box">
        <div className="nk-row between"><h3>{fallback} · {items.length} 条</h3><button className="flat danger" onClick={()=>{
          if(window.confirm('移除本次榜单快照？收藏的选题仍会保留。')){doc.set(d=>({...d,boards:d.boards.filter(x=>x.id!==board.id)}));setFocus('');}
        }}>移除快照</button></div>
        <small>数据来源　{link(board.source)?<a href={link(board.source)} target="_blank" rel="noreferrer">查看来源</a>:board.source}</small>
        <div className="nk-row"><input className="fill" type="search" value={focus} onChange={e=>{setFocus(e.target.value);more(40);}} placeholder="搜索标题、标签和简介"/>
          <input className="fill" value={custom} placeholder="关注词，逗号分隔" onChange={e=>watch(e.target.value)}/></div>
        <div className="nk-row compact">{words.slice(0,18).map(([word,n])=><button key={word} aria-pressed={focus===word} onClick={()=>setFocus(word===focus?'':word)}>{word} · {n}</button>)}</div>
        {focus&&<details><summary>{refs.length} 条跨榜标题或标签命中</summary>
          {refs.slice(0,60).map(({x,b},i)=><button key={i} className="item" onClick={()=>{choose(b.id);select(x.name);}}>{b.platform} · {b.date} · {x.name}</button>)}</details>}
        <div className="lab-list nk-stack compact">{results.slice(0,size).map((x,i)=><button className="item" key={i} aria-pressed={x===selected} onClick={()=>select(x.name)}>
          <span className="nk-row between"><b>{x.rank}　{x.name}</b><small>{x.score&&x.score+' '+board.metric}</small></span>{x.tags&&<small>{x.tags}</small>}</button>)}
          {size<results.length&&<button onClick={()=>more(v=>v+40)}>更多条目</button>}</div>
        {selected&&<><p className="lab-text">{selected.intro}</p><div className="nk-row">
          <button className="ink" onClick={()=>start(selected.name)}><ScanSearch size={14}/>提炼故事机制</button>
          {link(selected.url)&&<a href={link(selected.url)} target="_blank" rel="noreferrer"><ExternalLink size={13} className="inline"/> 原条目</a>}</div></>}
      </div>:<div className="nk-box"><h3>自选题材</h3><input value={focus} onChange={e=>setFocus(e.target.value)} placeholder="例如，回乡守夜人"/>
        <button disabled={!focus.trim()} onClick={()=>start(focus)}>从这个词开始</button></div>}
      <section className="nk-box"><h3>选题收藏 · {doc.value.ideas.length}</h3>
        {doc.value.ideas.map(i=><div className="nk-row" key={i.id}>
          <button className="item fill" onClick={()=>{name(i.name);write(i.draft);origin(i.source);setAnswer('');}}><b>{i.name}</b><small>{i.source}</small></button>
          <button className="flat" onClick={()=>{if(window.confirm('移除此条收藏？'))doc.set(v=>({...v,ideas:v.ideas.filter(k=>k.id!==i.id)}));}}>移除</button></div>)}</section>
    </section>
    <section className="nk-box">
      <h3>故事机制与落笔方向</h3><input placeholder="选题名称" value={title} onChange={e=>name(e.target.value)}/>
      <small>{from||'从左边带入热词，或直接写一个点子。'}</small>
      <textarea rows={9} aria-label="故事构思" value={desc} onChange={e=>write(e.target.value)}/>
      <div className="nk-row">
        <button disabled={!doc.ready||!desc.trim()||!title.trim()} onClick={()=>doc.set(v=>({...v,ideas:[{id:uid(),name:title,draft:desc,source:from},...v.ideas]}))}><BookmarkPlus size={14}/>收藏选题</button>
        <button disabled={!desc.trim()} onClick={()=>open('pack',desc)}>拟书名与简介</button>
        <button disabled={!desc.trim()} onClick={()=>open('workflow',desc)}>带入工作流</button>
        <Transfer bookId={bookId} title={title||'选题'} body={desc} initial="new" label="转为新书草稿"/>
      </div>
      <h3 className="rule">继续追问</h3><textarea rows={2} value={q} placeholder="哪一个冲突最适合第一章？" onChange={e=>ask(e.target.value)}/>
      <div className="nk-row"><TaskButton bookId={bookId} prompt={question} title="选题追问" disabled={!desc.trim()} role="planner" label="讨论落笔方向" onResult={setAnswer}/><Clipboard text={desc}/></div>
      {answer&&<><div className="lab-text">{answer}</div><button onClick={()=>{write(desc+'\n'+answer);setAnswer('');}}>加入构思</button></>}
    </section></div>
  </div>;
}

