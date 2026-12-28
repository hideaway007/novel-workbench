import { AssetRequest, checkImport, emptyShelf, ImportRequest, positionPlan, replacementPlan, ShelfAction, StudioChange,
  versionChange, type ChapterRow, type Manuscript, type ShelfEntry } from '../../shared/studio';
import { countChars, normalizeBody } from '../../shared/text';
import type { BookSummary } from '../../shared/api-types';
import type { StandaloneBook as Book, StandaloneChapter as Chapter, StandaloneState } from './standalone-backend';

type Context={
  state:StandaloneState;uid:(prefix:string)=>string;book:(id:string)=>Book;
  find:(id:string)=>{book:Book;ch:Chapter};summary:(b:Book)=>BookSummary;create:(raw:Record<string,unknown>)=>Book;
};
const now=()=>new Date().toISOString();
const locked=(ch:Chapter)=>!!ch.published_at||['committed','finalized','facts_review'].includes(ch.status);
const anchor=(ch:Chapter)=>locked(ch)?ch.final_revision_id:ch.workspace?.base_revision_id+':'+ch.workspace?.version;
const date=(b:Book)=>b.updatedAt=now();
function entry(book:Book,env:Context):ShelfEntry {
  return {...env.summary(book),...emptyShelf,...book.shelf,lastStatus:book.chapters.find(c=>c.id===book.lastChapter)?.status,lastSeq:book.chapters.find(c=>c.id===book.lastChapter)?.seq??null,createdAt:book.createdAt};
}
function rowsOf(book:Book):ChapterRow[]{
  return book.chapters.map(ch=>{
    const v=book.volumes.find(v=>v.units.some(u=>u.id===ch.unit_id)),u=v?.units.find(u=>u.id===ch.unit_id);
    const body=(locked(ch)?ch.revisions.find(r=>r.id===ch.final_revision_id)?.body:ch.workspace?.body)??'';
    return {id:ch.id,seq:ch.seq,title:ch.title,beat:ch.beat,unitId:ch.unit_id,unitTitle:u?.title??'未分组',
      volumeId:v?.id??'',volumeTitle:v?.title??'未分卷',goal:ch.target_chars,status:ch.status,published:ch.published_at,
      version:ch.workspace?.version??0,body,chars:countChars(body),note:ch.note??'',color:ch.color??'',flag:ch.flag??'',
      summary:ch.summary??'',digest:'',summaryStale:!!ch.summary&&ch.digestAnchor!==anchor(ch),hasOutline:!!ch.confirmed_outline_id,
      movable:!locked(ch)&&!ch.confirmed_outline_id&&(ch.status==='planned'||!!ch.origin&&ch.status==='in_review')&&
        !book.chapters.some(x=>x.seq>ch.seq&&locked(x))};
  }).sort((a,b)=>a.seq-b.seq);
}
function getChapter(b:Book,id:string){
  const ch=b.chapters.find(r=>r.id===id);if(!ch)throw new Error('所选章节不存在。');return ch;
}
function snapshot(ch:Chapter,body:string,name:string,env:Context){
  const rev={id:env.uid('rev'),revNo:ch.revisions.length+1,kind:'author',variant:1,body,charCount:countChars(body),
    createdAt:now(),demoPreview:false,name,starred:0};
  ch.revisions.push(rev);return rev;
}
function blank(b:Book,unit:string,seq:number,title:string,body:string,env:Context){
  const ch:Chapter={id:env.uid('ch'),book_id:b.id,unit_id:unit,seq,title,beat:'',is_key:0,target_chars:b.settings.targetChars,
    status:'in_review',origin:true,published_at:null,confirmed_outline_id:null,final_revision_id:null,revisions:[],workspace:null,
    proposals:[],findings:[],checkRuns:[]};
  const rev=snapshot(ch,normalizeBody(body),'',env);
  ch.workspace={chapter_id:ch.id,body:rev.body,base_revision_id:rev.id,version:1};
  return ch;
}
export function handleStudio(path:string,method:string,query:URLSearchParams,body:Record<string,unknown>,env:Context){
  const {state,uid}=env;
  if(path==='/api/library')return {books:state.books.map(b=>entry(b,env)),folders:state.folders??[]};
  if(path==='/api/library/manage'){
    const {action,ids,folder,next,chapter}=ShelfAction.parse(body);
    const folders=state.folders??=[];
    if(['folder','rename','removeFolder'].includes(action)){
      if(!folder||action==='rename'&&!next)throw new Error('请填写文件夹名称。');
      if(action!=='removeFolder'&&folders.includes(action==='folder'?folder:next))throw new Error('已存在同名文件夹。');
      if(action==='folder')folders.push(folder);
      else{
        state.folders=folders.filter(f=>f!==folder);
        if(action==='rename')state.folders.push(next);
        for(const b of state.books)if(b.shelf?.folder===folder)b.shelf.folder=next;
      }
    }else for(const id of ids){
      const b=env.book(id),s=b.shelf??={};
      if(action==='open'){b.lastChapter=chapter;s.opened=now();}
      if(action==='pin'||action==='unpin')s.pinned=+(action==='pin');
      if(action==='archive'||action==='unarchive')s.archived=+(action==='archive');
      if(action==='trash')s.trashed=now();
      if(action==='restore'){s.trashed=null;s.archived=0;}
      if(action==='move')s.folder=folder;
    }
    return {ok:true};
  }
  if(path==='/api/library/import'){
    const input=ImportRequest.parse(body);
    for(const b of state.books){
      const existing=b.batches?.find(t=>t.id===input.batch);if(existing)return {bookId:b.id,...existing};
    }
    const book=input.bookId?env.book(input.bookId):env.create(body);
    const last=book.chapters.at(-1)?.seq??0;
    const incoming=checkImport(input,last);
    if(book.shelf?.trashed)throw new Error('请先恢复作品。');
    if(!input.bookId)state.books.unshift(book);
    if(!book.volumes.length)book.volumes.push({id:uid('vol'),idx:1,title:'第一卷',goal:'',gainLoss:'',endState:'',status:'planned',units:[]});
    const vol=book.volumes.at(-1)!;
    let unit='';
    incoming.forEach((item,i)=>{
      if(i%20===0){
        unit=uid('unit');
        vol.units.push({id:unit,idx:book.volumes.reduce((n,v)=>n+v.units.length,0)+1,title:input.blank?'自由创作':'导入原稿',
          goal:'',obstacle:'',climax:'',outcome:'',estChapters:Math.min(20,incoming.length-i),status:'planned'});
      }
      const ch=blank(book,unit,last+i+1,item.title,item.body,env);
      book.chapters.push(ch);if(!i)book.lastChapter=ch.id;
    });
    book.setupStep='done';date(book);
    const batch={id:input.batch,first:last+1,amount:incoming.length};
    (book.batches??=[]).push(batch);
    return {bookId:book.id,...batch};
  }
  const version=/^\/api\/chapters\/([^/]+)\/versions$/.exec(path);
  if(version){
    const {ch,book}=env.find(version[1]!);
    if(method==='GET')return {versions:[...ch.revisions].reverse().map(r=>({...r,name:r.name??'',starred:r.starred??0}))};
    const req=versionChange.parse(body);
    if(req.action==='branch'){
      if(!countChars(req.body))throw new Error('不能保存空白稿。');
      return {revision:snapshot(ch,req.body,req.name||'对比微调',env)};
    }
    if(req.action==='format'){
      const ws=ch.workspace;
      if(!ws||locked(ch)||req.version!==ws.version||req.source!==ws.body||!normalizeBody(req.body))throw new Error('请重新查看排版预览。');
      const prior=snapshot(ch,ws.body,'排版前',env);
      ws.body=normalizeBody(req.body);ws.version++;date(book);
      return {body:ws.body,version:ws.version,applied:null,revision:prior.revNo};
    }
    const rev=ch.revisions.find(r=>r.id===req.id);
    if(!rev)throw new Error('本章版本不存在。');
    if(req.action==='label'){rev.name=req.name;rev.starred=+req.starred;return {ok:true};}
    const ws=ch.workspace;
    if(!ws||locked(ch)||ws.version!==req.version||req.source!==ws.body)throw new Error('正文已变动或锁定，请重新对比。');
    const prior=snapshot(ch,ws.body,'恢复前快照',env);
    const next=snapshot(ch,rev.body,'恢复自版本 '+rev.revNo,env);
    ws.base_revision_id=next.id;ws.body=next.body;ws.version++;date(book);
    return {body:ws.body,version:ws.version,applied:null,revision:prior.revNo};
  }
  const route=/^\/api\/books\/([^/]+)\/(manuscript|assets)(?:\/([^/]+))?$/.exec(path);
  if(!route)throw new Error('未找到作品管理接口。');
  const book=env.book(route[1]!);
  if(book.shelf?.trashed)throw new Error('请先在回收站恢复作品。');
  if(route[2]==='assets'){
    const items=book.assets??=[];
    if(method==='GET')return {items:items.filter(r=>!r.chapterId||r.chapterId===query.get('chapter'))};
    if(method==='DELETE'){book.assets=items.filter(r=>r.id!==route[3]);return {ok:true};}
    const req=AssetRequest.parse(body),chapterId=req.chapterId??null,id=req.id??uid('asset');
    if(chapterId)getChapter(book,chapterId);
    book.assets=items.filter(it=>it.id!==id&&!(req.kind==='pin'&&it.kind==='pin'&&it.chapterId===chapterId&&it.value.mode===req.value.mode));
    book.assets.unshift({...req,id,chapterId,updated:now()});
    return {id};
  }
  const rows=rowsOf(book);
  if(method==='GET'){
    const data:Manuscript={bookId:book.id,title:book.title,rows,
      volumes:book.volumes.map(v=>({id:v.id,title:v.title,outline:v.goal,summary:book.volumeSummaries?.[v.id]??''})),
      threads:book.threads.map(t=>({code:t.code,title:t.title,from:t.due_from_seq,to:t.due_to_seq,last:null,state:'planned'})),
      names:book.entities.flatMap(e=>[{name:e.name,alias:'',secret:0},...e.aliases.map(a=>({name:e.name,alias:a.alias,secret:a.is_secret}))])};
    return data;
  }
  const req=StudioChange.parse(body);
  if(req.action==='mark')for(const id of req.ids){
    const ch=getChapter(book,id);
    ch.flag=req.flag??ch.flag;ch.color=req.color??ch.color;ch.note=req.note??ch.note;
  }
  if(req.action==='name'){
    const ch=getChapter(book,req.id);if(locked(ch))throw new Error('本章已锁定。');ch.title=req.title;
  }
  if(req.action==='summary')for(const it of req.items){
    const ch=getChapter(book,it.id);
    if(it.version!==(ch.workspace?.version??0))throw new Error('正文已经发生变化。');
    ch.summary=it.summary;ch.digestAnchor=anchor(ch);
  }
  if(req.action==='volume')(book.volumeSummaries??={})[req.id]=req.summary;
  if(req.action==='position'){
    const plan=positionPlan(rows,req);
    if(plan.blocked.length)throw new Error('涉及已保护章序。');
    book.chapters=plan.order.map((id,i)=>{
      if(!id)return blank(book,plan.target.unitId,i+1,req.title!,'',env);
      const r=getChapter(book,id);r.seq=i+1;
      if(req.selected.includes(id))r.unit_id=plan.target.unitId;
      return r;
    });
  }
  if(req.action==='replace')for(const edit of replacementPlan(rows,req)){
    const ch=getChapter(book,edit.row.id);
    snapshot(ch,edit.row.body,'批量替换前',env);
    ch.workspace!.body=edit.body;ch.workspace!.version++;
  }
  date(book);return {ok:true};
}

