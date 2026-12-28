import {useEffect,useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Database,LockKeyhole,ExternalLink,Wallet,UserRound,RefreshCw} from 'lucide-react';
import {byteSize,money,type Plan,type Parcel,type VaultEntry,type VaultFile} from '../../shared/community';
import {mediaLabels,type MediaEvent} from '../../shared/media';
import type {LabBook} from '../../shared/lab';
import {api,apiFetch,formatLocalTime} from '../api/client';
import {useUiStore} from '../store/ui';
import {message,Modal,post,uid,number} from '../studio/common';
import {demo,labUrl,saveJson,SaveState,useFile,type LabProps} from './kit';
import {packFile,spaceDisclosure,unpackFile,useHub,type Hub} from './hub';
export function Account(props:LabProps){
  const {open}=props,hub=useHub(),user=hub.user;
  const [tab,choose]=useState(0),[edit,change]=useState<string|null>(null),[connecting,connect]=useState(false),attempt=useFile();
  const navigate=useUiStore(s=>s.navigate);
  const labels=['账号与作品','稿件存储','积分与套餐','媒体用量'];
  const state=hub.query.data;
  const scope=spaceDisclosure(hub.site);
  const spaceLabel=hub.invalid?'作者空间地址无效':!hub.endpoint.ready
    ? hub.endpoint.error?'作者空间读取失败':'正在读取作者空间…':hub.site||'本机空间';
  function switchSpace(next:string){
    if(connecting)return;
    connect(true);
    void attempt(async()=>{try{await hub.connect(next);change(null);}finally{connect(false);}});
  }
  return <>
    <div className="nk-row between"><div className="nk-tabs">{labels.map((t,i)=><button key={t} aria-pressed={i===tab} onClick={()=>choose(i)}>{t}</button>)}</div>
      {!demo()&&<div className="nk-row"><span className="lab-pill">{spaceLabel}</span>
        <button onClick={()=>void hub.refresh()} disabled={hub.query.isFetching}><RefreshCw size={14}/>刷新</button></div>}</div>
    {!demo()&&hub.query.error&&<p className="error">作者空间连接失败。{message(hub.query.error)}　可在账号页切回本机空间。</p>}
    {tab===0&&<div className="lab-split">
      <div className="nk-stack">
        {demo()?<div className="nk-box"><h2>互动体验版</h2><p>本页可把书稿加密导出后另行恢复。注册、微信登录、共享站点和支付仅在完整工作台提供。</p></div>:
         hub.invalid||!hub.endpoint.ready?<p role="status">{spaceLabel}</p>:
         !user?<Access key={hub.site} hub={hub}/>:<div className="nk-box">
          <div className="nk-row between"><h2 className="lab-heading"><UserRound size={18}/>{user.name}</h2>
            <button onClick={()=>void attempt(hub.logout)}>退出账号</button></div>
          <small>作者编号　{user.id}{user.moderator?' · 管理员':''}</small>
          <div className="lab-metrics">{[['上架内容',user.count],['收藏',user.stars],['使用',user.uses],['收到回复',user.replies],['兑换份数',user.sales],['激励积分',user.earned]].map(([k,v])=>
            <div key={k}><small>{k}</small><b>{v}</b></div>)}</div>
          <small>按单份内容统计其他账号的使用、收藏和兑换，汇总到作者。激励积分可用于兑换站内资源。</small>
          <div className="nk-row"><button className="ink" onClick={()=>open('market','mine')}>查看我的上架内容</button>
            <button onClick={()=>choose(2)}>查看积分明细</button></div>
        </div>}
        {!demo()&&<section className="nk-box">
          <h3>作者空间连接</h3>
          <p>{scope.local}</p>
          {state&&<div className="nk-row">
            <span className="lab-pill">{hub.site?'共享站点已连接':'本机空间 · 未连接共享站点'}</span>
            <span className="lab-pill">微信登录{state.wechat?'已启用':'未启用'}</span>
            <span className="lab-pill">{state.plans.length?'已上架 '+state.plans.length+' 个付费套餐':'在线付款未启用'}</span>
          </div>}
          <label>共享站点根地址<input className="wide" disabled={connecting} placeholder="留空使用本机空间" value={edit??hub.site} onChange={e=>change(e.target.value)}/></label>
          <small>只填写可信站点的 HTTPS 根地址。账号只在当前窗口登录。切换空间不会同步书库或更改模型服务。</small>
          <div className="nk-row between"><div className="nk-row">
            <button disabled={connecting||!hub.endpoint.ready||(edit??hub.site)===hub.site} onClick={()=>switchSpace(edit??'')}>{connecting?'正在检查站点…':'使用此空间'}</button>
            {(!!hub.site||hub.invalid)&&<button disabled={connecting} onClick={()=>switchSpace('')}>返回本机空间</button>}
          </div><SaveState doc={hub.endpoint}/></div>
          <details><summary>如何跨设备恢复，或开通微信与在线付款？</summary>
            <p>两台设备连接同一站点并登录同一账号。在原设备的「稿件存储」另存到共享站点，在另一台设备输入备份口令打开副本，确认新建恢复稿。也可自行传输加密文件，在另一台设备载入。</p>
            <small>站点管理员需独立运行作者服务，配置 CREATOR_PUBLIC_URL。微信使用 WX_APP_ID 和 WX_APP_SECRET。付款需要 STRIPE_SECRET_KEY、STRIPE_WEBHOOK_SECRET 和 CREATOR_PLANS。密钥仅在服务端配置，请勿填入地址栏。不要公开本机工作台端口。</small>
          </details>
        </section>}
      </div>
      <div className="nk-stack">
        <LocalStorage/>
        <div className="nk-box">
          <h3>创作资料的去向</h3>
          {demo()?<p>稿件保存在当前浏览器，AI 使用离线示例，不会把书稿发给真实模型。下载加密副本后请自行妥善保存文件。</p>:<>
            <p style={{overflowWrap:'anywhere'}}>{hub.invalid||!hub.endpoint.ready?spaceLabel:scope.sharing}</p>
            <p>{scope.model}</p><p>{scope.media}</p>
            <small>发布的内容、署名和评论对所在空间可见。模型调用费与站内积分分开结算。</small>
          </>}
          <div className="nk-row"><button onClick={()=>choose(1)}>加密备份稿件</button>{!demo()&&<button onClick={()=>navigate({page:'settings',tab:'providers'})}>模型服务设置</button>}</div>
        </div>
      </div>
    </div>}
    {tab===1&&<Vault key={hub.site+'-'+user?.id} {...props} hub={hub} wallet={()=>choose(2)}/>}
    {tab===2&&<WalletPanel key={hub.site+'-'+user?.id} hub={hub} account={()=>choose(0)} vault={()=>choose(1)}/>}
    {tab===3&&<MediaLog/>}
  </>;
}
function Access({hub}: {hub:Hub}){
  const [signup,set]=useState(false),[name,change]=useState(''),[password,enter]=useState(''),[invite,inviteCode]=useState('');
  const [busy,start]=useState(false),[error,issue]=useState(''),[ticket,wait]=useState<{ticket:string;state:string;url:string}|null>(null);
  const state=hub.query.data;
  useEffect(()=>{
    if(!ticket)return;
    let cancelled=false,timer=0;
    async function poll(){
      try{
        const v=await hub.call<{token:string}>('wechat/poll',ticket);
        if(cancelled)return;
        if(v.token){wait(null);hub.session(v.token);return;}
        timer=window.setTimeout(()=>void poll(),2300);
      }catch(e){if(!cancelled){issue(message(e));wait(null);}}
    }
    timer=window.setTimeout(()=>void poll(),2000);
    return ()=>{cancelled=true;clearTimeout(timer);};
  },[ticket]);
  async function login(wx=false){
    if(busy||!state)return;
    start(true);issue('');
    try{
      if(wx){
        const t=await hub.call<{ticket:string;state:string;url:string}>('wechat/start',{invite});
        if(new URL(t.url).origin!=='https://open.weixin.qq.com')throw new Error('授权地址不符合预期。');
        wait(t);
      }else{
        const {token}=await hub.call<{token:string}>(signup?'register':'login',{name,password,invite});
        enter('');hub.session(token);
      }
    }catch(e){issue(message(e));}finally{start(false);}
  }
  return <section className="nk-box">
    <h2 className="lab-heading"><UserRound size={18}/>{hub.site?'共享站点账号':'本机作者账号'}</h2>
    <div className="nk-tabs"><button aria-pressed={!signup} onClick={()=>set(false)}>登录</button>
      <button aria-pressed={signup} onClick={()=>set(true)}>注册作者</button></div>
    <form className="nk-stack" onSubmit={e=>{e.preventDefault();void login();}}>
      <label>作者名<input className="wide" value={name} autoComplete="username" onChange={e=>change(e.target.value)} minLength={2} maxLength={32} placeholder="2 至 32 个字，用于广场署名"/></label>
      <label>账号口令<input type="password" className="wide" value={password} autoComplete={signup?'new-password':'current-password'}
        onChange={e=>enter(e.target.value)} minLength={10} maxLength={160} placeholder="至少 10 位"/></label>
      {state?.invited&&(signup||state.wechat)&&<label>邀请码<input type="password" value={invite} onChange={e=>inviteCode(e.target.value)}/></label>}
      {error&&<div className="error">{error}</div>}
      <div className="nk-row"><button type="submit" className="ink" disabled={busy||!state||!!ticket||name.trim().length<2||password.length<10}>
        {signup?'创建并登录':'登录作者空间'}</button>
        {state?.wechat&&!ticket&&<button type="button" disabled={busy} onClick={()=>void login(true)}>微信扫码登录</button>}</div>
    </form>
    {ticket&&<div className="nk-row"><a href={ticket.url} target="_blank" rel="noreferrer">前往微信扫码授权 ↗</a>
      <small>等待授权，5 分钟内有效。</small><button onClick={()=>wait(null)}>取消等待</button></div>}
    {!state?.wechat&&<small>当前空间未启用微信登录。使用小说工作台、写作和备份到文件都无需账号。</small>}
  </section>;
}
function LocalStorage(){
  const query=useQuery({queryKey:['system-status'],queryFn:api.getSystemStatus,staleTime:0});
  const toast=useUiStore(s=>s.pushToast),attempt=useFile(),[busy,start]=useState(false);
  return <div className="nk-box">
    <h2 className="lab-heading"><Database size={18}/>本机工作台</h2>
    {demo()?<small>互动体验版使用浏览器存储。清理浏览器数据前请导出需要的稿件。</small>:<>
      <p>{query.data?.dataDir}</p>
      <small>主数据库 {byteSize(query.data?.dbSizeBytes??0)} · 本机快照 {query.data?.backupCount??0} 份 · {query.data?.latestBackupAt?formatLocalTime(query.data.latestBackupAt):'还没有备份'}</small>
      <div className="nk-row"><button disabled={busy} onClick={()=>void attempt(async()=>{
        start(true);try{await api.createBackup();await query.refetch();toast('已在本机创建数据库快照。','ok');}finally{start(false);}
      })}>创建本机快照</button><button onClick={()=>useUiStore.getState().navigate({page:'settings',tab:'data'})}>数据管理</button></div>
      <small>本机快照用于整库恢复，包含本机资料。另存加密稿件只携带选中的章节和作品简介。</small></>}
  </div>;
}

