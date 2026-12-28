export type Design='blue'|'sage'|'red'|'cream';
export const palettes={
  blue:['雾蓝 · 悬疑','#102e42','#4d8290','#ffeaca','#eaa969'],
  sage:['青竹 · 古意','#224c46','#97ae87','#fff7d9','#f4ae62'],
  red:['朱砂 · 戏剧','#681d2a','#b75740','#fff0d6','#efb454'],
  cream:['纸白 · 日常','#ece1c3','#c9ad8c','#312f2d','#bc523e']
} as const;
export type Candidate={id:string;title:string;intro:string;votes:number;notes:string;style?:Design;prompt:string;art:string[]};
export type Picture={id:string;name:string;src:string;seq:number;caption:string};
export type PackState={angle:string;sample:string;author:string;tags:string;style:Design;ideas:Candidate[];gallery:Picture[];review:string};
export const initialPack:PackState={angle:'',sample:'',author:'',tags:'',ideas:[],gallery:[],style:'blue',review:''};

const xml=(v:string)=>v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
function lines(v:string,max:number){
  const all=Array.from(v);
  return Array.from({length:Math.ceil(all.length/max)},(_,i)=>all.slice(i*max,(i+1)*max).join(''));
}
export function jacket(idea:Candidate,state:PackState){
  const [,_base,_mid,ink,gold]=palettes[idea.style||state.style];
  const title=idea.title.trim()||'未命名作品';
  const count=Array.from(title).length;
  const perLine=count<7?6:count<=10?Math.ceil(count/2):Math.max(6,Math.ceil(Math.sqrt(count*1.4)));
  const rows=lines(title,perLine),size=Math.min(152,868/perLine,720/rows.length);
  const images=idea.art.map(id=>state.gallery.find(p=>p.id===id)?.src)
    .filter((x):x is string=>!!x&&/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(x)).slice(0,3);
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="1024" height="1536" viewBox="0 0 1024 1536">
<title>${xml(title)}</title><defs>
<linearGradient id="sky" x2="0.22" y2="1"><stop stop-color="${_base}"/><stop offset="1" stop-color="${_mid}"/></linearGradient>
<linearGradient id="light" x2="0" y2="1"><stop stop-color="${_base}" stop-opacity=".78"/><stop offset=".75" stop-color="${_base}" stop-opacity=".24"/><stop offset="1" stop-color="${_base}" stop-opacity=".80"/></linearGradient></defs>
<rect width="1024" height="1536" fill="url(#sky)"/>
${images.length?images.map((src,i)=>`<image xlink:href="${src}" preserveAspectRatio="xMidYMid slice" width="1024" height="${1536/images.length}" x="0" y="${i*1536/images.length}"/>`).join('')+'<rect width="1024" height="1536" fill="url(#light)"/>':
  `<circle cx="716" cy="967" r="121" fill="${gold}"/>
<path d="M0 1230L109 1082L198 1096L405 938L848 1152L1024 1095V1536H0Z" fill="${_base}" opacity=".46"/>
<path d="M0 1149L249 1237L415 1154L632 1190L909 994L1024 1025V1536H0Z" fill="${_base}" opacity=".77"/>
<path d="M0 1320Q300 1180 520 1260T1024 1150V1536H0Z" fill="${_base}"/>
${Array.from({length:10},(_,n)=>`<path d="M68 ${830+16*n} Q315 ${980+14*n} 496 ${817+10*n} T956 ${825+11*n}" fill="none" stroke="${ink}" opacity=".24" stroke-width="1.3"/>`).join('')}`}
<rect x="39" y="39" width="946" height="1458" fill="none" stroke="${ink}" stroke-opacity=".65" stroke-width="2"/>
<g fill="${ink}" text-anchor="middle" font-family="Songti SC, STSong, Noto Serif CJK SC, serif">
<text x="512" y="153" font-size="26" letter-spacing="8">${xml(Array.from(state.tags||'长篇小说').slice(0,19).join(''))}</text>
<path d="M456 211h112" stroke="${gold}" stroke-width="5"/>
${rows.map((line,i)=>`<text x="512" y="${320+size*(i+0.8)*1.14}" font-size="${size}" font-weight="700">${xml(line)}</text>`).join('')}
<text x="512" y="1400" font-size="39" letter-spacing="5">${xml(Array.from(state.author.trim()).slice(0,17).join(''))}${state.author.trim()?' 著':''}</text></g></svg>`;
}
export function brief(idea:Candidate,state:PackState){
  return ['《'+idea.title+'》',state.author&&state.author+' 著',state.tags,idea.intro,state.angle&&'核心卖点\n'+state.angle].filter(Boolean).join('\n\n');
}
export function titlePairs(raw:string){
  return raw.split(/\n+/).map(x=>x.trim().replace(/^(?:[-*#\s]+|\d+[、.．)）]\s*)/,''))
    .filter(Boolean).map(line=>{const [name,...rest]=line.split(/[|｜]/);return {title:name!.replace(/[《》*]/g,'').trim(),intro:rest.join('｜').trim()};})
    .filter(row=>row.title&&row.title.length<=350).slice(0,18);
}
