export const formats=['真人剧','沙雕剧','漫剧'] as const;
export type FilmType=typeof formats[number];
export interface Shot{
  id:string;place:string;time:string;cast:string;action:string;line:string;camera:string;seconds:number;sound:string;
}
export type Episode={
  id:string;title:string;outline:string;body:string;shots:Shot[];source:string;reference:string;chapterId?:string;
  review:string;versions:{at:string;text:string;label:string}[];stage:'草稿'|'校对中'|'已核对';
};
export type ScriptProject={id:string;title:string;format:FilmType;cast:string;brief:string;episodes:Episode[]};
export function episode(id:string,title:string,extras:Partial<Episode>={}):Episode{
  return {id,title,outline:'',body:'',shots:[],source:'',reference:'',review:'',versions:[],stage:'草稿',...extras};
}
export function scriptProject(id:string,title:string,episodes:Episode[],format:FilmType='真人剧'):ScriptProject{
  return {id,title,format,cast:'',brief:'',episodes};
}
export function newShot(id:string):Shot{
  return {id,place:'',time:'',cast:'',action:'',line:'',camera:'',seconds:4,sound:''};
}
export function revised(ep:Episode,text:string,label:string):Episode{
  if(ep.body===text)return ep;
  return {...ep,body:text,stage:'草稿',versions:ep.body.trim()?[{at:new Date().toISOString(),label,text:ep.body},...ep.versions]:ep.versions};
}
export function editEpisode(ep:Episode,changes:Partial<Episode>):Episode{
  const next={...ep,...changes};
  if(next.title!==ep.title||next.outline!==ep.outline||next.body!==ep.body||next.shots!==ep.shots)next.stage='草稿';
  return next;
}
const who=/^([\p{L}·\d]{1,14})(?:[（(][^）)]*[）)])?[：:]\s*(.+)$/u;
const quote=/[“「『"]([^“”「」『』"]+)[”」』"]/gu;
const scene=/^(?:#{1,4}\s*|(?:第?\s*\d+\s*场|场景?\s*[0-9一二三四五六七八九十]+|[0-9]+[-－][0-9]+|INT\.|EXT\.)\s*[、：:·.\-\s]*)/i;
// Only use the clause immediately before this quotation. A previous quote's
// speaker is not evidence for the next one, even in the same paragraph.
function speakerBefore(text:string){
  const clause=text.trim().split(/[，,。；;！？!?、\s]+(?=.)/u).at(-1)??'';
  const said=clause.match(/^([\p{Script=Han}]{1,4}?)(?:低声|轻声|突然|大声|沉声|笑着|小声|缓缓)?(?:说道|问道|答道|喊道|说着|说了|回答|道|问|说|喊|答|叫)[：:，,]$/u);
  const name=said?.[1]??clause.match(/^([\p{Script=Han}]{1,4})[：:]$/u)?.[1];
  if(!name||/^(?:他|她|它|我|你|他们|她们|有人|众人|那人|一人|忽然|突然|只听|低声|小声|轻声|大声)$/.test(name))return;
  if(/[对向朝着]|[说喊问答叫道]$/.test(name))return;
  return name;
}
export function fromProse(source:string,format:FilmType){
  const lines=source.split(/\r?\n/).map(v=>v.trim()).filter(Boolean);
  let count=0;
  return lines.map((line,i)=>{
    const cut=!i||/^(?:翌日|天亮|次日|另一边|与此同时|不久后|入夜|当晚|【|清晨|三天后|黄昏)/.test(line);
    const header=cut?'场 '+(++count)+' · '+(/夜|傍晚|深夜/.test(line.slice(0,18))?'夜':/清晨|日出|白天|中午|翌日/.test(line.slice(0,18))?'日':'时段待定')+' · 地点待定\n':'';
    if(who.test(line)&&!/[“「『"]/.test(line))return header+line;
    const pieces:string[]=[];let start=0;
    const action=format==='漫剧'?'【画面】':format==='沙雕剧'?'【动作 / 反应】':'△ ';
    for(const m of line.matchAll(quote)){
      const before=line.slice(start,m.index).trim();
      if(before)pieces.push(action+before);
      pieces.push((speakerBefore(before)||'待认领')+'：'+m[1]);start=m.index!+m[0].length;
    }
    if(start<line.length)pieces.push(action+line.slice(start));
    return header+pieces.join('\n');
  }).join('\n\n');
}
export function makeShots(body:string,id:()=>string){
  const parts:Shot[]=[];let place='',time='';
  for(const line of body.split(/\r?\n/).map(v=>v.trim()).filter(Boolean)){
    if(scene.test(line)){
      const head=line.replace(scene,'');
      const stamp=head.match(/^(?:(?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d+)?(?:\s*[–—至~-]\s*(?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d+)?)?|时段待定|夜晚|深夜|白天|清晨|黄昏|黎明|傍晚|中午|早晨|夜|日)(?=$|[·\s、:：-])/);
      time=stamp?.[0]??'';
      place=head.slice(time.length).replace(/^[·\s、:：-]+/,'').trim();
      if(!stamp){
        const end=place.match(/[·\s]+(夜晚|深夜|白天|清晨|黄昏|黎明|傍晚|中午|早晨|夜|日)$/);
        if(end){time=end[1]!;place=place.slice(0,end.index).trim();}
      }
      continue;
    }
    const dialogue=line.match(who);
    const s={...newShot(id()),place,time};
    s.seconds=Math.min(120,Math.max(2,Math.ceil(line.length/(dialogue?4:10))));
    if(dialogue){s.line=line;s.cast=dialogue[1]!;s.camera='近景';}
    else{s.action=line.replace(/^(△\s*|【画面】|【动作 \/ 反应】)/,'');s.camera='中景';}
    parts.push(s);
  }
  return parts;
}
export function formatShot(s:Shot,i:number){
  return ['镜头 '+(i+1)+' · '+[s.place,s.time,s.camera,s.seconds+' 秒'].filter(Boolean).join(' / '),
    s.cast&&'人物　'+s.cast,s.action&&'△ '+s.action,s.line,s.sound&&'声音　'+s.sound].filter(Boolean).join('\n');
}
export function storyboardCsv(project:ScriptProject,onlyEpisodeId?:string){
  const escape=(s:string|number)=>'"'+(/^[\s\u0000]*[=+\-@]/.test(String(s))?"'":'')+String(s).replaceAll('"','""')+'"';
  const header=['集','集名','镜号','地点','时间','人物','动作','对白','景别与运镜','时长（秒）','音效'];
  const rows=project.episodes.flatMap((ep,i)=>onlyEpisodeId!==undefined&&ep.id!==onlyEpisodeId?[]:
    ep.shots.map((s,j)=>[i+1,ep.title,j+1,s.place,s.time,s.cast,s.action,s.line,s.camera,s.seconds,s.sound]));
  return '\uFEFF'+[header,...rows].map(row=>row.map(escape).join(',')).join('\r\n');
}
export function diagnose(ep:Episode,previous?:Episode){
  const notes:{line:number;text:string}[]=[];
  const warn=(line:number,text:string)=>notes.push({line,text});
  if(!ep.outline.trim())warn(0,'集纲为空，先明确本集冲突、决策和尾钩。');
  if(!ep.body.trim())warn(0,'正文为空，无法检查对白和场次。');
  else{
    const lines=ep.body.split('\n'),seen=new Set<string>();
    let headings=0,voices=0;
    for(const [i,raw] of lines.entries()){
      const line=raw.trim();if(!line)continue;
      if(scene.test(line))headings++;
      const talk=line.match(who);
      if(talk){voices++;if(talk[2]!.length>70)warn(i+1,'这句对白超过 70 字，考虑断句或用动作承接。');}
      if(!talk&&line.length>160)warn(i+1,'大段叙述缺少镜头落点。');
      if(line.includes('待认领'))warn(i+1,'需要指定说话人。');
      else if(talk){
        const action=lines[i-1]?.trim()??'';
        const cue=action.replace(/^(?:△\s*|【画面】|【动作 \/ 反应】)/,'');
        const expected=cue!==action?speakerBefore(cue):undefined;
        if(expected&&expected!==talk[1])warn(i+1,'前一行提示 '+expected+' 发言，当前署名为 '+talk[1]+'，请核对说话人。');
      }
      if(/地点待定|时段待定/.test(line))warn(i+1,'补齐场次的地点和时间。');
      if(line.length>=12&&seen.has(line))warn(i+1,'本集重复行，请确认是否有意复现。');
      seen.add(line);
    }
    if(!headings)warn(0,'未识别场次，可使用「场 1 · 夜 · 码头」。');
    if(!voices)warn(0,'未识别「人物：台词」，请确认是否为无对白场景。');
    if(previous?.body.trim()===ep.body.trim())warn(0,'本集与上一集正文相同。');
  }
  const blanks=ep.shots.filter(s=>!s.place||!s.time||(!s.line&&!s.action)||s.seconds<=0).length;
  if(blanks)warn(0,blanks+' 个镜头缺少时空、画面内容或时长。');
  return notes;
}

