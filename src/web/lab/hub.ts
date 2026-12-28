import {useQuery,useQueryClient} from '@tanstack/react-query';
import {useState} from 'react';
import {parcelSchema,vaultFile,type Parcel,type VaultFile,type HubState} from '../../shared/community';
import {demo,useNotebook} from './kit';

function origin(input:string){
  if(!input.trim())return '';
  let url:URL;
  try{url=new URL(input.trim());}catch{throw new Error('请输入完整 HTTPS 站点地址。');}
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/')
    throw new Error('只接受 HTTPS 站点根地址，不含参数和路径。');
  return url.origin;
}
function key(site:string){return 'writer.session.'+(site||'local');}
// 顶栏和作者中心观察同一份本机配置。读取顶栏不登录，也不请求共享站点。
export function useAuthorSpace(){
  const endpoint=useNotebook('global','community-site',{site:''});
  let site='',invalid=false;
  try{site=origin(endpoint.value.site);}catch{invalid=true;}
  return {endpoint,site,invalid};
}
export function spaceDisclosure(site:string){
  return {
    local:'书架、工作流和课程练习保存在本机，同机使用者可以查看。切换作者账号只会切换广场身份和账号副本。',
    sharing:site
      ? '当前作者空间为 '+site+'。登录、发布和评论会发往该站点。原书库不会自动同步。选择“另存到共享站点”并确认后，站点会收到加密的书名、类型、简介和所选章节，以及可见的副本标题、大小和创建时间。备份口令留在本机。'
      : '当前使用本机作者空间。另存到本机账号的副本保存在本机，未连接共享站点。',
    model:'运行 AI 写作、审稿或记忆提取时，工作台会把任务所需的正文、设定和提示词发给配置的模型服务。即使使用本机作者空间，模型也可能在远端。',
    media:'媒体处理请求发往选定的媒体服务。订阅榜单时会访问填入的网址。',
  };
}
export function useHub(){
  const {endpoint,site,invalid}=useAuthorSpace(),qc=useQueryClient();
  const [version,step]=useState(0);
  async function call<T>(route:string,body?:unknown,method?:string):Promise<T>{
    if(invalid)throw new Error('作者空间地址无效，请重新选择。');
    if(demo()||!endpoint.ready)throw new Error('请在完整工作台使用作者空间。');
    const token=sessionStorage.getItem(key(site));
    const res=await fetch(origin(site)+'/api/community/'+route,{method:method??(body===undefined?'GET':'POST'),
      headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body===undefined?{}:{'Content-Type':'application/json'})},
      body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(60000)});
    const reply=await res.json() as T&{error?:{message?:string}};
    if(!res.ok)throw new Error(reply.error?.message||'作者空间请求失败。');
    return reply;
  }
  const query=useQuery({queryKey:['author-hub',invalid?null:site,version],queryFn:()=>call<HubState>('me'),enabled:!demo()&&endpoint.ready&&!invalid,staleTime:0,retry:false,gcTime:0});
  const user=query.data?.user??null;
  async function refresh(){await qc.invalidateQueries({queryKey:['author-hub']});}
  function session(token:string){
    if(token)sessionStorage.setItem(key(site),token);else sessionStorage.removeItem(key(site));
    qc.removeQueries({queryKey:['market-items']});qc.removeQueries({queryKey:['market-detail']});
    step(v=>v+1);
  }
  async function connect(input:string){
    const next=origin(input);
    if(!invalid&&site===next)return;
    if(next&&!window.confirm('切换作者空间到 '+next+'？登录和广场互动会发往此站点。书库不会自动上传，切换后需重新登录。'))return;
    if(!next&&site&&user&&!window.confirm('返回本机空间将退出当前窗口的站点账号。已上传的副本会保留在原站点。继续吗？'))return;
    if(next){
      // 先匿名确认站点能力，不带当前账号、书库内容或登录凭证。
      const info=await fetch(next+'/api/community/me',{credentials:'omit',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)})
        .then(async res=>res.ok?await res.json() as Partial<HubState>:null).catch(()=>null);
      if(!info?.hosted||!Array.isArray(info.plans)||typeof info.wechat!=='boolean')
        throw new Error('无法确认独立作者站点，已保留当前空间。请核对 HTTPS 根地址和站点服务。');
    }
    session('');endpoint.set({site:next});await endpoint.save();
  }
  async function logout(){
    try{await call('logout',{});}finally{session('');}
  }
  return {endpoint,query,site,invalid,user,refresh,session,connect,logout,call};
}
export type Hub=ReturnType<typeof useHub>;
function b64(v:Uint8Array){
  let s='';for(let i=0;i<v.length;i+=10000)s+=String.fromCharCode(...v.subarray(i,i+10000));return btoa(s);
}
const bytes=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
async function derive(pass:string,salt:Uint8Array<ArrayBuffer>){
  if(!crypto.subtle)throw new Error('当前浏览器不支持本地加密，请使用完整工作台。');
  if(pass.length<10)throw new Error('请使用至少 10 位独立备份口令。');
  const material=await crypto.subtle.importKey('raw',new TextEncoder().encode(pass),'PBKDF2',false,['deriveKey']);
  return crypto.subtle.deriveKey({name:'PBKDF2',salt,iterations:600000,hash:'SHA-256'},material,{name:'AES-GCM',length:256},false,['encrypt','decrypt']);
}
export async function packFile(data:Parcel,pass:string):Promise<VaultFile>{
  const salt=crypto.getRandomValues(new Uint8Array(16)),iv=crypto.getRandomValues(new Uint8Array(12));
  const raw=new TextEncoder().encode(JSON.stringify(parcelSchema.parse(data)));
  if(raw.byteLength>19400000)throw new Error('副本超过单次容量，请缩小选章范围。');
  const key=await derive(pass,salt);
  const content=await crypto.subtle.encrypt({name:'AES-GCM',iv},key,raw);
  return {v:1,salt:b64(salt),iv:b64(iv),content:b64(new Uint8Array(content))};
}
export async function unpackFile(payload:unknown,pass:string):Promise<Parcel>{
  const file=vaultFile.safeParse(payload);
  if(!file.success)throw new Error('备份格式不符。请使用作者空间导出的加密副本。');
  try{
    const {iv,content,salt}=file.data,key=await derive(pass,bytes(salt));
    const raw=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes(iv)},key,bytes(content));
    return parcelSchema.parse(JSON.parse(new TextDecoder().decode(raw)));
  }catch{throw new Error('无法打开副本，请检查备份口令和文件完整性。');}
}

