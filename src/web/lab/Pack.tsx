import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {strToU8,zipSync} from 'fflate';
import {ImagePlus,ArrowRight,Check,Download,Plus} from 'lucide-react';
import {initialPack,jacket,brief,palettes,titlePairs,type Candidate,type Design,type PackState,type Picture} from '../../shared/packaging';
import {safeName,type LabBook} from '../../shared/lab';
import {apiFetch} from '../api/client';
import {useUiStore} from '../store/ui';
import {message,Modal,post,uid} from '../studio/common';
import {Clipboard,download,labUrl,SaveState,TaskButton,useFile,useNotebook,type LabProps} from './kit';
import {MediaSettings,pictureData,useMedia} from './Media';
import {Transfer} from './Transfer';

const fonts=Object.keys(palettes) as Design[];
const uri=(s:string)=>'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(s);
function previewSvg(idea:Candidate,p:PackState){
  return <img className="book-jacket" alt={(idea.title||'候选')+'的封面预览'} src={uri(jacket(idea,p))}/>;
}
async function png(svg:string){
  const img=new Image();img.src=uri(svg);await img.decode();
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=1536;
  canvas.getContext('2d')!.drawImage(img,0,0);
  return new Promise<Blob>((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(new Error('无法生成 PNG，请导出 SVG。')),'image/png'));
}
async function bundle(item:Candidate,p:PackState){
  const svg=jacket(item,p);
  const files:Record<string,Uint8Array>={'作品资料.txt':strToU8(brief(item,p)),'封面.svg':strToU8(svg),'封面.png':new Uint8Array(await (await png(svg)).arrayBuffer())};
  const index:string[]=[];
  for(const [i,x] of p.gallery.entries()){
    if(!x.seq&&!item.art.includes(x.id))continue;
    const name=(x.seq?'第'+x.seq+'章':'封面原图')+'-'+(i+1)+'-'+safeName(x.name)+'.jpg';
    index.push(name+'\n'+x.caption);files['插图/'+name]=Uint8Array.from(atob(x.src.split(',')[1]!),c=>c.charCodeAt(0));
  }
  if(index.length)files['插图/图片说明.txt']=strToU8(index.join('\n\n'));
  download(safeName(item.title)+'-包装.zip',zipSync(files,{level:1}),'application/zip');
}
export function Pack({bookId,data,seed,seq}:LabProps){
  const qc=useQueryClient(),toast=useUiStore(s=>s.pushToast),attempt=useFile();
  const info=useQuery({queryKey:['lab-info',bookId],enabled:bookId!=='global',staleTime:0,queryFn:()=>apiFetch<LabBook>(labUrl(bookId,'info'))});
  const doc=useNotebook<PackState>(bookId,'packaging',initialPack),p=doc.value;
  const [page,go]=useState(0),[id,choose]=useState(''),[names,input]=useState(''),[confirm,setConfirm]=useState(false);
  const [voting,vote]=useState<string[]>([]),[busy,start]=useState(false);
  const item=p.ideas.find(x=>x.id===id)??p.ideas[0];
  function patch(changes:Partial<PackState>){doc.set(prev=>({...prev,...changes}));}
  function change(id:string,changes:Partial<Candidate>){
    doc.set(prev=>({...prev,ideas:prev.ideas.map(x=>x.id===id?{...x,...changes}:x)}));
  }
  function add(rows:{title:string;intro:string}[]){
    const list=rows.map(x=>({...x,id:uid(),prompt:'',art:[],notes:'',votes:0}));
    if(!list.length){toast('请按每行一个书名填写。','info');return;}
    doc.set(prev=>({...prev,ideas:[...list,...prev.ideas]}));choose(list[0]!.id);input('');
  }
  function pair(){
    const a=Math.floor(Math.random()*p.ideas.length),b=(a+1+Math.floor(Math.random()*(p.ideas.length-1)))%p.ideas.length;
    vote([p.ideas[a]!.id,p.ideas[b]!.id]);
  }
  async function apply(){
    if(!info.data||!item||busy)return;
    start(true);
    try{
      await post(labUrl(bookId,'metadata'),{previous:info.data.title,oldSynopsis:info.data.synopsis,title:item.title,synopsis:item.intro});
      setConfirm(false);toast('书架书名和简介已更新。章节与故事记忆保持原样。','ok');
      await qc.invalidateQueries();
    }catch(e){toast(message(e),'error');}finally{start(false);}
  }
  const options=fonts.map(f=><option key={f} value={f}>{palettes[f][0]}</option>);
  if(!doc.ready)return <SaveState doc={doc}/>;
  return <>
    <div className="nk-row between"><div className="nk-tabs">{['书名与简介','并排书测','封面与插图','交付'].map((t,i)=>
      <button key={t} disabled={i!==0&&!item} aria-pressed={page===i} onClick={()=>go(i)}>{i+1}　{t}</button>)}</div>
      <SaveState doc={doc}/></div>
    {page===0&&<div className="lab-split">
      <div className="nk-box">
        <div className="nk-row between"><h2>这本书吸引谁</h2>{seed&&<button onClick={()=>patch({angle:seed})}>带入选题</button>}</div>
        <textarea placeholder="主角是谁，为什么非做这件事不可？" aria-label="核心卖点" rows={4} value={p.angle}
          onChange={e=>patch({angle:e.target.value})}/>
        <div className="nk-fields"><label>署名<input value={p.author} onChange={e=>patch({author:e.target.value})}/></label>
          <label>频道 / 标签<input placeholder="悬疑　都市" value={p.tags} onChange={e=>patch({tags:e.target.value})}/></label></div>
        <label>对标作品与差异<textarea rows={2} value={p.sample} placeholder="希望保留什么阅读期待，避开什么相似点？"
          onChange={e=>patch({sample:e.target.value})}/></label>
        <label>手动添加候选<textarea rows={4} value={names} onChange={e=>input(e.target.value)} placeholder={'一行一个书名，可附简介\n雾港来信｜每次退信，邮差就会忘掉一个人。'}/></label>
        <div className="nk-row"><button className="ink" disabled={!names.trim()} onClick={()=>add(titlePairs(names))}><Plus size={15}/>加入候选</button>
          {info.data&&<button onClick={()=>add([{title:info.data.title,intro:info.data.synopsis}])}>带入原书名和简介</button>}
          <TaskButton bookId={bookId} label="拟 5 组书名简介" title="书名与简介候选" disabled={!p.angle.trim()&&!names.trim()} role="planner"
            prompt={'拟五个差异明显的中文书名与对应简介。逐行输出，严格使用 书名｜简介。不得解释。\n卖点：'+p.angle+'\n标签：'+p.tags+'\n对标：'+p.sample+'\n已有构思：'+names}
            onResult={raw=>input(raw)}/></div>
        <small>一次可加入 18 组。AI 结果先放在输入框中，检查后再加入。</small>
      </div>
      <div className="nk-stack">
        <div className="nk-row between"><h2>备选方案 · {p.ideas.length}</h2><button disabled={!item} onClick={()=>go(1)}>去书测 <ArrowRight size={14}/></button></div>
        {!item&&<div className="nk-box lab-empty">添加书名后，在这里修改每一版简介。</div>}
        {p.ideas.map(x=><section key={x.id} className={'nk-box '+(item?.id===x.id?'lab-selected':'')}>
          <div className="nk-row between"><input aria-label="候选书名" maxLength={350} style={{flex:1}} value={x.title} onChange={e=>change(x.id,{title:e.target.value})}/>
            <small>{Array.from(x.title).length} 字</small></div>
          <textarea rows={4} aria-label="候选简介" placeholder="这版书名下的简介" maxLength={10000} value={x.intro} onChange={e=>change(x.id,{intro:e.target.value})}/>
          <div className="nk-row between">
            <TaskButton bookId={bookId} title="简介候选" label="拟简介" prompt={'为《'+x.title+'》写一版能兑现书名悬念的简介，不泄露结局。只输出简介。\n'+p.angle+'\n'+x.intro}
              onResult={text=>change(x.id,{intro:text})}/>
            <button className="flat danger" onClick={()=>{if(window.confirm('移除此候选及其投票？图片会保留。'))patch({ideas:p.ideas.filter(row=>row.id!==x.id)});}}>移除</button>
            <button onClick={()=>{choose(x.id);go(2);}}>配置封面</button></div>
        </section>)}
      </div>
    </div>}
    {page>0&&item&&<>
      <div className="nk-row between">
        <div className="nk-row"><label>当前方案　<select value={item.id} onChange={e=>choose(e.target.value)}>{p.ideas.map((x,i)=>
          <option key={x.id} value={x.id}>{i+1} · {x.title||'未命名'}</option>)}</select></label>
          <label>统一画风　<select value={p.style} onChange={e=>patch({style:e.target.value as Design})}>{options}</select></label></div>
        <small>各方案可单独覆盖统一画风。修改只保存在包装区。</small>
      </div>
      {page===1&&<>
        <div className="nk-row between"><small>同屏比较，也可让读者在本机匿名二选一。只统计手动选择，不能推算点击率。</small>
          <div className="nk-row"><button disabled={p.ideas.length<2} onClick={pair}>随机盲选两版</button>
            <TaskButton bookId={bookId} label="模拟读者比较" role="reader" title="书名测试 · 模拟读者"
              prompt={'作为目标读者，逐组说清承诺、记忆点、误读和简介能否兑现。不要预估点击率。\n'+p.tags+'\n对标：'+p.sample+'\n'+p.ideas.map(x=>brief(x,p)).join('\n\n---\n\n')}
              onResult={review=>patch({review})}/></div></div>
        <div className="nk-grid">{p.ideas.map(x=><div key={x.id} className={'nk-box '+(x.id===item.id?'lab-selected':'')}>
          {previewSvg(x,p)}<h2>{x.title}</h2><p className="lab-text">{x.intro}</p>
          <small>{x.votes} 票 · 书名 {Array.from(x.title).length} 字 · 简介 {Array.from(x.intro).length} 字</small>
          <textarea aria-label="试读反馈" rows={2} value={x.notes} placeholder="记录读者原话或自己的判断" onChange={e=>change(x.id,{notes:e.target.value})}/>
          <button onClick={()=>{choose(x.id);go(2);}}>用这版做封面</button>
        </div>)}</div>{p.review&&<div className="nk-box"><h3>模拟读者意见</h3><p className="lab-text">{p.review}</p></div>}
      </>}
      {page===2&&<Art {...{item,seq,bookId,rows:data.rows,p,options,patch,change}}/>}
      {page===3&&<section className="lab-split"><div className="nk-box">{previewSvg(item,p)}<p className="lab-text">{brief(item,p)}</p></div>
        <div className="nk-box">
          <h2>交付这版</h2><small>打包书名、简介、卖点、署名、标签、封面和已标章节的插图，不包含试读记录或正文。</small>
          <div className="nk-row"><button className="ink" disabled={!item.title.trim()} onClick={()=>void attempt(()=>bundle(item,p))}><Download size={15}/>导出包装 ZIP</button>
            <Clipboard text={brief(item,p)}/><Transfer title={item.title} body={brief(item,p)} bookId={bookId} seq={seq}/></div>
          {info.data&&<><hr/><p>当前书架　《{info.data.title}》</p>
            <button disabled={!item.title.trim()} onClick={()=>setConfirm(true)}>预览书架变更</button></>}
          {info.error&&<div className="error">{message(info.error)}</div>}
        </div></section>}
    </>}
    {voting.length>0&&<Modal title="凭第一印象，你更想打开哪本？" close={()=>vote([])}>
      <div className="nk-body nk-grid">{voting.map(k=>{const x=p.ideas.find(v=>v.id===k)!;return <div key={k} className="nk-box">
        {previewSvg(x,p)}<h2>{x.title}</h2><p>{x.intro}</p><button className="ink" onClick={()=>{change(k,{votes:x.votes+1});vote([]);}}>我会打开这本</button>
      </div>;})}</div></Modal>}
    {confirm&&item&&<Modal title="确认修改书架资料" close={()=>setConfirm(false)} busy={busy}>
      <div className="nk-body nk-grid"><div className="nk-box"><h3>原书名　{info.data?.title}</h3><p className="lab-text">{info.data?.synopsis||'无简介'}</p></div>
        <div className="nk-box"><h3>新书名　{item.title}</h3><p className="lab-text">{item.intro||'将清空简介'}</p></div></div>
      <footer className="nk-row between"><small>只替换书名和简介。封面另行导出。</small><button className="ink" disabled={busy} onClick={()=>void apply()}>确认采用</button></footer>
    </Modal>}
  </>;
}

