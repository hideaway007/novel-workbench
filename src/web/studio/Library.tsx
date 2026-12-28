import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArrowRight, BookOpen, ChevronDown, FolderPlus, LayoutGrid, List, Pin, Search, Trash2, Undo2,
  SlidersHorizontal, ListChecks, ListTree, Notebook, Folder, X } from 'lucide-react';
import { Popover } from 'radix-ui';
import type { Library as LibraryData, ShelfAction, ShelfEntry } from '../../shared/studio';
import { api, apiFetch, formatLocalTime } from '../api/client';
import { useUiStore } from '../store/ui';
import { message, post, statusText } from './common';

export function useShelfLibrary() {
  return useQuery({queryKey:['library'],queryFn:()=>apiFetch<LibraryData>('/api/library'),staleTime:0});
}

function BookSpine({book}:{book:ShelfEntry}) {
  const tone=Array.from(book.id).reduce((hash,char)=>(hash*31+char.charCodeAt(0))%5,0);
  const mark=Array.from(book.title.replace(/[\s《》「」【】]/gu,'')).slice(0,4).join('');
  return <div aria-hidden="true" className="shelf-cover" data-spine={tone}><span>{mark}</span></div>;
}

export function Library({library,empty}:{library:ReturnType<typeof useShelfLibrary>;empty:boolean}){
  const qc=useQueryClient(),navigate=useUiStore(s=>s.navigate),toast=useUiStore(s=>s.pushToast);
  const [tab,setTab]=useState<'all'|'archive'|'trash'>('all');
  const [folder,setFolder]=useState('*'),[q,setQ]=useState(''),[sort,setSort]=useState('recent');
  const [batch,setBatch]=useState(false),[marked,select]=useState<string[]>([]),[busy,setBusy]=useState(false);
  const [grid,setGrid]=useState(()=>localStorage.getItem('nw-shelf-layout')==='grid');
  const {data,isError,isFetching}=library;
  const folders=data?.folders??[],books=data?.books??[];
  const trash=tab==='trash',archived=tab==='archive';
  const view=books.filter(b=>trash?b.trashed:!b.trashed&&!!b.archived===archived);
  const filtered=view.filter(b=>(folder==='*'||b.folder===folder)&&(b.title+' '+b.genre+' '+b.synopsis).toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a,b)=>b.pinned-a.pinned||(sort==='title'?a.title.localeCompare(b.title,'zh-CN'):
      sort==='updated'?b.updatedAt.localeCompare(a.updatedAt):sort==='new'?b.createdAt.localeCompare(a.createdAt):
      (b.trashed||b.opened||b.updatedAt).localeCompare(a.trashed||a.opened||a.updatedAt)));
  const selected=filtered.filter(b=>marked.includes(b.id)).map(b=>b.id);
  function clear(){select([]);setBatch(false);}
  async function act(action:ShelfAction['action'],ids=selected,name='',next=''){
    if(busy)return;
    if(action==='trash'&&!window.confirm(`将 ${ids.length} 本作品移到回收站？正文、版本和故事记忆会全部保留。`))return;
    setBusy(true);
    try{
      await post('/api/library/manage',{action,ids,folder:name,next});
      if(action==='rename')setFolder(next);
      if(action==='removeFolder')setFolder('*');
      clear();
      await Promise.all(['books','library'].map(k=>qc.invalidateQueries({queryKey:[k]})));
      toast(({trash:'已移至回收站，可随时恢复。',restore:'已恢复到作品列表。',archive:'已归档。',unarchive:'已回到作品列表。',move:'已移动到指定位置。'} as Record<string,string>)[action]??'已更新书架。','ok');
    }catch(e){toast(message(e),'error');}finally{setBusy(false);}
  }
  async function purge(book:ShelfEntry){
    if(!book.trashed||window.prompt(`永久删除《${book.title}》及全部版本和记忆，无法在回收站找回。请输入完整书名确认。`)!==book.title)return;
    setBusy(true);
    try{await api.deleteBook(book.id,book.title);await qc.invalidateQueries({queryKey:['library']});toast('已永久删除作品。','info');}
    catch(e){toast(message(e),'error');}finally{setBusy(false);}
  }
  function changeFolder(action:'folder'|'rename'|'removeFolder'){
    if(action==='removeFolder'){
      if(window.confirm(`删除文件夹「${folder}」？里面的书会移到未分类。`))void act(action,[],folder);
      return;
    }
    const name=window.prompt(action==='folder'?'新文件夹名称':'修改文件夹名称',action==='rename'?folder:'')?.trim();
    if(!name||name==='*')return;
    void act(action,[],action==='folder'?name:folder,name);
  }
  function open(book:ShelfEntry){
    if(trash)return;
    if(batch){select(ids=>ids.includes(book.id)?ids.filter(x=>x!==book.id):[...ids,book.id]);return;}
    if(!book.chapterCount&&book.setupStep!=='done')navigate({page:'setup',bookId:book.id});
    else if(!book.chapterCount)navigate({page:'outline',bookId:book.id});
    else navigate({page:'writing',bookId:book.id,seq:book.lastSeq??book.latestSeq??1});
  }
  const total=books.filter(b=>!b.trashed&&!b.archived).length;
  const inTrash=books.filter(b=>b.trashed).length;
  const foldersActive=folder!=='*';
  const sorted=sort!=='recent';
  const showRecent=tab==='all'&&!batch&&!q.trim()&&!foldersActive&&!sorted&&!grid;
  const switchTab=(next:typeof tab)=>{setTab(next);clear();setFolder('*');setQ('');};
  const reset=()=>{setSort('recent');setFolder('*');setQ('');select([]);};

  if(isError)return <p role="alert" className="shelf-error">暂时无法读取书架，请检查本地服务。</p>;
  if(!data)return <p className="shelf-wait">正在读取书架…</p>;
  if(empty)return <div className="shelf-make-folder">
    <button type="button" disabled={busy} onClick={()=>changeFolder('folder')} title="新建文件夹"><FolderPlus size={15}/>新建文件夹</button>
  </div>;

  return <section className="nk shelf-library" aria-label="作品列表">
    <div className="shelf-toolbar">
      <div className="shelf-scope" role="group" aria-label="作品范围">
        <button aria-pressed={tab==='all'} onClick={()=>switchTab('all')}>我的作品 <span>{total}</span></button>
        <button aria-pressed={archived} onClick={()=>switchTab('archive')}><Archive size={14}/>已归档</button>
        <button aria-pressed={trash} onClick={()=>switchTab('trash')}><Trash2 size={14}/>回收站 {inTrash>0&&<span>{inTrash}</span>}</button>
      </div>
      <div className="shelf-controls">
        <label className="shelf-search">
          <Search size={15}/>
          <input type="search" aria-label="搜索作品" placeholder="搜索标题、题材或简介" value={q} onChange={e=>{setQ(e.target.value);select([]);}}/>
        </label>
        <Popover.Root>
          <Popover.Trigger asChild><button className="flat" aria-label="筛选与排序" aria-pressed={foldersActive||sorted}><SlidersHorizontal size={15}/>筛选<ChevronDown size={12}/></button></Popover.Trigger>
          <Popover.Portal><Popover.Content align="end" collisionPadding={12} sideOffset={7} className="nk shelf-flyout" aria-label="筛选与排序">
            <div className="shelf-flyout-head"><strong>筛选与排序</strong><Popover.Close asChild><button className="flat" aria-label="关闭筛选"><X size={15}/></button></Popover.Close></div>
            <label>文件夹
              <select aria-label="筛选文件夹" value={folder} onChange={e=>{setFolder(e.target.value);select([]);}}>
                <option value="*">全部文件夹</option><option value="">未分类</option>
                {folders.map(f=><option key={f}>{f}</option>)}
              </select>
            </label>
            {!trash&&<div className="nk-row compact">
              <button className="flat" disabled={busy} title="新建文件夹" onClick={()=>changeFolder('folder')}><FolderPlus size={14}/>新建文件夹</button>
              {folder&&foldersActive&&<><button className="flat" disabled={busy} onClick={()=>changeFolder('rename')}>重命名</button><button className="flat danger" disabled={busy} onClick={()=>changeFolder('removeFolder')}>删除夹</button></>}
            </div>}
            <label>排列方式
              <select value={sort} aria-label="作品排序" onChange={e=>setSort(e.target.value)}>
                <option value="recent">{trash?'最近移除':'最近打开'}</option><option value="updated">最近修改</option>
                <option value="new">最新创建</option><option value="title">按书名</option>
              </select>
            </label>
          </Popover.Content></Popover.Portal>
        </Popover.Root>
        <button className="flat" aria-pressed={grid} title="切换书架视图" onClick={()=>{localStorage.setItem('nw-shelf-layout',grid?'list':'grid');setGrid(!grid);}}>
          {grid?<List size={15}/>:<LayoutGrid size={15}/>}{grid?'列表':'卡片'}
        </button>
        <button className="flat" disabled={busy||(!batch&&!view.length)} aria-pressed={batch} onClick={()=>batch?clear():setBatch(true)}>{batch?'退出批量':'批量管理'}</button>
      </div>
    </div>
    {(foldersActive||sorted)&&<div className="shelf-filters">
      {foldersActive&&<button className="flat" onClick={()=>{setFolder('*');select([]);}}><Folder size={14}/>{folder||'未分类'}<X size={13}/></button>}
      {sorted&&<button className="flat" onClick={()=>setSort('recent')}>{sort==='updated'?'最近修改':sort==='new'?'最新创建':'按书名'}<X size={13}/></button>}
    </div>}
    {batch&&<div className="nk-row ok shelf-batch">
      <label><input type="checkbox" checked={!!selected.length&&selected.length===filtered.length} onChange={()=>select(selected.length===filtered.length?[]:filtered.map(b=>b.id))}/> 全选 · 已选 {selected.length}</label>
      {trash?<button disabled={busy||!selected.length} onClick={()=>void act('restore')}>恢复所选</button>:<>
        <select aria-label="批量移动" value="*" disabled={busy||!selected.length} onChange={e=>void act('move',selected,e.target.value)}><option value="*" disabled>移动到…</option><option value="">未分类</option>{folders.map(f=><option key={f}>{f}</option>)}</select>
        <button disabled={busy||!selected.length} onClick={()=>void act(archived?'unarchive':'archive')}>{archived?'取消归档':'归档所选'}</button>
        <button disabled={busy||!selected.length} onClick={()=>void act('trash')}>移至回收站</button></>}
    </div>}
    {trash&&<p className="quiet">回收站保留整本书的正文、版本和故事记忆。恢复后回到原文件夹。</p>}
    {!filtered.length&&<div className="nk-empty">
      <p>{isFetching?'正在读取书架…':q||foldersActive?'没有匹配的作品':trash?'回收站里没有作品':archived?'还没有归档作品':'这里还没有作品'}</p>
      {(q||foldersActive)&&<button className="flat" onClick={reset}>清除筛选</button>}
    </div>}

    <div className={grid?'shelf-items shelf-grid':'shelf-items'}>
      {filtered.map((book,i)=>{
        const lead=i===0&&showRecent;
        const seq=book.lastSeq??book.latestSeq;
        const hasChapters=book.chapterCount>0;
        const memory=()=>navigate({page:'memory',bookId:book.id,tab:'entities'});
        const chapters=()=>navigate({page:'manuscript',bookId:book.id,tab:'chapters'});
        const canOpen=hasChapters||book.setupStep==='done';
        return <article key={book.id} className={'shelf-book'+(lead?' shelf-lead':'')} data-selected={batch&&marked.includes(book.id)}>
          {batch&&<input type="checkbox" aria-label={'选择'+book.title} checked={marked.includes(book.id)} onChange={()=>select(ids=>ids.includes(book.id)?ids.filter(i=>i!==book.id):[...ids,book.id])}/>}
          <BookSpine book={book}/>
          <div className="shelf-info">
            {lead&&<div className="shelf-recent">{book.pinned?'已置顶':book.opened?'最近打开':'最近修改'}<time>{formatLocalTime(book.opened||book.updatedAt)}</time></div>}
            <h3><button type="button" className="flat shelf-name" disabled={trash} onClick={()=>open(book)} title={book.title}>
              {book.pinned?<Pin size={14} fill="currentColor"/>:null}<span>{book.title}</span></button></h3>
            <div className="shelf-meta">
              {book.genre&&<span>{book.genre}</span>}
              {book.folder&&<span><Folder size={13}/>{book.folder}</span>}
              {hasChapters&&seq?<span>{book.lastSeq?'上次写到':'第'}{book.lastSeq?'第 ': ' '}{seq} 章{book.lastStatus?' · '+(statusText[book.lastStatus]??''):''}</span>:<span>{canOpen?'还没有章节':'开书准备中'}</span>}
              {!lead&&<time>{formatLocalTime(book.trashed||book.opened||book.updatedAt)}</time>}
            </div>
            {hasChapters&&<div className="shelf-progress">
              <span className="shelf-bar" aria-hidden="true"><i style={{width:Math.min(100,book.committedCount/book.chapterCount*100)+'%'}}/></span>
              <span>{book.committedCount} / {book.chapterCount} 章入库</span>
            </div>}
          </div>
          {!batch&&<div className="shelf-book-actions">
            {trash?<><button disabled={busy} onClick={()=>void act('restore',[book.id])}><Undo2 size={14}/>恢复</button><button disabled={busy} className="flat danger" onClick={()=>void purge(book)}>永久删除</button></>:<>
              {lead&&hasChapters&&<div className="shelf-shortcuts">
                <button className="flat" onClick={chapters}><ListChecks size={15}/>目录与交稿</button>
                <button className="flat" onClick={memory}><Notebook size={15}/>故事记忆</button>
              </div>}
              <button className={lead?'ink':'shelf-resume'} onClick={()=>open(book)}>
                {hasChapters?'继续写作':canOpen?'规划大纲':'去挑脑洞'}<ArrowRight size={14}/>
              </button>
              <Popover.Root>
                <Popover.Trigger asChild><button type="button" className="flat shelf-more" aria-label={'管理'+book.title}>更多<ChevronDown size={13}/></button></Popover.Trigger>
                <Popover.Portal><Popover.Content align="end" sideOffset={7} collisionPadding={12} className="nk shelf-flyout shelf-book-menu" aria-label={'管理'+book.title+'的选项'}>
                  <div className="shelf-flyout-head"><strong>作品工具</strong><Popover.Close asChild><button className="flat" aria-label="关闭菜单"><X size={15}/></button></Popover.Close></div>
                  <Popover.Close asChild><button className="flat" onClick={()=>navigate({page:'outline',bookId:book.id})}><ListTree size={15}/>大纲</button></Popover.Close>
                  {!(lead&&hasChapters)&&<>
                    <Popover.Close asChild><button className="flat" onClick={chapters}><ListChecks size={15}/>目录与交稿</button></Popover.Close>
                    <Popover.Close asChild><button className="flat" onClick={memory}><Notebook size={15}/>故事记忆</button></Popover.Close>
                  </>}
                  <Popover.Close asChild><button className="flat" onClick={()=>navigate({page:'lab',bookId:book.id,tab:'pack',seq:book.lastSeq??1})}><BookOpen size={15}/>创作工具</button></Popover.Close>
                  {book.setupStep==='done'&&<Popover.Close asChild><button className="flat" onClick={()=>navigate({page:'manuscript',bookId:book.id,tab:'append'})}>追加章节</button></Popover.Close>}
                  <div className="shelf-menu-label">书架管理</div>
                  <Popover.Close asChild><button className="flat" disabled={busy} onClick={()=>void act(book.pinned?'unpin':'pin',[book.id])}>{book.pinned?'取消置顶':'置顶'}</button></Popover.Close>
                  <select aria-label="移动作品" disabled={busy} value="*" onChange={e=>void act('move',[book.id],e.target.value)}>
                    <option value="*" disabled>移动到…</option><option value="">未分类</option>{folders.map(f=><option key={f}>{f}</option>)}
                  </select>
                  <Popover.Close asChild><button className="flat" disabled={busy} onClick={()=>void act(archived?'unarchive':'archive',[book.id])}>{archived?'取消归档':'归档'}</button></Popover.Close>
                  <Popover.Close asChild><button disabled={busy} className="flat danger" onClick={()=>void act('trash',[book.id])}>移至回收站</button></Popover.Close>
                </Popover.Content></Popover.Portal>
              </Popover.Root>
            </>}
          </div>}
        </article>;
      })}
    </div>
  </section>;
}
