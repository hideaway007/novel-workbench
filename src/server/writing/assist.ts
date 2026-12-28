import crypto from 'node:crypto';
import { ChapterContract } from '../../shared/contracts.js';
import { estimateTokens } from '../../shared/text.js';
import {
  canUseRange, scopeText, taskDescription,
  type AssistCatalog, type AssistInput, type AssistPreview,
} from '../../shared/writing-assist.js';
import type { SqliteDb } from '../db/connection.js';
import { oneTimeConfig } from '../llm/gateway.js';
import { getModelsSettings, listStoredProviders } from '../db/settings.js';
import { parseBookSettings } from '../db/planning-repo.js';
import { AppError } from '../errors.js';
import { renderPrompt } from '../llm/prompts.js';
import { queryEntities, querySecretContext } from '../memory/queries.js';
import { assertNoSecretLeak } from '../memory/visibility.js';
import { buildPacket, type BuildPacketOptions, type PacketItemInput } from '../retrieval/packet.js';

export interface AssistChapter {
  id: string; book_id: string; seq: number; status: string; published_at: string | null;
  confirmed_outline_id: string | null; contract_json: string | null; settings_json: string;
  body: string; version: number; target_chars: number; is_key: number;
}
export function getAssistChapter(db: SqliteDb, id: string) {
  const ch = db.prepare(`SELECT c.id, c.book_id, c.seq, c.status, c.published_at, c.confirmed_outline_id,
      c.target_chars, c.is_key, b.settings_json, p.contract_json,
      CASE WHEN c.status IN ('committed','finalized','facts_review') THEN COALESCE(r.body,'')
           ELSE COALESCE(w.body,'') END AS body, COALESCE(w.version,0) AS version
    FROM chapters c JOIN books b ON b.id=c.book_id
    LEFT JOIN chapter_workspaces w ON w.chapter_id=c.id
    LEFT JOIN chapter_revisions r ON r.id=c.final_revision_id
    LEFT JOIN outline_proposals p ON p.id=c.confirmed_outline_id AND p.chapter_id=c.id
    WHERE c.id=?`).get(id) as AssistChapter | undefined;
  if (!ch) throw new AppError('NOT_FOUND', '找不到这一章。');
  return ch;
}
function contractFor(ch: AssistChapter) {
  if (!ch.contract_json) return null;
  const parsed = ChapterContract.safeParse(JSON.parse(ch.contract_json));
  if (!parsed.success) throw new AppError('VALIDATION', '本章细纲格式异常，请先重新确认写法。');
  return parsed.data;
}
function summary(json: string | null): string {
  try {
    const value = JSON.parse(json ?? '{}').summary;
    return typeof value === 'string' ? value.trim() : '';
  } catch { return ''; }
}
export function assistCatalog(db: SqliteDb, ch: AssistChapter): AssistCatalog {
  const asOf = Math.max(0, ch.seq - 1);
  const contract = contractFor(ch);
  const secrets = querySecretContext(db, ch.book_id, asOf, contract?.reveals ?? []);
  const hidden = new Set<string>();
  const cast = contract?.scenes.flatMap(sc => [sc.pov, ...sc.characters]) ?? [];
  const entities = queryEntities(db, ch.book_id, asOf);
  for (const e of entities) {
    const roles = cast.filter(person => person.entity === e.code);
    if (roles.length && roles.every(person => secrets.unrevealedAliases.some(a => a.entityId === e.id && a.alias === person.as.trim()))) {
      hidden.add(e.id);
    }
  }
  const chapters = db.prepare(`SELECT c.id,c.seq,c.title,r.char_count AS chars,CASE WHEN c.digest_anchor=r.id AND c.author_digest<>'' THEN json_object('summary',c.author_digest) ELSE d.digest_json END AS digest_json
    FROM chapters c JOIN chapter_revisions r ON r.id=c.final_revision_id
    LEFT JOIN chapter_digests d ON d.chapter_id=c.id AND d.revision_id=r.id
    WHERE c.book_id=? AND c.seq<=? AND c.status='committed' ORDER BY c.seq DESC`)
    .all(ch.book_id, asOf) as Array<{id:string;seq:number;title:string;chars:number;digest_json:string|null}>;
  return {
    chapters: chapters.map(({digest_json,...c}) => ({ ...c, summary: summary(digest_json) })),
    entities: entities.filter(e => !hidden.has(e.id)).map(({id,name,description,type}) => ({id,name,description,type})),
    notes: db.prepare('SELECT id,body,created_at AS createdAt FROM writing_notes WHERE book_id=? ORDER BY created_at DESC, rowid DESC')
      .all(ch.book_id) as AssistCatalog['notes'],
  };
}

