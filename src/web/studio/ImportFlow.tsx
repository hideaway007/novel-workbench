import { useQueryClient } from '@tanstack/react-query';
import { FileUp, Scissors, Combine } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import type { ChapterInput, ChapterRow, Manuscript } from '../../shared/studio';
import { countChars, normalizeBody } from '../../shared/text';
import { useUiStore } from '../store/ui';
import { decodeText, duplicateHints, readWord, splitChapters, uploadLimit } from './files';
import { Modal, message, number, post, uid } from './common';

const empty:ChapterRow[]=[];
const blankChapter={title:'第一章',body:''};
type SplitMode='auto'|'numbered'|'single';
interface Item extends ChapterInput {include:boolean}
function item(c:ChapterInput):Item{return {...c,include:!!normalizeBody(c.body)};}

export function ImportFlow({existing,blank=false,close}:{existing?:Manuscript;blank?:boolean;close:()=>void}){
  const navigate=useUiStore(s=>s.navigate),toast=useUiStore(s=>s.pushToast);
  const qc=useQueryClient();
  const [title,setTitle]=useState(existing?.title??''),[genre,setGenre]=useState(''),[synopsis,setSynopsis]=useState('');
  const [rows,setRows]=useState<Item[]>([]),[mode,setMode]=useState<SplitMode>('auto');
  const [raw,setRaw]=useState(''),[filename,setFilename]=useState(''),[encoding,setEncoding]=useState('auto');
  const [at,setAt]=useState(0),[limit,setLimit]=useState(80),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [edited,setEdited]=useState(false),[step,setStep]=useState(0),[usePaste,setUsePaste]=useState(false);
  const [opening,setOpening]=useState('');
  const [batch]=useState(uid);
  const editor=useRef<HTMLTextAreaElement>(null),fileBytes=useRef<Uint8Array|null>(null);
  const base=existing?.rows??empty,last=base.at(-1)?.seq??0;
  const hints=useMemo(()=>duplicateHints(rows,base),[rows,base]);
  const selected=rows.filter(r=>r.include);
  const problem=selected.find(c=>!c.title.trim()||!normalizeBody(c.body));
  const count=selected.reduce((n,c)=>n+countChars(c.body),0);
  const current=rows[at];
  const imported=!!existing;
  const heading=blank?(imported?'在书末添加空白章':'直接开写'):imported?'追加章节':'导入作品';
  const canSend=!!title.trim()&&(blank||!!selected.length&&!problem);
  function patch(changes:Partial<Item>){
    setEdited(true);setRows(old=>old.map((c,i)=>i===at?{...c,...changes}:c));
  }
  function split(text:string,method:SplitMode,name=filename){
    const parts=splitChapters(text,method,name.replace(/\.[^.]+$/,'')||'第一章');
    if(!parts.length||parts.length>10000){setError('未识别到可用内容，或分章超过一万章。可选择其他分章方式。');return;}
    setRows(parts.map(item));setStep(1);setEdited(false);setAt(0);setLimit(80);setError('');
  }
  async function choose(file:File){
    setError('');
    if(!/\.(txt|docx|md)$/i.test(file.name)){setError('请选择 TXT、DOCX 或 Markdown（.md）文件。');return;}
    if(file.size>uploadLimit){setError('文件超过 20 MB，请分批导入。');return;}
    setBusy(true);
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      const word=/\.docx$/i.test(file.name);
      const text=word?readWord(bytes):decodeText(bytes);
      fileBytes.current=word?null:bytes;
      setEncoding('auto');setRaw(text);setFilename(file.name);
      if(!existing&&!title.trim())setTitle(file.name.replace(/\.[^.]+$/,''));
      split(text,mode,file.name);
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  function divide(){
    if(!current)return;
    const pos=editor.current?.selectionStart??0;
    const a=current.body.slice(0,pos).trim(),b=current.body.slice(pos).trim();
    if(!a||!b){setError('把光标放在正文中间需要分章的位置，再点拆分。');return;}
    const rest=[...rows];
    rest.splice(at,1,{...current,body:a},{...current,body:b,title:current.title+'（续）'});
    setRows(rest);setAt(at+1);setLimit(n=>n+1);setError('');setEdited(true);
  }
  function join(){
    if(!current||!at)return;
    const previous=rows[at-1]!,rest=[...rows];
    rest.splice(at-1,2,{...previous,body:[previous.body,current.title,current.body].filter(Boolean).join('\n'),include:previous.include||current.include});
    setRows(rest);setAt(at-1);setEdited(true);
  }
  async function submit(){
    if(!canSend||busy)return;
    setBusy(true);setError('');
    try{
      const result=await post<{bookId:string;first:number;amount:number}>('/api/library/import',{
        bookId:existing?.bookId,title,genre,synopsis,batch,expectedLast:last,blank,
        chapters:blank?[{...blankChapter,title:opening.trim()||`第 ${last+1} 章`}]:selected.map(({title,body})=>({title,body})),
      });
      await Promise.all(['books','library','manuscript','book','chapter-desk','outline'].map(k=>qc.invalidateQueries({queryKey:[k]})));
      toast(blank?'已打开空白章，可以直接落笔。':`已从第 ${result.first} 章加入 ${result.amount} 章草稿，尚未写入故事记忆。`,'ok');
      close();navigate({page:'writing',bookId:result.bookId,seq:result.first});
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  function dismiss(){if(!busy&&(!edited||window.confirm('退出会丢弃本次分章调整。确定关闭吗？')))close();}
  return <Modal title={heading} close={dismiss} size={blank?'slim':''} busy={busy}>
    <div className="nk-body nk-stack">
      {!existing?<div className="nk-fields">
        <label style={{flex:2}}>书名<input value={title} autoFocus={blank} placeholder="给这本书取个名字" maxLength={350} onChange={e=>setTitle(e.target.value)}/></label>
        <label>题材<input value={genre} placeholder="可选，如悬疑" maxLength={100} onChange={e=>setGenre(e.target.value)}/></label>
      </div>:<div className="ok">《{title}》现有 {base.length} 章，从第 {last+1} 章起追加。原有章节和版本全部保留。</div>}
      {!existing&&(blank?<label>简介（选填）<textarea rows={3} maxLength={10000} value={synopsis} onChange={e=>setSynopsis(e.target.value)} placeholder="一句话记录你的故事"/></label>:
        <details><summary>补充简介（选填）</summary><textarea rows={2} maxLength={10000} value={synopsis} onChange={e=>setSynopsis(e.target.value)}/></details>)}
      {blank?<><label>章节标题<input className="wide" value={opening} maxLength={300} placeholder={`第 ${last+1} 章`} onChange={e=>setOpening(e.target.value)}/></label>
        <p className="quiet">直接打开正文编辑器。人物、大纲和故事记忆随时可以补充，不会自动调用模型。</p></>:<>
        <div className="nk-row between">
          <div className="nk-tabs"><button aria-pressed={step===0} onClick={()=>setStep(0)}>1　选择原稿</button>
            <button aria-pressed={step===1} disabled={!rows.length} onClick={()=>setStep(1)}>2　核对分章</button></div>
          <small>{filename||'本地解析'} · 只保存勾选的正文</small>
        </div>
        {!step?<><label className="drop" onDragOver={e=>e.preventDefault()} onDrop={e=>{e.preventDefault();if(e.dataTransfer.files[0]&&!busy)void choose(e.dataTransfer.files[0]);}}>
          <FileUp size={30} strokeWidth={1.4}/><h3>{busy?'正在读入文件…':'拖入文件或点击选择'}</h3>
          <small>TXT / DOCX / Markdown（.md），最多 20 MB。保留文字与段落，不导入插图和复杂排版。</small>
          <input type="file" aria-label="选择原稿文件" hidden disabled={busy} accept=".txt,.docx,.md" onChange={e=>{const f=e.target.files?.[0];if(f)void choose(f);e.target.value='';}}/>
        </label>
        <button className="flat" onClick={()=>setUsePaste(x=>!x)}>或直接粘贴多章文字</button>
        {usePaste&&<><textarea aria-label="原稿内容" rows={7} value={raw} placeholder={'第一章 归来\n正文…\n第二章 灯影\n正文…'} onChange={e=>setRaw(e.target.value)}/>
          <button disabled={!raw.trim()} onClick={()=>{fileBytes.current=null;setFilename('');split(raw,mode,'');}}>预览分章</button></>}
        <small>按单独一行的“第一章”“第 2 章”“Chapter 3”等识别。未识别到章名时保留为一章，可手动拆分。</small></>:<>
          <div className="nk-row">
            <select aria-label="分章方式" value={mode} onChange={e=>{
              if(edited&&!window.confirm('重新分章将替换本次手动调整，继续吗？'))return;
              const method=e.target.value as SplitMode;setMode(method);split(raw,method);
            }}><option value="auto">按章节标题</option><option value="numbered">含数字列表与 Markdown 标题</option><option value="single">合为一章</option></select>
            {fileBytes.current&&<select aria-label="原稿编码" value={encoding} onChange={e=>{
              if(edited&&!window.confirm('切换编码会重新读取原稿，继续吗？'))return;
              const text=decodeText(fileBytes.current!,e.target.value);
              setEncoding(e.target.value);setRaw(text);split(text,mode);
            }}><option value="auto">自动识别编码</option><option value="utf-8">UTF-8</option><option value="gb18030">GBK / GB18030</option><option value="utf-16le">UTF-16 LE</option></select>}
            <button onClick={()=>setRows(rows.map(r=>({...r,include:!!r.body.trim()})))}>全选非空章</button>
            <button onClick={()=>setRows(rows.map(r=>({...r,include:false})))}>清空选择</button>
            {hints.some(h=>h.some(x=>x.startsWith('正文重复')))&&<button onClick={()=>setRows(rows.map((r,i)=>({...r,include:r.include&&!hints[i]?.some(h=>h.startsWith('正文重复'))})))}>跳过重复正文</button>}
          </div>
          {hints.some(h=>h.length>0)&&<div className="warn">发现 {hints.filter(x=>x.length).length} 项重名或相似提示。请对照原稿决定是否保留。</div>}
          <div className="nk-twin" style={{minHeight:240}}>
            <div className="nk-rail nk-scroll compact" style={{maxHeight:355}}>
              {rows.slice(0,limit).map((r,i)=><div className="nk-row" key={i} style={{flexWrap:'nowrap'}}>
                <input type="checkbox" checked={r.include} aria-label={`选择第 ${i+1} 项`} onChange={()=>setRows(rows.map((x,j)=>j===i?{...x,include:!x.include}:x))}/>
                <button className="item fill" aria-pressed={i===at} onClick={()=>setAt(i)}><span className="cut">{i+1}　{r.title||'缺标题'}</span>
                  <small>{number(countChars(r.body))} 字 {!r.body.trim()?' · 空章':''}</small>
                  {hints[i]?.length?<small style={{color:'var(--warning)'}}>{hints[i]?.join('，')}</small>:null}</button></div>)}
              {rows.length>limit&&<button onClick={()=>setLimit(n=>n+100)}>继续显示</button>}
            </div>
            {current&&<div className="nk-stack compact">
              <div className="nk-row"><input className="fill" aria-label="修改章名" value={current.title} maxLength={350} onChange={e=>patch({title:e.target.value})}/>
                <button disabled={!at} onClick={join}><Combine size={14}/>并入上章</button><button onClick={divide}><Scissors size={14}/>从光标拆分</button></div>
              <textarea className="prose" rows={8} ref={editor} aria-label="校正本章正文" value={current.body} onChange={e=>patch({body:e.target.value})}/>
              <small>{current.include?`将作为第 ${last+rows.slice(0,at+1).filter(r=>r.include).length} 章`:'本章未勾选'} · 保存时整理空行、段首空格及独立章标题</small>
            </div>}
          </div>
          {problem&&<div className="warn">有选中的章节缺标题或正文。请补齐或取消勾选。</div>}
        </>}
      </>}
      {error&&<p className="error" role="alert">{error}</p>}
    </div>
    <footer className="nk-row between">
      <small>{blank?'空白草稿':`已选 ${selected.length} / ${rows.length} 章 · ${number(count)} 字 · 待确认稿，不自动记入故事记忆`}</small>
      <div className="nk-row"><button disabled={busy} onClick={dismiss}>取消</button>
        {(step===1||blank)&&<button className="ink" disabled={busy||!canSend} onClick={()=>void submit()}>{busy?'正在保存…':blank?'开始写第一段':imported?`追加 ${selected.length} 章`:`导入 ${selected.length} 章草稿`}</button>}</div>
    </footer>
  </Modal>;
}

