import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, Check, Compass, LayoutGrid, LibraryBig, Film, History, ListChecks, NotebookPen, ScanText, Clapperboard, GalleryVerticalEnd, UserRound, Workflow } from 'lucide-react';
import { useState } from 'react';
import { labTabs, type LabEntry, type LabTab } from '../../shared/lab';
import type { Manuscript } from '../../shared/studio';
import { apiFetch,formatLocalTime } from '../api/client';
import { useUiStore, type AppRoute } from '../store/ui';
import { message, Modal, useManuscript } from '../studio/common';
import { Clipboard, demo, flushLab, labUrl, useShelf, type LabProps } from './kit';
import { Notes, Transfer } from './Transfer';
import { Radar } from './Radar';
import { Reference } from './Reference';
import { Pack } from './Pack';
import { Review } from './Review';
import { Flows } from './Flows';
import { Market } from './Market';
import { ScriptRoom } from './ScriptRoom';
import { VideoRoom } from './VideoRoom';
import { Account } from './Account';
import './tool-navigation.css';

const groups: { title:string; tools:LabTab[] }[] = [
  { title:'选题与笔记', tools:['radar','notes'] },
  { title:'稿件处理', tools:['reference','review','workflow','pack'] },
  { title:'影视改编', tools:['script','video'] },
  { title:'社区与账号', tools:['market','account'] },
];
const toolDescriptions:Record<LabTab,string> = {
  radar:'从榜单和关键词里找故事方向',
  notes:'记录灵感，供不同作品调用',
  reference:'分章阅读参考稿，分析情节和写法',
  review:'按指定要求检查选段或章节',
  workflow:'把多个创作步骤串起来，逐步执行',
  pack:'拟书名、写简介，制作封面和配图',
  script:'创作或改编分集剧本，整理分镜',
  video:'从视频和字幕中提取场景与对白',
  market:'查找和分享创作模板，参与课程与讨论',
  account:'管理作者账号、站点和稿件存储',
};
const icons={radar:Compass,reference:ScanText,pack:GalleryVerticalEnd,review:ListChecks,
  workflow:Workflow,notes:NotebookPen,market:LibraryBig,script:Clapperboard,video:Film,account:UserRound};
const panels={radar:Radar,reference:Reference,pack:Pack,review:Review,workflow:Flows,market:Market,notes:Notes,
  script:ScriptRoom,video:VideoRoom,account:Account};
const empty:Manuscript={bookId:'global',title:'未关联作品',rows:[],volumes:[],threads:[],names:[]};

function ToolNavigation({tab,open}:{tab:LabTab;open:LabProps['open']}) {
  const [expanded,setExpanded]=useState(false);
  const current=groups.find(group=>group.tools.includes(tab))!;
  const select=(tool:LabTab)=>{
    setExpanded(false);
    if(tool!==tab)open(tool);
  };
  return <>
    <nav className="tool-navigation" aria-label="创作中心工具">
      <button className="tool-switch" type="button" aria-haspopup="dialog" aria-expanded={expanded}
        onClick={()=>setExpanded(true)}><LayoutGrid size={16}/>全部工具</button>
      <span className="tool-category">{current.title}</span>
      <div className="tool-neighbours" role="group" aria-label={current.title}>
        {current.tools.map(tool=>{
          const Icon=icons[tool];
          return <button type="button" key={tool} aria-pressed={tab===tool} title={toolDescriptions[tool]}
            onClick={()=>select(tool)}><Icon size={16}/>{labTabs[tool]}</button>;
        })}
      </div>
    </nav>
    {expanded&&<Modal title="全部创作工具" close={()=>setExpanded(false)}>
      <div className="nk-body tool-collection">
        {groups.map(group=><section key={group.title} aria-label={group.title}>
          <h3>{group.title}</h3>
          {group.tools.map(tool=>{
            const Icon=icons[tool];
            return <button key={tool} type="button" aria-pressed={tab===tool} onClick={()=>select(tool)}>
              <Icon size={18}/>
              <span><b>{labTabs[tool]}</b><small>{toolDescriptions[tool]}</small></span>
              {tab===tool&&<Check size={16}/>}
            </button>;
          })}
        </section>)}
      </div>
    </Modal>}
  </>;
}

