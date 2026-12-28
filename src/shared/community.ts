import {z} from 'zod';
import {flowSchema,checkFlow} from './flows.js';
import {ImportRequest} from './studio.js';

export const identityForm=z.object({
  name:z.string().trim().min(2).max(32).regex(/^[\p{L}\d_\-·]+$/u,'名称只用文字、数字、下划线或短横线'),
  password:z.string().min(10).max(160),invite:z.string().max(256).optional()
});
const title=z.string().trim().min(1).max(140);
export const resourceTypes={workflow:'工作流',template:'提示词',card:'知识卡',course:'课程',post:'帖子'} as const;
export type ResourceKind=keyof typeof resourceTypes;
export const resourceSchema=z.object({
  kind:z.enum(['workflow','template','card','course','post']),title,summary:z.string().trim().min(1).max(1000),tags:z.string().max(160),
  price:z.number().int().min(0).max(100000),body:z.string().trim().max(30000),
  workflow:flowSchema.optional(),instruction:z.string().max(5000).default(''),format:z.string().max(5000).default('')
}).superRefine((r,ctx)=>{
  if(r.kind==='workflow'){
    const error=r.workflow?checkFlow(r.workflow):'请选择工作流。';
    if(error)ctx.addIssue({code:'custom',message:error});
  }else if(!r.body.trim()||r.workflow)ctx.addIssue({code:'custom',message:'请填写有效正文。'});
  if(r.kind==='post'&&r.price)ctx.addIssue({code:'custom',message:'帖子免费开放。'});
});
export type Resource=z.infer<typeof resourceSchema>;
export type Listing=Omit<Resource,'body'|'workflow'|'format'|'instruction'>&{
  id:string;author:string;owner:boolean;active:boolean;access:boolean;starred:boolean;stars:number;uses:number;buyers:number;comments:number;created:string;
};
export type Reply={id:string;author:string;text:string;created:string;mine:boolean};
export type ResourceDetail={item:Listing;resource:Resource|null;replies:Reply[]};
export type Ledger={id:string;reason:string;amount:number;created:string};
export type VaultEntry={id:string;name:string;created:string;bytes:number};
export const planSpec=z.object({
  id:z.string().regex(/^[\w-]{1,45}$/),name:title,amount:z.number().int().positive().max(99999999),
  credits:z.number().int().min(0).max(1000000),extraMB:z.number().int().min(0).max(10000),
  currency:z.enum(['cny','usd','eur']),memberDays:z.number().int().min(1).max(3650).optional()
}).refine(x=>x.memberDays?x.extraMB>0:x.credits>0||x.extraMB>0);
export type Plan=z.infer<typeof planSpec>;
export type Order=Plan&{orderId:string;state:'pending'|'paid'|'expired';created:string};
export type LocalVaultPlan={
  id:string;name:string;extraMB:number;memberDays:number;
  records:{started:string;until:string;active:boolean}[];
};
export type HubState={hosted:boolean;wechat:boolean;invited:boolean;plans:Plan[];localPlan?:LocalVaultPlan;user:null|{
  id:string;name:string;balance:number;quota:number;used:number;moderator:boolean;ledger:Ledger[];vault:VaultEntry[];orders:Order[];
  memberships:{title:string;until:string;extraMB:number}[];
  count:number;sales:number;earned:number;stars:number;uses:number;replies:number;
}};
export const parcelSchema=z.object({
  v:z.literal(1),title:ImportRequest.shape.title,genre:ImportRequest.shape.genre,synopsis:ImportRequest.shape.synopsis,
  chapters:ImportRequest.shape.chapters
});
export type Parcel=z.infer<typeof parcelSchema>;
export const vaultFile=z.object({
  v:z.literal(1),salt:z.string().length(24),iv:z.string().length(16),content:z.string().min(24).max(26000000)
});
export type VaultFile=z.infer<typeof vaultFile>;
export const vaultUpload=z.object({name:title,file:vaultFile});
export const byteSize=(value:number)=>value<1024?value+' B':value<1048576?(value/1024).toFixed(1)+' KB':(value/1048576).toFixed(1)+' MB';
export const money=(p:Plan)=>p.currency.toUpperCase()+' '+(p.amount/100).toFixed(2);

