import type { Hono } from 'hono';
import { createHash } from 'node:crypto';
import { chapterBeat, docKey, labBookChange, labRun, ownerKey, saveDoc, textRoles, type LabEntry, type ModelOption, type TextRole } from '../../shared/lab.js';
import { systemClock } from '../../shared/ids.js';
import { available, invalid } from '../db/author-library.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { getModelsSettings, listStoredProviders, needsCredential } from '../db/settings.js';
import { AppError } from '../errors.js';
import { getAssistChapter, checkWriterText } from '../writing/assist.js';
import type { AppDependencies } from './app.js';

function models(db:SqliteDb,secrets:AppDependencies['secrets']):ModelOption[]{
  const settings=getModelsSettings(db),providers=listStoredProviders(db);
  return (Object.keys(textRoles) as TextRole[]).flatMap(role=>{
    const c=settings.roles[role];
    if(!c)return [];
    const p=providers.find(x=>x.id===c.providerId);
    if(!p||(needsCredential(p)&&!secrets.hasKey(p.id)))return [];
    let host=p.type as string;
    if(p.type==='local-cli')host='本机 CLI ('+(p.baseURL||'codex')+')';
    else if(p.type==='agent-bridge')host='本机桌面 Agent 接力';
    else if(p.baseURL)try{host=new URL(p.baseURL).host;}catch{host='自定义地址';}
    return [{role,host,model:c.model,provider:p.label,context:c.contextWindow,max:c.maxOutputTokens,
      identity:createHash('sha256').update(JSON.stringify([c,p.type,p.baseURL])).digest('hex'),input:c.priceInputPerM,output:c.priceOutputPerM}];
  });
}
function existingOwner(db:SqliteDb,raw:string){
  const owner=ownerKey.parse(raw);
  if(owner==='global')return null;
  available(db,owner,false);return owner;
}
function stale(text='另一窗口已修改这份资料。当前更改未覆盖旧稿，请先下载副本再重新载入。'):never{
  throw new AppError('VERSION_CONFLICT',text);
}
const columns='run_key AS key,title,prompt,answer,role,model,created,state';
export function registerLabRoutes(app:Hono,{db,gateway,secrets}:AppDependencies){
  db.prepare("UPDATE creator_runs SET state='error',answer=? WHERE state='running'").run('应用上次退出时任务尚未完成，请核对用量后再发起新任务。');
  app.get('/api/lab/models',c=>c.json({items:models(db,secrets)}));
  app.get('/api/lab/:owner/info',c=>{
    const b=available(db,c.req.param('owner'),false);
    return c.json({title:b.title,style:b.style_guide,genre:b.genre,synopsis:b.synopsis});
  });
  app.post('/api/lab/:owner/metadata',async c=>{
    const id=c.req.param('owner'),v=labBookChange.parse(await c.req.json());
    return c.json(writeTx(db,()=>{
      available(db,id);
      if(!db.prepare('UPDATE books SET title=?,synopsis=?,updated_at=? WHERE id=? AND title=? AND synopsis=?')
        .run(v.title,v.synopsis,systemClock.nowIso(),id,v.previous,v.oldSynopsis).changes)stale('书名或简介已经更改，请重新打开包装页再选用。');
      return {ok:true};
    }));
  });
  app.post('/api/lab/:owner/beat',async c=>{
    const id=c.req.param('owner'),v=chapterBeat.parse(await c.req.json());
    return c.json(writeTx(db,()=>{
      available(db,id);
      if(!db.prepare(`UPDATE chapters SET beat=?,updated_at=? WHERE id=? AND book_id=? AND beat=? AND published_at IS NULL
        AND confirmed_outline_id IS NULL AND status IN('planned','in_review')`)
        .run(v.beat,systemClock.nowIso(),v.chapterId,id,v.prior).changes)stale('章节有变化、已绑定细纲或已锁定，原节拍保持不变。');
      db.prepare('DELETE FROM writing_preparations WHERE chapter_id=?').run(v.chapterId);
      return {ok:true};
    }));
  });
  app.get('/api/lab/:owner/docs/:key',c=>{
    const owner=c.req.param('owner'),key=docKey.parse(c.req.param('key'));
    existingOwner(db,owner);
    const doc=db.prepare('SELECT revision AS rev,raw,updated FROM creator_documents WHERE owner=? AND doc_key=?').get(owner,key);
    return c.json(doc??{rev:0,raw:'',updated:''});
  });
  app.put('/api/lab/:owner/docs/:key',async c=>{
    const owner=c.req.param('owner'),key=docKey.parse(c.req.param('key'));
    const {raw,rev}=saveDoc.parse(await c.req.json());
    try{JSON.parse(raw);}catch{invalid('资料内容损坏，请下载本地副本。');}
    return c.json(writeTx(db,()=>{
      const book=existingOwner(db,owner),updated=systemClock.nowIso();
      const result=rev===0?db.prepare('INSERT OR IGNORE INTO creator_documents(owner,book_id,doc_key,raw,updated) VALUES(?,?,?,?,?)')
          .run(owner,book,key,raw,updated):
        db.prepare('UPDATE creator_documents SET raw=?,updated=?,revision=revision+1 WHERE owner=? AND doc_key=? AND revision=?')
          .run(raw,updated,owner,key,rev);
      if(!result.changes)stale();
      return {rev:rev+1,updated};
    }));
  });
  app.get('/api/lab/:owner/history',c=>{
    const owner=c.req.param('owner');existingOwner(db,owner);
    const items=db.prepare(`SELECT ${columns} FROM creator_runs WHERE owner=? ORDER BY rowid DESC LIMIT 80`).all(owner);
    return c.json({items});
  });
  app.delete('/api/lab/:owner/history/:key',c=>{
    const owner=c.req.param('owner');existingOwner(db,owner);
    const info=db.prepare("DELETE FROM creator_runs WHERE owner=? AND run_key=? AND state<>'running'").run(owner,c.req.param('key'));
    return c.json({ok:!!info.changes});
  });
  app.post('/api/lab/:owner/run',async c=>{
    const owner=c.req.param('owner'),input=labRun.parse(await c.req.json());
    const bookId=existingOwner(db,owner);
    const prior=db.prepare(`SELECT ${columns} FROM creator_runs WHERE owner=? AND run_key=?`).get(owner,input.key) as LabEntry|undefined;
    if(prior){
      if(prior.prompt!==input.prompt||prior.role!==input.role||prior.title!==input.title)stale('重复任务编号与原请求不一致。');
      return c.json(prior);
    }
    const model=models(db,secrets).find(x=>x.role===input.role);
    if(!model)throw new AppError('MODEL_NOT_CONFIGURED','请先配置本次使用的角色模型。');
    if(model.identity!==input.expected)stale('模型或价格已更改，请重新确认后再发送。');
    if(input.chapterId){
      const ch=getAssistChapter(db,input.chapterId);
      if(ch.book_id!==bookId)invalid('所选章节不属于当前作品。');
      checkWriterText(db,ch,{'工作流材料':input.prompt});
    }
    const created=systemClock.nowIso();
    db.prepare(`INSERT INTO creator_runs(run_key,owner,book_id,title,prompt,role,model,created,state) VALUES(?,?,?,?,?,?,?,?,'running')`)
      .run(input.key,owner,bookId,input.title,input.prompt,input.role,model.model,created);
    const finish=db.prepare('UPDATE creator_runs SET answer=?,state=? WHERE owner=? AND run_key=?');
    try{
      const answer=await gateway.callText({bookId,chapterId:input.chapterId,role:input.role,signal:c.req.raw.signal,
        promptId:'creative_task',vars:{title:input.title,task:input.prompt}});
      if(!answer.trim())throw new AppError('MODEL_BAD_OUTPUT','本次没有生成可用内容。');
      finish.run(answer,'ready',owner,input.key);
      return c.json({key:input.key,created,title:input.title,prompt:input.prompt,role:input.role,model:model.model,answer,state:'ready'});
    }catch(e){
      finish.run('未完成。请先在用量记录中核对本次请求。','error',owner,input.key);throw e;
    }
  });
}

