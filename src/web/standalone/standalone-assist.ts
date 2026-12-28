// 单文件体验版只演示本地交互，不把用户的稿件发到外网，也不把样例登记为真实用量。
import { countChars, estimateTokens } from '../../shared/text';
import {
  applyCandidate, AssistRequest, blankReferences, canUseRange, scopeText, type AssistCatalog, type AssistInput,
  type AssistPreview, type AssistRecord, type ContextItem, type Placement,
} from '../../shared/writing-assist';
import type { StandaloneBook, StandaloneChapter } from './standalone-backend';

export type LocalRecord=AssistRecord&{prior?:string};
type Env={
  memos?:string;
  getBook:(id:string)=>StandaloneBook;
  findChapter:(id:string)=>{book:StandaloneBook;ch:StandaloneChapter};
  save:()=>void; uid:(prefix?:string)=>string;
  draft:(book:StandaloneBook,ch:StandaloneChapter,context?:{input:AssistInput;preview:AssistPreview})=>string;
};
const finalText=(c:StandaloneChapter)=>c.revisions.find(r=>r.id===c.final_revision_id)?.body??'';
const locked=(c:StandaloneChapter)=>!!c.published_at||['committed','finalized','facts_review'].includes(c.status);
function catalog(book:StandaloneBook,ch:StandaloneChapter):AssistCatalog{
  return {
    chapters:book.chapters.filter(c=>c.seq<ch.seq&&c.status==='committed').map(c=>({
      id:c.id,seq:c.seq,title:c.title,summary:c.digestAnchor===c.final_revision_id?c.summary??'':'',chars:countChars(finalText(c)),
    })).sort((a,b)=>b.seq-a.seq),
    entities:book.entities.filter(e=>e.created_seq<ch.seq&&!e.is_provisional).map(({id,type,name,description})=>({id,type,name,description})),
    notes:book.assistNotes??[],
  };
}
function preview(book:StandaloneBook,ch:StandaloneChapter,input:AssistInput,source:string,memos?:string):AssistPreview{
  const items:ContextItem[]=[], data=catalog(book,ch);
  const add=(id:string,type:string,label:string,body:string,manual=false)=>{
    if(!body||(!manual&&input.refs.excluded.includes(id)))return;
    items.push({sourceId:id,sourceType:type,section:label,body,reason:label,tokens:estimateTokens(body),manual,essential:manual});
  };
  if(input.memoIds?.length){
    const rows=(JSON.parse(memos||'{"items":[]}') as import('../../shared/lab').MemoBook).items;
    for(const id of input.memoIds){
      const memo=rows.find(r=>r.id===id);if(!memo)throw new Error('所选全局笔记已移除。');
      add('memo-'+id,'answer','手选 · 全局笔记',memo.name+'\n'+memo.body,true);
    }
  }
  const style=input.style?.trim();
  if(style)add('one-style','answer','本次文风',style,true);
  else {
    if(book.styleGuide)add('style:'+book.id,'outline','本书文风',book.styleGuide);
    for(const sample of (book.samples??[]).slice(-3).reverse())add(sample.id,'sample','本书文风样例',sample.body);
  }
  for(const pref of book.preferences.filter(p=>p.status==='active'&&!input.mute?.includes(p.id)))add(pref.id,'preference','写作习惯',pref.rule);
  for(const c of input.refs.chapters) {
    if(!data.chapters.some(it=>it.id===c.id&&(c.form==='full'||it.summary)))throw new Error('该章节或概要在当前体验版不可用。');
    const prior=book.chapters.find(it=>it.id===c.id)!;
    if(c.form==='digest'){add(c.id,'digest','章节概要',prior.summary??'',true);continue;}
    add(c.id,'chunk',`第 ${prior.seq} 章正文`,finalText(prior),true);
  }
  for(const e of data.entities){
    const selected=input.refs.entityIds.includes(e.id);
    if(selected||e.type==='character')add(e.id,'entity',e.name,e.name+' · '+e.description,selected);
  }
  const usedCards=new Set<string>();
  for(const card of book.assets??[])if(card.kind==='card'&&(!card.chapterId||card.chapterId===ch.id)&&input.refs.cardIds?.includes(card.id)&&!usedCards.has(card.value.body)){
    usedCards.add(card.value.body);add(card.id,'answer',card.name,card.value.body,true);
  }
  for(const n of data.notes)if(input.refs.noteIds.includes(n.id))add(n.id,'answer','便笺',n.body,true);
  for(const c of book.chapters.filter(c=>c.seq<ch.seq&&c.status==='committed'&&!input.refs.chapters.some(x=>x.id===c.id))){
    const text=finalText(c);
    if(c.seq===ch.seq-1)add(c.id,'revision','上一章结尾',text.slice(-1200));
    input.refs.queries.forEach(q=>{
      const pos=text.indexOf(q);
      if(pos>=0)add(c.id+q,'chunk',`第 ${c.seq} 章 · ${q}`,text.slice(Math.max(0,pos-100),pos+100));
    });
  }
  const target=scopeText(source,input),estTokens=items.reduce((sum,item)=>sum+item.tokens,0);
  const turns=(book.assists??[]).filter(r=>r.threadId===input.threadId&&r.chapterId===ch.id).length;
  const budgetTokens=book.settings.writerPacketTokens;
  if(estTokens>budgetTokens)throw new Error('所选资料超出本书预算，请减少引用。');
  return {stamp:'demo-'+ch.id,items,dropped:[],model:'本地示例 · 不调用模型',asOf:ch.seq-1,budgetTokens,estTokens,
    inputTokens:estTokens+estimateTokens(input.instruction+target.before+target.selection+target.after),
    outputTokens:Math.ceil(input.target*1.5),cost:null,target,turns,totalTurns:turns,
    note:'离线体验版使用示例文本演示操作，不产生费用。实时写作及用量明细请使用正式版。'};
}
export function rememberDemoDraft(book:StandaloneBook,ch:StandaloneChapter,jobId:string,
  rev:{id:string;body:string;createdAt:string;variant:number},context?:{input:AssistInput;preview:AssistPreview}){
  const input:AssistInput=context?.input??{mode:'draft',scope:'none',from:0,to:0,refs:blankReferences(),
    instruction:'',target:Math.max(10,rev.body.length)};
  const p=context?.preview??{stamp:'demo-'+ch.id,items:[],dropped:[],model:'本地示例 · 不调用模型',asOf:ch.seq-1,
    budgetTokens:0,estTokens:0,inputTokens:0,outputTokens:0,cost:null,target:{before:'',selection:'',after:''},
    turns:0,totalTurns:0,note:'本稿为本地示例，不产生费用。'};
  (book.assists??=[]).unshift({id:'draft-'+rev.id,chapterId:ch.id,seq:ch.seq,jobId,threadId:jobId,mode:'draft',
    instruction:'示例 · 第 '+rev.variant+' 稿 '+input.instruction,createdAt:rev.createdAt,favorite:0,applied:null,
    appliedVersion:null,status:'succeeded',error:null,excerpt:rev.body.slice(0,150),model:p.model,inputTokens:null,
    outputTokens:null,cost:null,input,preview:p,result:rev.body,edited:null});
}
function sample(input:AssistInput,p:AssistPreview){
  const prev=p.target.selection;
  if(input.mode==='chat')return p.turns
    ? '【离线示例】接着上一轮的思路，可以把线索交到另一人手里，对方却把它推了回来。'
    : '【离线示例】先想清楚人物最怕谁知道这件事，再试着用一个反常的动作代替解释。';
  if(input.mode==='expand')return prev+'\n'+'窗外的脚步声停了。门板上，一片薄薄的影子斜了过来，半天没有挪动。';
  if(input.mode==='rewrite')return '屋里静了片刻。'+prev;
  return '门外忽然传来两下轻叩。\n“你留给我的那封信，”来人隔着门说，“我没拆。”';
}

