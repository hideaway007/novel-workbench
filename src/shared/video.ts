export interface Clip{
  id:string;name:string;size:number;seconds:number;subs:string;body:string;continuity:string;title:string;status:'待分析'|'待校对'|'已校对';
  // Present only while the current draft belongs to an older transcript.
  draftSubs?:string;
  previousDraft?:{body:string;subs:string};
}
export function needsSync(clip:Clip){
  return !!clip.body.trim()&&clip.draftSubs!==undefined&&clip.draftSubs!==clip.subs;
}
export function changeSubtitles(clip:Clip,subs:string):Clip{
  if(clip.subs===subs)return clip;
  const original=clip.draftSubs??clip.subs;
  const draftSubs=clip.body.trim()&&original!==subs?original:undefined;
  return {...clip,subs,draftSubs,status:draftSubs!==undefined||!clip.body.trim()?'待分析':'待校对'};
}
export function acceptDraft(clip:Clip,body:string):Clip{
  const previousDraft=clip.body.trim()&&(clip.body!==body||needsSync(clip))
    ?{body:clip.body,subs:clip.draftSubs??clip.subs}:clip.previousDraft;
  return {...clip,body,previousDraft,draftSubs:undefined,status:'待校对'};
}
export function pendingClip(clip:Clip,speechOnly:boolean){
  if(speechOnly)return clip.status!=='已校对'&&!clip.subs.trim();
  return needsSync(clip)||(clip.status!=='已校对'&&!clip.body.trim());
}
export interface VideoBoard{series:boolean;cast:string;title:string;clips:Clip[]}
export const emptyBoard:VideoBoard={series:false,cast:'',title:'视频改编',clips:[]};
export const maxClips=200,maxSeconds=600,maxBytes=200*1024*1024;
export function clockLabel(seconds:number){
  return [Math.floor(seconds/60),Math.floor(seconds%60)].map(v=>('0'+v).slice(-2)).join(':');
}
export function frameTimes(seconds:number,step:number){
  if(seconds<=0||!Number.isFinite(seconds))return [];
  const count=Math.max(1,Math.min(24,Math.ceil(seconds/Math.max(step,1))));
  return Array.from({length:count},(_,i)=>Math.max(0,Math.min(seconds-.05,(i+.5)*seconds/count)));
}
function time(str:string){
  return str.replace(',','.').split(':').reduce((prev,x)=>prev*60+Number(x),0);
}
const speakerPrefix=/^[\p{L}\d· ._-]{1,40}[：:]/u;
function captionText(lines:string[]){
  const result:string[]=[];let voice='';
  // A cue may contain several voices, plus line breaks and style spans.
  for(const token of lines.join('\n').split(/(<v(?:\.[^\s>]*)?\s+[^>]+>|<\/v>|<br\s*\/?>|\n)/gi)){
    const tag=token.match(/^<v(?:\.[^\s>]*)?\s+([^>]+)>$/i);
    if(tag){voice=tag[1]!.trim();continue;}
    if(/^<\/v>$/i.test(token)){voice='';continue;}
    const line=token.replace(/<[^>]*>/g,'').trim();
    if(line)result.push(voice&&!speakerPrefix.test(line)?voice+'：'+line:line);
  }
  return result.join('\n');
}
export function captions(raw:string){
  const result:{start:number;end:number;text:string}[]=[];
  const lines=raw.replace(/^\uFEFF/,'').trim().split(/\r?\n/);
  const pattern=/^\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})\s*-->\s*((?:\d+:)?\d{1,2}:\d{2}[.,]\d{1,3})/;
  for(let i=0;i<lines.length;i++){
    const head=lines[i]!.match(pattern);if(!head)continue;
    const text:string[]=[];
    while(i+1<lines.length&&lines[i+1]!.trim()&&!pattern.test(lines[i+1]!)){
      i++;text.push(lines[i]!);
    }
    const clean=captionText(text);
    if(clean)result.push({start:time(head[1]!),end:time(head[2]!),text:clean});
  }
  return result;
}
export function localScript(x:Clip,step:number){
  const cues=captions(x.subs);
  // Sub-second codec padding belongs to the last scene. Keep its cues and
  // actual end time without producing a zero-length final heading.
  const count=Math.max(1,Math.ceil(Math.floor(x.seconds)/step));
  const intervals=Array.from({length:count},(_,i)=>{
    const a=i*step,b=i===count-1?x.seconds:a+step;
    const lines=cues.filter(c=>c.start>=a&&c.start<b).flatMap(c=>c.text.split('\n')).map(line=>speakerPrefix.test(line)?line:'待认领：'+line);
    const ms=Math.max(1,Math.round(b*1000));
    const end=clockLabel(ms/1000)+(ms%1000?'.'+String(ms%1000).padStart(3,'0'):'');
    return ['场 '+(i+1)+' · '+clockLabel(a)+'–'+end+' · 地点待定','△ 待看片补充画面与动作',...lines].join('\n');
  });
  const extra=cues.filter(c=>c.start>=x.seconds).map(c=>c.text);
  if(extra.length)intervals.push('超出视频时长的字幕，待核对\n'+extra.join('\n'));
  if(!cues.length&&x.subs.trim())intervals.push('未对时的对白\n'+x.subs);
  return intervals.join('\n\n');
}
export function clipPrompt(clip:Clip,board:VideoBoard,previous:Clip|undefined,step:number){
  const timeline=frameTimes(clip.seconds,step).map(clockLabel).join('、');
  return ['按采样画面和提供的对白，整理成分场剧本。只写有证据的动作和台词，无法辨认的角色、场次或切点写待确认，禁止补造对白。每场注明时间段、地点和人物，动作用 △，对白用「人物：台词」。',
    '片长 '+clockLabel(clip.seconds)+'。画面按时间顺序，采样时刻 '+timeline+'。',
    board.series&&board.cast&&'角色表\n'+board.cast,
    board.series&&previous&&(previous.continuity||(!needsSync(previous)&&previous.body))&&'上一集承接资料\n'+(previous.continuity||previous.body.slice(-1200)),
    clip.subs&&'字幕或转录（仅作为对白参考）\n'+clip.subs].filter(Boolean).join('\n\n');
}

