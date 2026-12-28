import { z } from 'zod';
import type { BookSummary } from './api-types.js';
import { countChars, normalizeBody } from './text.js';
import { ReferenceChoice } from './writing-assist.js';

export const studioTabs = { chapters:'目录整理', summaries:'概要总览', replace:'查找替换', publish:'统计与交稿', append:'追加章节' };
export type StudioTab=keyof typeof studioTabs;
export const flags=['待改','待核','待回收','已校对'] as const;
export const colors={ gold:'琥珀',jade:'松绿',blue:'青蓝',rose:'胭脂',violet:'紫藤' };
export type Hue=keyof typeof colors;
export type ShelfEntry=BookSummary & {folder:string;pinned:number;archived:number;trashed:string|null;lastSeq:number|null;lastStatus?:string;opened:string|null;createdAt:string};
export type Library={books:ShelfEntry[];folders:string[]};
export type ChapterRow={
  id:string;seq:number;title:string;beat:string;unitId:string;unitTitle:string;volumeId:string;volumeTitle:string;
  goal:number;status:string;published:string|null;version:number;body:string;chars:number;flag:string;color:string;
  note:string;summary:string;digest:string;summaryStale:boolean;movable:boolean;hasOutline?:boolean;
};
export type Manuscript={
  bookId:string;title:string;rows:ChapterRow[];
  volumes:{id:string;title:string;outline:string;summary:string}[];
  threads:{code:string;title:string;from:number|null;to:number|null;last:number|null;state:string}[];
  names:{name:string;alias:string;secret:number}[];
};
export type VersionItem={id:string;revNo:number;kind:string;createdAt:string;body:string;name:string;starred:number};
export const emptyShelf = {folder:'',pinned:0,archived:0,trashed:null,lastSeq:null,opened:null};

const id=z.string().min(1).max(150);
const ids=z.array(id).min(1).max(10000);
const title=z.string().trim().min(1).max(350);
const folder=z.string().trim().max(48);
export const ShelfAction=z.object({
  action:z.enum(['pin','unpin','move','archive','unarchive','trash','restore','folder','rename','removeFolder','open']),
  ids:z.array(id).max(10000).default([]),folder:folder.default(''),next:folder.default(''),chapter:id.optional(),
});
export type ShelfAction=z.infer<typeof ShelfAction>;
export const ImportRequest=z.object({
  bookId:id.optional(),expectedLast:z.number().int().nonnegative().optional(),title,genre:z.string().trim().max(100).default(''),
  synopsis:z.string().max(10000).default(''),blank:z.boolean().default(false),batch:id,
  chapters:z.array(z.object({title,body:z.string().max(1000000)})).min(1).max(10000),
});
export type ImportRequest=z.infer<typeof ImportRequest>;
export type ChapterInput=ImportRequest['chapters'][number];
export function checkImport(input:ImportRequest,last:number) {
  if(input.bookId&&input.expectedLast!==last)throw new Error('目录刚刚有变动，请重新打开追加预览。');
  if(input.blank&&input.chapters.length!==1)throw new Error('直接开写时只能新建一个空白章。');
  if(input.chapters.reduce((a,x)=>a+x.body.length,0)>22_000_000)throw new Error('文字量过大，请分批导入。');
  return input.chapters.map((c,i)=>{
    const body=normalizeBody(c.body);
    if(!body&&!input.blank)throw new Error(`第 ${i+1} 项没有正文，请取消勾选或补上文字。`);
    return {title:c.title,body};
  });
}
export function nextTitle(seq:number){return `第 ${seq} 章`;}
export function withNumber(seq:number,name:string){
  const clean=name.replace(/^第\s*[0-9零一二三四五六七八九十百千万两〇]+\s*[章回节]\s*[：:·\-—、]?\s*/u,'');
  return [nextTitle(seq),clean].filter(Boolean).join('　');
}
export const colorKey=z.enum(['','gold','jade','blue','rose','violet']);
const rule=z.object({find:z.string().min(1).max(400),replace:z.string().max(2000)});
export type ReplaceRule=z.infer<typeof rule>;
const patch=z.object({id,version:z.number().int().positive(),positions:z.array(z.number().int().nonnegative()).min(1).max(100000)});
export const StudioChange=z.discriminatedUnion('action',[
  z.object({action:z.literal('mark'),ids,flag:z.enum(['',...flags]).optional(),color:colorKey.optional(),note:z.string().max(8000).optional()}),
  z.object({action:z.literal('summary'),items:z.array(z.object({id,summary:z.string().max(10000),version:z.number().int().nonnegative()})).min(1).max(10000)}),
  z.object({action:z.literal('volume'),id,summary:z.string().max(20000)}),
  z.object({action:z.literal('position'),original:ids,selected:z.array(id).max(10000),at:id,after:z.boolean(),title:title.optional()}),
  z.object({action:z.literal('replace'),rules:z.array(rule).min(1).max(16),changes:z.array(patch).min(1).max(10000)}),
  z.object({action:z.literal('name'),id,title}),
]);
export type StudioChange=z.infer<typeof StudioChange>;
export type PositionChange=Extract<StudioChange,{action:'position'}>;
export type ReplaceChange=Extract<StudioChange,{action:'replace'}>;
export function lockReason(row:ChapterRow) {
  if(row.published)return '已发布';
  if(row.status==='committed')return '已入库，需重开';
  if(['finalized','facts_review'].includes(row.status))return '定稿锁定';
  if(row.status!=='in_review'||!row.version)return '尚无可编辑稿';
  return '';
}

