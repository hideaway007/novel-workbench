import { z } from 'zod';
import { estimateTokens } from './text.js';

export const labTabs={
  radar:'选题雷达',reference:'拆书分析',pack:'书名与封面',review:'专项审稿',workflow:'工作流',
  market:'灵感广场',notes:'全局笔记',script:'分集剧本',video:'视频转剧本',account:'作者中心',
} as const;
export type LabTab=keyof typeof labTabs;
export const textRoles={writer:'写手',planner:'策划',checker:'审校',reader:'读者',wiki:'百科编辑',extractor:'档案员'} as const;
export type TextRole=keyof typeof textRoles;
export const textRole=z.enum(['writer','planner','checker','reader','wiki','extractor']);
export const docKey=z.string().regex(/^[a-z][a-z0-9-]{0,63}$/);
export const ownerKey=z.string().min(1).max(150).regex(/^[\w.-]+$/);
export const saveDoc=z.object({rev:z.number().int().nonnegative(),raw:z.string().min(1).max(24_000_000)});
export type Doc={rev:number;raw:string;updated:string};
export const labRun=z.object({
  title:z.string().trim().min(1).max(180),prompt:z.string().trim().min(1).max(700000),
  key:ownerKey,role:textRole,expected:z.string().min(1).max(600),chapterId:z.string().max(150).optional()
});
export type Run=z.infer<typeof labRun>;
export interface ModelOption {role:TextRole;model:string;provider:string;identity:string;input:number|null;output:number|null;context:number;max:number;host:string}
export interface LabEntry{key:string;title:string;prompt:string;answer:string;role:TextRole;model:string;created:string;state:'running'|'ready'|'error'}
export function usageFor(text:string,model:ModelOption){
  const input=estimateTokens(text)+150;
  return {input,output:model.max,over:input+model.max>model.context,
    cost:model.input==null||model.output==null?null:(input*model.input+model.max*model.output)/1e6};
}
export const demoModel:ModelOption={role:'writer',model:'离线示例',provider:'设备内',identity:'demo',input:null,output:null,context:400000,max:4096,host:'不联网'};
export const demoModels=Object.keys(textRoles).map(role=>({...demoModel,role:role as TextRole}));
export const stateLabels:Record<string,string>={in_review:'校改草稿',committed:'已入库',facts_review:'待确认事实',
  finalized:'提取变化',planned:'待写',outline_ready:'待选细纲',outline_confirmed:'已选细纲',questions_pending:'待答疑',ready_to_write:'待起草'};
export function safeName(s:string){return s.replace(/[\x00-\x1f\\/:*?"<>|]/g,'_').trim().slice(0,100)||'未命名';}

export interface Note {id:string;name:string;body:string;folder:string;source:string;at:string;pin?:boolean}
export type MemoBook={items:Note[];folders:string[]};
export const emptyMemo:MemoBook={items:[],folders:[]};
export type LabBook={title:string;synopsis:string;style:string;genre:string};
export const labBookChange=z.object({previous:z.string().max(400),oldSynopsis:z.string().max(40000),
  title:z.string().trim().min(1).max(350),synopsis:z.string().max(10000)});
export const chapterBeat=z.object({chapterId:ownerKey,prior:z.string().max(40000),beat:z.string().max(10000)});

