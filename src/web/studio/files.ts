import { strToU8, unzipSync, zipSync } from 'fflate';
import { normalizeBody } from '../../shared/text';
import { handoffHeading, isChapterHeading } from '../../shared/chapter-headings';
import type { ChapterInput, ChapterRow } from '../../shared/studio';

export const uploadLimit=20*1024*1024;
const xmlLimit=65*1024*1024;
const numbered=/^(?:#{1,6}\s+|\d{1,5}[.、)）]\s*).{1,110}$/;
export function splitChapters(text:string,mode:'auto'|'single'|'numbered'='auto',fallback='未命名章节'):ChapterInput[]{
  const raw=text.replace(/\r\n?/g,'\n').replace(/^\uFEFF/,'').trim();
  if(!raw)return [];
  if(mode==='single')return [{title:fallback,body:raw}];
  const result:ChapterInput[]=[];
  let title='',lines:string[]=[];
  const end=()=>{
    const body=lines.join('\n').trim();
    if(title||body)result.push({title:title||(!result.length?'卷首文字':fallback),body});
    lines=[];
  };
  for(const line of raw.split('\n')){
    const label=line.trim();
    const exported=handoffHeading.exec(label);
    if(exported){
      end();
      title=exported[2]?.trim()||exported[1]!;
    }else if(isChapterHeading(label)||(label.length<=145&&mode==='numbered'&&numbered.test(label))){
      end();
      title=label.replace(/^#{1,6}\s*/,'').replace(/^(?:第\s*[0-9０-９零一二三四五六七八九十百千万两〇廿卅壹贰叁肆伍陆柒捌玖拾]+\s*[章回节话集幕篇]|Chapter\s+[0-9ivxlcdm]+\b)\s*[：:、·—\-]?\s*/iu,'').trim()||label;
    }else lines.push(line);
  }
  end();
  if(!title&&result[0])result[0].title=fallback;
  return result;
}
export function decodeText(data:Uint8Array,encoding='auto'){
  if(encoding!=='auto')return new TextDecoder(encoding).decode(data);
  if(data[0]===0xff&&data[1]===0xfe)return new TextDecoder('utf-16le').decode(data);
  if(data[0]===0xfe&&data[1]===0xff)return new TextDecoder('utf-16be').decode(data);
  try{return new TextDecoder('utf-8',{fatal:true}).decode(data);}
  catch{return new TextDecoder('gb18030').decode(data);}
}
export function readWord(data:Uint8Array){
  let entry:Uint8Array|undefined;
  try{
    let seen=false;
    entry=unzipSync(data,{filter:f=>{
      if(f.name!=='word/document.xml')return false;
      if(seen||f.originalSize>xmlLimit)throw new Error();
      seen=true;return true;
    }})['word/document.xml'];
  }catch{throw new Error('无法读取 Word 文件，请确保是未加密的 DOCX，且正文解压后小于 65 MB。');}
  if(!entry||entry.length>xmlLimit)throw new Error('DOCX 中未找到可读取的正文。');
  const xml=decodeText(entry);
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw new Error('文档包含外部定义，请先另存为普通 DOCX。');
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  if(doc.getElementsByTagName('parsererror').length)throw new Error('文档格式异常，请将其另存为 DOCX 或 TXT。');
  const text:string[]=[];
  for(const para of Array.from(doc.getElementsByTagNameNS('*','p'))){
    if(para.closest('del'))continue;
    let line='';
    for(const node of Array.from(para.getElementsByTagNameNS('*','*'))){
      if(node.localName==='t')line+=node.textContent??'';
      if(node.localName==='br'||node.localName==='cr')line+='\n';
      if(node.localName==='tab')line+='\t';
    }
    if(!line.trim())continue;
    const style=para.getElementsByTagNameNS('*','pStyle')[0]?.getAttributeNS(para.namespaceURI,'val')??'';
    if(/^(?:Heading1|标题1|1)$/i.test(style)&&line.length<=120&&!isChapterHeading(line.trim()))
      line='第'+(text.length+1)+'章 '+line;
    text.push(line);
  }
  if(!text.length)throw new Error('没有提取到文字。图片扫描件需要先转为文本。');
  return text.join('\n');
}
const escapeXML=(s:string)=>s.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\uFFFE\uFFFF]/gu,'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
export type Section={title:string;text:string};
const xmlHead='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const w='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const rel='http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const pack='http://schemas.openxmlformats.org/package/2006/relationships';
export function toWord(sections:Section[],indent=true){
  const parts:string[]=[];
  for(const [i,section] of sections.entries()){
    if(section.title)parts.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/>${i?'<w:pageBreakBefore/>':''}</w:pPr><w:r><w:t xml:space="preserve">${escapeXML(section.title)}</w:t></w:r></w:p>`);
    for(const line of section.text.split('\n')){
      parts.push(`<w:p><w:pPr><w:spacing w:after="100" w:line="390" w:lineRule="auto"/>${indent?'<w:ind w:firstLineChars="200"/>':''}</w:pPr><w:r><w:t xml:space="preserve">${escapeXML(line)}</w:t></w:r></w:p>`);
    }
  }
  const entry=(xml:string)=>strToU8(xmlHead+xml);
  const content='application/vnd.openxmlformats-officedocument.wordprocessingml.';
  return zipSync({
    '[Content_Types].xml':entry(`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${content}document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${content}styles+xml"/></Types>`),
    '_rels/.rels':entry(`<Relationships xmlns="${pack}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="word/document.xml"/></Relationships>`),
    'word/_rels/document.xml.rels':entry(`<Relationships xmlns="${pack}"><Relationship Id="rId1" Type="${rel}/styles" Target="styles.xml"/></Relationships>`),
    'word/styles.xml':entry(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="360"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:rFonts w:eastAsia="黑体"/><w:b/><w:sz w:val="34"/></w:rPr></w:style></w:styles>`),
    'word/document.xml':entry(`<w:document xmlns:w="${w}"><w:body>${parts.join('')}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`),
  },{level:4});
}
export function saveFile(name:string,sections:Section[],type:'txt'|'md'|'docx',indent:boolean){
  if(!sections.length)throw new Error('当前范围没有可导出的内容。');
  const blob=type==='docx'?new Blob([new Uint8Array(toWord(sections,indent))],{type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document'}):
    new Blob([type==='txt'?'\uFEFF':'',sections.map(s=>
      (s.title?(type==='md'?'## ':'')+s.title+'\n\n':'')+
      s.text.split('\n').map(t=>indent?'　　'+t:t).join(type==='md'?'\n\n':'\n')).join('\n\n')],{type:'text/plain;charset=utf-8'});
  const a=document.createElement('a');
  a.href=URL.createObjectURL(blob);
  a.download=name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').slice(0,165)+'.'+type;
  document.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(a.href),60000);
}

// 小段文字指纹只用于提示相似，不替作者合并或删除。
export function duplicateHints(incoming:ChapterInput[],existing:ChapterRow[]){
  const labels=new Map<string,string>(),buckets=new Map<string,string[]>(),exact=new Map<string,string>();
  const add=(item:ChapterInput,name:string)=>{
    const label=item.title.trim().toLowerCase(),text=normalizeBody(item.body).replace(/[\s\p{P}]/gu,'');
    const matches:string[]=[];
    if(label&&labels.has(label))matches.push('重名 · '+labels.get(label));
    if(label&&!labels.has(label))labels.set(label,name);
    if(!text)return matches;
    if(exact.has(text))matches.push('正文重复 · '+exact.get(text));
    else exact.set(text,name);
    const votes=new Map<string,number>();
    const samples=new Set([0,.16,.32,.5,.67,.82,1].map(f=>text.slice(Math.floor((text.length-8)*f),Math.floor((text.length-8)*f)+8)));
    if(text.length>=25)for(const k of samples){
      const refs=buckets.get(k)??[];
      for(const n of refs)votes.set(n,(votes.get(n)??0)+1);
      if(refs.length<8)refs.push(name);
      buckets.set(k,refs);
    }
    const similar=[...votes.entries()].find(([,votes])=>votes>=Math.min(3,samples.size));
    if(similar&&matches.length<2&&!matches.some(x=>x.startsWith('正文')))matches.push('正文相似 · '+similar[0]);
    return matches;
  };
  for(const r of existing)add(r,`原第 ${r.seq} 章`);
  return incoming.map((c,i)=>add(c,`文件第 ${i+1} 项`));
}

