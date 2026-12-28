import {describe,expect,it} from 'vitest';
import {diagnose,editEpisode,episode,fromProse,makeShots,newShot,scriptProject,storyboardCsv} from '../../src/shared/script';
import {acceptDraft,captions,changeSubtitles,localScript,needsSync,pendingClip,type Clip} from '../../src/shared/video';

const video:Clip={
  id:'c',name:'test.webm',size:120,seconds:5.008,title:'站台',body:'老秦：车来了。',continuity:'',status:'已校对',
  subs:'WEBVTT\n\n00:00.100 --> 00:01.000\n<v 老秦>车来了。</v>',
};

describe('剧本改编和分镜交付',()=>{
  it('同段每段引语单独寻找署名，未明示的台词需要核实',()=>{
    const body=fromProse('清晨，阿青说：“钥匙在我这里。”老秦低声说：“开门。”“等等。”她喊：“小心！”','真人剧');
    expect(body).toContain('阿青：钥匙在我这里。');
    expect(body).toContain('老秦：开门。');
    expect(body).toContain('待认领：等等。');
    expect(body).toContain('待认领：小心！');
    expect(diagnose(episode('a','门',{body})).filter(n=>n.text.includes('指定说话人'))).toHaveLength(2);
    const old=episode('b','旧稿',{body:'△ 老秦说：\n阿青：开门。'});
    expect(diagnose(old).some(n=>n.line===2&&n.text.includes('请核对说话人'))).toBe(true);
  });
  it('仅导出第二集保持原集号，编辑镜头和集纲会重置状态，手动留稿不重置',()=>{
    const first=episode('a','首集',{shots:[newShot('a1')]});
    const second=episode('b','次集',{stage:'已核对',shots:[newShot('b1'),newShot('b2')]});
    const csv=storyboardCsv(scriptProject('p','剧本',[first,second]),second.id).split('\r\n');
    expect(csv).toHaveLength(3);
    expect(csv.slice(1).every(r=>r.startsWith('"2","次集"'))).toBe(true);
    for(const shots of [[],[...second.shots,newShot('b3')],second.shots.slice().reverse()]){
      expect(editEpisode(second,{shots}).stage).toBe('草稿');
    }
    expect(editEpisode(second,{outline:'开门'}).stage).toBe('草稿');
    expect(editEpisode(second,{versions:[]}).stage).toBe('已核对');
  });
});

describe('视频字幕和分场转入',()=>{
  it('改字幕保留旧稿，连续队列纳入变动项，接受新稿保留旧字幕与旧稿配对',()=>{
    const changed=changeSubtitles(video,video.subs.replace('车来了','车停了'));
    expect(changed.status).toBe('待分析');
    expect(needsSync(changed)).toBe(true);
    expect(changed.body).toEqual(video.body);
    expect(pendingClip(changed,false)).toBe(true);
    expect(pendingClip(video,false)).toBe(false);
    expect(pendingClip(changed,true)).toBe(false);
    expect(needsSync(changeSubtitles(changed,video.subs))).toBe(false);
    const done=acceptDraft(changed,localScript(changed,5));
    expect(needsSync(done)).toBe(false);
    expect(done.previousDraft).toEqual({body:video.body,subs:video.subs});
    expect(done.body).toContain('老秦：车停了。');
    expect(done.body).not.toContain('车来了');
    expect(pendingClip(done,false)).toBe(false);
    expect(needsSync(changeSubtitles({...video,subs:''},video.subs))).toBe(true);
  });
  it('保留 VTT 的讲者、同一字幕块内逐行对白、毫秒尾部台词与场次时间',()=>{
    const subs='WEBVTT\n\n00:00.100 --> 00:04.000\n<v 老秦>回头！</v>\n<i>阿青：火车来了。</i>\n老秦：先等一下。'+
      '\n\n00:05.001 --> 00:05.007\n<v.voice 阿青>灯灭了。</v><v 老秦>快走。</v>';
    expect(captions(subs)[0]?.text).toBe('老秦：回头！\n阿青：火车来了。\n老秦：先等一下。');
    const body=localScript({...video,subs},5);
    expect(body).toContain('阿青：灯灭了。\n老秦：快走。');
    expect(body).not.toContain('场 2');
    const shots=makeShots(body,()=> 'shot');
    expect(shots[0]).toMatchObject({time:'00:00–00:05.008',place:'地点待定'});
    expect(shots.filter(s=>s.line).map(s=>s.cast)).toEqual(['老秦','阿青','老秦','阿青','老秦']);
    expect(makeShots('场 1 · 日 · 夜市\n老秦：走。',()=> 's')[0]).toMatchObject({time:'日',place:'夜市'});
  });
});
