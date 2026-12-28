import type { Hono } from 'hono';
import { z } from 'zod';
import { LlmRewrite } from '../../shared/contracts.js';
import { defaultUlid, systemClock } from '../../shared/ids.js';
import { estimateTokens } from '../../shared/text.js';
import { applyCandidate, AssistRequest, blankReferences, canUseRange, normalizeAssistResult, type AssistInput, type AssistListItem, type AssistPreview } from '../../shared/writing-assist.js';
import { writeTx, type SqliteDb } from '../db/connection.js';
import { assertPreviousChaptersCommitted, saveChapterWorkspace } from '../db/memory-repo.js';
import { AppError } from '../errors.js';
import { getLatestPacketForChapter, storePacket } from '../retrieval/packet.js';
import { assistCatalog, getAssistChapter, prepareAssist } from '../writing/assist.js';
import { insertRevision, pasteAuthorDraft } from '../writing/draft-job.js';
import type { WritingRouteDeps } from './writing-routes.js';

const listColumns = `a.id, a.chapter_id AS chapterId, c.seq, a.job_id AS jobId, a.thread_id AS threadId,
  a.mode, a.instruction, a.created_at AS createdAt, a.favorite, a.applied, a.applied_version AS appliedVersion,
  j.status, j.error_message AS error, substr(COALESCE(a.edited,rr.body,a.result),1,150) AS excerpt,
  (SELECT model FROM llm_calls WHERE job_id=j.id ORDER BY rowid DESC LIMIT 1) AS model,
  (SELECT SUM(input_tokens) FROM llm_calls WHERE job_id=j.id) AS inputTokens,
  (SELECT SUM(output_tokens) FROM llm_calls WHERE job_id=j.id) AS outputTokens,
  (SELECT CASE WHEN COUNT(*)=COUNT(estimated_cost) THEN SUM(estimated_cost) END FROM writing_usage WHERE job_id=j.id) AS cost`;
const listFrom = `FROM writing_assists a JOIN chapters c ON c.id=a.chapter_id JOIN jobs j ON j.id=a.job_id
  LEFT JOIN chapter_revisions rr ON rr.id=a.source_revision_id AND rr.chapter_id=a.chapter_id`;
const requestBody = z.object({
  source:z.string().max(1000000), input:AssistRequest, stamp:z.string().optional(),
});
const positionBody = z.object({
  version:z.number().int().nonnegative(), source:z.string().max(1000000),
  placement:z.enum(['append','insert','replace']), from:z.number().int().nonnegative(), to:z.number().int().nonnegative(),
  text:z.string().min(1).max(200000),
});
function detail(db: SqliteDb, bookId:string, id:string) {
  const row=db.prepare(`SELECT ${listColumns}, a.request_json, a.context_json, COALESCE(rr.body,a.result) AS result,
    a.edited, json_extract(rr.meta_json,'$.packetId') AS packetId
    ${listFrom} WHERE a.book_id=? AND a.id=?`).get(bookId,id) as
    (AssistListItem & {request_json:string;context_json:string;result:string;edited:string|null;packetId:string|null})|undefined;
  if(!row) throw new AppError('NOT_FOUND','这条写作记录不存在。');
  const {request_json,context_json,packetId,...item}=row;
  if(item.mode==='draft'){
    // 历史记录明确绑定当时的写手材料。旧稿无对应 ID 时不能冒用最近一次备料。
    const saved=packetId?getLatestPacketForChapter(db,item.chapterId,'writer',packetId):null;
    const input:AssistInput={mode:'draft',scope:'none',from:0,to:0,refs:blankReferences(),
      instruction:item.instruction,target:Math.min(20000,Math.max(10,item.result.length))};
    const preview:AssistPreview={
      stamp:'',model:item.model,asOf:Number(saved?.packet.as_of_seq??Math.max(item.seq-1,0)),
      inputTokens:item.inputTokens??0,outputTokens:item.outputTokens??0,cost:item.cost,
      turns:0,totalTurns:0,budgetTokens:0,estTokens:Number(saved?.packet.est_tokens??0),
      target:{before:'',selection:'',after:''},
      items:(saved?.items??[]).map(m=>({sourceType:String(m.source_type),sourceId:String(m.source_id),
        section:String(m.section),body:String(m.body),reason:String(m.reason),tokens:estimateTokens(String(m.body))})),
      dropped:(saved?.dropped??[]) as AssistPreview['dropped'],
      note:saved?'用量包含同一任务下的所有稿件和分场。':'此稿未记录当时的写手材料。用量按整次任务汇总。',
    };
    return {...item,preview,input};
  }
  return {...item,input:AssistRequest.parse(JSON.parse(request_json)),preview:JSON.parse(context_json) as AssistPreview};
}

