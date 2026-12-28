import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, BookMarked, FolderPlus, Inbox, Plus, Save } from 'lucide-react';
import { emptyMemo, type Note } from '../../shared/lab';
import { withNumber, type ChapterInput } from '../../shared/studio';
import { useUiStore } from '../store/ui';
import { Modal, message, post, uid, useManuscript } from '../studio/common';
import { duplicateHints, splitChapters } from '../studio/files';
import { Clipboard, SaveState, TextDownload, useNotebook, useShelf, type LabProps } from './kit';
import { formatLocalTime } from '../api/client';

const sendModes={memo:'全局笔记',note:'作品便笺',version:'章节备用稿',card:'本书知识卡',chapters:'拆章追加',new:'另建作品'} as const;
type Target=keyof typeof sendModes;
export function Transfer({bookId,seq,body,title,label='转存',initial}:{bookId:string;seq?:number;body:string;title:string;label?:string;initial?:Target}){
  const [show,setShow]=useState(false);
  return <><button disabled={!body.trim()} onClick={()=>setShow(true)}><Inbox size={14}/>{label}</button>
    {show&&<Destination {...{bookId,seq,body,title,initial}} close={()=>setShow(false)}/>}</>;
}
function Destination({bookId,seq,body,title,initial,close}:{bookId:string;seq?:number;body:string;title:string;close:()=>void;initial?:Target}){
  const shelf=useShelf(),books=shelf.data?.books??[];
  const qc=useQueryClient(),toast=useUiStore(s=>s.pushToast);
  const memo=useNotebook('global','notes',emptyMemo);
  const [mode,setMode]=useState<Target>(initial??(bookId==='global'?'memo':'version'));
  const [book,changeBook]=useState(bookId==='global'?'':bookId);
  const [name,rename]=useState(title.slice(0,100)),[text,edit]=useState(body),[chapter,select]=useState('');
  const [busy,setBusy]=useState(false),[issue,alert]=useState(''),[batch]=useState(uid);
  const [folder,assign]=useState('');
  const [parts,split]=useState<(ChapterInput&{include:boolean})[]>([]);
  const needBook=!['memo','new'].includes(mode),needChapter=['version','note'].includes(mode);
  const dest=books.find(x=>x.id===book),target=useManuscript(book,needBook&&!!dest);
  const rows=target.data?.rows??[];
  const row=chapter?rows.find(r=>r.id===chapter):rows.find(r=>r.seq===(bookId===book?seq:1))??rows[0];
  const selected=parts.filter(p=>p.include);
  const importing=mode==='chapters'||mode==='new';
  const hints=importing?duplicateHints(parts,mode==='new'?[]:rows):[];
  const ok=!!name.trim()&&!!text.trim()&&(!needBook||!!dest&&target.isSuccess)&&(!needChapter||!!row)&&
    (!importing||selected.length>0&&selected.every(x=>x.title.trim()&&x.body.trim()))&&(mode!=='memo'||memo.ready);
  function preview(value:string,one=false){
    split(splitChapters(value,one?'single':'auto',name).map(c=>({...c,include:!!c.body})));
  }
  async function transfer(){
    if(!ok||busy)return;
    setBusy(true);alert('');
    try{
      if(mode==='memo'){
        const item:Note={id:batch,name,body:text,source:title,folder,at:new Date().toISOString()};
        memo.set(v=>({...v,items:[item,...v.items.filter(n=>n.id!==batch)]}));
        if(!await memo.save())throw new Error('全局笔记未保存，请先处理存储冲突。');
      }else if(mode==='card')await post('/api/books/'+book+'/assets',{kind:'card',name,value:{body:text},chapterId:null});
      else if(mode==='note')await post('/api/chapters/'+row!.id+'/assist/notes',{body:text});
      else if(mode==='version')await post('/api/chapters/'+row!.id+'/versions',{action:'branch',name,body:text});
      else await post('/api/library/import',{bookId:mode==='new'?undefined:book,title:mode==='new'?name:dest!.title,
        batch,expectedLast:mode==='new'?0:rows.at(-1)?.seq??0,chapters:selected.map(({title,body})=>({title,body}))});
      await Promise.all(['books','book','library','manuscript','chapter-versions','assist-catalog','author-assets','chapter-desk','outline']
        .map(k=>qc.invalidateQueries({queryKey:[k]})));
      toast('已存入'+(mode==='memo'?'全局笔记':'《'+(mode==='new'?name:dest?.title)+'》 · '+sendModes[mode])+'。原稿未改动。','ok');close();
    }catch(e){alert(message(e));}finally{setBusy(false);}
  }
  return <Modal title="转存候选与笔记" close={close} busy={busy}>
    <div className="nk-body nk-stack">
      <div className="nk-tabs">{(Object.keys(sendModes) as Target[]).map(k=><button key={k} aria-pressed={mode===k}
        disabled={busy} onClick={()=>{setMode(k);alert('');if(k==='new'||k==='chapters')preview(text);}}>{sendModes[k]}</button>)}</div>
      <div className="nk-fields">
        {needBook&&<label>目标作品<select aria-label="目标作品" value={book} onChange={e=>{changeBook(e.target.value);select('');}}>
          <option value="">请选择</option>{books.map(b=><option key={b.id} value={b.id}>{b.title} {b.id===bookId?'· 当前作品':''}</option>)}</select></label>}
        {needChapter&&<label>目标章节<select aria-label="目标章节" value={row?.id??''} onChange={e=>select(e.target.value)}>
          {rows.map(c=><option key={c.id} value={c.id}>{withNumber(c.seq,c.title)}</option>)}</select></label>}
        {mode==='memo'&&<label>笔记目录<select value={folder} onChange={e=>assign(e.target.value)}><option value="">未分类</option>
          {memo.value.folders.map(f=><option key={f}>{f}</option>)}</select></label>}
        <label>{mode==='new'?'新书书名':'名称'}<input maxLength={100} value={name} onChange={e=>rename(e.target.value)}/></label>
      </div>
      {needBook&&dest&&<div className="ok">写入《{dest.title}》{needChapter&&row?' · '+withNumber(row.seq,row.title):''}　
        {mode==='version'?'仅另存，可在目标章节的版本对比中查看。':mode==='chapters'?'从第 '+((rows.at(-1)?.seq??0)+1)+' 章开始，仅追加未确认草稿。':'仅手动引用后才会发送给模型。'}</div>}
      {needChapter&&target.isSuccess&&!row&&<p className="warn">目标作品还没有章节，可改选拆章追加。</p>}
      {importing?<><div className="nk-row"><button onClick={()=>preview(text)}>智能分章</button><button onClick={()=>preview(text,true)}>合为一章</button><small>重新分章会从原始候选读取</small></div>
        {parts.map((p,i)=><div key={i} className="nk-box compact">
          <div className="nk-row"><input type="checkbox" aria-label={'加入第'+(i+1)+'项'} checked={p.include} onChange={e=>split(parts.map((v,j)=>j===i?{...p,include:e.target.checked}:v))}/>
            <input className="fill" value={p.title} onChange={e=>split(parts.map((v,j)=>j===i?{...p,title:e.target.value}:v))}/>
            {!!hints[i]?.length&&<small className="warn">{hints[i]?.join(' · ')}</small>}</div>
          <textarea rows={3} value={p.body} onChange={e=>split(parts.map((v,j)=>j===i?{...p,body:e.target.value}:v))}/></div>)}</>:
        <label>将保存的内容<textarea rows={8} value={text} onChange={e=>edit(e.target.value)}/></label>}
      {issue&&<div className="error">{issue}</div>}
    </div>
    <footer className="nk-row between"><small>不会覆盖正文、改变已发布状态或确认事实。</small>
      <button className="ink" disabled={!ok||busy} onClick={()=>void transfer()}><Save size={14}/>确认{importing?'转入 '+selected.length+' 章':'转存'}</button></footer>
  </Modal>;
}

