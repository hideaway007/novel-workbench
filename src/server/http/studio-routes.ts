import type { Hono } from 'hono';
import { AssetRequest, ImportRequest, ShelfAction, StudioChange, versionChange, type Asset } from '../../shared/studio.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { type SqliteDb, writeTx } from '../db/connection.js';
import { available, importBook, invalid, library, organize } from '../db/author-library.js';
import { changeVersion, readManuscript, updateManuscript } from '../db/manuscript.js';
import { getAssistChapter } from '../writing/assist.js';

export function registerStudioRoutes(app:Hono,db:SqliteDb){
  app.get('/api/library',c=>c.json(library(db)));
  app.post('/api/library/manage',async c=>c.json(organize(db,ShelfAction.parse(await c.req.json()))));
  app.post('/api/library/import',async c=>c.json(importBook(db,ImportRequest.parse(await c.req.json())),201));
  app.get('/api/books/:id/manuscript',c=>c.json(readManuscript(db,c.req.param('id'))));
  app.post('/api/books/:id/manuscript',async c=>c.json(updateManuscript(db,c.req.param('id'),StudioChange.parse(await c.req.json()))));
  app.get('/api/chapters/:id/versions',c=>{
    const ch=getAssistChapter(db,c.req.param('id'));
    available(db,ch.book_id,false);
    const versions=db.prepare(`SELECT r.id,r.rev_no AS revNo,r.kind,r.created_at AS createdAt,r.body,
      COALESCE(l.name,'') AS name,COALESCE(l.starred,0) AS starred FROM chapter_revisions r
      LEFT JOIN revision_labels l ON r.id=l.revision_id WHERE r.chapter_id=? ORDER BY r.rev_no DESC`).all(ch.id);
    return c.json({versions});
  });
  app.post('/api/chapters/:id/versions',async c=>c.json(changeVersion(db,c.req.param('id'),versionChange.parse(await c.req.json()))));
  app.get('/api/books/:id/assets',c=>{
    const bookId=c.req.param('id'),chapter=c.req.query('chapter')||'';
    available(db,bookId,false);
    const items=db.prepare(`SELECT id,kind,chapter_id AS chapterId,name,value_json AS raw,updated_at AS updated
      FROM author_assets WHERE book_id=? AND (chapter_id IS NULL OR chapter_id=?) ORDER BY updated_at DESC,rowid DESC`)
      .all(bookId,chapter) as Array<Omit<Asset,'value'>&{raw:string}>;
    return c.json({items:items.map(({raw,...rest})=>({...rest,value:JSON.parse(raw)}))});
  });
  app.post('/api/books/:id/assets',async c=>{
    const input=AssetRequest.parse(await c.req.json());
    const bookId=c.req.param('id'),chapter=input.chapterId??null;
    return c.json(writeTx(db,()=>{
      available(db,bookId,false);
      if(chapter&&getAssistChapter(db,chapter).book_id!==bookId)invalid('只能将资料保存到本书。');
      if(input.kind==='comment'&&(!chapter||!input.value.quote))invalid('请在正文中选中要批注的文字。');
      const now=systemClock.nowIso(),raw=JSON.stringify(input.value);
      const id=input.id??defaultUlid.next();
      if(input.kind==='pin'){
        if(!input.value.refs)invalid('请先选择要固定的引用。');
        db.prepare(`DELETE FROM author_assets WHERE kind='pin' AND book_id=? AND chapter_id IS ? AND id<>?
          AND json_extract(value_json,'$.mode')=?`).run(bookId,chapter,id,input.value.mode);
      }
      if(input.id){
        if(!db.prepare('UPDATE author_assets SET name=?,chapter_id=?,value_json=?,updated_at=? WHERE id=? AND book_id=? AND kind=?')
          .run(input.name,chapter,raw,now,id,bookId,input.kind).changes)invalid('这份资料已不存在，请刷新。');
      }else{
        db.prepare('INSERT INTO author_assets(id,book_id,chapter_id,kind,name,value_json,updated_at) VALUES(?,?,?,?,?,?,?)')
          .run(id,bookId,chapter,input.kind,input.name,raw,now);
      }
      return {id};
    }));
  });
  app.delete('/api/books/:id/assets/:asset',c=>{
    const id=c.req.param('id');available(db,id,false);
    db.prepare('DELETE FROM author_assets WHERE book_id=? AND id=?').run(id,c.req.param('asset'));
    return c.json({ok:true});
  });
}

