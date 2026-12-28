import {describe,expect,it} from 'vitest';
import {buildStep,checkFlow,exampleFlows,fillTemplate,inputsAt,type FlowRun} from '../../src/shared/flows';
import {dissect,readRanks,splitRow} from '../../src/shared/editorial';
import {jacket,initialPack,titlePairs} from '../../src/shared/packaging';
import {diagnose,episode,fromProse,makeShots,revised,scriptProject,storyboardCsv} from '../../src/shared/script';
import {captions,clockLabel,clipPrompt,frameTimes,localScript,emptyBoard,type Clip} from '../../src/shared/video';
import {packFile,unpackFile} from '../../src/web/lab/hub';

describe('创作中心的可追踪资料',()=>{
  it('工作流只能引用已知的前序步骤，用户素材不能递归变成模板',()=>{
    for(const f of exampleFlows)expect(checkFlow(f)).toBe('');
    const spec=structuredClone(exampleFlows[1]!);
    const r:FlowRun={spec,id:'a',created:'',fields:{story:'{{follow}} 人物来信',follow:'拆开'},results:[],final:''};
    r.results.push(buildStep(r,0));r.results.push(buildStep(r,1));
    const text=fillTemplate(spec.layout,inputsAt(r,2));
    expect(text).toContain('{{follow}} 人物来信');expect(text).toContain('拆开');
    spec.steps[0]!.prompt='@brief';expect(checkFlow(spec)).toContain('尚未生成');
    spec.fields[0]!.name='constructor';expect(checkFlow(spec)).toBeTruthy();
  });
  it('拆书和热词有对应的来源而非模型分数',()=>{
    expect(splitRow('"船,灯",120,悬疑')).toEqual(['船,灯','120','悬疑']);
    expect(readRanks('[{"title":"候船","rank":1}]')[0]?.name).toBe('候船');
    const info=dissect('“我要回去。”\n门却锁了。');
    expect(info.talks).toBe(1);expect(info.clues[1]?.hits[0]?.para).toBe(2);
  });
  it('书名候选和 SVG 不允许注入外部内容',()=>{
    expect(titlePairs('1. 《信》｜第一封信\n《风》|冷风')[1]).toEqual({title:'风',intro:'冷风'});
    const svg=jacket({id:'1',title:'<script>',intro:'',prompt:'',votes:0,art:['x'],notes:''},
      {...initialPack,gallery:[{id:'x',name:'',src:'https://example.invalid',seq:1,caption:''}]});
    expect(svg).not.toContain('<script>');expect(svg).not.toContain('https://example.invalid');
  });
  it('分集留稿、分镜和诊断不改原稿',()=>{
    const body=fromProse('清晨，一艘船靠岸。\n小陈说：“雾散了。”','真人剧');
    const shots=makeShots(body,()=>String(Math.random()));
    expect(shots.some(s=>s.line.includes('雾散了'))).toBe(true);
    const ep=episode('one','=第一集',{body,shots});
    expect(diagnose(ep).some(x=>x.text.includes('地点'))).toBe(true);
    expect(revised(ep,'重写','替换前').versions[0]?.text).toBe(body);
    expect(storyboardCsv(scriptProject('p','船',[ep]))).toContain("'=第一集");
    expect(ep.body).toBe(body);
  });
  it('字幕和视频按时刻切段，独立模式不引用上集资料',()=>{
    const x:Clip={id:'1',name:'part.mp4',status:'待分析',title:'片段',seconds:39,size:5,body:'',continuity:'',
      subs:'WEBVTT\n\n00:01.000 --> 00:04.100\n甲：让开\n\n00:00:16,000 --> 00:00:19,000\n是谁？'};
    expect(captions(x.subs).map(c=>c.start)).toEqual([1,16]);
    expect(localScript(x,15)).toContain('场 2 · 00:15–00:30 · 地点待定\n△ 待看片补充画面与动作\n待认领：是谁？');
    expect(frameTimes(600,2)).toHaveLength(24);expect(clockLabel(600)).toBe('10:00');
    const previous={...x,continuity:'来自前一集'};
    expect(clipPrompt(x,emptyBoard,previous,15)).not.toContain('来自前一集');
    expect(clipPrompt(x,{...emptyBoard,series:true},previous,15)).toContain('来自前一集');
  });
  it('私稿按口令加解密，错误口令不交付明文',async()=>{
    const file=await packFile({v:1,title:'旧船',genre:'',synopsis:'',chapters:[{title:'第一夜',body:'这是私人稿件。'}]},'isolated-key-ab');
    expect(JSON.stringify(file)).not.toContain('私人稿件');
    expect((await unpackFile(file,'isolated-key-ab')).chapters[0]?.body).toBe('这是私人稿件。');
    await expect(unpackFile(file,'isolated-key-cd')).rejects.toThrow('无法打开');
  });
});