export function registerAssistRoutes(app:Hono, deps:WritingRouteDeps) {
  const {db,jobs,gateway}=deps;
  jobs.register('writing_assist',async ctx=>{
    const id=String(ctx.job.params.id);
    const row=detail(db,ctx.job.bookId,id);
    if(row.jobId!==ctx.job.id || row.chapterId!==ctx.job.chapterId) throw new AppError('INVALID_STATE','生成任务与章节不符。');
    if(row.result) return;
    const ch=getAssistChapter(db,row.chapterId);
    const prepared=await prepareAssist(db,ch,row.input,ch.body);
    if(prepared.preview.stamp!==row.preview.stamp) throw new AppError('VERSION_CONFLICT','写手资料、模型或原文已有变化，请重新查看引用后生成。');
    ctx.emitProgress('writing_assist',row.mode==='chat'?'正在思考你的问题…':'正在写候选稿，正文保持原样…',0,1);
    const options = row.mode==='rewrite' ? (await gateway.callObject({
      role:'writer',modelSlot:row.input.modelRole,modelName:row.input.modelName,promptId:'rewrite_selection',vars:prepared.rewriteVars,schema:LlmRewrite,
      jobId:ctx.job.id,chapterId:ch.id,bookId:ch.book_id,signal:ctx.signal,
    })).options : undefined;
    const raw=options?.[0]?.text ?? await gateway.callText({
      role:'writer',modelSlot:row.input.modelRole,modelName:row.input.modelName, promptId:'assist', jobId:ctx.job.id, chapterId:ch.id,bookId:ch.book_id,
      signal:ctx.signal,vars:prepared.vars, onDelta:text=>ctx.emitText(1,1,text),
    });
    if(ctx.signal.aborted) return;
    const result=normalizeAssistResult(row.mode,raw);
    if(!result) throw new AppError('MODEL_BAD_OUTPUT','没有收到有效内容，正文未改动。');
    db.prepare("UPDATE writing_assists SET result=?,context_json=? WHERE id=? AND result=''")
      .run(result,JSON.stringify({...row.preview,variants:options}),id);
    ctx.emitProgress('done','已存入本书生成历史',1,1);
  });

  app.get('/api/chapters/:id/assist/catalog', c=>c.json(assistCatalog(db,getAssistChapter(db,c.req.param('id')))));

  app.post('/api/chapters/:id/assist/preview',async c=>{
    const {input,source}=requestBody.parse(await c.req.json());
    const ch=getAssistChapter(db,c.req.param('id'));
    const {preview}=await prepareAssist(db,ch,input,source);
    return c.json(preview);
  });

  app.post('/api/chapters/:id/assist/generate',async c=>{
    const task=await launchAssist(deps,c.req.param('id'),await c.req.json());
    return c.json(task,202);
  });

  app.get('/api/books/:id/assists',c=>{
    const query=c.req.query();
    const where=['a.book_id=?'];
    const args:Array<string|number>=[c.req.param('id')];
    if(query.chapter) {where.push('a.chapter_id=?');args.push(query.chapter);}
    if(query.mode) {where.push('a.mode=?');args.push(query.mode);}
    if(query.favorite==='1') where.push('a.favorite=1');
    if(query.thread) {where.push('a.thread_id=?');args.push(query.thread);}
    if(query.q?.trim()) {
      where.push("instr(a.instruction||COALESCE(rr.body,a.result)||COALESCE(a.edited,''),?)>0");
      args.push(query.q.trim());
    }
    const offset=z.coerce.number().int().nonnegative().default(0).parse(query.offset);
    const clause=`WHERE ${where.join(' AND ')}`;
    const {total}=db.prepare(`SELECT COUNT(*) AS total ${listFrom} ${clause}`).get(...args) as {total:number};
    const rows=db.prepare(`SELECT ${listColumns} ${listFrom} ${clause} ORDER BY a.created_at DESC,a.rowid DESC LIMIT 30 OFFSET ?`)
      .all(...args,offset);
    return c.json({rows,total});
  });

  app.get('/api/books/:id/assists/:record',c=>c.json(detail(db,c.req.param('id'),c.req.param('record'))));

  app.get('/api/books/:id/assists/:record/thread',c=>{
    const rec=detail(db,c.req.param('id'),c.req.param('record'));
    const turns=db.prepare(`SELECT a.id,a.instruction,a.result FROM writing_assists a JOIN jobs j ON a.job_id=j.id
      WHERE a.chapter_id=? AND a.thread_id=? AND a.mode='chat' AND j.status='succeeded'
      ORDER BY a.created_at,a.rowid`).all(rec.chapterId,rec.threadId);
    return c.json({turns});
  });

  app.patch('/api/books/:id/assists/:record',async c=>{
    const data=z.object({edited:z.string().max(200000).nullable().optional(),favorite:z.boolean().optional()}).parse(await c.req.json());
    const id=c.req.param('record'),book=c.req.param('id');
    const item=detail(db,book,id);
    if(data.edited!==undefined&&(!item.result||item.mode==='chat')) throw new AppError('INVALID_STATE','只有正文候选支持微调。');
    if(data.edited!==undefined)db.prepare('UPDATE writing_assists SET edited=? WHERE id=? AND book_id=?').run(data.edited,id,book);
    if(data.favorite!==undefined)db.prepare('UPDATE writing_assists SET favorite=? WHERE id=? AND book_id=?').run(+data.favorite,id,book);
    return c.json(detail(db,book,id));
  });

  app.post('/api/chapters/:id/assist/notes',async c=>{
    const {body}=z.object({body:z.string().trim().min(1).max(50000)}).parse(await c.req.json());
    const ch=getAssistChapter(db,c.req.param('id'));
    const id=defaultUlid.next(),createdAt=systemClock.nowIso();
    db.prepare('INSERT INTO writing_notes (id,book_id,chapter_id,body,created_at) VALUES (?,?,?,?,?)')
      .run(id,ch.book_id,ch.id,body,createdAt);
    return c.json({id,body,createdAt},201);
  });

  app.delete('/api/chapters/:id/assist/notes/:note',c=>{
    const ch=getAssistChapter(db,c.req.param('id'));
    db.prepare('DELETE FROM writing_notes WHERE book_id=? AND id=?').run(ch.book_id,c.req.param('note'));
    return c.json({ok:true});
  });

  // 写回和撤销分别在单个事务内检查书、章节、版本、完整原文与定稿锁。
  app.post('/api/chapters/:id/assist/:record/apply',async c=>{
    const data=positionBody.parse(await c.req.json());
    const id=c.req.param('record');
    const change=writeTx(db,()=>{
      const ch=getAssistChapter(db,c.req.param('id')),record=detail(db,ch.book_id,id);
      if(record.chapterId!==ch.id||record.mode==='chat'||!record.result||record.status!=='succeeded')
        throw new AppError('INVALID_STATE','仅可将本章已完成的正文候选写回本章。');
      if(ch.published_at || ['committed','finalized','facts_review'].includes(ch.status))
        throw new AppError('PUBLISHED_LOCKED','本章已锁定，请先明确重开修改。');
      if(ch.status==='in_review'&&!ch.version)throw new AppError('INVALID_STATE','请先在多稿中选择一稿。');
      if(ch.version!==data.version||data.source!==ch.body||!canUseRange(ch.body,data.from,data.to))
        throw new AppError('VERSION_CONFLICT','正文或落点已变化，请重新选择，原文未改动。');
      if(jobs.listJobs({bookId:ch.book_id,status:['queued','running']}).some(j=>j.chapterId===ch.id))
        throw new AppError('JOB_RUNNING','请等待本章任务结束后再写回。');
      const body=applyCandidate(ch.body,data.text,data.placement,data.from,data.to);
      if(!body||body===ch.body)throw new AppError('VALIDATION','请选择有效落点并确认候选内容有变化。');
      const prior=insertRevision(db,{chapterId:ch.id,kind:'author',rawBody:ch.body,meta:{beforeAssist:id}});
      if(ch.status==='in_review')saveChapterWorkspace(db,ch.id,body,ch.version);
      else pasteAuthorDraft(db,ch.id,body);
      const {version}=getAssistChapter(db,ch.id);
      db.prepare(`UPDATE writing_assists SET edited=?, applied=?,prior_revision_id=?,applied_version=? WHERE id=?`)
        .run(data.text===record.result?null:data.text,data.placement,prior.id,version,id);
      return {body,version,revision:prior.revNo,applied:data.placement};
    });
    return c.json(change);
  });

  app.post('/api/chapters/:id/assist/:record/undo',async c=>{
    const data=z.object({version:z.number().int(),source:z.string()}).parse(await c.req.json());
    const id=c.req.param('record');
    const change=writeTx(db,()=>{
      const ch=getAssistChapter(db,c.req.param('id'));
      if(ch.status!=='in_review'||ch.published_at) throw new AppError('PUBLISHED_LOCKED','本章不是可修改的草稿。');
      const prior=db.prepare(`SELECT r.body,r.rev_no FROM writing_assists a
        JOIN chapter_revisions r ON r.id=a.prior_revision_id AND r.chapter_id=a.chapter_id
        WHERE a.id=? AND a.chapter_id=? AND a.applied_version=?`).get(id,ch.id,ch.version) as {body:string;rev_no:number}|undefined;
      if(!prior||ch.version!==data.version||ch.body!==data.source)
        throw new AppError('VERSION_CONFLICT','采纳后正文有新修改，请从版本栏查看采纳前的快照。');
      const {version}=saveChapterWorkspace(db,ch.id,prior.body,ch.version);
      db.prepare('UPDATE writing_assists SET applied=NULL,applied_version=NULL,prior_revision_id=NULL WHERE id=?').run(id);
      return {body:prior.body,version,revision:prior.rev_no,applied:null};
    });
    return c.json(change);
  });
}