function manualMaterials(db: SqliteDb, ch: AssistChapter, input: AssistInput) {
  const manual: Array<PacketItemInput & {seq?: number}> = [];
  const seen = new Set<string>();
  for (const ref of input.refs.chapters) {
    if (seen.has(ref.id)) throw new AppError('VALIDATION', '同一章请选择全文或概要中的一种。');
    seen.add(ref.id);
    const r = db.prepare(`SELECT c.seq,c.title,r.body,CASE WHEN c.digest_anchor=r.id AND c.author_digest<>'' THEN json_object('summary',c.author_digest) ELSE d.digest_json END AS digest_json FROM chapters c
      JOIN chapter_revisions r ON r.id=c.final_revision_id AND r.chapter_id=c.id
      LEFT JOIN chapter_digests d ON d.chapter_id=c.id AND d.revision_id=r.id
      WHERE c.id=? AND c.book_id=? AND c.seq<? AND c.status='committed'`)
      .get(ref.id,ch.book_id,ch.seq) as {seq:number;title:string;body:string;digest_json:string|null}|undefined;
    if (!r) throw new AppError('VALIDATION','手选章节只能来自本书、本章之前的已入库定稿。');
    const text = ref.form === 'full' ? r.body : summary(r.digest_json);
    if (!text) throw new AppError('VALIDATION',`第 ${r.seq} 章没有可用的概要，请改选正文。`);
    const label = ref.form === 'full' ? '正文' : '概要';
    manual.push({ seq:r.seq, sourceId:ref.id, sourceType:ref.form === 'full' ? 'chunk' : 'digest',
      body:`第 ${r.seq} 章《${r.title}》${label}：\n${text}`, section:'', reason:`手选 · 第 ${r.seq} 章${label}` });
  }
  for (const id of new Set(input.refs.noteIds)) {
    const note=db.prepare('SELECT body FROM writing_notes WHERE id=? AND book_id=?').get(id,ch.book_id) as {body:string}|undefined;
    if (!note) throw new AppError('VALIDATION','选中的本书便笺已不存在，请重新选择。');
    manual.push({sourceType:'answer',sourceId:id,section:'',reason:'手选 · 作者便笺（未确认）',body:`作者便笺，仅供构思：${note.body}`});
  }
  const cards=new Set<string>();
  for(const id of new Set(input.refs.cardIds??[])){
    const record=db.prepare(`SELECT name,json_extract(value_json,'$.body') AS body FROM author_assets
      WHERE book_id=? AND id=? AND kind='card' AND (chapter_id IS NULL OR chapter_id=?)`)
      .get(ch.book_id,id,ch.id) as {name:string;body:string}|undefined;
    if(!record?.body)throw new AppError('VALIDATION','知识卡已失效，请重新选择。');
    const key=record.body.trim().replace(/\s+/gu,' ');
    if(cards.has(key))continue;
    cards.add(key);
    checkWriterText(db,ch,{'本书知识卡':record.name+' '+record.body});
    manual.push({sourceType:'answer',sourceId:id,section:'',reason:'手选 · '+record.name,
      body:'作者知识卡（仅供本次参考） · '+record.name+'\n'+record.body});
  }
  return manual;
}