function Art({bookId,seq,rows,item,p,options,patch,change}:{
  bookId:string;seq:number;rows:LabProps['data']['rows'];item:Candidate;p:PackState;options:React.ReactNode;
  patch:(v:Partial<PackState>)=>void;change:(id:string,v:Partial<Candidate>)=>void;
}){
  const toast=useUiStore(s=>s.pushToast),attempt=useFile(),media=useMedia(bookId);
  const [target,locate]=useState(0),[mode,select]=useState('text'),[refs,reference]=useState<string[]>([]);
  const [controller,start]=useState<AbortController|null>(null),[pending,show]=useState(false);
  const busy=!!controller,chapter=rows.find(x=>x.seq===target);
  const design=item.style||p.style,update=(changes:Partial<Candidate>)=>change(item.id,changes);
  const add=(pics:Picture[])=>{
    if([...p.gallery,...pics].reduce((n,x)=>n+x.src.length,0)>21500000)throw new Error('本书图库已接近 22 MB，请先导出并清理不再需要的图片。');
    patch({gallery:[...pics,...p.gallery]});
    if(!target)update({art:pics.slice(0,3).map(x=>x.id)});
  };
  const prompt=[target?'横版章节插图':'竖版书封底图，上方留出书名区域','不带文字，'+palettes[design][0],item.prompt].join('。');
  const pictures=p.gallery.filter(x=>refs.includes(x.id));
  const send=async()=>{
    const ac=new AbortController();start(ac);
    try{
      const src=await media.send({kind:'image',size:target?'1536x1024':'1024x1536',pictures:mode==='text'?[]:pictures.map(x=>x.src),prompt},ac.signal);
      const jpg=await pictureData(src);
      try{add([{id:uid(),seq:target,name:item.title+'-配图',src:jpg,caption:prompt}]);}
      catch(e){download('本次配图.jpg',Uint8Array.from(atob(jpg.split(',')[1]!),c=>c.charCodeAt(0)),'image/jpeg');throw e;}
      toast('已加入本书图库。','ok');show(false);
    }catch(e){toast(ac.signal.aborted?'已停止等候，请核对媒体服务商用量。':message(e),'error');}
    finally{start(null);}
  };
  return <div className="lab-split">
    <div className="nk-stack">
      <div className="nk-box">
        <div className="nk-fields">
          <label>本方案画风<select value={item.style??''} onChange={e=>update({style:(e.target.value||undefined) as Design|undefined})}>
            <option value="">跟随统一画风</option>{options}</select></label>
          <label>图片用途<select value={target} onChange={e=>locate(+e.target.value)}>
            <option value={0}>书封底图</option>{rows.map(r=><option key={r.id} value={r.seq}>第 {r.seq} 章 · {r.title}</option>)}
            {!rows.length&&<option value={seq}>独立插图</option>}</select></label>
        </div>
        <label className="nk-row"><ImagePlus size={17}/>导入本地图片<input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={e=>{
          const files=Array.from(e.target.files??[]);e.target.value='';
          if(!files.length)return;
          void attempt(async()=>{const list:Picture[]=[];
            for(const file of files)list.push({id:uid(),seq:target,name:file.name,src:await pictureData(file),caption:''});
            add(list);
          });
        }}/></label>
        <small>单张最多 15 MB。图库保留最长边 1800 像素的 JPEG 副本。选 1 至 3 张底图可直接在本地拼版。</small>
        <label>画面描述<textarea rows={4} value={item.prompt} onChange={e=>update({prompt:e.target.value})} placeholder="人物、动作、环境、光线，需要留白的位置…"/></label>
        <div className="nk-row">
          {chapter&&<button onClick={()=>update({prompt:[item.prompt,chapter.beat||chapter.body.slice(0,500)].filter(Boolean).join('\n')})}>带入本章节拍或开场</button>}
          <TaskButton bookId={bookId} title="画面构思" label="从简介拟画面" prompt={'给出一份简洁的'+(target?'章节插图':'小说封面')+'构图描述。只写可见细节。\n'+brief(item,p)+'\n'+item.prompt}
            onResult={prompt=>update({prompt})}/>
        </div>
        <MediaSettings media={media} kinds={['image']} disabled={busy}/>
        <div className="nk-row">
          <select aria-label="绘图模式" value={mode} onChange={e=>select(e.target.value)}>
            <option value="text">文生图</option><option value="ref">图生图</option><option value="mix">多图合成</option></select>
          {mode!=='text'&&<small>图库参考图 {pictures.length} / {mode==='mix'?3:1}</small>}
          <button disabled={!media.selected('image')||!item.prompt.trim()||busy||(mode==='ref'&&pictures.length!==1)||(mode==='mix'&&pictures.length<2)}
            onClick={()=>show(true)}>预览绘图请求</button>
        </div>
      </div>
      <h3>本书图库 · {p.gallery.length}</h3>
      {p.gallery.map(x=><article key={x.id} className="nk-box">
        <div className="nk-row">
          <img alt={x.name} src={x.src} className="lab-thumb"/>
          <div className="nk-stack" style={{flex:1}}>
            <b>{x.seq?(rows.length?'第 '+x.seq+' 章插图':'独立插图'):'底图'} · {x.name}</b>
            <div className="nk-row">
              <button aria-pressed={item.art.includes(x.id)} disabled={item.art.length>=3&&!item.art.includes(x.id)}
                onClick={()=>update({art:item.art.includes(x.id)?item.art.filter(v=>v!==x.id):[...item.art,x.id]})}>{item.art.includes(x.id)?'底图 '+(item.art.indexOf(x.id)+1):'拼入封面'}</button>
              {mode!=='text'&&<button aria-pressed={refs.includes(x.id)} disabled={pictures.length>=3&&!refs.includes(x.id)}
                onClick={()=>reference(refs.includes(x.id)?refs.filter(v=>v!==x.id):mode==='ref'?[x.id]:[...refs,x.id])}>设为参考</button>}
              <button onClick={()=>download(safeName(x.name)+'.jpg',Uint8Array.from(atob(x.src.split(',')[1]!),c=>c.charCodeAt(0)),'image/jpeg')}>下载</button>
              <button className="flat danger" onClick={()=>{if(window.confirm('从本书图库移除，并解除所有候选封面的关联？')){
                patch({gallery:p.gallery.filter(v=>v.id!==x.id),ideas:p.ideas.map(v=>({...v,art:v.art.filter(id=>id!==x.id)}))});reference(refs.filter(id=>id!==x.id));
              }}}>移除</button>
            </div>
          </div>
        </div>
        <input placeholder="补充图片说明" value={x.caption} onChange={e=>patch({gallery:p.gallery.map(v=>v.id===x.id?{...v,caption:e.target.value}:v)})}/>
      </article>)}
    </div>
    <aside className="nk-box lab-preview-pane">
      <div className="nk-row between"><h2>封面预览</h2><small>1024 × 1536</small></div>
      {previewSvg(item,p)}
      <div className="nk-row"><button onClick={()=>download(safeName(item.title)+'.svg',jacket(item,p),'image/svg+xml')}>导出 SVG</button>
        <button className="ink" onClick={()=>void attempt(async()=>download(safeName(item.title)+'.png',await png(jacket(item,p))))}>导出 PNG</button>
        {!!item.art.length&&<button onClick={()=>update({art:[]})}>恢复几何底图</button>}</div>
    </aside>
    {pending&&<Modal title="确认绘图材料" close={()=>show(false)} busy={busy}>
      <div className="nk-body nk-stack"><p>{media.destination('image')}</p><p className="lab-text">{prompt}</p>
        {mode!=='text'&&<div className="nk-row">{pictures.map(x=><img key={x.id} className="lab-thumb" src={x.src} alt={x.name}/>)}</div>}
        <small>仅提交以上材料，请确认图片使用权。生成一张，按服务商价格计费，未预估金额。</small></div>
      <footer className="nk-row between">{busy?<button onClick={()=>controller.abort()}>停止等候</button>:
        <><button onClick={()=>show(false)}>取消</button><button className="ink" onClick={()=>void send()}><Check size={15}/>确认发送并生成</button></>}</footer>
    </Modal>}
  </div>;
}

