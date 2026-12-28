import { withNumber, type ChapterRow, type Manuscript } from '../../shared/studio';
import type { Section } from './files';

export type ChapterRange={from:string;to:string;vol:string};
export type SummaryExport={range:ChapterRange;ids:string[];drafts:boolean};
export const delivery={body:'正文',digest:'章概要',volume:'卷概要'} as const;
export type DeliveryType=keyof typeof delivery;
type Item={label:string;section:Section;draft:boolean;why:string;skipped:string[]};
const warning='【草稿 · 待确认】';
export const whole=(r:ChapterRow)=>r.status==='committed';
export const value=(r:ChapterRow)=>r.summary||r.digest;

function item(title:string,text:string,draft:boolean,titles:boolean,why:string,skipped:string[]=[]):Item{
  const marker=draft?warning:'';
  return {label:marker+title,section:{title:marker+(titles?title:''),text},draft,why,skipped};
}

function chapter(r:ChapterRow,body:boolean,drafts:boolean,titles:boolean){
  const text=body?r.body:value(r),stale=!body&&r.summaryStale;
  const why=!whole(r)&&!drafts?'尚未入库':!text.trim()?(body?'暂无正文':'概要缺失'):stale&&!drafts?'概要待复核':'';
  return item(withNumber(r.seq,r.title),text,!whole(r)||stale,titles,why);
}

// 界面、预览与三种文件都从同一份有序列表提取内容。这里不改变原稿的章序。
export function buildDelivery(data:Manuscript,rows:ChapterRow[],type:DeliveryType,drafts:boolean,titles:boolean):Item[]{
  if(type!=='volume')return rows.map(r=>chapter(r,type==='body',drafts,titles));

  const byVolume=new Map<string,ChapterRow[]>(),volumes=new Map(data.volumes.map(v=>[v.id,v]));
  for(const row of data.rows){
    const group=byVolume.get(row.volumeId);
    if(group)group.push(row);else byVolume.set(row.volumeId,[row]);
  }
  // 自选过程中可能跨卷往返。仅连续的同卷章节合并，不能重新按卷排序。
  const groups:ChapterRow[][]=[];
  for(const row of rows){
    const last=groups.at(-1);
    if(last?.[0]?.volumeId===row.volumeId)last.push(row);else groups.push([row]);
  }
  return groups.map(group=>{
    const first=group[0]!,volume=volumes.get(first.volumeId),all=byVolume.get(first.volumeId)??[];
    const name=volume?.title||first.volumeTitle;
    const complete=all.length===group.length&&all.every((r,i)=>r.id===group[i]?.id);
    const digest=volume?.summary||volume?.outline;
    if(complete&&digest?.trim()&&(drafts||all.every(whole))){
      return item(name,digest,!all.every(whole),titles,'');
    }
    const parts=group.map(r=>chapter(r,false,drafts,titles));
    const accepted=parts.filter(p=>!p.why),skipped=parts.filter(p=>p.why).map(p=>p.label+' · '+p.why);
    const text=accepted.map(p=>(p.section.title?p.section.title+'　':'')+p.section.text).join('\n');
    return item(name+' · 所选章节概要汇集',text,accepted.some(p=>p.draft),titles,text?'':'没有符合条件的卷或章概要',skipped);
  });
}

export function rangeName(rows:ChapterRow[]){
  if(!rows.length)return '未选择章节';
  const first=rows[0]!.seq;
  if(rows.length===1)return '第'+first+'章';
  if(rows.every((row,i)=>row.seq===first+i))return '第'+first+'至'+rows.at(-1)!.seq+'章';
  return rows.length<=8?'自选第'+rows.map(r=>r.seq).join('、')+'章':'自选'+rows.length+'章';
}