export function Notes({bookId,seq,seed,open}:LabProps){
  const doc=useNotebook('global','notes',emptyMemo),{value,set}=doc;
  const [key,select]=useState(''),[q,search]=useState(''),[folder,browse]=useState('*');
  const items=value.items.filter(x=>(folder==='*'||x.folder===folder)&&(x.name+x.body+x.source).toLowerCase().includes(q.toLowerCase()))
    .sort((a,b)=>Number(!!b.pin)-Number(!!a.pin));
  const note=items.find(x=>x.id===key)??items[0];
  const toast=useUiStore(s=>s.pushToast);
  function add(body=''){
    const item:Note={id:uid(),name:body?body.slice(0,25):'新笔记',body,source:'作者手记',at:new Date().toISOString(),folder:folder==='*'?'':folder};
    set(v=>({...v,items:[item,...v.items]}));select(item.id);search('');
  }
  function change(patch:Partial<Note>){
    if(note)set(v=>({...v,items:v.items.map(n=>n.id===note.id?{...n,...patch,at:new Date().toISOString()}:n)}));
  }
  function newFolder(){
    const name=window.prompt('新建全局笔记目录')?.trim().slice(0,60);
    if(!name||name==='*')return;
    if(value.folders.includes(name)){toast('已存在同名目录。','info');return;}
    set(v=>({...v,folders:[...v.folders,name]}));browse(name);
  }
  return <div className="nk-stack">
    <div className="nk-row between"><div className="nk-row">
      <button className="ink" disabled={!doc.ready} onClick={()=>add()}><Plus size={15}/>新建笔记</button>
      <button disabled={!doc.ready} onClick={newFolder}><FolderPlus size={15}/>新目录</button>
      {seed&&<button disabled={!doc.ready} onClick={()=>add(seed)}>保存带入的文字</button>}
    </div><SaveState doc={doc}/></div>
    <div className="nk-twin">
      <section className="nk-box lab-list">
        <input type="search" value={q} placeholder="搜标题、来源和正文" onChange={e=>search(e.target.value)}/>
        <select aria-label="笔记目录" value={folder} onChange={e=>browse(e.target.value)}>
          <option value="*">所有笔记 · {value.items.length}</option><option value="">未分类</option>{value.folders.map(f=><option key={f}>{f}</option>)}</select>
        {folder&&folder!=='*'&&<button className="flat" onClick={()=>{
          if(!window.confirm('移除目录并保留其中的所有笔记？'))return;
          set(v=>({folders:v.folders.filter(f=>f!==folder),items:v.items.map(n=>n.folder===folder?{...n,folder:''}:n)}));browse('*');
        }}>移除目录</button>}
        {items.map(n=><button className="item" key={n.id} aria-pressed={note?.id===n.id} onClick={()=>select(n.id)}>
          <b className="cut">{n.pin?'★ ':''}{n.name||'未命名'}</b><small>{n.folder||'未分类'} · {formatLocalTime(n.at)}</small></button>)}
      </section>
      {note?<div className="nk-box">
        <div className="nk-row"><input aria-label="笔记标题" className="fill" maxLength={120} value={note.name} onChange={e=>change({name:e.target.value})}/>
          <button aria-pressed={!!note.pin} onClick={()=>change({pin:!note.pin})}>{note.pin?'取消置顶':'置顶'}</button></div>
        <div className="nk-row between"><select aria-label="归入目录" value={note.folder} onChange={e=>{change({folder:e.target.value});browse('*');}}>
          <option value="">未分类</option>{value.folders.map(f=><option key={f}>{f}</option>)}</select><small>来自 {note.source}</small></div>
        <textarea className="prose" rows={12} aria-label="笔记正文" value={note.body} onChange={e=>change({body:e.target.value})}/>
        <div className="nk-row"><Clipboard text={note.body}/><TextDownload name={note.name} text={note.body}/>
          <Transfer body={note.body} bookId={bookId} title={note.name} seq={seq} label="转入作品" initial="note"/>
          <button disabled={!note.body} onClick={()=>open('workflow',note.body)}>带入工作流<ArrowRight size={13}/></button>
          <button className="danger flat" onClick={()=>{if(window.confirm('删除这条全局笔记？'))set(v=>({...v,items:v.items.filter(x=>x.id!==note.id)}));}}>删除</button></div>
      </div>:<div className="nk-box lab-empty"><BookMarked size={28}/><b>跨书整理未用的点子</b><span>可从生成结果转来。只有手选后才会成为模型材料。</span></div>}
    </div>
  </div>;
}