export function conversationFor(db: SqliteDb, ch: AssistChapter, input: AssistInput) {
  if (!input.threadId || input.mode !== 'chat') return { conversation:'', turns:0, totalTurns:0 };
  const previous = db.prepare(`SELECT a.instruction,a.result, COUNT(*) OVER () AS n FROM writing_assists a
    JOIN jobs j ON j.id=a.job_id WHERE a.chapter_id=? AND a.thread_id=? AND a.mode='chat' AND j.status='succeeded'
    ORDER BY a.created_at DESC, a.rowid DESC LIMIT 12`)
    .all(ch.id,input.threadId) as Array<{instruction:string;result:string;n:number}>;
  if (!previous.length) throw new AppError('VALIDATION','请选择本章已有的讨论，或新开对话。');
  let conversation = '', turns = 0;
  for (const prior of previous) {
    const pair = `作者：${prior.instruction}\n助手：${prior.result}\n`;
    if (estimateTokens(pair+conversation) > 8000) {
      if (!turns) throw new AppError('VALIDATION','上一轮讨论太长，请开启新对话，手选需要的段落。');
      break;
    }
    conversation = pair + conversation;
    turns++;
  }
  return {conversation,turns,totalTurns:previous[0]!.n};
}

export function checkWriterText(db: SqliteDb, ch: AssistChapter, parts: Record<string,string>) {
  const asOf=Math.max(0,ch.seq-1);
  try {
    assertNoSecretLeak({db,bookId:ch.book_id,asOf,reveals:contractFor(ch)?.reveals ?? [],
      items:Object.entries(parts).map(([key,text])=>({
        sourceType: key==='正文' ? 'chunk' : 'event',sourceId:key,seq:null,para:null,quote:'',groupKey:key,label:key,text,
      }))});
  } catch (err) {
    if (err instanceof AppError && err.code==='INTERNAL') throw new AppError('VALIDATION','文字或要求涉及当前写手不能看到的秘密，请调整范围或引用。');
    throw err;
  }
}

