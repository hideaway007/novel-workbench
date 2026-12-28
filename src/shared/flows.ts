import { z } from 'zod';
import { textRole } from './lab.js';
export const fieldLabels={text:'文本',single:'单选',multi:'多选',number:'数字',card:'知识卡',chapter:'章节',note:'备忘录',role:'角色',entry:'词条'} as const;
export type FieldKind=keyof typeof fieldLabels;
const ident=z.string().trim().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,49}$/).refine(k=>!Object.hasOwn(Object.prototype,k));
const text=z.string().trim().min(1).max(140);
export const flowSchema=z.object({
  id:z.string().min(1).max(150),title:text,desc:z.string().max(2000),auto:z.boolean(),
  fields:z.array(z.object({name:ident,label:text,kind:z.enum(['text','single','multi','number','card','chapter','note','role','entry']),
    choices:z.string().max(3000),initial:z.string().max(16000),required:z.boolean()})).max(30),
  steps:z.array(z.object({label:text,out:ident,role:textRole,prompt:z.string().trim().min(1).max(40000),pause:z.boolean(),
    local:z.boolean(),refs:z.array(ident).max(45)})).min(1).max(15),
  layout:z.string().trim().min(1).max(40000)
});
export type Flow=z.infer<typeof flowSchema>;
export type FlowField=Flow['fields'][number];
export type FlowStep=Flow['steps'][number];
export type FlowRun={id:string;spec:Flow;created:string;chapterId?:string;chapterSeq?:number;fields:Record<string,string>;results:string[];final:string;failure?:string};
export const choices=(field:FlowField)=>[...new Set(field.choices.split(/[\n,，]/).map(x=>x.trim()).filter(Boolean))];
const macro=/\{\{\s*([a-zA-Z]\w*)\s*\}\}|(?<![\w.])@([a-zA-Z]\w*)/gu;
export function fillTemplate(raw:string,values:Record<string,string>){
  return raw.replace(macro,(match,a:string,b:string)=>Object.hasOwn(values,a||b)?values[a||b]!:match);
}
export function inputsAt(run:FlowRun,index:number){
  return {...run.fields,...Object.fromEntries(run.results.slice(0,index).map((v,i)=>[run.spec.steps[i]!.out,v]))};
}
export function buildStep(run:FlowRun,index:number){
  const step=run.spec.steps[index]!,values=inputsAt(run,index);
  return [fillTemplate(step.prompt,values),...step.refs.map(r=>values[r]?'【'+r+'】\n'+values[r]:'')].filter(Boolean).join('\n\n');
}
export function checkFlow(flow:Flow){
  const names=new Set<string>();
  const add=(name:string)=>{
    if(!ident.safeParse(name).success)return '变量须以英文字母起头，只使用字母、数字与下划线，最多 50 个字符。';
    if(names.has(name))return '同名变量 '+name+' 已占用。';
    names.add(name);return '';
  };
  const missing=(s:string)=>[...s.matchAll(macro)].map(m=>m[1]||m[2]!).filter(n=>!names.has(n));
  if(!flow.title.trim())return '请填写工作流名称。';
  for(const f of flow.fields){
    const err=add(f.name);if(err)return err;
    if(!f.label.trim())return '请填写字段标题。';
    if(['single','multi'].includes(f.kind)&&!choices(f).length)return '「'+f.label+'」还没有可选项。';
  }
  for(const [i,s] of flow.steps.entries()){
    if(!s.label.trim()||!s.prompt.trim())return '请补齐第 '+(i+1)+' 步的名称和要求。';
    const unknown=missing(s.prompt).concat(s.refs.filter(n=>!names.has(n)));
    if(unknown.length)return '第 '+(i+1)+' 步引用了不可用或尚未生成的变量 '+unknown.join('、')+'。';
    const err=add(s.out);if(err)return err;
  }
  if(!flow.steps.length)return '至少添加一个处理步骤。';
  const unknown=missing(flow.layout);
  if(unknown.length)return '最终模板缺少变量 '+unknown.join('、')+' 的来源。';
  return flowSchema.safeParse(flow).success?'':'请检查字段格式、输出模板和文本长度。';
}
export const newField=(index:number,kind:FieldKind='text'):FlowField=>({kind,label:fieldLabels[kind]+' '+index,name:'input_'+index,required:true,
  choices:['single','multi'].includes(kind)?'克制，明快，紧张':'',initial:''});
export const newStep=(i:number):FlowStep=>({label:'步骤 '+i,out:'output_'+i,role:'writer',prompt:'',pause:false,local:false,refs:[]});
export const exampleFlows:Flow[]=[
  {id:'idea-two',title:'从转折到场景',desc:'先找转折背后的代价，再写一场有行动的戏。',auto:false,
    fields:[{...newField(1),label:'本章转折',name:'turning_point'}, {...newField(2,'single'),name:'tone',label:'基调',initial:'克制'}],
    steps:[{...newStep(1),out:'conflict',label:'提炼冲突',role:'planner',prompt:'为这个转折列出人物的行动选择、代价与障碍。每项给一个可以拍出来的动作。\n@turning_point'},
      {...newStep(2),label:'写出场景',out:'scene',prompt:'按 @tone 的语气写一个约 350 字的场景。让读者从动作中发现因果。只输出正文。\n@conflict'}],
    layout:'# 场景候选\n@scene\n\n## 构思依据\n@conflict'},
  {id:'brief',title:'交接清单',desc:'纯本地排版。把梗概和下章要点汇成一份 Markdown 交接稿。',auto:true,
    fields:[{...newField(1),name:'story',label:'章概要'},{...newField(2),name:'follow',label:'下章要点'}],
    steps:[{...newStep(1),local:true,label:'汇集前情',out:'abstract',prompt:'## 前情\n@story'},
      {...newStep(2),local:true,label:'整理交接',out:'brief',prompt:'@abstract\n\n## 下章要点\n@follow'}],layout:'# 交接清单\n\n@brief'},
  {id:'voices',title:'角色对白试读',desc:'用手选人物与旧章校对对白，保留判断和改写两个结果。',auto:false,
    fields:[{...newField(1,'role'),name:'person',label:'选择角色'},{...newField(2,'chapter'),name:'old',label:'已入库旧章'},{...newField(3),name:'dialogue',label:'本次对白'}],
    steps:[{...newStep(1),role:'reader',label:'口吻检查',out:'audit',refs:['person','old'],prompt:'参照提供的人物与旧章。只指出以下对白的称谓、口吻和知情问题，附证据。\n@dialogue'},
      {...newStep(2),label:'另拟对白',out:'lines',prompt:'按检查建议另写一个版本，保留意图，不增加新设定。\n@dialogue\n@audit'}],
    layout:'## 对白\n@lines\n\n## 检查\n@audit'},
];
export function newFlow(id:string):Flow{
  return {id,title:'我的工作流',desc:'',auto:false,fields:[{...newField(1),label:'写作素材'}],
    steps:[{...newStep(1),label:'梳理素材',prompt:'整理以下素材，给出三个可供选择的故事方向。\n@input_1'}],layout:'@output_1'};
}