export function LabPage({route}:{route:Extract<AppRoute,{page:'lab'}>}){
  const {bookId,tab,seq=1,seed=''}=route;
  const [history,show]=useState(false);
  const shelf=useShelf();
  const books=shelf.data?.books??[],bound=bookId!=='global',query=useManuscript(bookId,bound);
  const navigate=useUiStore(s=>s.navigate);
  async function visit(next:AppRoute){if(await flushLab())navigate(next);}
  const open:LabProps['open']=(tool,text)=>void visit({page:'lab',bookId,tab:tool,seq,seed:text});
  const Panel=panels[tab];
  return <div className="nk lab nk-page nk-stack nw-fade-in">
    <header className="nk-row between tool-heading">
      <div><h1>{labTabs[tab]}</h1><p>{toolDescriptions[tab]}</p></div>
      <div className="nk-row tool-context">
        <label>关联作品
        <select aria-label="关联作品" value={bookId} onChange={e=>void visit({page:'lab',bookId:e.target.value,tab,seq:1})}>
          <option value="global">独立使用 · 不关联作品</option>
          {books.map(b=><option key={b.id} value={b.id}>《{b.title}》</option>)}</select></label>
        <button className="flat" onClick={()=>show(true)}><History size={15}/>工具历史</button>
        {bound&&!!query.data?.rows.length&&<button onClick={()=>void visit({page:'writing',bookId,seq:query.data?.rows.some(r=>r.seq===seq)?seq:1})}>
          <BookOpen size={15}/>回写作台</button>}
      </div>
    </header>
    <ToolNavigation tab={tab} open={open}/>
    {demo()&&<small>互动体验版 · 内容仅保存在此浏览器。AI 文字为演示回复，视频和图像服务请在桌面版接入。</small>}
    {bound&&!query.data?query.isError?<div className="warn">{message(query.error)}　请在上方切换作品。</div>:<p>正在读取作品…</p>:
      <Panel key={bookId+'-'+tab} {...{bookId,seq,open,seed,data:query.data??empty}}/>}
    {history&&<RunHistory bookId={bookId} close={()=>show(false)}/>}
  </div>;
}
function RunHistory({bookId,close}:{bookId:string;close:()=>void}){
  const qc=useQueryClient(),toast=useUiStore(s=>s.pushToast);
  const [q,search]=useState(''),[id,choose]=useState('');
  const history=useQuery({queryKey:['lab-history',bookId],queryFn:()=>apiFetch<{items:LabEntry[]}>(labUrl(bookId,'history')),staleTime:0,
    refetchInterval:q=>q.state.data?.items.some(r=>r.state==='running')?3500:false});
  const items=(history.data?.items??[]).filter(r=>(r.title+r.answer+r.model).includes(q.trim()));
  const r=items.find(r=>r.key===id)??items[0];
  return <Modal title="工具历史" close={close}>
    <div className="nk-body nk-stack"><div className="nk-row between">
      <input placeholder="搜索任务、回复和模型" value={q} type="search" onChange={e=>search(e.target.value)}/>
      <small>{bookId==='global'?'独立工具':'当前作品'} · 展示最近 {demo()?30:80} 条。删除不会更改已转存结果或用量。</small></div>
      {history.isError?<p className="error">{message(history.error)}</p>:!r?<div className="nk-empty">暂时没有匹配记录</div>:<div className="nk-twin">
        <div className="lab-list nk-stack">{items.map(it=><button className="item" key={it.key} aria-pressed={it.key===r.key} onClick={()=>choose(it.key)}>
          <b>{it.title}</b><small>{formatLocalTime(it.created)} · {it.state==='ready'?'已完成':it.state==='running'?'生成中':'未完成'}</small></button>)}</div>
        <div className="nk-box"><h3>{r.model}</h3><details><summary>查看当次输入</summary><p className="lab-text">{r.prompt}</p></details>
          <p className="lab-text">{r.answer||'正在等待结果…'}</p>
          <div className="nk-row">
            {r.state==='ready'&&<><Clipboard text={r.answer}/><Transfer body={r.answer} bookId={bookId} title={r.title}/></>}
            <button className="danger flat" disabled={r.state==='running'} onClick={async()=>{
              if(!window.confirm('删除本条工具输入和回复？'))return;
              try{await apiFetch(labUrl(bookId,'history/'+r.key),{method:'DELETE'});await qc.invalidateQueries({queryKey:['lab-history',bookId]});}
              catch(e){toast(message(e),'error');}
            }}>删除记录</button>
          </div></div>
      </div>}
    </div>
  </Modal>;
}

