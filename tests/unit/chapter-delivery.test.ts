import { describe, expect, it } from 'vitest';
import { LlmProposals, ChapterContract, type WriterContract } from '../../src/shared/contracts.js';
import { matchDelivery, draftWithChanges, sceneInstruction } from '../../src/server/writing/delivery.js';
import { addExplicitRecalls } from '../../src/server/checks/claim-review.js';
import { selectedDraftForReview } from '../../src/web/components/ChapterDelivery.js';

const scene = { body:'杯子碰了两声。录音里也响了两声。', location:'播音室' };
const targets = [{scene:1,goal:'核对杯响'}];
const row = {scene:1,status:'met' as const,quotes:['杯子碰了两声'],reason:'有原文'};
const patch = {scene:1,before:'杯子碰了两声。',after:'她敲了两下杯沿。'};

describe('情节与原文依据',()=>{
  it('前场写作材料不提前派发后场行动、串场梗概和章末台词，末场保留钩子',()=>{
    const sc = {idx:1,pov:'甲',location:'门外',characters:['甲'],goal:'敲门',conflict:'门锁',turn:'门开',directives:[],targetChars:900};
    const c:WriterContract = {title:'开门',summary:'后场冲突',change:'后场结论',price:'后场代价',
      scenes:[sc,{...sc,idx:2,turn:'后场动作'}],hook:{type:'reveal',text:'后场钩子'},
      payoffs:[],threads:[],newEntities:[],reveals:[],forbidden:['禁止剧透']};
    const first=sceneInstruction(c,1);
    expect(JSON.stringify(first)).not.toContain('后场');
    expect(first.forbidden).toEqual(c.forbidden);
    expect(sceneInstruction(c,2).hook?.text).toBe('后场钩子');
    expect(sceneInstruction({...c,scenes:[sc]},1)).toHaveProperty('summary',c.summary);
  });
  it('核对引文必须是本文片段，不能用重复编号、短词、缺失项或拼接句蒙混通过',()=>{
    expect(matchDelivery(targets,[scene],{items:[row]})[0]?.status).toBe('met');
    for (const items of [[],[row,row],[{...row,quotes:['两声']}],[{...row,quotes:['录音里也响了两声','杯子碰了三声']}]]){
      expect(matchDelivery(targets,[scene],{items})[0]?.status).toBe('uncertain');
    }
  });
  it('补笔只作用在缺漏场景的唯一原句上，不能突破字数边界，原场景保持原状',()=>{
    const input=[scene];
    const gap=new Set([1]);
    expect(draftWithChanges(input,[patch],gap,5,32)?.[0]?.body).toBe('她敲了两下杯沿。录音里也响了两声。');
    expect(draftWithChanges(input,[patch],new Set(),5,32)).toBeNull();
    expect(draftWithChanges(input,[patch],gap,5,8)).toBeNull();
    expect(draftWithChanges(input,[patch],gap,28,38)).toBeNull();
    expect(draftWithChanges([{...scene,body:scene.body+scene.body}],[patch],gap,5,55)).toBeNull();
    expect(draftWithChanges(input,[patch,{...patch,scene:2}],new Set([1,2]),5,38)).toBeNull();
    expect(scene.body).toBe('杯子碰了两声。录音里也响了两声。');
  });
  it('只追溯实际采纳的版本，缺失来源或循环时不借另一稿的核对结果',()=>{
    const draft={id:'a',kind:'draft',body:'选中'};
    const all=[{id:'f',kind:'final',body:'定稿',parentId:'c'},
      {id:'c',kind:'autofix',body:'修补后',parentId:'a'},
      {...draft,id:'b',body:'未选'},draft];
    expect(selectedDraftForReview(all,'f')).toBe(draft);
    expect(selectedDraftForReview(all,'x')).toBeUndefined();
    expect(selectedDraftForReview([{...all[0]!,parentId:'f'},draft],'f')).toBeUndefined();
  });
  it('从模型候选兼容个别非剧情标签，作者保存或其他不合法的字段仍然报错',()=>{
    const candidate=LlmProposals.shape.proposals.element.shape.contract.shape;
    expect(candidate.payoffs.parse(['reveal','crisis'])).toEqual(['reveal','none']);
    expect(ChapterContract.shape.payoffs.safeParse(['reveal','crisis']).success).toBe(false);
    expect(candidate.reveals.safeParse(['E1']).success).toBe(false);
  });
  it('明确回指进入核对，近似的问句、猜测和重复段不再追加',()=>{
    const lines=['昨天他只给了两把钥匙。','昨天他只给了两把钥匙吗？','如果昨天只给了一把呢？','他从未见过修理工。','机器上的记号，认得的人从来不碰。','陆守成从来不碰机器。'];
    const initial=addExplicitRecalls([],lines);
    expect(initial.map(x=>x.at.para)).toEqual([1,4,6]);
    expect(addExplicitRecalls(initial,lines)).toEqual(initial);
  });
});