export async function prepareAssist(db: SqliteDb, ch: AssistChapter, input: AssistInput, source: string) {
  if (!canUseRange(source, input.from, input.to)) throw new AppError('VALIDATION','正文位置变化，请重新选取。');
  if (input.mode==='draft' && (ch.status!=='ready_to_write' || !ch.confirmed_outline_id)) {
    throw new AppError('INVALID_STATE','请先确认细纲并完成本章提问。');
  }
  if ((input.mode==='expand'||input.mode==='rewrite') && (input.scope!=='selection' || input.from===input.to)) {
    throw new AppError('VALIDATION','请先在正文中选中要处理的段落。');
  }
  if (input.mode==='continue' && input.scope!=='cursor' && input.scope!=='tail') {
    throw new AppError('VALIDATION','请选择章末或光标处。');
  }
  const contract = contractFor(ch);
  const asOf = Math.max(0,ch.seq-1);
  const {conversation,turns,totalTurns} = conversationFor(db,ch,input);
  const target = scopeText(source,input);
  checkWriterText(db,ch,{'正文':target.before+target.selection+target.after,'要求':input.instruction,'问答':conversation,'临时文风':input.style??''});
  const manualItems = manualMaterials(db,ch,input);
  const style = input.style?.trim();
  if(style)manualItems.push({sourceId:'one-style',sourceType:'answer',section:'',reason:'本次文风',body:'仅本次的文风要求：'+style});
  if(input.memoIds?.length){
    const source=db.prepare("SELECT raw FROM creator_documents WHERE owner='global' AND doc_key='notes'").get() as {raw:string}|undefined;
    const memos=source?(JSON.parse(source.raw) as import('../../shared/lab.js').MemoBook).items:[];
    for(const id of new Set(input.memoIds)){
      const memo=memos.find(it=>it.id===id);
      if(!memo)throw new AppError('VALIDATION','全局笔记已不可用，请重新选择。');
      checkWriterText(db,ch,{'全局笔记':memo.name+memo.body});
      manualItems.push({sourceId:'memo-'+id,sourceType:'answer',section:'',reason:'手选 · 全局笔记',body:'未确认的构思 · '+memo.name+'\n'+memo.body});
    }
  }
  if (input.mode==='draft' && input.instruction.trim()) {
    manualItems.push({sourceId:'chapter-instruction',sourceType:'answer',section:'',reason:'本章写作要求',body:input.instruction});
  }
  // 不重复执行有成本的依赖分析或全书精读，只复用同一细纲、同一时间截面的结果。
  const prior = db.prepare(`SELECT dependencies_json FROM writing_preparations
    WHERE chapter_id=? AND outline_id=? AND as_of_seq=?`).get(ch.id,ch.confirmed_outline_id,asOf) as
      {dependencies_json:string}|undefined;
  const deps:Pick<BuildPacketOptions,'extraEntityIds'|'extraThreadCodes'|'extraQueries'|'extraSafeFragments'> =
    prior ? JSON.parse(prior.dependencies_json) : {};
  const packet = await buildPacket(db, {
    ...deps,chapterId:ch.id,purpose:'writer',view:'writer',asOf,contract,persist:false,manualItems,
    omitBookStyle:!!style,
    adjustments:{addEntityIds:input.refs.entityIds,addQueries:input.refs.queries,excludeSourceIds:[...input.refs.excluded,...(input.mute??[])]},
  });
  for (const id of input.refs.entityIds) {
    if (!packet.items.some(item => item.sourceType==='entity' && item.sourceId===id && item.manual)) {
      throw new AppError('VALIDATION','选择的人物或设定在本章写手视图里不可见，请移除后重试。');
    }
  }
  const config = oneTimeConfig(getModelsSettings(db).roles[input.modelRole??'writer'],input.modelName);
  const dest=listStoredProviders(db).find(p=>p.id===config?.providerId);
  const vars = {task:taskDescription(input),packet:packet.rendered,conversation,...target,instruction:input.instruction};
  const rewriteVars = {
    count:'2',style:'以写手可见的风格和偏好为准，不得揭开隐藏身份。',
    characters:packet.rendered || '无',...target,
    instruction:[input.instruction || '保持原意，润色得更自然。',`每版约 ${input.target} 字。`].join('\n'),
  };
  const rendered = input.mode==='rewrite'?renderPrompt('rewrite_selection',rewriteVars):renderPrompt('assist',vars);
  const isDraft = input.mode==='draft';
  const variants = isDraft && ch.is_key ? parseBookSettings(ch.settings_json).keyChapterVariants : 1;
  const scenes = isDraft ? Math.max(1,contract?.scenes.length ?? 1) : 1;
  const inputTokens = isDraft ? packet.estTokens * variants * scenes :
    estimateTokens(rendered.prompt) + estimateTokens(rendered.instructions);
  const outputTokens = Math.ceil((isDraft ? ch.target_chars*variants : input.target*(input.mode==='rewrite'?2:1))*1.5);
  const cost = config && config.priceInputPerM!=null && config.priceOutputPerM!=null ?
    (config.priceInputPerM*inputTokens + config.priceOutputPerM*outputTokens)/1000000 : null;
  const stamp = crypto.createHash('sha256').update(JSON.stringify([
    ch.id, ch.seq, ch.contract_json, input, config, dest, packet.rendered, vars.conversation, target, rendered.version,
  ])).digest('hex');
  const preview: AssistPreview = {
    stamp,items:packet.items,dropped:packet.dropped.map(({reason,section,preview})=>({reason,section,preview})),
    model:config?.model??null, asOf, budgetTokens:packet.budgetTokens, estTokens:packet.estTokens,
    inputTokens,outputTokens,cost,target,turns,totalTurns,
    note:input.mode==='rewrite'?'请求两种写法，估算含两份候选。':isDraft ? `${variants} 稿 × ${scenes} 场，按材料和目标字数估算，未含细纲、场间衔接、补写和检查。` :
      input.mode==='chat' ? `含最近 ${turns} / ${totalTurns} 轮对话。回答长度和实际用量可能不同。` : undefined,
  };
  return {preview,packet,vars,rewriteVars};
}


