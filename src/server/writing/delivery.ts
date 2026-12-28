import { z } from 'zod';
import type { WriterContract } from '../../shared/contracts.js';
import { countChars, normalizeBody } from '../../shared/text.js';
import type { JobExecutionContext } from '../jobs/executor.js';
import type { LlmGateway, CallTextRequest } from '../llm/gateway.js';
import { loadPrompt } from '../llm/prompts.js';

const Review = z.object({
  items: z.array(z.object({
    scene: z.number().int().positive(), status: z.enum(['met','missing','uncertain']),
    quotes: z.array(z.string()).max(3), reason: z.string(),
  })),
});
const Repairs = z.object({
  changes: z.array(z.object({
    scene: z.number().int().positive(), before: z.string().min(1), after: z.string().min(1),
  })).max(2),
});
export type DeliveryTarget = {scene:number; goal:string};
type SceneDraft = {body:string; location:string};
type Evidence = z.infer<typeof Review>['items'][number] & {goal:string};
type Change = z.infer<typeof Repairs>['changes'][number];
export interface DeliveryReport {
  items: Evidence[];
  changes: Change[];
  firstReview?: Evidence[];
  note: string;
}

/** 分场时只给当前场的任务。过早给出后场台词、全章梗概和结尾，会让每场重演同一整章。 */
export function sceneInstruction(contract:WriterContract, current:number) {
  if (contract.scenes.length===1) return contract;
  const last=contract.scenes.at(-1)?.idx===current;
  return {
    title:contract.title, sceneIndex:current, sceneCount:contract.scenes.length,
    newEntities:contract.newEntities, reveals:contract.reveals, forbidden:contract.forbidden,
    ...(last ? {hook:contract.hook} : {}),
    scope: last ? '承接已写部分，完成本场尚未发生的行动，最后收在章末钩子。'
      : '这一场结束后还有后续场景。到本场指定的转折就停，不进入下一场。材料中的问答只用于核对细节。',
  };
}

// 只接受可在同一份稿件内逐字定位的证据。漏项、编号重复和空泛短引均不算通过。
export function matchDelivery(targets:DeliveryTarget[], scenes:SceneDraft[], review:z.infer<typeof Review>): Evidence[] {
  return targets.map(target => {
    const matches=review.items.filter(item=>item.scene===target.scene);
    const row=matches.length===1 ? matches[0] : undefined;
    const quotes = [...new Set(row?.quotes.map(q=>q.trim()).filter(q=>
      Array.from(q).length>=4 && scenes.some(s=>s.body.includes(q))))];
    if (!row || (row.status==='met' && (!quotes.length || quotes.length!==new Set(row.quotes).size))) {
      return {...target, status:'uncertain',quotes,reason:'未找到完整且唯一对应的核对结果，请对照原文。'};
    }
    return {...target, status:row.status,quotes,reason:row.reason};
  });
}

