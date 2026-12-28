import { useQuery } from '@tanstack/react-query';
import { Download, BarChart3, ChevronLeft, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { assistLabels, costLabel, type AssistMode } from '../../shared/writing-assist';
import { apiFetch } from '../api/client';
import { useUiStore } from '../store/ui';

type Chapter = { id:string; seq:number; title:string; status:string };
export function ExportPanel({ bookId, chapters }: { bookId:string; chapters:Chapter[] }) {
  const toast = useUiStore(s=>s.pushToast);
  const [first,setFirst]=useState('');
  const [last,setLast]=useState('');
  const [indent,setIndent]=useState(false);
  const [busy,setBusy]=useState(false);
  const ordered = [...chapters].sort((a,b)=>a.seq-b.seq);
  const low=ordered[0]?.seq??1,high=ordered.at(-1)?.seq??1;
  const from=first?Number(first):low, to=last?Number(last):high;
  const valid=Number.isInteger(from)&&Number.isInteger(to)&&from>=low&&to<=high&&from<=to;
  const range=valid?ordered.filter(c=>c.seq>=from&&c.seq<=to):[];
  const good=range.filter(c=>c.status==='committed'), skipped=range.filter(c=>c.status!=='committed');
  async function download(format:'txt'|'md',titles:boolean) {
    if (!good.length || busy) return;
    setBusy(true);
    try {
      if (window.__WORKBENCH_STANDALONE_EXPORT__) {
        window.__WORKBENCH_STANDALONE_EXPORT__(bookId,format,titles,{from,to,indent});
      } else {
        const query=new URLSearchParams({format,titles:titles?'1':'0',indent:indent?'1':'0',from:String(from),to:String(to)});
        const res=await fetch(`/api/books/${encodeURIComponent(bookId)}/export?${query}`);
        if(!res.ok) throw new Error((await res.json()).error?.message??'导出未完成');
        const match=res.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''(.+)$/i);
        const a=document.createElement('a');
        a.download=match?decodeURIComponent(match[1]!):`第${from}至${to}章.${format}`;
        a.href=URL.createObjectURL(await res.blob());
        document.body.appendChild(a);a.click();a.remove();
        setTimeout(()=>URL.revokeObjectURL(a.href),30000);
      }
      toast(`已开始导出 ${good.length} 章定稿`,'ok');
    } catch(e){toast(e instanceof Error?e.message:'下载失败','error');}
    finally {setBusy(false);}
  }
  return <section className="nw-tools">
    <div className="wa-row spread"><h2>导出正文</h2><span className="wa-quiet">仅包含已入库定稿</span></div>
    <div className="wa-row">
      <label>从第 <input type="number" min={low} max={high} placeholder={String(low)} value={first} aria-label="起始章" onChange={e=>setFirst(e.target.value)}/> 章</label>
      <label>到第 <input type="number" min={low} max={high} placeholder={String(high)} value={last} aria-label="结束章" onChange={e=>setLast(e.target.value)}/> 章</label>
      <button onClick={()=>{setFirst('');setLast('');}}>全书</button>
      <button onClick={()=>{const done=ordered.filter(c=>c.status==='committed').slice(-10);setFirst(String(done[0]?.seq??low));setLast(String(done.at(-1)?.seq??high));}}>最近 10 章定稿</button>
      <label><input type="checkbox" checked={indent} onChange={e=>setIndent(e.target.checked)}/> 首行缩进</label>
    </div>
    {!valid?<p className="wa-warn">请输入第 {low} 至 {high} 章内的有效范围，起始章不能大于结束章。</p>:
      <details className="wa-block"><summary>第 {from}–{to} 章　可导出 {good.length} 章{skipped.length>0&&` · 跳过 ${skipped.length} 章未入库稿件`}</summary>
        <div className="wa-list">{range.map(c=><div key={c.id} className="wa-row spread">
          <span>第 {c.seq} 章　{c.title}</span>{c.status==='committed'?<small>已入库</small>:<small className="wa-warn">跳过 · 尚未入库</small>}
        </div>)}</div>
      </details>}
    {!good.length&&valid&&<p className="wa-quiet">当前范围没有可导出的定稿，请先完成章节入库或调整范围。</p>}
    <div className="wa-row">
      {(['导出 TXT（带章名）','导出纯正文 TXT','导出 Markdown'] as const).map((label,i)=>
        <button key={label} className={i===0?'primary':''} disabled={!good.length||busy} onClick={()=>void download(i===2?'md':'txt',i!==1)}><Download size={14}/>{label}</button>)}
    </div>
  </section>;
}

