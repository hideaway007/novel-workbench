import type { ChapterRow, Manuscript, StudioChange, VersionChange } from '../../shared/studio.js';
import { positionPlan, replacementPlan } from '../../shared/studio.js';
import { systemClock } from '../../shared/ids.js';
import { countChars, normalizeBody } from '../../shared/text.js';
import { queryThreads } from '../memory/queries.js';
import { getAssistChapter } from '../writing/assist.js';
import { insertRevision, upsertWorkspace } from '../writing/draft-job.js';
import { saveChapterWorkspace } from './memory-repo.js';
import { writeTx, type SqliteDb } from './connection.js';
import { available, checkPlan, invalid, newDraft } from './author-library.js';
import { AppError } from '../errors.js';

const anchor=`CASE WHEN c.status IN ('committed','finalized','facts_review') THEN c.final_revision_id
  WHEN w.version IS NOT NULL THEN w.base_revision_id||':'||w.version ELSE 'planned' END`;

export function manuscriptRows(db:SqliteDb,bookId:string):ChapterRow[] {
  const rows=db.prepare(`SELECT c.id,c.seq,c.title,c.beat,c.status,c.published_at AS published,c.target_chars AS goal,
    c.confirmed_outline_id IS NOT NULL AS hasOutline,
    c.unit_id AS unitId,u.title AS unitTitle,v.id AS volumeId,v.title AS volumeTitle,
    COALESCE(w.version,0) AS version,CASE WHEN c.status IN ('committed','finalized','facts_review')
      THEN COALESCE(r.body,'') ELSE COALESCE(w.body,'') END AS body,
    c.author_note AS note,c.author_color AS color,c.author_flag AS flag,c.author_digest AS summary,
    c.author_digest<>'' AND c.digest_anchor IS NOT (${anchor}) AS summaryStale,
    COALESCE(json_extract(d.digest_json,'$.summary'),'') AS digest,
    (c.published_at IS NULL AND c.confirmed_outline_id IS NULL AND c.final_revision_id IS NULL
       AND (c.status='planned' OR (c.status='in_review' AND c.manuscript_origin<>'' AND w.version IS NOT NULL))
       AND NOT EXISTS(SELECT 1 FROM chapters x WHERE x.book_id=c.book_id AND x.seq>=c.seq
         AND (x.status IN ('finalized','facts_review','committed') OR x.published_at IS NOT NULL))) AS movable
    FROM chapters c JOIN units u ON u.id=c.unit_id JOIN volumes v ON v.id=u.volume_id
    LEFT JOIN chapter_workspaces w ON w.chapter_id=c.id LEFT JOIN chapter_revisions r ON r.id=c.final_revision_id
    LEFT JOIN chapter_digests d ON d.chapter_id=c.id AND d.revision_id=c.final_revision_id
    WHERE c.book_id=? ORDER BY c.seq`).all(bookId) as ChapterRow[];
  return rows.map(r=>({...r,hasOutline:!!r.hasOutline,summaryStale:!!r.summaryStale,movable:!!r.movable,chars:countChars(r.body)}));
}
export function readManuscript(db:SqliteDb,bookId:string):Manuscript {
  const b=available(db,bookId,false);
  const rows=manuscriptRows(db,bookId);
  const volumes=db.prepare(`SELECT id,title,CASE WHEN outline='' THEN goal ELSE outline END AS outline,
    author_digest AS summary FROM volumes WHERE book_id=? ORDER BY idx`).all(bookId) as Manuscript['volumes'];
  const names=db.prepare(`SELECT e.name,COALESCE(a.alias,'') AS alias,COALESCE(a.is_secret,0) AS secret
    FROM entities e LEFT JOIN entity_aliases a ON a.entity_id=e.id WHERE e.book_id=? AND e.is_provisional=0 AND e.merged_into IS NULL`)
    .all(bookId) as Manuscript['names'];
  const threads=queryThreads(db,bookId,rows.at(-1)?.seq??0).filter(t=>t.state==='open'||t.state==='planned')
    .map(t=>({code:t.code,title:t.title,from:t.due_from_seq,to:t.due_to_seq,last:t.last_seq,state:t.state}));
  return {bookId,title:String(b.title),rows,volumes,threads,names};
}
export function updateManuscript(db:SqliteDb,bookId:string,data:StudioChange) {
  return writeTx(db,()=>{
    available(db,bookId,['replace','position','name'].includes(data.action));
    const now=systemClock.nowIso();
    const touch=()=>db.prepare('UPDATE books SET updated_at=? WHERE id=?').run(now,bookId);
    if(data.action==='mark'){
      const tag=db.prepare(`UPDATE chapters SET author_flag=COALESCE(?,author_flag),
          author_color=COALESCE(?,author_color),author_note=COALESCE(?,author_note) WHERE id=? AND book_id=?`);
      for(const id of data.ids)if(!tag.run(data.flag??null,data.color??null,data.note??null,id,bookId).changes)invalid('所选章节已不存在。');
    }else if(data.action==='summary'){
      const stamp=db.prepare(`SELECT (${anchor}) AS mark,COALESCE(w.version,0) AS version FROM chapters c
        LEFT JOIN chapter_workspaces w ON w.chapter_id=c.id WHERE c.id=? AND c.book_id=?`);
      const save=db.prepare('UPDATE chapters SET author_digest=?,digest_anchor=? WHERE id=? AND book_id=?');
      for(const it of data.items){
        const match=stamp.get(it.id,bookId) as {mark:string;version:number}|undefined;
        if(!match||match.version!==it.version)invalid('正文已更新，请重新核对概要后再保存。');
        save.run(it.summary.trim(),match.mark,it.id,bookId);
      }
    }else if(data.action==='volume'){
      if(!db.prepare('UPDATE volumes SET author_digest=? WHERE book_id=? AND id=?').run(data.summary.trim(),bookId,data.id).changes)invalid('找不到这一卷。');
    }else if(data.action==='name'){
      if(!db.prepare("UPDATE chapters SET title=?,updated_at=? WHERE id=? AND book_id=? AND published_at IS NULL AND status NOT IN ('finalized','facts_review','committed')")
        .run(data.title,now,data.id,bookId).changes)invalid('本章已定稿或已发布，不能直接改名。');
    }else if(data.action==='position'){
      const rows=manuscriptRows(db,bookId);
      const plan=checkPlan(()=>positionPlan(rows,data));
      if(plan.blocked.length)invalid('调整将影响已锁定的章序、细纲或故事记忆，未执行移动。');
      const offset=(rows.at(-1)?.seq??0)+rows.length+2;
      const park=db.prepare('UPDATE chapters SET seq=seq+? WHERE id=? AND book_id=?');
      const move=db.prepare('UPDATE chapters SET seq=?,unit_id=?,updated_at=? WHERE id=? AND book_id=?');
      const chosen=new Set(data.selected);
      for(const ch of plan.changed)park.run(offset,ch.id,bookId);
      for(const ch of plan.changed){
        move.run(plan.positions.get(ch.id),chosen.has(ch.id)?plan.target.unitId:ch.unitId,now,ch.id,bookId);
        db.prepare('DELETE FROM writing_preparations WHERE chapter_id=?').run(ch.id);
      }
      if(data.title)newDraft(db,bookId,plan.target.unitId,plan.offset+1,data.title,'',plan.target.goal,'insert');
    }else if(data.action==='replace'){
      const rows=manuscriptRows(db,bookId);
      const edits=checkPlan(()=>replacementPlan(rows,data));
      if(!edits.length)invalid('没有产生变化，请检查查找和替换内容。');
      for(const {row,body} of edits){
        snapshot(db,row.id,row.body,'批量替换前');
        saveChapterWorkspace(db,row.id,body,row.version);
      }
      touch();return {ok:true,changed:edits.length};
    }
    touch();return {ok:true};
  });
}
function labelVersion(db:SqliteDb,id:string,name:string,starred=false){
  db.prepare(`INSERT INTO revision_labels(revision_id,name,starred) VALUES(?,?,?)
    ON CONFLICT(revision_id) DO UPDATE SET name=excluded.name,starred=excluded.starred`).run(id,name,+starred);
}
function snapshot(db:SqliteDb,chapterId:string,rawBody:string,name:string,parentId?:string){
  const rev=insertRevision(db,{chapterId,kind:'author',rawBody,preserveBody:true,parentId,meta:{label:name}});
  labelVersion(db,rev.id,name);
  return rev;
}
export function changeVersion(db:SqliteDb,chapterId:string,data:VersionChange) {
  return writeTx(db,()=>{
    const ch=getAssistChapter(db,chapterId);
    available(db,ch.book_id,data.action==='restore'||data.action==='format');
    if(data.action==='branch'){
      if(!countChars(data.body))invalid('不能保存空白稿。');
      return {revision:snapshot(db,chapterId,data.body,data.name||'对比微调')};
    }
    if(data.action==='format'){
      if(ch.status!=='in_review'||ch.published_at||!ch.version||data.source!==ch.body||ch.version!==data.version)
        throw new AppError('VERSION_CONFLICT','原文已经改变或锁定，请重新查看排版预览。');
      const body=normalizeBody(data.body);
      if(!body||body===ch.body)invalid('没有有效的排版变更。');
      const prior=snapshot(db,chapterId,ch.body,'排版前');
      const {version}=saveChapterWorkspace(db,chapterId,body,ch.version);
      return {body,version,revision:prior.revNo,applied:null};
    }
    const old=db.prepare('SELECT body,rev_no AS n FROM chapter_revisions WHERE chapter_id=? AND id=?')
      .get(chapterId,data.id) as {body:string;n:number}|undefined;
    if(!old)invalid('找不到本章的版本。');
    if(data.action==='label'){labelVersion(db,data.id,data.name,data.starred);return {ok:true};}
    if(ch.status!=='in_review'||ch.published_at||!ch.version)invalid('只有可编辑的草稿才能恢复。');
    if(ch.body!==data.source||ch.version!==data.version)throw new AppError('VERSION_CONFLICT','对比期间正文已经改变，请重新打开对比。');
    const prior=snapshot(db,chapterId,ch.body,'恢复前快照');
    const restored=snapshot(db,chapterId,old.body,`恢复自版本 ${old.n}`,data.id);
    // 同一写事务已核对正文和版本，按快照原样恢复，避免再次清理首行标题。
    upsertWorkspace(db,chapterId,restored.id,restored.body);
    return {body:restored.body,version:ch.version+1,revision:prior.revNo,applied:null};
  });
}

