import type {Hono} from 'hono';
import {createHash} from 'node:crypto';
import {deepseekAudioSeconds,deepseekMedia,mediaRequest,type MediaTask} from '../../shared/media.js';
import {ownerKey} from '../../shared/lab.js';
import {available,invalid} from '../db/author-library.js';
import {listStoredProviders} from '../db/settings.js';
import {AppError} from '../errors.js';
import type {AppDependencies} from './app.js';
import {wavSeconds} from './wav-duration.js';

function connections({db,secrets}:AppDependencies){
  return listStoredProviders(db).flatMap(p=>{
    if(p.type!=='openai'&&p.type!=='openai-compatible')return [];
    try{
      const url=new URL(p.baseURL||(p.type==='openai'?'https://api.openai.com/v1':''));
      if((url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))||
        url.username||url.password||url.search||url.hash)return [];
      const root=url.href.replace(/\/+$/,'');
      const deepseek=url.origin==='https://api.deepseek.com';
      if(deepseek&&!/^\/(?:v1\/?|)$/.test(url.pathname))return [];
      return [{root,id:p.id,label:p.label,host:url.host,deepseek,needsKey:deepseek&&!secrets.hasKey(p.id),
        identity:createHash('sha256').update(JSON.stringify([p.id,p.label,root])).digest('hex')}];
    }catch{return [];}
  });
}
function dataFile(data:string){
  const [head,body]=data.split(',');
  return new Blob([Buffer.from(body!,'base64')],{type:head!.slice(5,-7)});
}
function prepare(task:MediaTask,model:string,deepseek:boolean){
  if(deepseek&&task.kind==='image')invalid('DeepSeek 此连接只用于识别画面或转写音轨。绘图需要单独配置支持图片生成的服务。');
  if(deepseek&&model!==deepseekMedia[task.kind])invalid('请在媒体设置里重新选择 DeepSeek，以使用对应的识别接口。');
  const form=new FormData();
  if(!deepseek)form.append('model',model);
  if(task.kind==='image'){
    if(!task.pictures.length)return {endpoint:'images/generations',units:1,body:JSON.stringify({model,prompt:task.prompt,size:task.size,n:1})};
    form.append('prompt',task.prompt);form.append('size',task.size);form.append('n','1');
    for(const [i,picture] of task.pictures.entries()){
      const blob=dataFile(picture);
      form.append(task.pictures.length===1?'image':'image[]',blob,'ref-'+i+'.'+blob.type.split('/')[1]);
    }
    return {endpoint:'images/edits',units:1,body:form};
  }
  if(task.kind==='speech'){
    const bytes=Buffer.from(task.wav.slice(task.wav.indexOf(',')+1),'base64');
    const units=wavSeconds(bytes);
    form.append('file',new Blob([bytes],{type:'audio/wav'}),'audio.wav');
    if(deepseek){
      if(units>deepseekAudioSeconds||bytes.length>8*1024*1024)invalid('DeepSeek 每段音轨最长 120 秒、最大 8 MiB。请重新提取分段音轨。');
      return {endpoint:'tools/asr',units,body:form};
    }
    form.append('response_format','json');
    return {endpoint:'audio/transcriptions',units,body:form};
  }
  return {endpoint:'chat/completions',units:task.pictures.length,body:JSON.stringify({model,...(deepseek?{thinking:{type:'disabled'}}:{}),messages:[{role:'user',content:[{type:'text',text:task.prompt},
    ...task.pictures.map(url=>({type:'image_url',image_url:{url}}))]}]})};
}
export function registerMedia(app:Hono,deps:AppDependencies){
  const {db,secrets}=deps;
  db.prepare("UPDATE media_events SET state='error' WHERE state='running'").run();
  app.get('/api/lab/media/providers',c=>c.json({items:connections(deps).map(({root:_,...recipient})=>recipient)}));
  app.get('/api/lab/media/usage',c=>c.json({items:db.prepare('SELECT event_key AS key,label,kind,model,created,units,state FROM media_events ORDER BY rowid DESC LIMIT 200').all()}));
  app.post('/api/lab/:owner/media',async c=>{
    const owner=ownerKey.parse(c.req.param('owner')),bookId=owner==='global'?null:owner;
    if(bookId)available(db,bookId,false);
    const {provider,expected,key,model,task}=mediaRequest.parse(await c.req.json());
    const target=connections(deps).find(p=>p.id===provider&&p.identity===expected);
    if(!target)invalid('服务地址或配置已更改，请重新选择接收方。');
    const token=secrets.getKey(target.id);
    if(target.needsKey)throw new AppError('MODEL_NOT_CONFIGURED','请在模型服务商设置中保存 DeepSeek 密钥。');
    const {body,endpoint,units}=prepare(task,model,target.deepseek);
    const event=db.prepare("INSERT OR IGNORE INTO media_events(event_key,owner,book_id,label,kind,model,units,created,state) VALUES(?,?,?,?,?,?,?,?,'running')")
      .run(key,owner,bookId,target.label,task.kind,model,units,new Date().toISOString());
    if(!event.changes)throw new AppError('VERSION_CONFLICT','此媒体请求已受理，请查看用量记录，不会重新提交。');
    const finish=db.prepare('UPDATE media_events SET state=? WHERE event_key=?');
    try{
      const headers=new Headers();
      if(token)headers.set('authorization','Bearer '+token);
      if(typeof body==='string')headers.set('content-type','application/json');
      const root=target.deepseek?'https://api.deepseek.com/v1':target.root;
      const result=await fetch(root+'/'+endpoint,{method:'POST',headers,body,redirect:'error',
        signal:AbortSignal.any([AbortSignal.timeout(360000),c.req.raw.signal])});
      if(!result.ok)throw new AppError('MODEL_REFUSED','媒体服务返回 HTTP '+result.status+'，请检查所选模型和服务商权限。');
      const payload=await result.json() as {data?:{b64_json?:string}[];text?:string;choices?:{finish_reason?:string;message?:{content?:string}}[]};
      if(task.kind==='vision'&&payload.choices?.[0]?.finish_reason==='length')
        throw new AppError('MODEL_TRUNCATED','画面分析回复超长被截断，原来的分场稿已保留。请减少采样画面后再发送。');
      let value=task.kind==='image'?payload.data?.[0]?.b64_json:task.kind==='vision'?payload.choices?.[0]?.message?.content:payload.text;
      if(task.kind==='image'){
        if(typeof value!=='string'||value.length>14500000||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))
          throw new AppError('MODEL_BAD_OUTPUT','需要服务商返回 b64_json 格式的图片，未自动下载外部链接。');
        const type=value.startsWith('iVBOR')?'png':value.startsWith('/9j/')?'jpeg':value.startsWith('UklGR')?'webp':'';
        if(!type)throw new AppError('MODEL_BAD_OUTPUT','图片格式不受支持。');
        value='data:image/'+type+';base64,'+value;
      }else if(typeof value!=='string'||!value.trim()||value.length>600000)throw new AppError('MODEL_BAD_OUTPUT','未收到可用的识别文本。');
      finish.run('ready',key);
      return c.json({value});
    }catch(error){
      finish.run('error',key);
      if(error instanceof AppError)throw error;
      throw new AppError('MODEL_BAD_OUTPUT','媒体服务连接中断或响应格式异常，请先核对服务商用量。');
    }
  });
}