export function handleStandaloneAssist(path:string,query:URLSearchParams,method:string,body:Record<string,unknown>,env:Env):unknown{
  const bookRoute=/^\/api\/books\/([^/]+)\/assists(?:\/([^/]+))?(\/thread)?$/.exec(path);
  if(bookRoute){
    const book=env.getBook(decodeURIComponent(bookRoute[1]!)),rows=book.assists??[];
    if(!bookRoute[2]){
      const list=rows.filter(r=>(!query.get('chapter')||r.chapterId===query.get('chapter'))&&(!query.get('mode')||r.mode===query.get('mode'))&&
        (query.get('favorite')!=='1'||r.favorite)&&(r.instruction+r.result+(r.edited??'')).includes(query.get('q')??''));
      const start=Number(query.get('offset')??0);
      return {rows:list.slice(start,start+30),total:list.length};
    }
    const row=rows.find(r=>r.id===bookRoute[2]);
    if(!row)throw new Error('未找到这条记录。');
    if(bookRoute[3])return {turns:rows.filter(r=>r.chapterId===row.chapterId&&r.threadId===row.threadId).reverse()};
    if(method==='PATCH'){
      if(body.favorite!==undefined)row.favorite=body.favorite?1:0;
      if(body.edited!==undefined){row.edited=body.edited==null?null:String(body.edited);row.excerpt=(row.edited??row.result).slice(0,150);}
      env.save();
    }
    return {...row};
  }
  const route=/^\/api\/chapters\/([^/]+)\/assist\/(.+)$/.exec(path);
  if(!route)return undefined;
  const {book,ch}=env.findChapter(decodeURIComponent(route[1]!));
  const action=route[2]!,now=new Date().toISOString();
  if(action==='catalog')return catalog(book,ch);
  if(action==='notes'&&method==='POST'){
    const note={id:env.uid('note'),body:String(body.body??'').trim(),createdAt:now};
    (book.assistNotes??=[]).unshift(note);env.save();return note;
  }
  if(action.startsWith('notes/')&&method==='DELETE'){
    book.assistNotes=(book.assistNotes??[]).filter(n=>n.id!==action.slice(6));env.save();return {ok:true};
  }
  const current=locked(ch)?finalText(ch):ch.workspace?.body??'';
  if(action==='preview'||action==='generate'){
    const input=AssistRequest.parse(body.input),source=String(body.source??'');
    if(!canUseRange(source,input.from,input.to))throw new Error('请重新选择原文。');
    const p=preview(book,ch,input,source,env.memos);
    if(action==='preview')return p;
    if(source!==current||body.stamp!==p.stamp)throw new Error('原稿变化，请重新选取。');
    if(locked(ch)&&input.mode!=='chat')throw new Error('本章已锁定。');
    if(input.mode==='draft')return {jobId:env.draft(book,ch,{input,preview:p}),id:null};
    const id=env.uid('assist'),jobId=env.uid('job'),result=sample(input,p);
    if(input.mode==='rewrite')p.variants=[{text:result,note:'示例 · 调整节奏'},
      {text:p.target.selection+'\n门前静了片刻，随后响起两声极轻的敲击。',note:'示例 · 补充动作'}];
    const row:LocalRecord={id,chapterId:ch.id,seq:ch.seq,jobId,threadId:input.threadId??id,mode:input.mode,
      instruction:input.instruction,createdAt:now,favorite:0,applied:null,appliedVersion:null,status:'succeeded',error:null,
      excerpt:result.slice(0,150),model:p.model,inputTokens:null,outputTokens:null,cost:null,input,preview:p,result,edited:null};
    (book.assists??=[]).unshift(row);env.save();return {jobId,id};
  }
  const [id,op]=action.split('/');
  const row=(book.assists??[]).find(r=>r.id===id&&r.chapterId===ch.id);
  if(!row||locked(ch)||row.mode==='chat')throw new Error('只能修改本章草稿，讨论结果不能直接写回。');
  const version=ch.workspace?.version??0;
  if(version!==body.version||body.source!==current)throw new Error('原稿变化，请重新定位。');
  if(op==='undo'){
    const rev=ch.revisions.find(r=>r.id===row.prior);
    if(!rev||row.appliedVersion!==version||!ch.workspace)throw new Error('已有后续修改，请在版本中查看。');
    ch.workspace.body=rev.body;ch.workspace.version++;row.applied=null;row.appliedVersion=null;
    env.save();return {body:rev.body,version:version+1,revision:rev.revNo,applied:null};
  }
  if(op!=='apply')throw new Error('未知操作。');
  const placement=body.placement as Placement;
  const next=applyCandidate(current,String(body.text),placement,Number(body.from),Number(body.to));
  if(!next||next===current)throw new Error('候选或写入位置无效。');
  const rev={id:env.uid('rev'),revNo:ch.revisions.length+1,kind:'author',variant:1,body:current,charCount:countChars(current),createdAt:now,demoPreview:true};
  ch.revisions.push(rev);row.prior=rev.id;row.appliedVersion=version+1;row.applied=placement;
  ch.workspace={chapter_id:ch.id,base_revision_id:ch.workspace?.base_revision_id??rev.id,body:next,version:version+1};
  ch.status='in_review';book.updatedAt=now;env.save();return {body:next,version:version+1,revision:rev.revNo,applied:placement};
}
