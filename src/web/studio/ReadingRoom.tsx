import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, Square, Volume2 } from 'lucide-react';
import { countChars } from '../../shared/text';
import { Modal, number } from './common';

const palettes={
  paper:['米白','#f8f2e6','#302b23','#eddfbf'],
  light:['清白','#fff','#212425','#e5eef0'],
  green:['青豆','#dce8d3','#223929','#c1d5b8'],
  night:['夜读','#202326','#c5c8c7','#374245'],
} as const;
const defaults={width:375,margin:23,fontSize:18,line:1.95,gap:16,indent:true,follow:true,speed:28,rate:1,
  family:'serif',palette:'paper' as keyof typeof palettes};
function prefs(){
  try{return {...defaults,...JSON.parse(localStorage.getItem('nw-author-reader')??'{}')} as typeof defaults;}catch{return defaults;}
}
function speeches(){
  return typeof window!=='undefined'&&'speechSynthesis' in window?window.speechSynthesis:null;
}
export function ReadingRoom({title,body,close}:{title:string;body:string;close:()=>void}) {
  const [style,setStyle]=useState(prefs),[position,select]=useState(0),[scrolling,setScroll]=useState(false);
  const reader=useRef<HTMLDivElement>(null),run=useRef(0),active=useRef(false);
  const [voices,setVoices]=useState<SpeechSynthesisVoice[]>([]),[voice,setVoice]=useState('');
  const [playing,setPlaying]=useState(false),[issue,setIssue]=useState('');
  const lines=body.split('\n').filter(t=>t.trim());
  const current=voices.find(v=>v.voiceURI===voice)??voices.find(v=>/^zh|^cmn/i.test(v.lang))??voices[0];
  const prefsRef=useRef(style);prefsRef.current=style;
  const tone=palettes[style.palette]??palettes.paper;
  useEffect(()=>{
    const engine=speeches();
    function read(){setVoices((engine?.getVoices()??[]).filter(v=>v.localService));}
    read();engine?.addEventListener('voiceschanged',read);
    return ()=>{run.current++;if(active.current)engine?.cancel();engine?.removeEventListener('voiceschanged',read);};
  },[]);
  useEffect(()=>{
    try{localStorage.setItem('nw-author-reader',JSON.stringify(style));}catch{/* 只在本次预览生效 */}
  },[style]);
  useEffect(()=>{
    if(style.follow&&playing)reader.current?.querySelector(`[data-line="${position}"]`)?.scrollIntoView({behavior:'smooth',block:'center'});
  },[position,playing,style.follow]);
  useEffect(()=>{
    if(!scrolling)return;
    let n=0,prev=performance.now(),progress=reader.current?.scrollTop??0;
    const next=(time:number)=>{
      const el=reader.current;
      if(!el)return;
      progress+=Math.min(100,time-prev)*style.speed/1000;prev=time;el.scrollTop=progress;
      if(el.scrollTop+el.clientHeight+1>=el.scrollHeight){setScroll(false);return;}
      n=requestAnimationFrame(next);
    };
    n=requestAnimationFrame(next);
    return()=>cancelAnimationFrame(n);
  },[scrolling,style.speed]);
  function stop(){
    run.current++;
    if(active.current)speeches()?.cancel();
    active.current=false;setPlaying(false);
  }
  function speak(start:number){
    const engine=speeches();
    if(!engine||!current||!lines[start])return;
    stop();setIssue('');setScroll(false);setPlaying(true);
    active.current=true;
    const key=run.current;
    function say(i:number,part=0){
      if(key!==run.current)return;
      if(i>=lines.length){active.current=false;setPlaying(false);select(0);return;}
      select(i);
      const pieces=lines[i]!.match(/.{1,180}/gu)??[];
      const utterance=new SpeechSynthesisUtterance(pieces[part]);
      utterance.voice=current!;utterance.lang=current!.lang;
      utterance.rate=prefsRef.current.rate;
      utterance.onend=()=>{if(key===run.current)part+1<pieces.length?say(i,part+1):say(i+1);};
      utterance.onerror=()=>{if(key===run.current){active.current=false;setPlaying(false);setIssue('本机语音暂不可用，请选择其他本地声音。');}};
      engine!.speak(utterance);
    }
    say(start);
  }
  function pick(i:number){
    if(playing)speak(i);
    else{select(i);reader.current?.querySelector(`[data-line="${i}"]`)?.scrollIntoView({behavior:'smooth',block:'center'});}
  }
  const sliders=[['width','屏宽',300,460,5],['margin','边距',8,44,1],['fontSize','字号',13,30,1],
    ['line','行距',1.3,2.6,.05],['gap','段距',0,35,1]] as const;
  return <Modal title="手机预览与听读" close={close}>
    <div className="nk-body nk-reading">
      <div className="nk-phone" style={{width:style.width,background:tone[1],color:tone[2]}}>
        <div style={{fontSize:11,opacity:.7,padding:'10px 21px',display:'flex',justifyContent:'space-between'}}>
          <span className="cut">{title}</span><span style={{whiteSpace:'nowrap'}}>{number(countChars(body))} 字</span></div>
        <div ref={reader} className="nk-scroll" style={{padding:'12px '+style.margin+'px 40px',fontFamily:'var(--font-'+style.family+')',
          fontSize:style.fontSize,lineHeight:style.line,wordBreak:'break-word'}} onWheel={()=>setScroll(false)} onTouchStart={()=>setScroll(false)}>
          <p style={{fontWeight:600,fontSize:'1.2em',marginBottom:25}}>{title}</p>
          {lines.map((line,i)=><p key={i} onClick={()=>pick(i)} data-line={i} style={{cursor:'pointer',
            marginBottom:style.gap,textIndent:style.indent?'2em':0,background:i===position?tone[3]:undefined,borderRadius:4}}>{line}</p>)}
          {!lines.length&&<p>本章暂无正文。</p>}
        </div>
      </div>
      <div className="nk-stack">
        <div className="nk-box"><div className="nk-row between"><h3>阅读外观</h3><button className="flat" onClick={()=>setStyle(defaults)}>恢复默认</button></div>
          <div className="nk-row">{(Object.keys(palettes) as (keyof typeof palettes)[]).map(k=><button key={k} aria-pressed={style.palette===k}
            onClick={()=>setStyle({...style,palette:k})} style={{background:palettes[k][1],color:palettes[k][2],outline:style.palette===k?'2px solid var(--accent)':'none'}}>{palettes[k][0]}</button>)}</div>
          <div className="nk-row between"><select aria-label="阅读字体" value={style.family} onChange={e=>setStyle({...style,family:e.target.value})}>
            <option value="serif">宋体</option><option value="sans">黑体</option><option value="kai">楷体</option></select>
            <label><input type="checkbox" checked={style.indent} onChange={e=>setStyle({...style,indent:e.target.checked})}/> 首行缩进</label></div>
          {sliders.map(([k,label,min,max,step])=><label key={k} className="nk-row">{label}
            <input className="fill" type="range" min={min} max={max} step={step} value={style[k]} onChange={e=>setStyle({...style,[k]:+e.target.value})}/><small style={{width:44}}>{style[k]}{k==='line'?' 倍':' px'}</small></label>)}
          <div className="nk-row"><button disabled={playing||!lines.length} aria-pressed={scrolling} onClick={()=>setScroll(!scrolling)}>{scrolling?'暂停滚动':'自动滚动'}</button>
            <input type="range" aria-label="滚动速度" className="fill" min="6" max="120" value={style.speed} onChange={e=>setStyle({...style,speed:+e.target.value})}/></div>
        </div>
        <div className="nk-box">
          <div className="nk-row between"><h3 className="nk-row"><Volume2 size={15}/>本机听读</h3><small>第 {lines.length?position+1:0} / {lines.length} 段</small></div>
          {current?<><select value={current.voiceURI} aria-label="本地声音" onChange={e=>{stop();setVoice(e.target.value);}}>
            {voices.map(v=><option key={v.voiceURI} value={v.voiceURI}>{v.name} · {v.lang}</option>)}</select>
            <div className="nk-row"><label>速度 <select value={style.rate} onChange={e=>setStyle({...style,rate:+e.target.value})}>{[.7,.85,1,1.2,1.5,2].map(n=><option key={n} value={n}>{n}×</option>)}</select></label>
              <label><input type="checkbox" checked={style.follow} onChange={e=>setStyle({...style,follow:e.target.checked})}/> 跟随滚动</label></div>
          </>:<p className="warn">当前环境没有可用的本地朗读声音。仍可自动滚动阅读。</p>}
          <div className="nk-row">
            <button title="上一段" disabled={!position} onClick={()=>pick(position-1)}><ChevronLeft size={14}/></button>
            <button className="ink fill" disabled={!current||!lines.length} onClick={()=>playing?stop():speak(position)}>
              {playing?<><Pause size={14}/>暂停</>:<><Play size={14}/>从本段朗读</>}</button>
            <button title="停止" onClick={()=>{stop();select(0);reader.current?.scrollTo({top:0});}}><Square size={12}/></button>
            <button title="下一段" disabled={position>=lines.length-1} onClick={()=>pick(position+1)}><ChevronRight size={14}/></button>
          </div>
          <small>点正文可指定起读段落。仅使用设备本地声音，暂停后从本段重读。预览不会改变导出排版。</small>
          {issue&&<div className="warn">{issue}</div>}
        </div>
      </div>
    </div>
  </Modal>;
}