// 所有定位、篇幅、字符变更量检查均在临时副本上完成，不改已选稿或工作区。
export function draftWithChanges(original:SceneDraft[], changes:Change[], missing:Set<number>,
  min:number,max:number): SceneDraft[] | null {
  if (!changes.length) return null;
  const next=original.map(s=>({...s}));
  const used = new Set<number>();
  for (const change of changes) {
    const {scene,before,after} = change;
    const item=next[scene-1];
    if (!item || used.has(scene) || !missing.has(scene) || before===after ||
        before.trim().length<5 || before.length>320 || after.length>480 || !after.trim() ||
        /(?:【待确认|<\/?(?:标签|正文)|^\s*#{1,6}\s|^\s*\*\*\*)/mu.test(after) ||
        item.body.indexOf(before)<0 || item.body.indexOf(before)!==item.body.lastIndexOf(before)) return null;
    used.add(scene);
    const replaced=item.body.replace(before,()=>after);
    if (normalizeBody(replaced)!==replaced) return null;
    item.body=replaced;
  }
  const chars=next.reduce((n,s)=>n+countChars(s.body),0);
  if (chars<min || chars>max) return null;
  return next;
}

export async function checkDelivery(options:{
  ctx:JobExecutionContext;gateway:LlmGateway; variant:number; contract:WriterContract;
  targets:DeliveryTarget[]; scenes:SceneDraft[]; min:number;max:number;auto:boolean;
  modelSlot:CallTextRequest['modelSlot']; modelName?:string;
}) {
  const {ctx,gateway,variant,contract,targets,scenes,min,max,auto,modelSlot,modelName}=options;
  const sceneText=(list:SceneDraft[])=>list.map((s,i)=>'第'+(i+1)+'场\n'+s.body).join('\n');
  const task={jobId:ctx.job.id,bookId:ctx.job.bookId,chapterId:ctx.job.chapterId,signal:ctx.signal};
  const report:DeliveryReport={items:[],changes:[],note:''};
  const audit=async (candidate:SceneDraft[],pass:number) => {
    const vars={targets:JSON.stringify(targets),scenes:sceneText(candidate)};
    const out=await ctx.runStep({
      stepKey:'check_delivery:'+variant+':'+pass, label:pass===1?'逐场核对情节与正文原句':'复查补笔后的证据',
      doneIndex:pass===1?1:3,totalSteps:3,hashInput:vars,promptVersion:loadPrompt('check_delivery').version,
      compute:()=>gateway.callObject({...task,role:'checker',promptId:'check_delivery',schema:Review,vars}),
    });
    return matchDelivery(targets,candidate,out);
  };
  try {
    report.items=await audit(scenes,1);
    const gaps=report.items.filter(x=>x.status==='missing').slice(0,2);
    const current=scenes.reduce((n,s)=>n+countChars(s.body),0);
    if(!gaps.length || !auto || current>max || current<min) return {report,scenes};
    const vars={contract:JSON.stringify(contract),scenes:sceneText(scenes),
      missing:JSON.stringify(gaps),budget:'最多增加'+Math.min(240,max-current)+'字，最多减少'+Math.min(240,current-min)+'字。'};
    const patch=await ctx.runStep({
      stepKey:'mend_delivery:'+variant,label:'为遗漏的关键动作拟局部补笔',doneIndex:2,totalSteps:3,
      hashInput:{vars,modelName,modelSlot},promptVersion:loadPrompt('mend_delivery').version,
      compute:()=>gateway.callObject({...task,role:'writer',modelSlot,modelName,promptId:'mend_delivery',schema:Repairs,vars}),
    });
    const candidate=draftWithChanges(scenes,patch.changes,new Set(gaps.map(x=>x.scene)),
      Math.max(current-240,min),Math.min(current+240,max));
    if(candidate) {
      const rechecked=await audit(candidate,2);
      const improved=patch.changes.every(c=>rechecked.some(r=>r.scene===c.scene && r.status==='met' &&
        r.quotes.some(q=>c.after.includes(q) || q.includes(c.after) || !scenes.some(s=>s.body.includes(q)))));
      const noLoss=report.items.every((r,i)=>r.status==='missing' || r.status===rechecked[i]?.status || rechecked[i]?.status==='met');
      if(improved && noLoss) {
        report.firstReview=report.items;
        report.items=rechecked;
        report.changes=patch.changes;
        report.note='局部补笔已复查。可展开对照补笔前的原句。';
        return {report,scenes:candidate};
      }
    }
    report.note='补笔未通过定位、篇幅或原文复核，保留原稿。';
  }catch(error) {
    if(ctx.signal.aborted) throw error;
    // 生成的场景已完整保存，附加核对失败不可把本稿伪装为已通过。
    report.note=report.items.length?'补笔或复查未完成，保留初稿。':'情节核对未完成，请人工对照细纲。';
    ctx.emitProgress('delivery_incomplete',report.note,1,1);
  }
  return {report,scenes};
}
