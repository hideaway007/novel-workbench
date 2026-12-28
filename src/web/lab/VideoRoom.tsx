import {useEffect,useRef,useState} from 'react';
import {FileVideo,Play,ArrowRight} from 'lucide-react';
import {acceptDraft,captions,changeSubtitles,clipPrompt,clockLabel,emptyBoard,frameTimes,localScript,maxClips,needsSync,pendingClip,type Clip} from '../../shared/video';
import {episode,scriptProject,type ScriptProject} from '../../shared/script';
import {deepseekAudioSeconds} from '../../shared/media';
import {useUiStore} from '../store/ui';
import {message,Modal,uid} from '../studio/common';
import {decodeText} from '../studio/files';
import {SaveState,TaskButton,TextDownload,useFile,useNotebook,type LabProps} from './kit';
import {MediaSettings,useMedia} from './Media';
import {extractWavParts,probeVideo,sampleVideo} from './video-files';

type Mode='local'|'speech'|'vision'|'both';
const labels:Record<Mode,string>={local:'本地按时间和字幕分场',speech:'仅转写音轨',vision:'画面＋已有字幕',both:'先转写再识别画面'};
const keys=Object.keys(labels) as Mode[];
function Player({file,clip,patch}:{file?:File;clip:Clip;patch:(v:Partial<Clip>)=>void}){
  const video=useRef<HTMLVideoElement>(null);
  const [url,setUrl]=useState(''),[at,mark]=useState(0);
  const cues=captions(clip.subs);
  useEffect(()=>{
    if(!file){setUrl('');return;}
    const fresh=URL.createObjectURL(file);setUrl(fresh);mark(0);
    return ()=>URL.revokeObjectURL(fresh);
  },[file]);
  return <div className="nk-stack">
    {url&&file?<video style={{width:'100%',maxHeight:'42vh',background:'#161a1c',borderRadius:8}} playsInline controls ref={video} src={url}
      onTimeUpdate={e=>mark(e.currentTarget.currentTime)}/>:<div className="nk-empty">本机未连接原片，重新选择同名文件即可对照播放。</div>}
    <div className="nk-row between"><small>{clockLabel(at)} / {clockLabel(clip.seconds)}　{cues.length} 句对时字幕</small>
      <button disabled={!file} onClick={()=>patch({body:clip.body+'\n△ '+clockLabel(at)+'　',status:'待校对'})}>标到剧本末尾</button></div>
    {cues.length>0&&<details><summary>点字幕定位画面</summary><div className="nk-stack tight" style={{maxHeight:235,overflowY:'auto'}}>
      {cues.map((c,i)=><button key={i} disabled={!file} className="item" style={{whiteSpace:'pre-line'}} aria-pressed={at>=c.start&&at<c.end}
        onClick={()=>{if(video.current)video.current.currentTime=c.start;}}>{clockLabel(c.start)}　{c.text}</button>)}</div></details>}
  </div>;
}
export function VideoRoom({bookId,open}:LabProps){
  const doc=useNotebook(bookId,'video-board',emptyBoard),scripts=useNotebook<ScriptProject[]>(bookId,'scripts',[]);
  const media=useMedia(bookId),attempt=useFile(),toast=useUiStore(s=>s.pushToast);
  const [files,bind]=useState<Record<string,File>>({}),[id,choose]=useState('');
  const [mode,select]=useState<Mode>('local'),[step,changeStep]=useState(15),[auto,chain]=useState(false),[review,show]=useState<Clip[]>([]);
  const [adding,load]=useState(false),[status,report]=useState(''),[notice,tell]=useState('');
  const [controller,start]=useState<AbortController|null>(null),[sendAll,publish]=useState<boolean|null>(null);
  const [sample,view]=useState<string[]>([]),[focus,pick]=useState(0);
  const [partial,keepPartial]=useState<{title:string;text:string}|null>(null);
  const b=doc.value,clips=b.clips,clip=clips.find(x=>x.id===id)??clips[0],index=clips.indexOf(clip!);
  const stale=clips.filter(needsSync);
  const speech=mode==='speech'||mode==='both',vision=mode==='vision'||mode==='both';
  const speechLimit=media.selected('speech')?.deepseek?deepseekAudioSeconds:undefined;
  const requestCount=review.reduce((n,x)=>n+Number(vision)+(speech?(speechLimit?Math.ceil(x.seconds/speechLimit):1):0),0);
  const update=(changes:Partial<Clip>,target=clip?.id)=>doc.set(v=>({...v,clips:v.clips.map(x=>x.id===target?{...x,...changes}:x)}));
  const setSubs=(subs:string,target=clip?.id)=>doc.set(v=>({...v,clips:v.clips.map(x=>x.id===target?changeSubtitles(x,subs):x)}));
  const ready=(!vision||!!media.selected('vision'))&&(!speech||!!media.selected('speech'));
  const importing=async(selected:File[])=>{
    if(!selected.length||adding)return;
    load(true);tell('');
    const next=clips.slice(),copy={...files},problems:string[]=[];let first='';
    try{
      for(const [i,f] of selected.entries()){
        report('正在读取视频信息 '+(i+1)+' / '+selected.length);
        try{
          const same=next.find(x=>x.name===f.name&&x.size===f.size);
          if(!same&&next.length>=maxClips){problems.push('队列最多保存 200 个视频。');break;}
          const seconds=await probeVideo(f);
          if(same&&Math.abs(same.seconds-seconds)>.05)throw new Error('同名同大小的视频时长不同，请先区分文件名。');
          const row:Clip=same??{id:uid(),name:f.name,size:f.size,seconds,title:f.name.replace(/\.[^.]+$/,''),subs:'',body:'',continuity:'',status:'待分析'};
          if(!same)next.push(row);
          copy[row.id]=f;first||=row.id;
        }catch(e){problems.push(f.name+' · '+message(e));}
      }
      bind(copy);if(first){doc.set(v=>({...v,clips:next}));choose(first);}
      tell(problems.join('\n'));
    }finally{load(false);report('');}
  };
  function move(n:number){
    if(!clip||n<0||n>=clips.length)return;
    const next=clips.slice();next.splice(n,0,...next.splice(index,1));doc.set({...b,clips:next});
  }
  function plan(many:boolean){
    const queue=many?clips.slice(index).filter(x=>pendingClip(x,mode==='speech')):[clip!];
    if(!queue.length){toast('从当前开始没有尚未处理的条目。','info');return;}
    show(queue);pick(0);view([]);tell('');
  }
  const preview=review[focus];
  const missing=mode==='local'?[]:review.filter(x=>!files[x.id]);
  const run=async()=>{
    if(controller||!ready||missing.length)return;
    const ac=new AbortController();start(ac);tell('');
    let current=clips.slice(),done=0;
    try{
      for(const x of review){
        ac.signal.throwIfAborted();choose(x.id);
        const n=current.findIndex(v=>v.id===x.id),prev=current[n-1],file=files[x.id]!;
        let row={...x};
        const prefix='第 '+(n+1)+' 项 · ';
        if(mode==='local'){
          row=acceptDraft(row,localScript(row,step));
        }else{
          if(speech){
            report(prefix+'提取并转录音轨…');
            const parts=await extractWavParts(file,speechLimit),lines:string[]=[];
            try{
              for(const [i,wav] of parts.entries()){
                ac.signal.throwIfAborted();
                report(prefix+'转录音轨 '+(i+1)+' / '+parts.length+'…');
                lines.push(await media.send({kind:'speech',wav},ac.signal));
              }
            }catch(error){
              if(lines.length)keepPartial({title:row.title,text:lines.join('\n')});
              throw error;
            }
            row=changeSubtitles(row,lines.join('\n'));
            update(row,row.id);
            if(!await doc.save())throw new Error('转录文本未写入，请先下载副本。');
          }
          if(vision){
            report(prefix+'读取采样画面…');
            const pictures=review.length===1&&sample.length?sample:await sampleVideo(file,step,ac.signal);
            report(prefix+'识别画面…');
            row=acceptDraft(row,await media.send({kind:'vision',pictures,prompt:clipPrompt(row,b,prev,step)},ac.signal));
          }
        }
        row.status=needsSync(row)?'待分析':'待校对';current[n]=row;update(row,x.id);done++;
        if(!await doc.save())throw new Error('未保存，已暂停队列。');
        if(!auto)break;
      }
      report('已处理 '+done+' 项，等待校对。');show([]);view([]);
    }catch(e){
      report('已完成 '+done+' 项。');tell(ac.signal.aborted?'已停止处理。已发出的请求可能产生用量。':message(e));show([]);view([]);
    }finally{start(null);}
  };
  const transfer=async()=>{
    const list=sendAll?clips.filter(x=>x.body.trim()):[clip!];
    if(!list.length||!scripts.ready)return;
    if(list.some(needsSync)){publish(null);tell('字幕有改动，请先重新分场或手动核对正文。');return;}
    if(!await doc.save()){publish(null);tell('队列尚未保存，暂未转入剧本。');return;}
    const episodes=list.map(x=>episode(uid(),x.title,{body:x.body,outline:x.continuity,source:x.subs,reference:x.name,
      stage:x.status==='已校对'?'已核对':'校对中'}));
    const project=scriptProject(uid(),b.title||'视频改编',episodes);
    scripts.set(v=>[{...project,cast:b.series?b.cast:''},...v]);
    if(await scripts.save()){publish(null);open('script');}
  };
  if(!doc.ready)return <SaveState doc={doc}/>;
  return <>
    <section className="nk-box">
      <div className="nk-row between"><div className="nk-tabs">{['独立视频','连续剧集'].map((s,i)=>
        <button key={s} aria-pressed={b.series===!!i} onClick={()=>doc.set({...b,series:!!i})}>{s}</button>)}</div>
        <SaveState doc={doc}/></div>
      <div className="nk-fields"><label>项目名<input value={b.title} onChange={e=>doc.set({...b,title:e.target.value})}/></label>
        <label>添加或重新连接原片<input aria-label="选择视频" type="file" accept=".mp4,.mov,.webm" multiple disabled={adding} onChange={e=>{
          const all=Array.from(e.target.files??[]);e.target.value='';void importing(all);
        }}/></label></div>
      <small>每批最多 200 个，每个不超过 10 分钟、200 MB。可用 MP4、MOV、WebM，具体编码需本机支持。原片只在本次打开时读取，队列、字幕与文字结果留在本机。</small>
      {b.series&&<label>连续剧角色表<textarea rows={3} placeholder="角色名、外观和称谓，供相邻集消歧" value={b.cast} onChange={e=>doc.set({...b,cast:e.target.value})}/></label>}
      <MediaSettings media={media} kinds={['speech','vision']} disabled={!!controller}/>
    </section>
    {status&&<p role="status">{status}</p>}{notice&&<p className="warn lab-text">{notice}</p>}
    {partial&&<div className="nk-row warn">《{partial.title}》仅部分音轨转写成功，原字幕未替换。
      <TextDownload name={partial.title+'-部分转录'} text={partial.text}/><button onClick={()=>keepPartial(null)}>关闭</button></div>}
    {!clip?<section className="nk-box lab-empty"><FileVideo size={36}/><b>从一段原片开始</b>导入后可以搭配字幕、按时间分场，或选择服务识别音轨和画面。</section>:
    <>
      <div className="nk-row between">
        <div className="nk-row">
          <select value={mode} aria-label="分析方式" disabled={adding} onChange={e=>select(e.target.value as Mode)}>{keys.map(k=><option key={k} value={k}>{labels[k]}</option>)}</select>
          {mode!=='speech'&&<label>{vision?'采样间隔':'分场间隔'}　<select value={step} onChange={e=>changeStep(+e.target.value)}>
            {[2,5,10,15,30,60].map(x=><option key={x} value={x}>{x} 秒</option>)}</select></label>}
          <label><input type="checkbox" checked={auto} onChange={e=>chain(e.target.checked)}/> 自动连续处理</label>
        </div>
        <div className="nk-row"><button className="ink" disabled={!ready||adding} onClick={()=>plan(false)}><Play size={14}/>预览本条</button>
          {auto&&<button disabled={!ready||adding} onClick={()=>plan(true)}>从此处连续处理</button>}</div>
      </div>
      {!ready&&<p className="warn">先在上方选定所需媒体服务。已有字幕可以直接用本地分场。</p>}
      <div className="lab-rail">
        <aside className="nk-stack">
          <div className="nk-row between"><b>队列 · {clips.length}</b><small>{clips.filter(x=>x.status==='已校对').length} 已校对</small></div>
          <div className="lab-list nk-stack compact">{clips.map((x,i)=><button key={x.id} disabled={adding} className="item" aria-pressed={clip.id===x.id} onClick={()=>choose(x.id)}>
            <b>{i+1}　{x.title}</b><small>{clockLabel(x.seconds)}　{needsSync(x)?'字幕已改':x.status}　{files[x.id]?'':'· 未连接'}</small></button>)}</div>
          <div className="nk-row"><button disabled={!index||adding} onClick={()=>move(index-1)}>上移</button>
            <button disabled={index===clips.length-1||adding} onClick={()=>move(index+1)}>下移</button>
            <button className="flat danger" disabled={adding} onClick={()=>{if(window.confirm('移除本条和它的文字内容？原片不受影响。')){
              doc.set({...b,clips:clips.filter(x=>x.id!==clip.id)});const rest={...files};delete rest[clip.id];bind(rest);choose('');
            }}}>移除</button></div>
          {stale.length>0&&<small className="warn">{stale.length} 项字幕有改动，更新分场稿后可合并。</small>}
          <button disabled={!scripts.ready||!clips.some(x=>x.body.trim())||!!stale.length||adding} onClick={()=>publish(true)}>合并成分集项目</button>
        </aside>
        <div className="nk-stack">
          <div className="nk-row"><input className="fill" aria-label="片名" disabled={adding} value={clip.title} onChange={e=>update({title:e.target.value,status:clip.body?'待校对':'待分析'})}/>
            <small>{clip.name} · {(clip.size/1048576).toFixed(1)} MB</small></div>
          <div className="lab-split">
            <div className="nk-box"><Player key={clip.id} clip={clip} patch={update} file={files[clip.id]}/>
              <label>载入 SRT / VTT / TXT<input type="file" accept=".srt,.vtt,.txt" disabled={adding} onChange={e=>{
                const f=e.target.files?.[0];e.target.value='';if(!f)return;
                void attempt(async()=>{if(f.size>2000000)throw new Error('请使用 2 MB 内的字幕。');
                  if(!clip.subs||window.confirm('用选择的字幕替换现有转录文本？'))setSubs(decodeText(new Uint8Array(await f.arrayBuffer())),clip.id);});
              }}/></label>
              <textarea disabled={adding} placeholder="粘贴带时间码的字幕，或在这里校对转录文本" aria-label="字幕与转录" rows={7} value={clip.subs} onChange={e=>setSubs(e.target.value)}/>
              <TextDownload text={clip.subs} name={clip.title+'-转录'}/>
            </div>
            <section className="nk-box">
              <div className="nk-row between"><h3>分场剧本</h3><span className="lab-pill">{clip.status}</span></div>
              {needsSync(clip)&&<div className="nk-stack">
                <p className="warn">字幕已改，原分场稿仍保留。请预览并重新分场，或手动核对下方正文后再转入。</p>
                <button disabled={adding} onClick={()=>{
                  if(window.confirm('确认当前正文已逐句核对新字幕？确认后将保留此稿，不再自动重新分场。'))update({draftSubs:undefined,status:'待校对'});
                }}>已按新字幕核对正文</button>
              </div>}
              <textarea aria-label="视频剧本" rows={14} disabled={adding} placeholder="本地模式按时间和字幕生成分场稿，画面和说话人需对片补齐。" value={clip.body}
                onChange={e=>update({body:e.target.value,status:'待校对'})}/>
              <div className="nk-row"><TaskButton bookId={bookId} disabled={!clip.subs.trim()} title="从对白整理剧本" label="用对白整理分场"
                prompt={['根据以下字幕整理分场剧本，不编造没有依据的画面。标明待核项，不要解释。',b.series?b.cast:'',b.series&&index?clips[index-1]?.continuity:'',clip.subs].filter(Boolean).join('\n')}
                onResult={body=>{if(!clip.body||window.confirm('替换当前分场稿并保留上一版？'))update(acceptDraft(clip,body));}}/>
                <TextDownload text={clip.body} name={clip.title}/></div>
              {clip.previousDraft&&<details><summary>上一版分场稿与字幕</summary>
                <p className="lab-preview">{clip.previousDraft.body}</p>
                <div className="nk-row">
                  <TextDownload text={clip.previousDraft.body} name={clip.title+'-上一稿'}/>
                  <button disabled={adding||needsSync(clip)} onClick={()=>{
                    const prev=clip.previousDraft;
                    if(prev&&window.confirm('恢复上一稿和对应字幕？当前稿将保留为上一版。'))
                      update({...prev,previousDraft:{body:clip.body,subs:clip.subs},draftSubs:undefined,status:'待校对'});
                  }}>恢复上一稿和字幕</button>
                </div>
              </details>}
              {b.series&&<label>承接给下集<textarea rows={4} value={clip.continuity} placeholder="为空时使用本集剧本结尾 1200 字" onChange={e=>update({continuity:e.target.value,status:clip.body?'待校对':'待分析'})}/></label>}
              <div className="nk-row between"><button disabled={!clip.body.trim()||needsSync(clip)||adding} onClick={()=>{update({status:'已校对'});if(clips[index+1])choose(clips[index+1]!.id);}}>
                校对完成{clips[index+1]?'，看下一集':''}</button>
                <button disabled={!clip.body.trim()||needsSync(clip)||!scripts.ready||adding} onClick={()=>publish(false)}>转到剧本医生 <ArrowRight size={14}/></button></div>
            </section>
          </div>
        </div>
      </div>
    </>}

    {preview&&<Modal title="处理前核对" close={()=>{show([]);view([]);}} busy={!!controller}>
      <div className="nk-body nk-stack">
        <div className="nk-row between"><b>{labels[mode]} · {review.length} 项</b>
          <select value={focus} disabled={!!controller} onChange={e=>{pick(+e.target.value);view([]);}}>{review.map((x,i)=><option key={x.id} value={i}>{i+1}　{x.name}</option>)}</select></div>
        {mode==='local'?<><small>只在本地拆时间段和字幕，不识别画面。请手动核对说话人与实际场景。</small>
          <p className="lab-preview">{localScript(preview,step).slice(0,2400)}</p></>:<>
          {speech&&<p>提交 {review.reduce((s,x)=>s+Math.ceil(x.seconds),0)} 秒左右的单声道音轨给 {media.destination('speech')}。</p>}
          {vision&&<>
            <p>向 {media.destination('vision')} 提交 {review.reduce((s,x)=>s+frameTimes(x.seconds,step).length,0)} 张采样画面，每条最多 24 张。</p>
            <div className="lab-preview">{clipPrompt(speech?{...preview,subs:'本条新转录的结果'}:preview,b,clips[clips.indexOf(preview)-1],step)}</div>
            {b.series&&review.length>1&&<small>连续模式逐集发送。上集结果会替换预览中对应的承接内容，优先采用已填的承接说明。</small>}
            <div className="nk-row"><button disabled={!files[preview.id]||!!controller} onClick={()=>void attempt(async()=>{
              const ac=new AbortController();start(ac);
              try{view(await sampleVideo(files[preview.id]!,step,ac.signal));}finally{start(null);}
            })}>本地查看采样画面</button>{sample.map((v,i)=><img key={i} src={v} alt={'画面 '+(i+1)} className="lab-thumb"/>)}</div>
          </>}
          <div className="warn">请确认已获授权处理这些素材。预计 {requestCount} 次服务请求，服务商单独计费。
            {speech&&speechLimit&&<>以实际音轨长度分段，每段最长 {speechLimit} 秒，每段发起一次请求，转录结果不含逐句时间码。</>}
            {vision&&'采样可能遗漏短暂动作，识别结果需对片核对。'}</div>
        </>}
        {missing.length>0&&<p className="error">请重新连接 {missing.length} 个原片后再提交。</p>}
        {speech&&review.some(x=>x.subs)&&<p className="warn">将替换已有转录文本，请先下载需要保留的字幕。</p>}
        {mode!=='speech'&&review.some(x=>x.body)&&<p className="warn">将替换 {review.filter(x=>x.body).length} 份分场稿。每项保留上一稿及对应字幕，更早的版本请先下载。</p>}
        {controller&&<p>{status}</p>}
      </div>
      <footer className="nk-row between">{controller?<button onClick={()=>controller.abort()}>停止</button>:
        <><button onClick={()=>{show([]);view([]);}}>取消</button><button className="ink" disabled={!!missing.length||!ready} onClick={()=>void run()}>
          {mode==='local'?'在本机分场':'确认发送并处理'}</button></>}</footer>
    </Modal>}
    {sendAll!==null&&<Modal title="转入分集剧本" size="slim" close={()=>publish(null)}>
      <div className="nk-body nk-stack"><p>将为《{b.title}》建立独立项目，保留当前队列。</p>
        <p>{sendAll?'带入 '+clips.filter(x=>x.body.trim()).length+' 集，跳过 '+clips.filter(x=>!x.body.trim()).length+' 项空稿。':'仅带入《'+clip?.title+'》。'} 可在「剧本医生」查看诊断。</p>
      </div><footer className="nk-row between"><button onClick={()=>publish(null)}>取消</button>
        <button className="ink" disabled={!scripts.ready||scripts.saving} onClick={()=>void transfer()}>建立项目</button></footer>
    </Modal>}
  </>;
}

