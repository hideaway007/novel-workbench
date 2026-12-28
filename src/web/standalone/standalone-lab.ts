import { chapterBeat, demoModels, docKey, labBookChange, labRun, ownerKey, saveDoc, type Doc, type LabEntry } from '../../shared/lab';
import type { StandaloneBook, StandaloneState } from './standalone-backend';

export interface LocalLab {deskDocs?:Record<string,Doc>;deskRuns?:LabEntry[]}
export function localLab(path:string,method:string,body:Record<string,unknown>,state:StandaloneState,lookup:(id:string)=>StandaloneBook){
  if(path==='/api/lab/models')return {items:demoModels};
  const [, , , owner, action, k]=path.split('/');
  const book=ownerKey.parse(owner)==='global'?null:lookup(owner!);
  if(book?.shelf?.trashed)throw new Error('请先从回收站恢复此作品。');
  const scope:LocalLab=book??state;
  if(action==='info'&&book)return {title:book.title,style:book.styleGuide,genre:book.genre,synopsis:book.synopsis};
  if(action==='metadata'&&book){
    const change=labBookChange.parse(body);
    if(change.previous!==book.title||change.oldSynopsis!==book.synopsis)throw new Error('书名简介已变更，请重新打开。');
    book.title=change.title;book.synopsis=change.synopsis;book.updatedAt=new Date().toISOString();return {ok:true};
  }
  if(action==='beat'&&book){
    const change=chapterBeat.parse(body),ch=book.chapters.find(x=>x.id===change.chapterId);
    if(!ch||ch.published_at||ch.confirmed_outline_id||!['planned','in_review'].includes(ch.status)||ch.beat!==change.prior)
      throw new Error('章节已经变更或锁定。');
    ch.beat=change.beat;return {ok:true};
  }
  if(action==='docs'){
    const key='doc-'+docKey.parse(k);
    const old=scope.deskDocs?.[key]??{raw:'',rev:0,updated:''};
    if(method==='GET')return old;
    const v=saveDoc.parse(body);
    if(old.rev!==v.rev)throw new Error('资料已更新，请先下载本地副本。');
    JSON.parse(v.raw);
    const item={rev:old.rev+1,raw:v.raw,updated:new Date().toISOString()};
    (scope.deskDocs??={})[key]=item;return item;
  }
  if(action==='history'){
    if(method==='DELETE'){
      scope.deskRuns=(scope.deskRuns??[]).filter(r=>r.key!==k);return {ok:true};
    }
    return {items:scope.deskRuns??[]};
  }
  if(action==='run'){
    const task=labRun.parse(body);
    const prev=scope.deskRuns?.find(x=>x.key===task.key);
    if(prev)return prev;
    const entry:LabEntry={...task,model:'离线示例',state:'ready',created:new Date().toISOString(),
      answer:'【离线演示 · 未请求模型】'+task.title+'\n'+(task.prompt.slice(-160))+'\n演示建议：先让角色做出选择，再用一个反常细节交代代价。'};
    scope.deskRuns=[entry,...scope.deskRuns??[]].slice(0,30);return entry;
  }
  throw new Error('离线模式暂不支持此操作。');
}
