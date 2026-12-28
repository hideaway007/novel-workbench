import { countChars } from './text.js';

export type RankItem={name:string;rank:number;score:string;url:string;tags:string;intro:string};
const value=(v:unknown)=>typeof v==='number'?String(v):typeof v==='string'?v.trim():Array.isArray(v)?v.join(' '):'';
function pick(r:Record<string,unknown>,keys:string[]){
  for(const k of keys)if(value(r[k]))return value(r[k]);return '';
}
// 只从第一条记录判断一次分隔符，避免把中文标点或简介中的竖线当作新列。
function rankDelimiter(text:string){
  const separators=['\t',',','|','，'],counts=new Map<string,number>();
  let quoted=false;
  for(const c of text){
    if(c==='"')quoted=!quoted;
    if(quoted)continue;
    if(c==='\n')break;
    if(separators.includes(c))counts.set(c,(counts.get(c)??0)+1);
  }
  if(counts.has('\t'))return '\t';
  if(counts.has('|')&&(counts.get('|')??0)>(counts.get(',')??0))return '|';
  return counts.has(',')?',':counts.has('，')?'，':'';
}
function rankRows(text:string,separator:string){
  const rows:string[][]=[];
  let row:string[]=[],cell='',quoted=false;
  const endCell=()=>{row.push(cell.trim());cell='';};
  const endRow=()=>{
    endCell();
    if(row.some(Boolean))rows.push(row);
    if(rows.length>3001)throw new Error('单个榜单最多 3000 项，请缩小范围。');
    row=[];
  };
  for(let i=0;i<text.length;i++){
    const c=text[i];
    if(quoted){
      if(c!=='"')cell+=c;
      else if(text[i+1]==='"'){cell+='"';i++;}
      else quoted=false;
    }else if(c==='"'&&!cell.trim()){
      quoted=true;
    }else if(c==='\n')endRow();
    else if(c===separator)endCell();
    else cell+=c;
  }
  if(quoted)throw new Error('榜单第 '+(rows.length+1)+' 条记录的双引号未闭合，请检查后再导入。');
  endRow();
  return rows;
}
export function splitRow(line:string){
  const text=line.replace(/\r\n?/g,'\n');
  return rankRows(text,rankDelimiter(text))[0]??[''];
}
export function readRanks(input:string):RankItem[]{
  const text=input.trim().replace(/\r\n?/g,'\n');
  let list:unknown[]=[];
  if(text.startsWith('{')||text.startsWith('[')){
    const data=JSON.parse(text);
    const rows=data?.data?.list??data?.data?.items??data?.items??data?.list??data?.data??data;
    if(!Array.isArray(rows))throw new Error('未找到条目数组，请选择含 items、data 或 list 的榜单。');
    list=rows;
  }else{
    const separator=rankDelimiter(text),rows=rankRows(text,separator);
    const header=(rows[0]??[]).map(x=>x.toLowerCase());
    const columns=header.some(x=>['名称','作品','书名','标题','剧名','title','name','热词','word','book_name','hotword'].includes(x));
    list=rows.slice(columns?1:0).map((arr,n)=>{
      if(columns){
        if(arr.length>header.length&&arr.slice(header.length).some(Boolean)){
          if(!['desc','description','intro','简介','摘要','说明'].includes(header.at(-1)??'')){
            throw new Error('榜单第 '+(n+2)+' 条记录列数超过表头，请用英文双引号包住含分隔符的字段。');
          }
          arr[header.length-1]=arr.slice(header.length-1).join(separator);
        }
        return Object.fromEntries(header.map((k,i)=>[k,arr[i]]));
      }
      if(arr.length>1&&/^\d+$/.test(arr[0]!))arr.shift();
      return {name:arr[0]?.replace(/^\d{1,4}[.、)）\s]+\s*/,''),score:arr[1]??'',tags:arr[2]??'',url:arr[3]??'',intro:arr.slice(4).join(separator),rank:n+1};
    });
  }
  if(list.length>3000)throw new Error('单个榜单最多 3000 项，请缩小范围。');
  return list.map((row,i)=>{
    const r=(typeof row==='string'?{name:row}:row??{}) as Record<string,unknown>;
    const name=pick(r,['name','title','word','book_name','hotword','书名','作品','标题','剧名','名称','热词']).slice(0,200);
    const rank=Number(pick(r,['rank','排名','序号','名次']));
    return {name,rank:rank>0?rank:i+1,score:pick(r,['score','hot','heat','hot_value','count','热度','在读','阅读量','播放量','指标']).slice(0,50),
      tags:pick(r,['tags','tag','genre','category','标签','题材','分类']).slice(0,300),
      url:pick(r,['url','link','链接','原文']).slice(0,1300),intro:pick(r,['desc','description','intro','简介','摘要','说明']).slice(0,3000)};
  }).filter(x=>x.name);
}

