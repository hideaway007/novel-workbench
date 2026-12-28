import {Hono,type Context} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {randomUUID,scrypt,timingSafeEqual} from 'node:crypto';
import {z} from 'zod';
import {identityForm,resourceSchema,vaultUpload,type HubState,type Reply} from '../../shared/community.js';
import {writeTx,type SqliteDb} from '../db/connection.js';
import {activateLocalVault,CommunityError,credit,date,entries,fingerprint,initialize,localVaultOffer,localVaultPlan,loginToken,member,one,opaque,overview,readResource,used} from './store.js';
import {integrations,type HubOptions} from './integrations.js';

const path='/api/community';
const derive=(pass:string,salt:string)=>new Promise<Buffer>((resolve,reject)=>
  scrypt(pass,salt,64,{N:32768,r:8,p:3,maxmem:67108864},(err,key)=>err?reject(err):resolve(key)));
const bearer=(c:Context)=>c.req.header('authorization')?.match(/^Bearer ([0-9a-f]{64})$/)?.[1]??'';
export function community(db:SqliteDb,opts:HubOptions={}){
  initialize(db);
  const app=new Hono();
  const localOnly=!opts.hosted&&!opts.origin&&!opts.checkout;
  const limits=new Map<string,number[]>();
  const throttle=(c:Context)=>{
    const from=opts.hosted?(c.req.header('x-real-ip')??'hosted'):'local';
    const now=Date.now(),recent=(limits.get(from)??[]).filter(t=>t>now-60000);
    if(recent.length>=16)throw new CommunityError('操作频繁，请一分钟后再试。',429);
    if(limits.size>3000)for(const [k,times] of limits)if(times.at(-1)!<=now-60000)limits.delete(k);
    recent.push(now);limits.set(from,recent);
  };
  const requireUser=(c:Context)=>{
    const u=member(db,bearer(c));if(!u)throw new CommunityError('请先登录当前作者空间。',403);return u;
  };
  const moderator=(id:string)=>!!opts.moderators?.includes(id);
  app.use(path+'/*',async(c,next)=>{
    c.header('Cache-Control','no-store');
    c.header('Referrer-Policy','no-referrer');
    c.header('X-Content-Type-Options','nosniff');
    if(opts.hosted){
      const origin=c.req.header('origin');
      if(origin&&(origin===opts.origin||/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(origin))){
        c.header('Access-Control-Allow-Origin',origin);c.header('Vary','Origin');
        c.header('Access-Control-Allow-Headers','Content-Type, Authorization');
        c.header('Access-Control-Allow-Methods','GET, POST, DELETE, OPTIONS');
      }else if(origin)return c.json({error:{message:'不接受此来源。'}},403);
      if(c.req.method==='OPTIONS')return c.body(null,204);
    }
    await next();
  });
  app.use(path+'/*',bodyLimit({maxSize:27000000,onError:c=>c.json({error:{message:'请求内容超过限额。'}},413)}));
  app.onError((e,c)=>{
    if(e instanceof CommunityError)return c.json({error:{message:e.message}},e.status);
    if(e instanceof z.ZodError||e instanceof SyntaxError)return c.json({error:{message:'请检查名称、内容格式、口令长度或文件大小。'}},400);
    return c.json({error:{message:'作者空间暂时不可用，请稍后再试。'}},500);
  });
  app.get(path+'/me',c=>{
    const u=member(db,bearer(c));
    const state:HubState={hosted:!!opts.hosted,invited:!!opts.invite,wechat:!!opts.wechat,plans:opts.checkout?.plans??[],
      ...(localOnly?{localPlan:localVaultPlan(db,u?.id)}:{}),
      user:u?overview(db,u,moderator(u.id)):null};
    return c.json(state);
  });
  if(localOnly)app.post(path+'/local-plan',async c=>{
    const input=z.object({planId:z.literal(localVaultOffer.id),requestId:z.string().regex(/^[a-zA-Z0-9-]{12,64}$/)}).strict().parse(await c.req.json());
    return c.json(writeTx(db,()=>activateLocalVault(db,requireUser(c).id,input.requestId)));
  });
  app.post(path+'/register',async c=>{
    throttle(c);
    const {name,password,invite}=identityForm.parse(await c.req.json());
    if(opts.invite&&invite!==opts.invite)throw new CommunityError('请输入站点邀请码。',403);
    const id=randomUUID(),salt=opaque(),digest=await derive(password,salt);
    const result=db.prepare('INSERT OR IGNORE INTO hub_accounts(id,name,salt,digest,created) VALUES(?,?,?,?,?)')
      .run(id,name,salt,digest.toString('hex'),date());
    if(!result.changes)throw new CommunityError('此作者名已被使用。',409);
    return c.json({token:loginToken(db,id)});
  });
  app.post(path+'/login',async c=>{
    throttle(c);
    const {name,password}=identityForm.parse(await c.req.json());
    const row=db.prepare('SELECT id,salt,digest FROM hub_accounts WHERE name=? AND digest IS NOT NULL').get(name) as {id:string;salt:string;digest:string}|undefined;
    const attempt=await derive(password,row?.salt??opaque());
    if(!row||!timingSafeEqual(Buffer.from(row.digest,'hex'),attempt))throw new CommunityError('作者名或口令不正确。',403);
    return c.json({token:loginToken(db,row.id)});
  });
  app.post(path+'/logout',c=>{
    db.prepare('DELETE FROM hub_sessions WHERE fingerprint=?').run(fingerprint(bearer(c)));return c.json({ok:true});
  });
  app.get(path+'/market',c=>{
    const filter=z.enum(['mine','stars','bought','all']).parse(c.req.query('filter')||'all');
    const user=filter==='all'?member(db,bearer(c)):requireUser(c);
    return c.json({items:entries(db,user?.id,filter,'',c.req.query('q')?.slice(0,180))});
  });
  app.get(path+'/market/:id',c=>{
    const user=member(db,bearer(c)),item=one(db,c.req.param('id')!,user?.id);
    const replies=db.prepare(`SELECT r.id,a.name AS author,r.body AS text,r.created,r.author=? AS mine FROM hub_replies r
      JOIN hub_accounts a ON a.id=r.author WHERE resource=? ORDER BY r.rowid DESC LIMIT 300`).all(user?.id??'',item.id) as Reply[];
    return c.json({item,resource:item.access?readResource(db,item.id):null,replies:replies.map(r=>({...r,mine:!!r.mine}))});
  });
  app.post(path+'/market',async c=>{
    const u=requireUser(c),resource=resourceSchema.parse(await c.req.json());
    const id=randomUUID();
    if(JSON.stringify(resource).length>600000)throw new CommunityError('资源过大。');
    if(resource.price&&!opts.checkout)throw new CommunityError('此空间未配置支付服务，仅支持免费分享。');
    db.prepare('INSERT INTO hub_resources(id,author,kind,title,summary,tags,price,content,created) VALUES(?,?,?,?,?,?,?,?,?)')
      .run(id,u.id,resource.kind,resource.title,resource.summary,resource.tags,resource.price,JSON.stringify(resource),date());
    return c.json({id});
  });
  app.post(path+'/market/:id/act',async c=>{
    const u=requireUser(c),id=c.req.param('id')!;
    const input=z.discriminatedUnion('action',[
      z.object({action:z.enum(['star','unstar','use','withdraw'])}),
      z.object({action:z.literal('buy'),price:z.number().int().positive()}),
      z.object({action:z.literal('reply'),text:z.string().trim().min(1).max(6000)})
    ]).parse(await c.req.json());
    return c.json(writeTx(db,()=>{
      const item=one(db,id,u.id);
      if(input.action==='withdraw'){
        if(!item.owner&&!moderator(u.id))throw new CommunityError('仅作者或管理员能下架。',403);
        db.prepare('UPDATE hub_resources SET active=0 WHERE id=?').run(id);
      }else if(input.action==='unstar')db.prepare("DELETE FROM hub_marks WHERE account=? AND resource=? AND action='star'").run(u.id,id);
      else if(input.action==='use'||input.action==='star'){
        if(input.action==='use'&&!item.access)throw new CommunityError('需要先取得该资源。',403);
        db.prepare('INSERT OR IGNORE INTO hub_marks VALUES(?,?,?,?)').run(id,u.id,input.action,date());
      }else if(input.action==='reply'){
        if(!item.active)throw new CommunityError('已下架。');
        db.prepare('INSERT INTO hub_replies VALUES(?,?,?,?,?)').run(randomUUID(),id,u.id,input.text,date());
      }else if(input.action==='buy'){
        if(item.access)return {ok:true};
        if(!item.active||input.price!==item.price)throw new CommunityError('资源价格或状态已变化，请刷新确认。',409);
        const author=db.prepare('SELECT author FROM hub_resources WHERE id=?').pluck().get(id) as string;
        credit(db,u.id,-item.price,'buy/'+id,'兑换 · '+item.title);
        credit(db,author,item.price,'sale/'+id+'/'+u.id,'创作激励 · '+item.title);
        db.prepare("INSERT INTO hub_marks VALUES(?,?,'buy',?)").run(id,u.id,date());
      }
      return {ok:true};
    }));
  });
  app.delete(path+'/replies/:id',c=>{
    const u=requireUser(c);
    if(!db.prepare('DELETE FROM hub_replies WHERE id=? AND (author=? OR ?=1)').run(c.req.param('id')!,u.id,Number(moderator(u.id))).changes)
      throw new CommunityError('仅本人或管理员可移除此回复。',403);
    return c.json({ok:true});
  });
  app.post(path+'/vault',async c=>{
    const {name,file}=vaultUpload.parse(await c.req.json());
    const contents=JSON.stringify(file),bytes=Buffer.byteLength(contents),id=randomUUID();
    return c.json(writeTx(db,()=>{
      const u=requireUser(c);
      if(used(db,u.id)+bytes>u.quota)throw new CommunityError('空间不足，请先下载并整理旧副本。',409);
      db.prepare('INSERT INTO hub_vault VALUES(?,?,?,?,?,?)').run(id,u.id,name,contents,bytes,date());
      return {id};
    }));
  });
  app.get(path+'/vault/:id',c=>{
    const u=requireUser(c);
    const value=db.prepare('SELECT contents FROM hub_vault WHERE id=? AND owner=?').pluck().get(c.req.param('id')!,u.id) as string|undefined;
    if(!value)throw new CommunityError('找不到这份副本。',404);
    return c.json({file:JSON.parse(value)});
  });
  app.delete(path+'/vault/:id',c=>{
    const u=requireUser(c);
    const result=db.prepare('DELETE FROM hub_vault WHERE id=? AND owner=?').run(c.req.param('id')!,u.id);
    return c.json({ok:!!result.changes});
  });
  integrations(app,db,opts,requireUser,throttle);
  return app;
}