type Summary={calls:number;inputTokens:number;outputTokens:number;cachedTokens:number;cost:number|null;unpriced:number};
type Call=Omit<Summary,'calls'|'unpriced'> & {
  id:string;role:string;model:string;provider:string;prompt:string;mode?:AssistMode;seq:number|null;status:string;
  priceIn:number|null;priceOut:number|null;durationMs:number;createdAt:string;
};
interface UsageData {
  total:Summary;
  byRole:(Summary&{role:string})[];
  byChapter:(Summary&{seq:number|null;title:string|null})[];
  calls:Call[];
}
const roles:Record<string,string>={planner:'策划',writer:'写手',checker:'核对',extractor:'档案员',reader:'陌生读者',wiki:'百科编辑',embedder:'向量检索'};
const statusNames:Record<string,string>={ok:'完成',repaired:'修复后完成',cancelled:'已取消',failed:'失败'};
const num=(n:number|null|undefined)=>n==null?'—':n.toLocaleString();
function costs(s:Summary){return s.calls===0?'—':costLabel(s.cost)+(s.cost!=null&&s.unpriced>0?' *':'');}

export function UsagePanel({bookId}:{bookId:string}){
  const [tab,setTab]=useState(0),[offset,setOffset]=useState(0);
  const {data,isError}=useQuery({
    queryKey:['book-usage',bookId,offset],
    queryFn:()=>apiFetch<UsageData>(`/api/books/${encodeURIComponent(bookId)}/usage?offset=${offset}`),
  });
  const total=data?.total;
  return <section className="nw-tools border-t pt-7">
    <div className="wa-row spread"><h2 className="wa-row"><BarChart3 size={16}/> AI 用量记录</h2><span className="wa-quiet">用量单位为 token</span></div>
    {isError?<p role="alert">暂时无法读取用量记录。</p>:!data||!total?<p>正在读取…</p>:<>
      <div className="wa-metrics">{[['累计调用',num(total.calls)],['累计输入',num(total.inputTokens)],['累计输出',num(total.outputTokens)],['已计价费用估算',costs(total)]].map(([label,value])=>
        <div key={label}><small>{label}</small><strong>{value}</strong></div>)}</div>
      <div className="wa-row">{['按角色','按章节','逐次调用'].map((s,i)=><button key={s} aria-pressed={tab===i} onClick={()=>setTab(i)}>{s}</button>)}</div>
      {!total.calls?<p className="wa-quiet">本书暂无模型用量记录。</p>:tab<2?
        <div className="wa-list"><table><thead><tr><th>{tab===0?'角色':'章节'}</th><th>调用</th><th>输入</th><th>命中缓存</th><th>输出</th><th>估算</th></tr></thead>
          <tbody>{(tab===0?(data.byRole??[]).map(r=>({...r,name:roles[r.role]??r.role})):data.byChapter.map(r=>({...r,name:r.seq==null?'开书及其他':`第 ${r.seq} 章　${r.title??''}`}))).map(r=>
            <tr key={r.name}><td>{r.name}</td><td>{r.calls}</td><td>{num(r.inputTokens)}</td><td>{num(r.cachedTokens)}</td><td>{num(r.outputTokens)}</td><td>{costs(r)}</td></tr>)}</tbody></table></div>:
        <><div className="wa-list">{(data.calls??[]).map(r=>
          <details key={r.id} className="wa-call"><summary>{new Date(r.createdAt).toLocaleString('zh-CN')} · {r.seq==null?'全书':`第 ${r.seq} 章`} · {r.mode?assistLabels[r.mode]:roles[r.role]??r.role} · {r.model} · {statusNames[r.status]??r.status}</summary>
            <p>输入 {num(r.inputTokens)}（含缓存 {num(r.cachedTokens)}） · 输出 {num(r.outputTokens)} · 费用估算 {costLabel(r.cost)}</p>
            <small>{r.provider} / {r.prompt} · 输入/输出每百万 token 单价 {r.priceIn??'—'} / {r.priceOut??'—'} · {num(r.durationMs)} ms</small>
          </details>)}</div>
          <div className="wa-row"><button disabled={!offset} onClick={()=>setOffset(v=>Math.max(v-25,0))}><ChevronLeft size={14}/>上一页</button>
            <span>{offset+1}–{Math.min(total.calls,offset+25)} / {total.calls}</span><button disabled={offset+25>=total.calls} onClick={()=>setOffset(v=>v+25)}>下一页<ChevronRight size={14}/></button>
          </div></>}
      <p className="wa-quiet">按每次调用当时填写的单价计算，货币单位随单价。缓存包含在输入中，未折算缓存折扣，以服务商账单为准。{total.unpriced>0&&`其中 ${total.unpriced} 次缺少单价或用量，未计入估算和预算判断。`}</p>
    </>}
  </section>;
}