const stop=new Set('我 你 他 她 他们 时候 这个 那个 今天 作品 章节 一个 一部 就是 什么 自己 没有 后来 我们 为了 还是 如何 已经 之后 因为 于是 原来 不再 只有 不是'.split(' '));
export function keywords(lines:string[],extra=''){
  const counter=new Map<string,number>();
  const custom=extra.split(/[\s,，、]+/).filter(Boolean);
  const split=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh-CN',{granularity:'word'}):null;
  for(const line of lines){
    const words=new Set<string>();
    for(const term of custom)if(line.includes(term))words.add(term);
    if(split)for(const token of split.segment(line)){
      if(token.isWordLike&&token.segment.length>=2&&!stop.has(token.segment)&&!/^\d+$/.test(token.segment))words.add(token.segment);
    }else for(const term of line.split(/[，。、\s,#]+/))if(term.length>=2)words.add(term);
    for(const word of words)counter.set(word,(counter.get(word)??0)+1);
  }
  return [...counter.entries()].sort((a,b)=>b[1]-a[1]||b[0].length-a[0].length).slice(0,36);
}
export const dialogues=(s:string)=>s.match(/“[^”\n]*”|「[^」\n]*」|『[^』\n]*』|"[^"\n]+"/gu)??[];
type ReferenceInput=string|readonly {title:string;body:string}[];
type Evidence={para:number;quote:string;source:string;hint:string};
function suspenseHint(quote:string){
  // 只提示同一句内相互冲突的线索，保留原句供作者判断。
  if(/(?:看见|见到|遇见|听见|认出|站着)[^。！？!?]{0,32}(?:下葬|去世|死去|遇难|身亡|失踪)|(?:下葬|去世|死去|遇难|身亡|失踪)[^。！？!?]{0,32}(?:现身|出现|站在|开口|回来|敲门|来电|发来)/u.test(quote)){
    return '疑似人物再现。请核对是否为回忆、影像或误认。';
  }
  if(/(?:本该|本应|明明|按理)[^。！？!?]{0,32}(?:却|竟|反而)/u.test(quote))return '预期与结果不符。前文是否已经交代原因？';
  return '';
}
export function dissect(input:ReferenceInput){
  const parts=typeof input==='string'?[{title:'',body:input}]:input;
  const clues=[
    {title:'角色意图',pattern:/打算|我要|心想|必须|为了|想要|发誓|决心|决定|一定要|目的|只想/},
    {title:'矛盾与阻力',pattern:/可是|但是|却|拒绝|没想到|无法|不能|反对|威胁|拦住|只好|偏偏|否则|不肯/},
    {title:'节拍与转折',pattern:/下一刻|就在|突然|忽然|竟然|原来|终于|直到|转身|此时|猛地|没等|片刻|只见/},
    {title:'代价与悬念',pattern:/赔|失去|付出|不见|代价|再也|换来|究竟|到底|谁|为什么|[？?]|不料/,suspense:true}
  ].map(item=>({...item,hits:[] as Evidence[],empty:item.suspense?'未见明显标志词，隐含悬念请结合章末判断。':'未见明显标志词'}));
  const numbered:string[]=[];
  let size=0,first=0,third=0,talks=0,spoken=0,opening='',end='';
  for(const {title,body} of parts){
    size+=countChars(body);
    first+=body.match(/[我咱]/gu)?.length??0;
    third+=body.match(/[他她它]/gu)?.length??0;
    const speech=dialogues(body.replace(/\r\n?/g,'\n'));
    talks+=speech.length;spoken+=countChars(speech.join(''));
    let local=0;
    for(const line of body.split(/\r\n?|\n/)){
      const quote=line.trim();
      if(!quote)continue;
      local++;
      const para=numbered.length+1;
      numbered.push('['+para+'] '+quote);
      opening||=quote;end=quote;
      for(const clue of clues){
        if(clue.hits.length===5&&!clue.suspense)continue;
        const hint=clue.suspense?suspenseHint(quote):'';
        if(!hint&&!clue.pattern.test(quote))continue;
        const source=title?'（'+title+' · 章内第 '+local+' 段）':'';
        // 悬念取前四处和最后一处，避免漏掉结尾。
        clue.hits[Math.min(4,clue.hits.length)]={para,quote,hint,source};
      }
    }
  }
  return {size,lines:numbered.length,talks,talk:Math.round(spoken*100/Math.max(1,size)),opening,end,first,third,
    numbered:numbered.join('\n'),clues:clues.map(({title,hits,empty})=>({title,hits,empty}))};
}
export function analysisText(title:string,input:ReferenceInput,v=dissect(input)){
  return ['## '+title,'正文 '+v.size+' 字 · '+v.lines+' 段 · 直接引语约 '+v.talk+'% · 第一人称字词 '+v.first+' 次 · 第三人称 '+v.third+' 次',
    '开头　'+v.opening.slice(0,200),...v.clues.map(x=>x.title+'\n'+(x.hits.map(h=>'第 '+h.para+' 段'+h.source+'　'+h.quote.slice(0,160)+(h.hint?'\n提示　'+h.hint:'')).join('\n')||x.empty)),
    '结尾　'+v.end.slice(-200)].join('\n\n');
}

