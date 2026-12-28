import { defaultUlid, systemClock } from '../../shared/ids.js';
import { checkImport, type Library, type ShelfEntry, type ShelfAction, type ImportRequest } from '../../shared/studio.js';
import { listBooks } from './books.js';
import { type SqliteDb, writeTx } from './connection.js';
import { createBook, getBookRow, parseBookSettings } from './planning-repo.js';
import { AppError } from '../errors.js';
import { insertRevision, upsertWorkspace } from '../writing/draft-job.js';

export function invalid(message:string):never {throw new AppError('VALIDATION',message);}
export function checkPlan<T>(fn:()=>T):T {
  try{return fn();}catch(e){throw new AppError('VERSION_CONFLICT',e instanceof Error?e.message:'请刷新作品后再操作。');}
}
export function available(db:SqliteDb,bookId:string,checkRunning=true) {
  const book=getBookRow(db,bookId);
  if(book.trashed_at) throw new AppError('INVALID_STATE','这本书在回收站中，请先恢复到书架。');
  if(checkRunning&&db.prepare("SELECT 1 FROM jobs WHERE book_id=? AND status IN ('running','queued') LIMIT 1").get(bookId)){
    throw new AppError('JOB_RUNNING','请等待本书当前任务结束，避免章节在生成期间变动。');
  }
  return book;
}
export function library(db:SqliteDb):Library {
  const extra=db.prepare(`SELECT b.id,b.shelf_folder AS folder,b.shelf_pin AS pinned,b.shelf_archive AS archived,
      b.trashed_at AS trashed,b.opened_at AS opened,b.created_at AS createdAt,c.seq AS lastSeq,c.status AS lastStatus
    FROM books b LEFT JOIN chapters c ON c.id=b.last_chapter AND c.book_id=b.id`).all() as ShelfEntry[];
  const more=new Map(extra.map(it=>[it.id,it]));
  const folders=(db.prepare('SELECT name FROM shelf_folders ORDER BY rowid').all() as {name:string}[]).map(r=>r.name);
  return {books:listBooks(db,true).map(b=>({...b,...more.get(b.id)!})),folders};
}
export function organize(db:SqliteDb,data:ShelfAction) {
  const {action,folder,next,ids,chapter}=data;
  const now=systemClock.nowIso();
  return writeTx(db,()=>{
    if(action==='folder'||action==='rename'||action==='removeFolder'){
      if(!folder||action==='rename'&&!next)invalid('请填写文件夹名称。');
      if(action!=='removeFolder'&&db.prepare('SELECT 1 FROM shelf_folders WHERE name=?').get(action==='rename'?next:folder))invalid('已存在同名文件夹。');
      if(action==='folder')db.prepare('INSERT INTO shelf_folders(name) VALUES(?)').run(folder);
      else{
        if(!db.prepare('DELETE FROM shelf_folders WHERE name=?').run(folder).changes)invalid('这个文件夹已不存在。');
        if(action==='rename')db.prepare('INSERT INTO shelf_folders(name) VALUES(?)').run(next);
        db.prepare('UPDATE books SET shelf_folder=? WHERE shelf_folder=?').run(action==='rename'?next:'',folder);
      }
      return {ok:true};
    }
    if(!ids.length)invalid('请先选择作品。');
    if(action==='move'&&folder&&!db.prepare('SELECT 1 FROM shelf_folders WHERE name=?').get(folder))invalid('目标文件夹不存在。');
    for(const id of new Set(ids)){
      if(action==='restore'){
        db.prepare('UPDATE books SET trashed_at=NULL,shelf_archive=0 WHERE id=? AND trashed_at IS NOT NULL').run(id);
        continue;
      }
      available(db,id,action==='trash');
      if(action==='open'){
        if(chapter&&db.prepare('SELECT 1 FROM chapters WHERE id=? AND book_id=?').get(chapter,id))
          db.prepare('UPDATE books SET last_chapter=?,opened_at=? WHERE id=?').run(chapter,now,id);
      }else if(action==='move')db.prepare('UPDATE books SET shelf_folder=? WHERE id=?').run(folder,id);
      else if(action==='trash')db.prepare('UPDATE books SET trashed_at=? WHERE id=?').run(now,id);
      else if(action==='pin'||action==='unpin')db.prepare('UPDATE books SET shelf_pin=? WHERE id=?').run(+(action==='pin'),id);
      else db.prepare('UPDATE books SET shelf_archive=? WHERE id=?').run(+(action==='archive'),id);
    }
    return {ok:true};
  });
}
export function newDraft(db:SqliteDb,bookId:string,unitId:string,seq:number,title:string,body:string,goal:number,origin:string) {
  const id=defaultUlid.next(),now=systemClock.nowIso();
  db.prepare(`INSERT INTO chapters(id,book_id,unit_id,seq,title,status,target_chars,manuscript_origin,created_at,updated_at)
    VALUES(?,?,?,?,?,'in_review',?,?,?,?)`).run(id,bookId,unitId,seq,title,goal,origin,now,now);
  const rev=insertRevision(db,{chapterId:id,kind:'author',rawBody:body,meta:{origin}});
  upsertWorkspace(db,id,rev.id,rev.body);
  return id;
}

