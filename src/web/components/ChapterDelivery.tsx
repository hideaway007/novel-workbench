type Draft = {id:string;kind:string;body:string;metaJson?:string;parentId?:string|null};

// 按所选稿的真实来源追溯，不能把另一稿的核对结果放在当前正文上。
export function selectedDraftForReview(revisions:Draft[],id?:string) {
  if(!id)return;
  const index=new Map(revisions.map(r=>[r.id,r]));
  const seen=new Set<string>();
  let r=index.get(id);
  while(r && !seen.has(r.id)){
    if(r.kind==='draft')return r;
    seen.add(r.id);
    r=r.parentId?index.get(r.parentId):undefined;
  }
}
type Entry = {scene:number;goal:string;status:'met'|'missing'|'uncertain';quotes:string[];reason:string};
type Note = {items: Entry[];note:string;changes:Array<{scene:number;before:string;after:string}>};

export function DeliveryPlan({scenes,warnings=[],edits,change,disabled}:{
  scenes:Array<{idx:number;delivery?:string;turn:string}>;
  warnings?:string[];
  edits?:Record<number,string>;
  change?:(idx:number,value:string)=>void;
  disabled?:boolean;
}) {
  if(!scenes.some(scene=>scene.delivery))return null;
  return <div className="mt-3 space-y-1 text-[12.5px] leading-relaxed">
    {[...new Set(warnings)].map(message=><p key={message} style={{color:'var(--warning, #91541c)'}}>{message}</p>)}
    <details>
      <summary className="cursor-pointer font-medium" style={{color:'var(--accent)'}}>逐场看点 · {scenes.length} 场{change?' · 可修改':''}</summary>
      {change && <p className="my-2">告诉写手读者必须看见的动作或证据。选定时生效，别填还不能揭晓的秘密。</p>}
      <ol className="mt-1.5 space-y-1.5" style={{color:'var(--text-secondary)'}}>
        {scenes.map(sc=><li key={sc.idx}><strong>第 {sc.idx} 场　</strong>{!change ? (sc.delivery || sc.turn) :
          <textarea rows={4} aria-label={'第 '+sc.idx+' 场必须写到'} disabled={disabled}
            className="mt-1 block w-full resize-y rounded-md border p-2 leading-relaxed"
            style={{borderColor:'var(--border-strong)',background:'var(--bg-elevated)'}}
            value={edits?.[sc.idx]??sc.delivery??sc.turn} onChange={e=>change(sc.idx,e.target.value)}/>}</li>)}
      </ol>
      {change && edits && <button type="button" disabled={disabled} className="mt-2 underline"
        onClick={()=>scenes.forEach(sc=>change(sc.idx,sc.delivery||sc.turn))}>还原这份细纲的看点</button>}
      <p className="mt-2" style={{color:'var(--text-muted)'}}>生成时会再用模型核对原句。启用自动修补后，缺失的情节可在交稿前局部补写一次，计入本书用量。</p>
    </details>
  </div>;
}

export function ChapterDelivery({draft,body}:{draft?:Draft;body:string}) {
  if (!draft?.metaJson) return null;
  let report:Note|undefined;
  try {report=JSON.parse(draft.metaJson)?.delivery;} catch {return null;}
  if(!report || !Array.isArray(report.items) || !Array.isArray(report.changes))return null;
  const stale=draft.body!==body;
  const met=report.items.filter(i=>i.status==='met').length;
  const missing=report.items.length-met;
  const warn=stale || missing>0 || !report.items.length;
  return <details className="mx-auto w-full max-w-[46rem] rounded-lg border px-3.5 py-2.5 text-[13px] leading-relaxed"
      style={{borderColor:'var(--border)',color:'var(--text-secondary)'}}>
    <summary className="cursor-pointer font-medium" style={{color:warn?'var(--text-primary)':'var(--accent)'}}>
      {stale?'起草时的情节核对 · 正文已变更':!report.items.length?'情节核对未完成':
        '情节核对 · '+met+'/'+report.items.length+' 场有原文依据'+(missing?' · '+missing+' 场待看':'')}
      {report.changes.length>0 && ' · 补笔 '+report.changes.length+' 处'}
    </summary>
    {stale && <p className="mt-2">下列引文只对应起草版本，不代表当前正文。</p>}
    {report.note && <p className="mt-2" style={{color:'var(--text-muted)'}}>{report.note}</p>}
    {report.items.map(item=><div key={item.scene} className="mt-2 space-y-1 border-t pt-2" style={{borderColor:'var(--border)'}}>
      <p><strong>第 {item.scene} 场 · {item.status==='met'?'已写到':item.status==='missing'?'有缺口':'待判断'}　</strong>{item.goal}</p>
      {item.quotes.map((q,i)=><blockquote key={i} className="border-l-2 pl-2.5" style={{borderColor:'var(--accent)',color:'var(--text-primary)'}}>{q}</blockquote>)}
      {!!item.reason && <p style={{color:'var(--text-muted)'}}>{item.reason}</p>}
    </div>)}
    {report.changes.map(change=><div key={change.scene} className="mt-2 border-t pt-2" style={{borderColor:'var(--border)'}}>
      <p>第 {change.scene} 场 · 补笔前</p><p>{change.before}</p>
      <p style={{color:'var(--accent)'}}>补笔后</p><p>{change.after}</p>
    </div>)}
  </details>;
}
