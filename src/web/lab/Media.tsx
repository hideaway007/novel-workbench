import {useQuery} from '@tanstack/react-query';
import {deepseekMedia,mediaLabels,type MediaTask,type MediaConnection} from '../../shared/media';
import {apiFetch} from '../api/client';
import {useUiStore} from '../store/ui';
import {uid} from '../studio/common';
import {demo,labUrl,useNotebook,SaveState} from './kit';

type Kind=MediaTask['kind'];
type Choice={id:string;model:string};
const blank:Choice={id:'',model:''};
export function useMedia(bookId:string){
  const doc=useNotebook<Record<Kind,Choice>>('global','media-options',{speech:blank,image:blank,vision:blank});
  const query=useQuery({queryKey:['media-connections'],enabled:!demo(),staleTime:0,
    queryFn:()=>apiFetch<{items:MediaConnection[]}>('/api/lab/media/providers')});
  const providers=query.data?.items??[];
  function selected(kind:Kind){
    const {id,model}=doc.value[kind];
    const p=providers.find(p=>p.id===id);
    if(!p||p.needsKey||!model.trim()||(p.deepseek&&deepseekMedia[kind]!==model.trim()))return null;
    return {...p,model:model.trim()};
  }
  function destination(kind:Kind){
    const p=selected(kind);return p?p.label+' · '+p.host+' / '+p.model:'未设置'+mediaLabels[kind]+'模型';
  }
  async function send(task:MediaTask,signal:AbortSignal){
    const p=selected(task.kind);
    if(!p)throw new Error('请先设置媒体模型和接收方。');
    return (await apiFetch<{value:string}>(labUrl(bookId,'media'),{method:'POST',signal,
      body:JSON.stringify({provider:p.id,model:p.model,key:uid(),expected:p.identity,task})})).value;
  }
  return {doc,query,providers,selected,destination,send};
}
export function MediaSettings({media,kinds,disabled=false}:{media:ReturnType<typeof useMedia>;kinds:Kind[];disabled?:boolean}){
  const {doc,providers,query}=media;
  const navigate=useUiStore(s=>s.navigate);
  if(demo())return <small>媒体模型仅在完整工作台可用。</small>;
  const isDrawing=kinds.includes('image');
  const available=providers.filter(p=>!isDrawing||!p.deepseek);
  const deepseek=available.filter(p=>p.deepseek&&!p.needsKey);
  const missing=kinds.filter(k=>!doc.value[k].id&&deepseekMedia[k]);
  const selectable=(p:MediaConnection,k:Kind)=>!p.needsKey&&(!p.deepseek||!!deepseekMedia[k]);
  const choice=(p:MediaConnection|undefined,k:Kind):Choice=>({id:p?.id??'',model:p?.deepseek?deepseekMedia[k]??'':''});
  return <details className="nk-box">
    <summary>接入{ kinds.map(k=>mediaLabels[k]).join('和') }服务</summary>
    <div className="nk-stack">
      <small>选择已保存的服务。此处只保存设置，确认发送后才会上传材料并产生媒体用量，独立于文字模型预算。</small>
      {query.isPending?<small>正在读取服务商…</small>:query.isError?<div className="warn">无法读取已保存的服务商，请刷新接收方。</div>:
        available.length===0&&<div className="warn">{isDrawing&&providers.some(p=>p.deepseek)?
          'DeepSeek 可拟定画面描述。生成图片还需接入绘图服务，也可以直接导入本地图片。':'暂无可用的 HTTPS 或本机兼容服务。'}</div>}
      {!!deepseek.length&&<>
        <small>DeepSeek 用 deepseek-flash 识别画面，语音工具直接返回文本，没有逐句时间码。超过 120 秒的音轨会在本机拆分，依次发送。</small>
        {!!missing.length&&deepseek.map(p=><button key={p.id} disabled={disabled||!doc.ready}
          onClick={()=>doc.set({...doc.value,...Object.fromEntries(missing.map(k=>[k,choice(p,k)]))})}>
          用 {p.label} · {p.host} 接入{missing.map(k=>mediaLabels[k]).join('和')}</button>)}
      </>}
      {kinds.map(k=>{
        const current=doc.value[k],p=available.find(x=>x.id===current.id);
        const invalid=!!current.id&&(!p||!selectable(p,k)||(p.deepseek&&current.model!==deepseekMedia[k]));
        return <div key={k}>
        <div className="nk-fields">
        <label>{mediaLabels[k]}接收方<select disabled={disabled||!doc.ready} value={invalid?'':current.id}
          onChange={e=>doc.set({...doc.value,[k]:choice(available.find(x=>x.id===e.target.value),k)})}>
          <option value="">不接入</option>
          {available.map(x=><option key={x.id} value={x.id} disabled={!selectable(x,k)}>{x.label} · {x.host}{x.needsKey?' · 未保存密钥':''}</option>)}</select></label>
        <label>{mediaLabels[k]}{p?.deepseek&&k==='speech'?'接口':'模型'}<input disabled={disabled||!doc.ready||!p||invalid}
          readOnly={p?.deepseek} placeholder="输入模型 ID" maxLength={180}
          value={invalid?'':current.model} onChange={e=>doc.set({...doc.value,[k]:{...current,model:e.target.value}})}/></label>
        </div>
        {invalid&&!query.isFetching&&<small className="warn">原有{mediaLabels[k]}配置不可用，请重新选择接收方。</small>}
      </div>})}
      <div className="nk-row between"><button disabled={query.isFetching||disabled} onClick={()=>void query.refetch()}>刷新接收方</button>
        <button disabled={disabled} onClick={()=>navigate({page:'settings',tab:'providers'})}>管理模型服务商</button>
        <SaveState doc={doc}/></div>
    </div>
  </details>;
}
export async function blobData(blob:Blob){
  return await new Promise<string>((resolve,reject)=>{
    const reader=new FileReader();
    reader.onerror=()=>reject(new Error('读取文件失败。'));
    reader.onload=()=>resolve(String(reader.result));
    reader.readAsDataURL(blob);
  });
}
export async function pictureData(input:File|string){
  if(typeof input!=='string'&&(!/^image\/(png|jpeg|webp)$/.test(input.type)||input.size>15000000))throw new Error('请选 15 MB 内的 PNG、JPG 或 WebP。');
  const source=typeof input==='string'?input:URL.createObjectURL(input);
  try{
    const img=new Image();img.src=source;await img.decode();
    const canvas=document.createElement('canvas'),scale=Math.min(1,1800/Math.max(img.naturalWidth,img.naturalHeight));
    canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
    const ctx=canvas.getContext('2d')!;ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const uri=canvas.toDataURL('image/jpeg',.88);
    if(uri.length>4000000)throw new Error('图片过大，请压缩后再添加。');return uri;
  }finally{if(typeof input!=='string')URL.revokeObjectURL(source);}
}

