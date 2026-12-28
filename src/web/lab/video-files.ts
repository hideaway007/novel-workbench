import {frameTimes,maxBytes,maxSeconds} from '../../shared/video';
import {blobData} from './Media';

function wait(el:HTMLVideoElement,kind:string,signal?:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    let timer=0;
    const clear=()=>{
      clearTimeout(timer);
      el.removeEventListener('error',fail);el.removeEventListener(kind,done);signal?.removeEventListener('abort',fail);
    };
    const fail=()=>{clear();reject(new Error('无法读取此视频或已取消。请使用浏览器支持的 MP4、MOV、WebM 编码。'));};
    const done=()=>{clear();resolve();};
    timer=window.setTimeout(fail,24000);
    el.addEventListener('error',fail);el.addEventListener(kind,done);
    signal?.addEventListener('abort',fail,{once:true});if(signal?.aborted)fail();
  });
}
function openFile(f:File){
  if(!/\.(mp4|mov|webm)$/i.test(f.name)||!f.size||f.size>maxBytes)throw new Error('请选择 200 MB 以内的 MP4、MOV 或 WebM。');
  const video=document.createElement('video'),url=URL.createObjectURL(f);
  video.preload='metadata';video.muted=true;video.playsInline=true;
  function close(){video.removeAttribute('src');video.load();URL.revokeObjectURL(url);}
  return {video,url,close};
}
export async function probeVideo(f:File){
  const {video,url,close}=openFile(f);
  try{
    const loaded=wait(video,'loadedmetadata');video.src=url;await loaded;
    if(!video.videoWidth||!(video.duration>0&&video.duration<=maxSeconds))throw new Error('需要可播放的视频轨，单条最长 10 分钟。');
    return video.duration;
  }finally{close();}
}
export async function sampleVideo(f:File,step:number,signal:AbortSignal){
  const {video,url,close}=openFile(f);
  try{
    const loaded=wait(video,'loadeddata',signal);video.preload='auto';video.src=url;await loaded;
    const canvas=document.createElement('canvas'),scale=Math.min(1,840/Math.max(video.videoWidth,video.videoHeight));
    canvas.width=Math.max(1,Math.round(video.videoWidth*scale));canvas.height=Math.max(1,Math.round(video.videoHeight*scale));
    const out:string[]=[];
    for(const t of frameTimes(video.duration,step)){
      signal.throwIfAborted();
      if(Math.abs(t-video.currentTime)>.001){const next=wait(video,'seeked',signal);video.currentTime=t;await next;}
      canvas.getContext('2d')!.drawImage(video,0,0,canvas.width,canvas.height);
      out.push(canvas.toDataURL('image/jpeg',.82));
    }
    return out;
  }finally{close();}
}
export async function extractWav(file:File){
  return (await extractWavParts(file))[0]!;
}

// 每段都有独立 WAV 文件头。按采样点均分，避免把末尾不足一秒的编码填充分成一条独立请求。
export async function extractWavParts(file:File,maxPartSeconds?:number){
  const ctx=new OfflineAudioContext(1,1,16000);
  let decoded:AudioBuffer;
  try{decoded=await ctx.decodeAudioData(await file.arrayBuffer());}
  catch{throw new Error('浏览器无法解码音轨。请改用外部字幕，或选用带可解码声音的文件。');}
  if(!decoded.length||decoded.duration>601||decoded.sampleRate!==16000||!decoded.numberOfChannels)throw new Error('音轨格式或时长不符合要求。');
  const count=maxPartSeconds?Math.ceil(decoded.length/(maxPartSeconds*decoded.sampleRate)):1;
  const channels=Array.from({length:decoded.numberOfChannels},(_,i)=>decoded.getChannelData(i));
  const parts:string[]=[];
  for(let n=0;n<count;n++){
    const start=Math.floor(decoded.length*n/count),end=Math.floor(decoded.length*(n+1)/count);
    parts.push(await encodeWav(channels,start,end));
  }
  return parts;
}
function encodeWav(channels:Float32Array[],start:number,end:number){
  const bytes=new ArrayBuffer(44+(end-start)*2),v=new DataView(bytes);
  const str=(p:number,s:string)=>{for(let i=0;i<s.length;i++)v.setUint8(p+i,s.charCodeAt(i));};
  str(0,'RIFF');v.setUint32(4,bytes.byteLength-8,true);str(8,'WAVEfmt ');v.setUint32(16,16,true);
  v.setUint16(20,1,true);v.setUint16(22,1,true);v.setUint32(24,16000,true);v.setUint32(28,32000,true);
  v.setUint16(32,2,true);v.setUint16(34,16,true);str(36,'data');v.setUint32(40,bytes.byteLength-44,true);
  for(let i=start;i<end;i++){
    let sum=0;for(const ch of channels)sum+=ch[i]!;
    v.setInt16(44+(i-start)*2,Math.round(Math.max(-1,Math.min(1,sum/channels.length))*32767),true);
  }
  return blobData(new Blob([bytes],{type:'audio/wav'}));
}

