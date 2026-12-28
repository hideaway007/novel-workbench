import {useState} from 'react';
import {useQuery,useQueryClient} from '@tanstack/react-query';
import {Bookmark,BookOpen,MessagesSquare,Plus,UsersRound,Upload,Workflow} from 'lucide-react';
import {resourceTypes,resourceSchema,type ResourceKind,type Listing,type Resource,type ResourceDetail} from '../../shared/community';
import {exampleFlows,type Flow} from '../../shared/flows';
import {formatLocalTime} from '../api/client';
import {useUiStore} from '../store/ui';
import {Modal,message,uid,useAssets} from '../studio/common';
import {Clipboard,demo,saveJson,SaveState,TaskButton,useFile,useNotebook,type LabProps} from './kit';
import {Markdown} from './FlowEditor';
import {useHub,type Hub} from './hub';
import {Transfer} from './Transfer';

interface Item{id:string;item:Resource;origin:string}
const allKinds=Object.keys(resourceTypes) as ResourceKind[];
const base=(kind:ResourceKind):Resource=>({kind,title:'',summary:'',body:'',price:0,tags:'',instruction:'',format:''});
const starters:Item[]=[
  ...exampleFlows.map(f=>({id:'builtin-'+f.id,origin:'随附示例',item:{...base('workflow'),title:f.title,summary:f.desc||'打开查看每一步的材料和要求。',workflow:f,tags:'流程 · 创作'}})),
  {id:'rule',origin:'随附示例',item:{...base('card'),title:'一条规则，三次兑现',tags:'世界观 · 规则',summary:'给特殊能力写下边界、代价和破例的条件。',
    body:'每次调用能力前核对三件事。\n- 它能解决眼前的什么事？\n- 谁会立刻付出什么代价？\n- 若出现例外，读者在哪一章已见过先例？\n\n第一次把代价写小，第二次让人物主动选择承担，第三次让别人利用这条规则。'}},
  {id:'voice',origin:'随附示例',item:{...base('template'),title:'同一句话，换个人说',summary:'对照两位角色的表达，保留同一段潜台词。',tags:'对白 · 人物',
    body:'让{{人物甲}}和{{人物乙}}分别说出「{{真实意图}}」，不能直接写出真实意图。',instruction:'区分二人的词汇、停顿和回避方式，不增补身世。',format:'每人两句台词，末尾指出辨识线索。'}},
  {id:'clue',origin:'随附示例',item:{...base('template'),title:'让线索先被误读',summary:'把一条真线索放进读者会误会的情境，回收时仍然公平。',tags:'悬疑 · 回收',
    body:'围绕{{证物}}设计两种解释。表面解释要能诱导{{人物}}采取行动，真相要能从同一细节反推出。',format:'首现动作、可能误读、回收画面各一行。'}},
  {id:'lesson1',origin:'随附课程',item:{...base('course'),title:'用一个动作写出代价',summary:'用三次选择让角色承担后果。附可带到工作流的练习。',tags:'写作课 · 场景',
    body:'## 01　先找到两难\n一句「他很为难」只说了结论。试着把决定放在两个不能同时保住的东西之间。比如，闸门只剩一次开启的机会，船上有证人，岸上有需要救援的人。\n\n## 02　让时间可见\n给抽象的截止时间找一个可见变化。闸刀每落下一格，水面就碰一次刻度。读者先看见倒计时，再看见选择。\n\n## 03　把后果带入下一场\n决定之后只保留一个新麻烦。不要马上用巧合补回角色刚失去的东西。\n\n**练习**\n写下主角现在做了什么，放弃了什么，下一次见到谁时必须解释。用三句话完成。'}},
  {id:'lesson2',origin:'随附课程',item:{...base('course'),title:'第一次做分集改编',summary:'从一个小说片段提取场次、行动和对白。',tags:'短剧 · 分镜',
    body:'## 01　给场景一个边界\n地点、主要人物的目标或时间发生变化时换场。写成「场 1 · 夜 · 站台」。\n\n## 02　把心理描写放到物件上\n把「她怕他回来」改成「△ 她拔掉门铃的电池，隔了几秒，又装回去」。镜头能拍出两次决定。\n\n## 03　检查切点\n把对话按人物分行。每次切镜头都要知道这一刻读者多看见了什么。\n\n**练习**\n挑一个没有打斗的冲突，写成两场六个镜头。给每个镜头写下动作和秒数。'}},
];
const filters={all:'站内',mine:'我的发布',stars:'站内收藏',bought:'已兑换'} as const;
type Scope='example'|'private'|keyof typeof filters;
type Personal={items:Item[];stars:string[];done:string[];notes:Record<string,string>};
const defaults:Personal={items:[],stars:[],done:[],notes:{}};
const pretty=(item:Resource)=>[item.body,item.instruction,item.format].filter(Boolean).join('\n\n');
function resourceKey(id:string,site:string){return 'resource/'+(site||'local')+'/'+id;}
export function Market({bookId,seq,seed,data,open}:LabProps){
  const hub=useHub(),user=hub.user,toast=useUiStore(s=>s.pushToast),attempt=useFile(),qc=useQueryClient();
  const doc=useNotebook<Personal>('global','market-library',defaults),personal=doc.value;
  const flows=useNotebook<Flow[]>('global','flow-library',[]);
  const row=data.rows.find(x=>x.seq===seq)??data.rows[0],assets=useAssets(bookId,row?.id??'');
  const [scope,view]=useState<Scope>(seed==='mine'?'mine':'example'),[kind,filter]=useState<ResourceKind|'all'>('all');
  const [q,find]=useState(''),[selected,choose]=useState(''),[draft,edit]=useState<Resource|null>(null);
  const [busy,start]=useState(false),[comment,type]=useState(''),[sending,sharing]=useState<Resource|null>(null);
  const [sort,order]=useState('new');
  const online=scope!=='example'&&scope!=='private';
  const localItems=(scope==='private'?[...personal.items,...starters.filter(x=>personal.stars.includes(x.id))]:starters).filter(x=>
    (kind==='all'||x.item.kind===kind)&&(x.item.title+x.item.summary+x.item.tags).toLowerCase().includes(q.trim().toLowerCase()));
  const list=useQuery({queryKey:['market-items',hub.site,user?.id,scope,q],enabled:!demo()&&online&&hub.query.isSuccess&&(scope==='all'||!!user),
    queryFn:()=>hub.call<{items:Listing[]}>('market?filter='+scope+'&q='+encodeURIComponent(q.trim())),staleTime:0,gcTime:0,retry:false});
  const visible=(list.data?.items??[]).filter(x=>kind==='all'||x.kind===kind).sort((a,b)=>sort==='uses'?b.uses-a.uses:sort==='stars'?b.stars-a.stars:0);
  const active=online?visible.find(x=>x.id===selected)??visible[0]:undefined;
  const detail=useQuery({queryKey:['market-detail',hub.site,user?.id,active?.id],enabled:!!active&&!demo(),
    queryFn:()=>hub.call<ResourceDetail>('market/'+encodeURIComponent(active!.id)),retry:false,staleTime:0,gcTime:0});
  const local=online?undefined:localItems.find(x=>x.id===selected)??localItems[0];
  const value=online?(detail.data?.resource?resourceSchema.parse(detail.data.resource):null):local?.item;
  const id=active?resourceKey(active.id,hub.site):local?.id??'';
  const annotation=personal.notes[id]??'';
  function enter(next:Scope){
    view(next);choose('');type('');find('');filter('all');
  }
  const reload=async()=>{await Promise.all([qc.invalidateQueries({queryKey:['market-items']}),qc.invalidateQueries({queryKey:['market-detail']}),hub.refresh()]);};
  function act(target:string,data:unknown){return hub.call('market/'+encodeURIComponent(target)+'/act',data);}
  async function copy(item:Resource,source:string){
    const next:Item={id:uid(),item,origin:source};
    doc.set(v=>({...v,items:[next,...v.items]}));
    if(await doc.save()){
      if(active&&user)await act(active.id,{action:'use'});
      enter('private');choose(next.id);edit(null);toast('已存入本机个人资料。','ok');
    }
  }
  async function install(item:Resource){
    let ok=false;
    if(item.workflow){
      const spec={...item.workflow,id:uid(),title:item.title};flows.set(v=>[spec,...v]);ok=await flows.save();
    }else if(item.kind==='card'||item.kind==='template'){
      ok=await assets.save({kind:item.kind,name:item.title,chapterId:null,value:{body:item.body,constraint:item.instruction,format:item.format}});
    }
    if(ok){
      if(active&&user)await act(active.id,{action:'use'});
      if(item.workflow)open('workflow');
      else toast('已添加到《'+data.title+'》的'+resourceTypes[item.kind]+'。','ok');
    }
  }
  function wrap(fn:()=>Promise<void>){
    if(busy)return;
    start(true);void attempt(async()=>{try{await fn();}finally{start(false);}});
  }
  function action(input:unknown){
    if(!active)return;
    wrap(async()=>{await act(active.id,input);type('');await reload();});
  }
  async function send(item:Resource){
    const {id}=await hub.call<{id:string}>('market',item);sharing(null);edit(null);enter('mine');choose(id);
    await reload();toast('已发布到'+(hub.site||'本机空间')+'。','ok');
  }
  const nav=(s:Scope,label:string)=><button key={s} disabled={demo()&&(s!=='example'&&s!=='private')} aria-pressed={scope===s} onClick={()=>enter(s)}>{label}</button>;
  if(!doc.ready)return <SaveState doc={doc}/>;
  return <>
    <div className="nk-row between">
      <div className="nk-tabs">{nav('example','精选与教程')}{nav('private','本机收藏')}{(Object.keys(filters) as (keyof typeof filters)[]).map(k=>nav(k,filters[k]))}</div>
      <div className="nk-row">
        <label className="nk-link"><Upload size={15}/>导入资源<input hidden type="file" accept=".json" onChange={e=>{
          const f=e.target.files?.[0];e.target.value='';if(f)wrap(async()=>{
            if(f.size>2000000)throw new Error('请选择 2 MB 内的广场资源文件。');
            const item=resourceSchema.safeParse(JSON.parse(await f.text()));
            if(!item.success)throw new Error('该文件不是有效的广场资源，请检查类型或工作流变量。');
            edit({...item.data,price:0});
          });
        }}/></label>
        <button className="ink" onClick={()=>edit(base(kind==='all'?'template':kind))}><Plus size={15}/>创作与分享</button>
        <SaveState doc={doc}/>
      </div>
    </div>
    <div className="nk-row between">
      <div className="nk-row"><button aria-pressed={kind==='all'} onClick={()=>filter('all')}>全部</button>
        {allKinds.map(k=><button key={k} aria-pressed={kind===k} onClick={()=>{
          if(k==='post'&&!online&&!demo())enter('all');filter(k);choose('');type('');
        }}>{k==='post'?'作者论坛':resourceTypes[k]}</button>)}</div>
      <button onClick={()=>open('account')}><UsersRound size={15}/>{user?user.name+' · '+user.balance+' 积分':'作者中心 / 登录'}</button>
    </div>
    {online&&<div className="nk-row between"><small>{hub.site||'本机空间'} · {hub.site?'只显示该站点分享的内容。':'只有使用本机空间的账号能看到。'} 内容由署名作者提供，使用前请检查模板和发送材料。</small>
      <button onClick={()=>void reload()}>刷新广场</button></div>}
    <div className="lab-rail">
      <div className="nk-stack">
        <input type="search" value={q} onChange={e=>find(e.target.value)} placeholder="搜索标题、简介或标签"/>
        {online&&<select aria-label="广场排序" value={sort} onChange={e=>order(e.target.value)}>
          <option value="new">最近发布</option><option value="uses">使用人数</option><option value="stars">收藏人数</option></select>}
        <div className="lab-list nk-stack compact">
          {online?visible.map(x=><button key={x.id} className="item" aria-pressed={x.id===active?.id} onClick={()=>{choose(x.id);type('');}}>
            <small>{resourceTypes[x.kind]} · {x.author} · {!x.active?'已下架':x.price?x.price+' 积分':'免费'}</small><b>{x.title}</b>
            <small>{x.stars} 收藏　{x.uses} 使用　{x.comments} 回复</small>
          </button>):localItems.map(x=><button className="item" key={x.id} aria-pressed={local?.id===x.id} onClick={()=>choose(x.id)}>
            <small>{resourceTypes[x.item.kind]} · {x.origin}{personal.done.includes(x.id)?' · 已学完':''}</small><b>{x.item.title}</b><small>{x.item.tags}</small>
          </button>)}
        </div>
      </div>
      <div className="nk-stack">
        {online&&scope!=='all'&&!user?<div className="nk-box lab-empty">登录后查看自己的资源。<button onClick={()=>open('account')}>进入作者中心</button></div>:
        online&&(detail.error||list.error||hub.query.error)?<div className="error">{message(detail.error||list.error||hub.query.error)}</div>:
        !active&&!local?<div className="nk-box lab-empty">{online&&list.isFetching?'正在读取…':'这里还没有匹配的内容。'}
          {kind==='post'&&<button onClick={()=>edit(base('post'))}>发起讨论</button>}</div>:
        <section className="nk-box">
          <div className="nk-row between">
            <span className="lab-pill">{resourceTypes[(active??value)!.kind]}</span>
            {active?<div className="nk-row"><small>{active.author} · {formatLocalTime(active.created)}　{active.buyers} 次兑换</small>
              {user&&<button disabled={busy} onClick={()=>action({action:active.starred?'unstar':'star'})}><Bookmark size={14}/>{active.starred?'取消收藏':'站内收藏'}</button>}
              {active.active&&(active.owner||user?.moderator)&&<button className="danger flat" disabled={busy} onClick={()=>{
                if(window.confirm('从公开列表下架？已兑换的账号仍能访问。'))action({action:'withdraw'});
              }}>下架</button>}</div>:local&&
              <button onClick={()=>{
                if(scope==='private'&&personal.items.some(x=>x.id===id)){
                  if(window.confirm('从本机收藏中移除这份副本？'))doc.set({...personal,items:personal.items.filter(x=>x.id!==id)});
                }else doc.set({...personal,stars:personal.stars.includes(id)?personal.stars.filter(x=>x!==id):[...personal.stars,id]});
              }}><Bookmark size={14}/>{scope==='private'?'移除收藏':personal.stars.includes(id)?'已收藏':'本机收藏'}</button>}
          </div>
          <h2>{(active??value)!.title}</h2><p>{(active??value)!.summary}</p><small>{(active??value)!.tags}</small>
          {value?<><ResourceBody item={value}/>
            <div className="nk-row rule">
              {value.kind==='workflow'&&<button className="ink" disabled={!flows.ready||busy} onClick={()=>wrap(()=>install(value))}><Workflow size={15}/>加入我的工作流</button>}
              {['template','card'].includes(value.kind)&&<button className="ink" disabled={!row||busy} onClick={()=>wrap(()=>install(value))}>
                {row?'加入本书'+resourceTypes[value.kind]:'选中作品后可加入本书'}</button>}
              {active&&<button disabled={busy} onClick={()=>wrap(()=>copy(value,active.author+' · 站内'))}>保存本机副本</button>}
              <button onClick={()=>saveJson(value.title+'-广场资源',value)}>导出资源</button>
              {local&&<button onClick={()=>edit({...value,price:0})}>复制编辑</button>}
              {!!value.body&&<><Clipboard text={pretty(value)}/><Transfer title={value.title} body={pretty(value)} bookId={bookId} seq={seq}/></>}
            </div>
            {value.kind==='course'&&<div className="nk-box">
              <div className="nk-row between"><h3 className="lab-heading"><BookOpen size={16}/>课程练习</h3>
                <button aria-pressed={personal.done.includes(id)} onClick={()=>wrap(async()=>{
                  const done=personal.done.includes(id);
                  doc.set({...personal,done:done?personal.done.filter(x=>x!==id):[...personal.done,id]});
                  if(active&&user&&!done)await act(active.id,{action:'use'});
                })}>{personal.done.includes(id)?'已学完':'标为学完'}</button></div>
              <textarea rows={5} placeholder="练习和学习笔记只存在本机" value={annotation} onChange={e=>doc.set({...personal,notes:{...personal.notes,[id]:e.target.value}})}/>
              <div className="nk-row">
                <button disabled={!annotation.trim()} onClick={()=>open('workflow',annotation)}>带去工作流</button>
                <button disabled={!annotation.trim()} onClick={()=>open('script',annotation)}>带去分集剧本</button>
                <TaskButton bookId={bookId} label="请读者点评" role="reader" title="点评课程练习" disabled={!annotation.trim()}
                  prompt={'请围绕课程练习给出三条可操作的修改建议，区分依据和推测。\n'+value.summary+'\n'+annotation}
                  onResult={answer=>doc.set({...personal,notes:{...personal.notes,[id]:annotation+'\n\n点评\n'+answer}})}/>
              </div></div>}
          </>:active&&!active.access?<div className="nk-box"><b>兑换后查看完整内容　{active.price} 积分</b>
            {!user?<button onClick={()=>open('account')}>登录后兑换</button>:<div className="nk-row"><small>当前余额 {user.balance} 积分</small>
              <button disabled={busy||user.balance<active.price} onClick={()=>{
                if(window.confirm('确认用 '+active.price+' 积分兑换「'+active.title+'」？积分会记入作者账户。'))action({action:'buy',price:active.price});
              }}>确认兑换</button></div>}</div>:<p>读取内容…</p>}
        </section>}
        {active&&<section className="nk-box"><h3 className="lab-heading"><MessagesSquare size={16}/>讨论 · {active.comments}</h3>
          {user&&active.active?<><textarea rows={3} aria-label="写回复" value={comment} maxLength={6000} placeholder="回复会显示在当前空间，请勿贴入私密稿件。" onChange={e=>type(e.target.value)}/>
            <div className="nk-row between"><small>以 {user.name} 发布到 {hub.site||'本机空间'}</small><button disabled={busy||!comment.trim()} onClick={()=>action({action:'reply',text:comment})}>发布回复</button></div></>:
            !user&&<button onClick={()=>open('account')}>登录参与讨论</button>}
          {detail.data?.replies.map(r=><div key={r.id} className="nk-stack rule"><div className="nk-row between">
            <small>{r.author} · {formatLocalTime(r.created)}</small>{(r.mine||user?.moderator)&&<button className="flat danger" disabled={busy} onClick={()=>{
              if(window.confirm('移除此回复？'))wrap(async()=>{await hub.call('replies/'+encodeURIComponent(r.id),undefined,'DELETE');await reload();});
            }}>移除</button>}</div><p className="lab-text">{r.text}</p></div>)}
        </section>}
      </div>
    </div>
    {draft&&<CreateResource {...{hub,busy,draft,edit,sharing}} assets={assets.items} flows={[...flows.value,...exampleFlows]}
      save={v=>wrap(()=>copy(v,'我的创作'))}/>}
    {sending&&<Modal title="核对分享内容" close={()=>sharing(null)} busy={busy}>
      <div className="nk-body nk-stack"><p className="warn">将以 {user?.name} 的名义发布到 {hub.site||'本机空间'}。请确认有权分享，且没有夹带原文、未公开设定或密钥。</p>
        <h2>{sending.title} · {sending.price?sending.price+' 积分':'免费'}</h2><p>{sending.summary}</p><small>{sending.tags}</small>
        <ResourceBody item={sending}/><details><summary>全部提交字段</summary><pre>{JSON.stringify(sending,null,2)}</pre></details></div>
      <footer className="nk-row between"><button disabled={busy} onClick={()=>sharing(null)}>返回编辑</button>
        <button className="ink" disabled={busy||!user} onClick={()=>wrap(()=>send(sending))}>确认发布</button></footer></Modal>}
  </>;
}