function Vault({hub,data,bookId,wallet}:LabProps&{hub:Hub;wallet:()=>void}){
  const qc=useQueryClient(),u=hub.user,toast=useUiStore(s=>s.pushToast),attempt=useFile();
  const [from,begin]=useState(1),[to,end]=useState(data.rows.at(-1)?.seq??1),[draft,toggle]=useState(false);
  const [phrase,enter]=useState(''),[again,confirm]=useState(''),[busy,start]=useState(false);
  const [label,rename]=useState('稿件副本 '+new Date().toLocaleDateString('zh-CN'));
  const [loaded,read]=useState<{parcel:Parcel;batch:string}|null>(null);
  const info=useQuery({queryKey:['lab-info',bookId],enabled:bookId!=='global',queryFn:()=>apiFetch<LabBook>(labUrl(bookId,'info'))});
  const range=data.rows.filter(r=>r.seq>=from&&r.seq<=to);
  const chapters=range.filter(r=>r.body.trim()&&(draft||r.status==='committed')).map(r=>({title:r.title||'第'+r.seq+'章',body:r.body}));
  const can=!!chapters.length&&!!info.data&&!busy&&phrase.length>=10&&phrase===again&&!!label.trim();
  function action(fn:()=>Promise<void>){
    if(busy)return;
    start(true);void attempt(async()=>{try{await fn();}finally{start(false);}});
  }
  const pack=(upload:boolean)=>action(async()=>{
    if(!info.data)return;
    if(upload&&!window.confirm(hub.site
      ? '将 '+chapters.length+' 章另存到 '+hub.site+' 的账号「'+u?.name+'」？书名、类型、简介、章名和正文在本机加密。站点可见副本标题、大小和创建时间。备份口令不会上传。'
      : '将 '+chapters.length+' 章加密另存到本机账号「'+u?.name+'」？该副本保存在本机。'))return;
    const file=await packFile({v:1,title:info.data.title,genre:info.data.genre,synopsis:info.data.synopsis,chapters},phrase);
    if(upload){await hub.call('vault',{file,name:label});await hub.refresh();toast('已保存一份加密副本。','ok');}
    else saveJson(label+'.nwb',file);
    enter('');confirm('');
  });
  async function restore(file:unknown){
    const parcel=await unpackFile(file,phrase);
    read({parcel,batch:uid()});enter('');confirm('');
  }
  function download(entry:VaultEntry,open:boolean){
    action(async()=>{
      const {file}=await hub.call<{file:VaultFile}>('vault/'+encodeURIComponent(entry.id));
      if(open)await restore(file);else saveJson(entry.name+'.nwb',file);
    });
  }
  return <div className="lab-split">
    <div className="nk-stack"><section className="nk-box">
      <h2 className="lab-heading"><LockKeyhole size={18}/>稿件副本</h2>
      <small>使用独立口令在本机加解密。口令不会发送或保存，丢失后无法代为找回。副本用于接续写作，不含角色秘密、模型配置、修订史或正式账本。</small>
      <label>备份口令<input className="wide" autoComplete="new-password" type="password" value={phrase} placeholder="至少 10 位，恢复时输入原口令" onChange={e=>enter(e.target.value)}/></label>
      <label>从加密文件恢复　<input aria-label="载入加密文件" disabled={busy||phrase.length<10} type="file" accept=".json" onChange={e=>{
        const f=e.target.files?.[0];e.target.value='';if(f)action(async()=>{if(f.size>27000000)throw new Error('文件过大。');await restore(JSON.parse(await f.text()));});
      }}/></label>
      <h3 className="rule">新建副本</h3>
      {bookId==='global'?<p>在页面上方选择一本书即可备份。</p>:<>
        <label>副本标题<input className="wide" maxLength={140} value={label} onChange={e=>rename(e.target.value)}/></label>
        <div className="nk-row"><label>第　<input value={from} type="number" min={1} onChange={e=>begin(+e.target.value)}/>　章</label>至
          <label>第　<input value={to} type="number" min={1} onChange={e=>end(+e.target.value)}/>　章</label>
          <label><input type="checkbox" checked={draft} onChange={e=>toggle(e.target.checked)}/> 包括未入库草稿</label></div>
        <p>《{data.title}》 · {chapters.length} 章 · {number(chapters.reduce((n,c)=>n+c.body.length,0))} 字　跳过 {range.length-chapters.length} 章</p>
        {chapters.length>0&&<details><summary>核对包含的书名、简介和章节</summary>
          <p>{info.data?.synopsis}</p>{chapters.map((x,i)=><p key={i}>{x.title} · {x.body.length} 字</p>)}</details>}
        <label>再次输入备份口令<input type="password" autoComplete="new-password" className="wide" value={again} onChange={e=>confirm(e.target.value)}/></label>
        {again&&phrase!==again&&<p className="warn">两次输入不一致。</p>}
        {u&&hub.site&&<small style={{overflowWrap:'anywhere'}}>另存目的地为 {hub.site}。站点可见副本标题、大小和时间。只下载加密文件不会上传。</small>}
        <div className="nk-row"><button className="ink" disabled={!can} onClick={()=>pack(false)}>下载加密文件</button>
          {u&&<button disabled={!can} onClick={()=>pack(true)}>另存到{hub.site?'共享站点':'本机账号'}</button>}</div>
      </>}
    </section></div>
    <div className="nk-stack">
      {u&&<div className="nk-box">
        <div className="nk-row between"><h3>{u.name} 的副本</h3><small>{byteSize(u.used)} / {byteSize(u.quota)}</small></div>
        <progress max={u.quota} value={u.used} style={{width:'100%',accentColor:'var(--accent)'}}/>
        <div className="nk-row between"><small>{hub.site?'共享站点 · '+hub.site:'仅保存在本机账号'} · 恢复后的新书进入同机共享书库</small>
          <button disabled={busy} onClick={wallet}>查看存储套餐</button></div>
        {u.used>u.quota&&<p className="warn">当前已超出存储额度，仍可下载、恢复或删除副本。腾出空间后可继续上传。</p>}
        {!u.vault.length&&<p className="nk-empty">暂无账号副本</p>}
        {u.vault.map(v=><div className="nk-stack rule" key={v.id}><b>{v.name}</b>
          <small>{byteSize(v.bytes)} · {formatLocalTime(v.created)}</small>
          <div className="nk-row"><button disabled={busy} onClick={()=>download(v,false)}>下载</button>
            <button disabled={busy||phrase.length<10} onClick={()=>download(v,true)}>用口令打开</button>
            <button className="flat danger" disabled={busy} onClick={()=>action(async()=>{
              if(window.confirm('删除当前账号里的「'+v.name+'」？该副本无法找回。')){
                await hub.call('vault/'+encodeURIComponent(v.id),undefined,'DELETE');await hub.refresh();
              }
            })}>删除副本</button></div></div>)}
      </div>}
      <LocalStorage/>
    </div>
    {loaded&&<Modal title="恢复为新的作品草稿" close={()=>read(null)} busy={busy}>
      <div className="nk-body nk-stack"><h2>{loaded.parcel.title}</h2><p>{loaded.parcel.synopsis}</p>
        {loaded.parcel.chapters.map((x,i)=><p key={i}>{i+1} · {x.title} · {x.body.length} 字</p>)}</div>
      <footer className="nk-row between"><small>原作不变，事实和发布状态不会随稿件导入。</small>
        <button className="ink" disabled={busy} onClick={()=>action(async()=>{
          const {title,genre,synopsis,chapters}=loaded.parcel;
          await post('/api/library/import',{title:title.slice(0,340)+' · 恢复稿',genre,synopsis,batch:loaded.batch,chapters});
          await qc.invalidateQueries({queryKey:['books']});await qc.invalidateQueries({queryKey:['library']});read(null);
          toast('恢复稿已出现在书架。','ok');
        })}>确认新建恢复稿</button></footer>
    </Modal>}
  </div>;
}
function WalletPanel({hub,account,vault}:{hub:Hub;account:()=>void;vault:()=>void}){
  const u=hub.user,[plan,select]=useState<Plan|null>(null),[url,setUrl]=useState(''),[busy,start]=useState(false);
  const [request,requestLocal]=useState('');
  const attempt=useFile(),toast=useUiStore(s=>s.pushToast);
  const offer=!hub.site&&!hub.query.data?.hosted?hub.query.data?.localPlan:undefined;
  const active=offer?.records.find(r=>r.active);
  if(!u)return <div className="nk-box">
    <h3>{demo()?'互动体验版 · 加密文件备份':'作者存储套餐'}</h3>
    <p>{demo()?'互动体验版可导出和载入加密文件。本机账号扩容、微信与付款需要完整工作台。':
      offer?'登录本机账号后，可免费增加 '+offer.extraMB+' MB 稿件副本额度，有效期 '+offer.memberDays+' 天。无需充值。':
      '登录作者空间后，可查看本站的存储套餐、订单和创作激励。'}</p>
    <div className="nk-row">{!demo()&&<button onClick={account}>去登录或连接站点</button>}<button onClick={vault}>备份到文件</button></div>
  </div>;
  const activate=async()=>{
    if(!request||!offer||busy)return;
    start(true);
    try{
      const response=await hub.call<{activated:boolean;until:string}>('local-plan',{planId:offer.id,requestId:request});
      requestLocal('');await hub.refresh();
      toast(response.activated?'本机扩容已生效，有效期至 '+formatLocalTime(response.until)+'。':'已处理过本次开通，未重复增加容量。','ok');
    }finally{start(false);}
  };
  const pay=async()=>{
    if(!plan||busy)return;
    start(true);
    try{
      const reply=await hub.call<{url:string}>('orders',{sku:plan.id,shown:plan,orderId:uid()});
      if(new URL(reply.url).origin!=='https://checkout.stripe.com')throw new Error('未取得受支持的收银台链接，请联系站点。');
      setUrl(reply.url);await hub.refresh();
    }finally{start(false);}
  };
  return <div className="lab-split">
    <section className="nk-stack">
      <div className="nk-box"><h2 className="lab-heading"><Wallet size={18}/>可用积分　{number(u.balance)}</h2>
        <small>只用于当前空间的资源兑换，不能抵扣你的模型账单或提现。创作者收到资源成交全额积分。</small>
        <div className="nk-row between"><h3>账号副本空间</h3><button onClick={vault}>管理稿件副本</button></div>
        <div className="nk-row between"><small>已用 {byteSize(u.used)} / {byteSize(u.quota)}</small>
          <small>剩余 {byteSize(Math.max(0,u.quota-u.used))}</small></div>
        <progress aria-label="已用副本容量" max={u.quota} value={u.used} style={{width:'100%',accentColor:'var(--accent)'}}/>
        {u.memberships.map((m,i)=>
          <div className="nk-row between" key={i}><b>{m.title} · +{m.extraMB} MB</b><span>{formatLocalTime(m.until)} 到期</span></div>)}
        <small>到期保留原副本。超额时暂停上传，仍可下载、恢复和删除。</small>
        {offer?<section className="rule">
          <div className="nk-row between"><h3>{offer.name} · 免费</h3><span className="lab-pill">仅本机</span></div>
          <p>增加 {offer.extraMB} MB 副本额度，有效期 {offer.memberDays} 天。不扣款、不扣积分，不会自动续期。到期后可以重新开通。</p>
          <small>使用这台电脑的磁盘，只调整当前账号的副本额度，不增加云端空间。开通期间不可叠加。</small>
          <div className="nk-row"><button className="ink" disabled={busy||!!active} onClick={()=>requestLocal(uid())}>{active?'本机扩容已生效':'免费开通本机扩容'}</button>
            <button onClick={account}>连接共享站点</button></div>
        </section>:!hub.query.data?.plans.length?<div className="rule">
          <p>当前站点未启用在线付款。可继续保存加密副本，或联系站点管理员开通套餐。</p>
          <button onClick={account}>查看站点接入说明</button></div>:
          <small>限期会员单次开通，不自动续费。每次开通单独计时，生效期间容量叠加。</small>}
        {hub.query.data?.plans.map(p=><div className="nk-row between rule" key={p.id}><div><b>{p.name}</b>
          <p>{p.credits} 积分 · 增加 {p.extraMB} MB · {p.memberDays?p.memberDays+" 天会员":"长期有效"}</p></div>
          <button onClick={()=>{select(p);setUrl('');}}>{money(p)} · 查看</button></div>)}
      </div>
      {offer&&<div className="nk-box"><h3>本机开通记录</h3>
        {!offer.records.length&&<small>暂无记录。本机免费扩容不生成付款订单。</small>}
        {offer.records.map(r=><div className="nk-stack rule" key={r.until}><b>{offer.name} · 免费 · {r.active?'生效中':'已到期'}</b>
          <small>{formatLocalTime(r.started)} 开通，{formatLocalTime(r.until)} 到期</small></div>)}
      </div>}
      {(!offer||u.orders.length>0)&&<div className="nk-box"><h3>订单</h3>{!u.orders.length&&<small>暂无订单</small>}
        {u.orders.map(o=><div key={o.orderId} className="nk-stack rule"><b>{o.name} · {money(o)}</b><small>{formatLocalTime(o.created)} · {o.orderId}</small>
          {o.state==='pending'?<button onClick={()=>void attempt(async()=>{
            const r=await hub.call<{paid:boolean}>('orders/'+encodeURIComponent(o.orderId)+'/check',{});await hub.refresh();
            toast(r.paid?'支付已确认。':'尚未确认支付，请勿重复下单。','info');
          })}>查询支付结果</button>:o.state==='paid'?'已支付':'已过期'}</div>)}
      </div>}
    </section>
    <div className="nk-box"><h3>积分明细</h3>{!u.ledger.length&&<small>暂无明细</small>}
      {u.ledger.map(l=><div className="nk-row between rule" key={l.id}><div><b>{l.reason}</b><p><small>{formatLocalTime(l.created)}</small></p></div>
        <strong>{l.amount>0?'+':''}{l.amount}</strong></div>)}</div>
    {request&&offer&&<Modal title="确认本机扩容" size="slim" busy={busy} close={()=>requestLocal('')}>
      <div className="nk-body nk-stack"><h3>本机账号 · {u.name}</h3>
        <p>副本额度从 {byteSize(u.quota)} 增至 {byteSize(u.quota+offer.extraMB*1048576)}，自开通起 {offer.memberDays} 天有效。</p>
        <small>免费，不扣款、不消耗积分。仅使用本机磁盘，不上传副本，到期后保留已存内容。</small></div>
      <footer className="nk-row between"><button disabled={busy} onClick={()=>requestLocal('')}>取消</button>
        <button className="ink" disabled={busy||!!active} onClick={()=>void attempt(activate)}>确认免费开通</button></footer>
    </Modal>}
    {plan&&<Modal title="核对套餐" size="slim" busy={busy} close={()=>select(null)}>
      <div className="nk-body nk-stack"><h3>{hub.site} · {u.name}</h3>
        <p>{plan.name}　{money(plan)}</p><p>一次性购买 {plan.credits} 积分和 {plan.extraMB} MB 存储。{plan.memberDays?"存储会员有效期 "+plan.memberDays+" 天，不自动续费。":"长期有效。"}支付完成后可在订单中查询结果。</p>
        {url&&<a href={url} target="_blank" rel="noreferrer">打开 Stripe 收银台 <ExternalLink size={15}/></a>}</div>
      <footer className="nk-row between"><button disabled={busy} onClick={()=>select(null)}>{url?'返回订单':'取消'}</button>
        {!url&&<button className="ink" disabled={busy} onClick={()=>void attempt(pay)}>创建付款订单</button>}</footer></Modal>}
  </div>;
}
function MediaLog(){
  const q=useQuery({queryKey:['media-events'],enabled:!demo(),queryFn:()=>apiFetch<{items:MediaEvent[]}>('/api/lab/media/usage'),staleTime:0});
  return <div className="nk-box"><div className="nk-row between"><h3>最近 200 次媒体请求</h3>
    {!demo()&&<button onClick={()=>void q.refetch()}>重新读取</button>}</div>
    <small>显示请求规模与本机完成状态。新转录按实际音轨时长向上取整至秒，旧记录保留原值。此表独立于文字用量，实际扣费以服务商账单为准，未收到结果也可能产生费用。</small>
    {!q.data?.items.length&&<p>{q.error?message(q.error):'还没有使用媒体模型。'}</p>}
    {q.data?.items.map(x=><div className="nk-row between rule" key={x.key}>
      <b>{mediaLabels[x.kind]} · {x.label} / {x.model}</b><small>{x.units} {x.kind==='speech'?'秒':x.kind==='vision'?'帧':'张'} · {formatLocalTime(x.created)}</small>
      <span>{x.state==='ready'?'已返回':x.state==='running'?'请求中':'未完成'}</span></div>)}
  </div>;
}