export async function launchAssist({db,jobs}:WritingRouteDeps,chapterId:string,raw:unknown,quickRewrite=false){
    const {source,input,stamp}=requestBody.parse(raw);
    const ch=getAssistChapter(db,chapterId);
    if(quickRewrite&&input.mode!=='rewrite')throw new AppError('VALIDATION','快捷改写只接受选区。');
    if(source!==ch.body) throw new AppError('VERSION_CONFLICT','原稿已经变化，请等待保存后重新定位。');
    if(input.mode==='chat'&&!input.instruction) throw new AppError('VALIDATION','请输入想讨论的问题。');
    if(input.mode!=='chat') {
      if(ch.published_at||['committed','finalized','facts_review'].includes(ch.status))
        throw new AppError('PUBLISHED_LOCKED','定稿只允许讨论。请先重开修改再写正文。');
      if(ch.status!=='in_review'||!ch.version)assertPreviousChaptersCommitted(db,ch.book_id,ch.seq);
    }
    const {preview,packet}=await prepareAssist(db,ch,input,source);
    if(!preview.model) throw new AppError('MODEL_NOT_CONFIGURED','请先配置写手模型。');
    if(!quickRewrite && (!stamp || stamp!==preview.stamp)) throw new AppError('VERSION_CONFLICT','引用或模型设置已变化，请更新预览后再提交。');
    const id=defaultUlid.next(), now=systemClock.nowIso();
    const draft=input.mode==='draft';
    const job=writeTx(db,()=>{
      const live=getAssistChapter(db,ch.id);
      if(live.status!==ch.status||live.version!==ch.version||live.body!==ch.body||live.confirmed_outline_id!==ch.confirmed_outline_id)
        throw new AppError('VERSION_CONFLICT','本章刚刚发生变化，请重新确认。');
      if(draft) storePacket(db,{chapterId:ch.id,purpose:'writer',asOf:preview.asOf},packet,now);
      const job=jobs.enqueue({bookId:ch.book_id,chapterId:ch.id,type:draft?'draft_chapter':'writing_assist',
        params:draft?{packetId:packet.packetId,modelSlot:input.modelRole??'writer',modelName:input.modelName??'',stamp:preview.stamp,approved:input}:{id},autoStart:false});
      if(!draft) {
        db.prepare(`INSERT INTO writing_assists
          (id,book_id,chapter_id,job_id,thread_id,mode,instruction,request_json,context_json,created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id,ch.book_id,ch.id,job.id,input.mode==='chat'?input.threadId??id:id,
            input.mode,input.instruction,JSON.stringify(input),JSON.stringify(preview),now);
      }
      return job;
    });
    void jobs.startAsync(job.id);
    return {id:draft?null:id,jobId:job.id};
}