// 移动的是整章，夹在中间的章节也算受影响。已承载时序事实的章不变号。
export function positionPlan(rows:ChapterRow[],change:PositionChange) {
  const current=rows.map(r=>r.id);
  const {at,after,selected,title}=change;
  if(change.original.length!==current.length||current.some((id,i)=>id!==change.original[i]))throw new Error('目录顺序已改变，请刷新目录。');
  const set=new Set(selected);
  const target=rows.find(r=>r.id===at);
  if(!target||set.has(at))throw new Error('请指定未勾选的章节作为落点。');
  const moving=rows.filter(r=>set.has(r.id));
  if(moving.length!==selected.length||!!title===!!moving.length)throw new Error('请选择要移动的章节或输入新章标题。');
  const remaining=rows.filter(r=>!set.has(r.id));
  const offset=remaining.indexOf(target)+(after?1:0);
  const order=remaining.map(r=>r.id);
  order.splice(offset,0,...(title?['']:moving.map(r=>r.id)));
  const positions=new Map(order.map((id,i)=>[id,i+1]));
  const changed=rows.filter(r=>positions.get(r.id)!==r.seq||set.has(r.id)&&r.unitId!==target.unitId);
  const blocked=changed.filter(r=>!r.movable);
  return {order,positions,target,offset,changed,blocked};
}
export function matchOffsets(body:string,rules:ReplaceRule[],limit=100001){
  const result:{at:number;rule:number}[]=[];
  const next=rules.map(r=>r.find?body.indexOf(r.find):-1);
  while(result.length<limit){
    let at=body.length,index=-1;
    for(let i=0;i<rules.length;i++){
      const pos=next[i]!;
      if(pos>=0&&(pos<at||pos===at&&rules[i]!.find.length>rules[index]!.find.length)){at=pos;index=i;}
    }
    if(index<0)break;
    result.push({at,rule:index});
    const end=at+rules[index]!.find.length;
    for(let i=0;i<next.length;i++)if(next[i]!>=0&&next[i]!<end)next[i]=body.indexOf(rules[i]!.find,end);
  }
  return result;
}
export function replacementPlan(rows:ChapterRow[],change:ReplaceChange){
  const index=new Map(rows.map(r=>[r.id,r]));
  const seen=new Set<string>();
  return change.changes.map(item=>{
    const r=index.get(item.id);
    if(!r||seen.has(r.id)||lockReason(r)||r.version!==item.version)throw new Error('章节已修改或锁定。请刷新命中预览，全部正文保持原样。');
    seen.add(r.id);
    const positions=new Set(item.positions);
    const chunks:string[]=[];
    let cursor=0,length=r.body.length;
    for(const hit of matchOffsets(r.body,change.rules)){
      if(!positions.delete(hit.at))continue;
      const pair=change.rules[hit.rule]!;
      length+=pair.replace.length-pair.find.length;
      if(length>1000000)throw new Error('替换后单章过长，请减少替换范围。');
      chunks.push(r.body.slice(cursor,hit.at),pair.replace);
      cursor=hit.at+pair.find.length;
    }
    if(positions.size)throw new Error('部分命中已过期，所有章节均未修改。');
    const body=normalizeBody(chunks.join('')+r.body.slice(cursor));
    if(!body)throw new Error(`替换将清空第 ${r.seq} 章，请缩小选区。`);
    return {row:r,body};
  }).filter(it=>it.body!==it.row.body);
}
export const assetKinds=['pin','template','phrase','comment','entry','card'] as const;
export const AssetValue=z.object({
  body:z.string().max(30000).default(''),color:colorKey.default(''),quote:z.string().max(10000).default(''),
  from:z.number().int().min(0).default(0),before:z.string().max(100).default(''),after:z.string().max(100).default(''),
  purpose:z.string().max(80).default(''),mode:z.enum(['all','chat','continue','rewrite','expand','draft']).default('all'),
  target:z.number().int().min(10).max(20000).optional(),constraint:z.string().max(5000).default(''),format:z.string().max(5000).default(''),
  refs:ReferenceChoice.optional(),cards:z.array(id).max(128).default([]),alias:z.string().max(1000).default(''),
  image:z.string().max(400000).regex(/^(?:data:image\/(?:jpeg|png|webp);base64,[a-zA-Z0-9+/=]+)?$/).default(''),
});
export const AssetRequest=z.object({id:id.optional(),chapterId:id.nullable().optional(),kind:z.enum(assetKinds),name:title,value:AssetValue});
export type AssetInput=z.input<typeof AssetRequest>;
export type Asset={id:string;chapterId:string|null;name:string;kind:typeof assetKinds[number];value:z.infer<typeof AssetValue>;updated:string};
export type VersionChange=z.infer<typeof versionChange>;
export const versionChange=z.discriminatedUnion('action',[
  z.object({action:z.literal('label'),id,name:z.string().trim().max(100),starred:z.boolean()}),
  z.object({action:z.literal('branch'),name:z.string().trim().max(100),body:z.string().min(1).max(1000000)}),
  z.object({action:z.literal('format'),body:z.string().min(1).max(1000000),version:z.number().int().positive(),source:z.string().max(1000000)}),
  z.object({action:z.literal('restore'),id,version:z.number().int().positive(),source:z.string().max(1000000)}),
]);
export function shortDigest(body:string) {
  const parts=body.split(/\n+|(?<=[。！？])/u).map(s=>s.trim()).filter(s=>s&&s!=='***');
  if(!parts.length)return '';
  if(countChars(body)<190)return body.trim();
  const sample=[parts[0],parts[Math.floor(parts.length/2)],parts.at(-1)];
  return [...new Set(sample)].filter((s):s is string=>!!s).map(s=>s.length>82?s.slice(0,80)+'…':s).join(' ');
}