function ResourceBody({item}:{item:Resource}){
  const flow=item.workflow;
  if(!flow)return <div className="lab-preview"><Markdown body={pretty(item)}/></div>;
  return <div className="nk-stack">
    <p>{flow.fields.length} 项输入 · {flow.steps.length} 步 · {flow.auto?'连续':'逐步'}运行</p>
    <div className="nk-row">{flow.fields.map(f=><span className="lab-pill" key={f.name}>{f.label} · @{f.name}</span>)}</div>
    {flow.steps.map((s,i)=><details className="nk-box" key={s.out}><summary>第 {i+1} 步　{s.label} · {s.local?'本地':s.role}</summary>
      <p className="lab-text">{s.prompt}</p><small>追加引用　{s.refs.join('、')||'无'}　输出 @{s.out}</small></details>)}
    <details><summary>输出排版</summary><div className="lab-preview">{flow.layout}</div></details>
  </div>;
}
function CreateResource({draft,edit,assets,flows,save,hub,busy,sharing}:{
  draft:Resource;edit:(v:Resource|null)=>void;assets:ReturnType<typeof useAssets>['items'];flows:Flow[];
  save:(v:Resource)=>void;hub:Hub;busy:boolean;sharing:(v:Resource)=>void;
}){
  const patch=(v:Partial<Resource>)=>edit({...draft,...v});
  const checked=resourceSchema.safeParse(draft),canPay=!!hub.query.data?.plans.length&&draft.kind!=='post';
  const related=assets.filter(x=>x.kind===draft.kind);
  return <Modal title="创作与分享" close={()=>edit(null)} busy={busy}>
    <div className="nk-body nk-stack">
      <div className="nk-tabs">{allKinds.map(k=><button key={k} aria-pressed={draft.kind===k} onClick={()=>{
        if(draft.kind===k)return;
        if((draft.body||draft.workflow||draft.title)&&!window.confirm('切换类型会清空本次表单，继续吗？'))return;
        edit(base(k));
      }}>{resourceTypes[k]}</button>)}</div>
      {draft.kind==='workflow'?<><label>选一个工作流　<select value={draft.workflow?.id??''} onChange={e=>{
        const f=flows.find(x=>x.id===e.target.value);
        if(f)patch({title:f.title,summary:f.desc,workflow:{...f,fields:f.fields.map(x=>({...x,initial:''}))}});
      }}><option value="">选择…</option>{flows.map(x=><option key={x.id} value={x.id}>{x.title}</option>)}</select></label>
        <small>分享时清空输入默认值，不附带历史、作品或运行结果。请再核对步骤中手写的资料。</small></>:
        related.length>0&&<label>带入本书已有内容　<select value="" onChange={e=>{
          const x=related.find(v=>v.id===e.target.value);
          if(x)patch({title:x.name,body:x.value.body,instruction:x.value.constraint,format:x.value.format});
        }}><option value="">选择…</option>{related.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>}
      <div className="nk-fields"><label>标题<input value={draft.title} maxLength={140} onChange={e=>patch({title:e.target.value})}/></label>
        <label>标签<input placeholder="对白、推理、细纲…" maxLength={160} value={draft.tags} onChange={e=>patch({tags:e.target.value})}/></label></div>
      <label>简介与用法<textarea rows={2} maxLength={1000} value={draft.summary} onChange={e=>patch({summary:e.target.value})}/></label>
      {draft.kind==='workflow'?draft.workflow&&<ResourceBody item={draft}/>:<label>正文<textarea rows={9} maxLength={30000}
        placeholder={draft.kind==='template'?'用 {{人物}} 或 {{情境}} 声明输入项':'可用 ## 标题 和 **重点** 排版'} value={draft.body} onChange={e=>patch({body:e.target.value})}/></label>}
      {draft.kind==='template'&&<div className="nk-fields"><label>约束<textarea value={draft.instruction} onChange={e=>patch({instruction:e.target.value})}/></label>
        <label>输出格式<textarea value={draft.format} onChange={e=>patch({format:e.target.value})}/></label></div>}
      {canPay&&<label>兑换积分　<input type="number" min={0} max={100000} value={draft.price} onChange={e=>patch({price:+e.target.value})}/>　设为 0 免费分享。</label>}
      {!hub.user&&<small>可以直接存本机。要发布到所在空间，请先到作者中心登录。</small>}
      {!checked.success&&<small>请填写标题、简介和对应内容，检查工作流格式和各项长度。</small>}
    </div>
    <footer className="nk-row between"><button disabled={busy||!checked.success} onClick={()=>{if(checked.success)save(checked.data);}}>只存本机</button>
      <button className="ink" disabled={busy||!hub.user||!checked.success} onClick={()=>{if(checked.success)sharing({...checked.data,price:canPay?draft.price:0});}}>预览发布</button></footer>
  </Modal>;
}

