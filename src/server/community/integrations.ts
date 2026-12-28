import {randomUUID} from 'node:crypto';
import Stripe from 'stripe';
import {z} from 'zod';
import type {Hono,Context} from 'hono';
import {planSpec,type Plan} from '../../shared/community.js';
import {writeTx,type SqliteDb} from '../db/connection.js';
import {CommunityError,credit,date,fingerprint,loginToken,opaque,type Member} from './store.js';

export interface HubOptions{
  hosted?:boolean;origin?:string;wechat?:{id:string;secret:string};checkout?:{api:string;signing:string;plans:Plan[]};
  invite?:string;moderators?:string[];
}
export function hostedOptions(env:NodeJS.ProcessEnv):HubOptions{
  const origin=new URL(env.CREATOR_PUBLIC_URL||'');
  if(origin.protocol!=='https:'||origin.pathname!=='/'||origin.search||origin.hash||origin.username||origin.password)
    throw new Error('CREATOR_PUBLIC_URL 需要为单独的 HTTPS 站点根地址。');
  const opts:HubOptions={hosted:true,origin:origin.origin,invite:env.CREATOR_INVITE,
    moderators:env.CREATOR_MODERATORS?.split(',').map(s=>s.trim()).filter(Boolean)};
  if(env.WX_APP_ID&&env.WX_APP_SECRET)opts.wechat={id:env.WX_APP_ID,secret:env.WX_APP_SECRET};
  if(env.STRIPE_SECRET_KEY&&env.STRIPE_WEBHOOK_SECRET&&env.CREATOR_PLANS){
    const plans=z.array(planSpec).min(1).max(16).parse(JSON.parse(env.CREATOR_PLANS));
    if(new Set(plans.map(p=>p.id)).size!==plans.length)throw new Error('套餐 ID 需要唯一。');
    opts.checkout={api:env.STRIPE_SECRET_KEY,signing:env.STRIPE_WEBHOOK_SECRET,plans};
  }
  return opts;
}
const prefix='/api/community';
type Require=(c:Context)=>Member;
type OrderRecord={account:string;plan:string;checkout:string|null;state:string};
export type CheckoutEvidence=Pick<Stripe.Checkout.Session,'id'|'metadata'|'payment_status'|'amount_total'|'currency'|'status'|'mode'>;
export function settle(db:SqliteDb,s:CheckoutEvidence){
  return writeTx(db,()=>{
    const order=s.metadata?.order,account=s.metadata?.account;
    if(!order||!account)return false;
    const row=db.prepare('SELECT account,plan,checkout,state FROM hub_orders WHERE id=?').get(order) as OrderRecord|undefined;
    if(!row||row.account!==account||(row.checkout&&row.checkout!==s.id)||s.mode!=='payment')return false;
    if(row.state==='paid')return true;
    const plan=JSON.parse(row.plan) as Plan;
    if(plan.amount!==s.amount_total||plan.currency!==s.currency)return false;
    if(s.payment_status!=='paid'){
      if(s.status==='expired')db.prepare("UPDATE hub_orders SET state='expired' WHERE id=? AND state='pending'").run(order);
      return false;
    }
    if(plan.credits)credit(db,account,plan.credits,'paid/'+order,'套餐 · '+plan.name);
    if(plan.memberDays){
      const until=new Date(Date.now()+plan.memberDays*86400000).toISOString();
      db.prepare('INSERT INTO hub_memberships VALUES(?,?,?,?,?)').run(order,account,plan.name,plan.extraMB,until);
    }else if(plan.extraMB)db.prepare('UPDATE hub_accounts SET quota=quota+? WHERE id=?').run(plan.extraMB*1048576,account);
    db.prepare("UPDATE hub_orders SET state='paid',checkout=? WHERE id=?").run(s.id,order);
    return true;
  });
}
export function integrations(app:Hono,db:SqliteDb,opts:HubOptions,requireUser:Require,throttle:(c:Context)=>void){
  if(!opts.hosted||!opts.origin)return;
  const base=opts.origin+prefix;
  const wx=opts.wechat;
  if(wx){
    app.post(prefix+'/wechat/start',async c=>{
      throttle(c);
      const {invite}=z.object({invite:z.string().max(256).optional()}).parse(await c.req.json());
      if(opts.invite&&opts.invite!==invite)throw new CommunityError('该站点需要有效邀请码。',403);
      const state=opaque().slice(0,32),ticket=opaque();
      db.prepare('DELETE FROM hub_wechat WHERE expires<=?').run(Date.now());
      db.prepare('INSERT INTO hub_wechat VALUES(?,?,?,NULL)').run(state,fingerprint(ticket),Date.now()+300000);
      const query=new URLSearchParams({appid:wx.id,redirect_uri:base+'/wechat/callback',response_type:'code',scope:'snsapi_login',state});
      return c.json({ticket,state,url:'https://open.weixin.qq.com/connect/qrconnect?'+query+'#wechat_redirect'});
    });
    app.get(prefix+'/wechat/callback',async c=>{
      const {state,code}=z.object({state:z.string().length(32),code:z.string().min(1).max(256)}).parse(c.req.query());
      const valid=db.prepare('SELECT 1 FROM hub_wechat WHERE state=? AND expires>? AND account IS NULL');
      if(!valid.get(state,Date.now()))return c.text('本次登录已失效，请在工作台重新开始。',400);
      const query=new URLSearchParams({appid:wx.id,secret:wx.secret,code,grant_type:'authorization_code'});
      let who:string;
      try{
        const response=await fetch('https://api.weixin.qq.com/sns/oauth2/access_token?'+query,{redirect:'error',signal:AbortSignal.timeout(15000)});
        who=z.object({openid:z.string().min(1).max(150)}).parse(await response.json()).openid;
      }catch{return c.text('微信授权未完成，请返回工作台重试。',400);}
      const wxId=fingerprint(wx.id+'|'+who);
      writeTx(db,()=>{
        if(!valid.get(state,Date.now()))throw new CommunityError('授权已过期。');
        let id=db.prepare('SELECT id FROM hub_accounts WHERE wx=?').pluck().get(wxId) as string|undefined;
        if(!id){
          id=randomUUID();
          db.prepare('INSERT INTO hub_accounts(id,name,wx,created) VALUES(?,?,?,?)').run(id,'微信作者-'+id.slice(0,10),wxId,date());
        }
        db.prepare('UPDATE hub_wechat SET account=? WHERE state=?').run(id,state);
      });
      return c.text('授权完成。请回到发起登录的叙事工坊，可关闭此页。');
    });
    app.post(prefix+'/wechat/poll',async c=>{
      const {ticket,state}=z.object({ticket:z.string().length(64),state:z.string().length(32)}).parse(await c.req.json());
      const row=db.prepare('SELECT account FROM hub_wechat WHERE state=? AND device=? AND expires>?').get(state,fingerprint(ticket),Date.now()) as {account:string|null}|undefined;
      if(!row)throw new CommunityError('扫码等待已过期。',403);
      if(!row.account)return c.json({token:''});
      db.prepare('DELETE FROM hub_wechat WHERE state=?').run(state);
      return c.json({token:loginToken(db,row.account)});
    });
  }
  const checkout=opts.checkout;
  if(!checkout)return;
  const stripe=new Stripe(checkout.api,{maxNetworkRetries:1,timeout:20000});
  app.get(prefix+'/payment/return',c=>c.text('请回到叙事工坊，在作者中心刷新订单。以服务商确认的支付结果为准。'));
  app.post(prefix+'/orders',async c=>{
    const u=requireUser(c);throttle(c);
    const {sku,orderId,shown}=z.object({sku:z.string(),orderId:z.string().uuid(),shown:planSpec}).parse(await c.req.json());
    const plan=checkout.plans.find(x=>x.id===sku);
    if(!plan||JSON.stringify(plan)!==JSON.stringify(shown))throw new CommunityError('套餐已变更，请刷新后重新确认。',409);
    const info=db.prepare('INSERT OR IGNORE INTO hub_orders(id,account,plan,created) VALUES(?,?,?,?)').run(orderId,u.id,JSON.stringify(plan),date());
    if(!info.changes)throw new CommunityError('订单已存在，请先核对原订单。',409);
    let session:Stripe.Checkout.Session;
    try{
      session=await stripe.checkout.sessions.create({mode:'payment',metadata:{order:orderId,account:u.id},
        success_url:base+'/payment/return',cancel_url:base+'/payment/return',
        line_items:[{quantity:1,price_data:{currency:plan.currency,unit_amount:plan.amount,product_data:{name:plan.name}}}]
      },{idempotencyKey:orderId});
    }catch{throw new CommunityError('未能获取支付页面，请先核对服务商后台订单。',502);}
    db.prepare('UPDATE hub_orders SET checkout=? WHERE id=?').run(session.id,orderId);
    if(!session.url)throw new CommunityError('未取得付款链接。',502);
    return c.json({url:session.url});
  });
  app.post(prefix+'/orders/:id/check',async c=>{
    const u=requireUser(c);throttle(c);
    const ref=db.prepare('SELECT checkout FROM hub_orders WHERE account=? AND id=?').pluck().get(u.id,c.req.param('id')) as string|undefined;
    if(!ref)throw new CommunityError('订单不存在。',404);
    let session:Stripe.Checkout.Session;
    try{session=await stripe.checkout.sessions.retrieve(ref);}
    catch{throw new CommunityError('支付服务暂时不可用。',502);}
    return c.json({paid:settle(db,session)});
  });
  app.post(prefix+'/payment/webhook',async c=>{
    let event:Stripe.Event;
    try{event=stripe.webhooks.constructEvent(await c.req.text(),c.req.header('stripe-signature')??'',checkout.signing);}
    catch{return c.text('invalid signature',400);}
    if(event.type==='checkout.session.completed'||event.type==='checkout.session.async_payment_succeeded'||event.type==='checkout.session.expired')
      settle(db,event.data.object);
    return c.json({received:true});
  });
}