// 采用独立导入批号。网络中断后重发同一批不会覆盖旧章，也不会再追加一份。
export function importBook(db:SqliteDb,input:ImportRequest) {
  return writeTx(db,()=>{
    const existing=db.prepare('SELECT book_id AS bookId,first_seq AS first,amount FROM import_batches WHERE id=?')
      .get(input.batch) as {bookId:string;first:number;amount:number}|undefined;
    if(existing)return existing;
    const bookId=input.bookId??createBook(db,input).id;
    const book=available(db,bookId);
    const {last}=db.prepare('SELECT COALESCE(MAX(seq),0) AS last FROM chapters WHERE book_id=?').get(bookId) as {last:number};
    const chapters=checkPlan(()=>checkImport(input,last));
    const now=systemClock.nowIso();
    const goal=parseBookSettings(String(book.settings_json)).targetChars;
    const first=last+1;
    const volume=db.prepare('SELECT id FROM volumes WHERE book_id=? ORDER BY idx DESC LIMIT 1').get(bookId) as {id:string}|undefined;
    const volumeId=volume?.id??defaultUlid.next();
    if(!volume)db.prepare("INSERT INTO volumes(id,book_id,idx,title) VALUES(?,?,1,'第一卷')").run(volumeId,bookId);
    let unitId='';
    const max=db.prepare('SELECT COALESCE(MAX(idx),0) AS n FROM units WHERE book_id=?').get(bookId) as {n:number};
    let firstId='';
    for(const [i,item] of chapters.entries()){
      if(i%20===0){
        unitId=defaultUlid.next();
        const n=Math.min(20,chapters.length-i);
        const label=input.blank?'自由创作':`导入 · 第 ${first+i}–${first+i+n-1} 章`;
        db.prepare('INSERT INTO units(id,book_id,volume_id,idx,title,est_chapters) VALUES(?,?,?,?,?,?)')
          .run(unitId,bookId,volumeId,max.n+1+Math.floor(i/20),label,n);
      }
      const id=newDraft(db,bookId,unitId,first+i,item.title,item.body,goal,input.blank?'blank':'import');
      if(!i)firstId=id;
    }
    db.prepare("UPDATE books SET setup_step='done',updated_at=?,last_chapter=? WHERE id=?").run(now,firstId,bookId);
    db.prepare('INSERT INTO import_batches(id,book_id,first_seq,amount,created_at) VALUES(?,?,?,?,?)')
      .run(input.batch,bookId,first,chapters.length,now);
    return {bookId,first,amount:chapters.length};
  });
}

