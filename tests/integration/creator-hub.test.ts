import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {openDatabase,type SqliteDb} from '../../src/server/db/connection';
import {community} from '../../src/server/community/app';
import {settle,type CheckoutEvidence} from '../../src/server/community/integrations';
import type {HubState,ResourceDetail} from '../../src/shared/community';
import {registerMedia} from '../../src/server/http/media-routes';
import {silentWave} from '../fixtures/test-wav';
import {Hono} from 'hono';
import {runMigrations} from '../../src/server/db/migrate';
import type {AppDependencies} from '../../src/server/http/app';

const plan={id:'ten',name:'隔离套餐',amount:500,credits:10,extraMB:1,currency:'cny'} as const;
const settings={hosted:true,origin:'https://example.invalid',checkout:{api:'sk_test_offline',signing:'whsec_test',plans:[plan]}};
describe('创作者空间',()=>{
  let db:SqliteDb,app:ReturnType<typeof community>;
  beforeEach(()=>{db=openDatabase(':memory:');app=community(db,settings);});
  afterEach(()=>{db.close();vi.unstubAllGlobals();});
  async function send(path:string,token='',body?:unknown,method?:string){
    return app.request('/api/community/'+path,{method:method??(body?'POST':'GET'),
      headers:{Authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
  }
  async function signup(name:string){
    const r=await send('register','',{name,password:crypto.randomUUID()});
    expect(r.status).toBe(200);return ((await r.json()) as {token:string}).token;
  }
  async function me(token:string){return ((await (await send('me',token)).json()) as HubState).user!;}
  it('隔离书库与站点，拒绝越权读写、无效签名和错误登录',async()=>{
    const a=await signup('阿甲'),b=await signup('小乙');
    expect((await app.request('/api/books')).status).toBe(404);
    expect((await send('payment/webhook','',{id:'missing'})).status).toBe(400);
    const payload={name:'私人',file:{v:1,salt:'0'.repeat(24),iv:'1'.repeat(16),content:'2'.repeat(80)}};
    const {id}=await (await send('vault',a,payload)).json() as {id:string};
    expect((await send('vault/'+id,b)).status).toBe(404);
    expect(await (await send('vault/'+id,b,undefined,'DELETE')).json()).toMatchObject({ok:false});
    expect((await send('vault/'+id,a)).status).toBe(200);
    expect((await send('login','',{name:'阿甲',password:crypto.randomUUID()})).status).toBe(403);
    expect((await send('logout',a,{})).ok).toBe(true);
    expect(await me(a)).toBeNull();
  });
  it('只有可信订单发放权益，重复通知和重复兑换不会重复入账',async()=>{
    const a=await signup('甲作者'),b=await signup('乙读者'),buyer=await me(b);
    const {id}=await (await send('market',a,{kind:'template',price:6,title:'台词测试',tags:'台词',body:'付费资源的指令',summary:'性格练习'})).json() as {id:string};
    const query=async()=>await (await send('market/'+id,b)).json() as ResourceDetail;
    expect((await query()).resource).toBeNull();
    const buy=()=>send('market/'+id+'/act',b,{action:'buy',price:6});
    expect((await buy()).status).toBe(409);
    db.prepare('INSERT INTO hub_orders(id,account,plan,checkout,created) VALUES(?,?,?,?,?)').run('order',buyer.id,JSON.stringify(plan),'session','now');
    const payment:CheckoutEvidence={mode:'payment',id:'session',metadata:{order:'order',account:buyer.id},amount_total:500,currency:'cny',status:'complete',payment_status:'paid'};
    expect(settle(db,{...payment,amount_total:1})).toBe(false);
    expect(settle(db,{...payment,id:'wrong'})).toBe(false);
    expect(settle(db,{...payment,payment_status:'unpaid'})).toBe(false);
    expect((await me(b)).balance).toBe(0);
    expect(settle(db,payment)).toBe(true);expect(settle(db,payment)).toBe(true);
    expect((await me(b)).balance).toBe(10);
    expect((await me(b)).quota).toBe(buyer.quota+1048576);
    db.prepare('INSERT INTO hub_orders(id,account,plan,checkout,created) VALUES(?,?,?,?,?)').run('temporary',buyer.id,JSON.stringify({...plan,credits:0,memberDays:30}),'two','now');
    expect(settle(db,{...payment,metadata:{order:'temporary',account:buyer.id},id:'two'})).toBe(true);
    expect((await me(b)).quota).toBe(buyer.quota+2*1048576);
    db.prepare("UPDATE hub_memberships SET ends='2020-01-01T00:00:00.000Z'").run();
    expect((await me(b)).quota).toBe(buyer.quota+1048576);
    expect((await buy()).ok).toBe(true);expect((await buy()).ok).toBe(true);
    expect((await me(b)).balance).toBe(4);expect((await me(a)).earned).toBe(6);
    expect((await query()).resource?.body).toContain('付费资源');
    expect((await send('market/'+id+'/act',b,{action:'withdraw'})).status).toBe(403);
    await send('market/'+id+'/act',b,{action:'reply',text:'测试讨论'});
    await send('market/'+id+'/act',b,{action:'use'});await send('market/'+id+'/act',b,{action:'use'});
    expect((await me(a)).uses).toBe(1);expect((await me(a)).replies).toBe(1);
    await send('market/'+id+'/act',a,{action:'withdraw'});
    expect((await query()).resource?.title).toBe('台词测试');
  });
  it('媒体请求使用已选服务商，重放请求不触发第二次调用',async()=>{
    const store=openDatabase(':memory:');
    try{
      runMigrations(store,'');
      const {upsertProvider}=await import('../../src/server/db/settings');
      const secrets={getKey:()=>null,hasKey:()=>false,setKey:()=>{},redact:(v:string)=>v} as unknown as AppDependencies['secrets'];
      upsertProvider(store,secrets,{id:'media',label:'媒体夹具',type:'openai-compatible',baseURL:'http://127.0.0.1:3411/v1'});
      const media=new Hono();
      media.onError((_e,c)=>c.json({ok:false},409));
      registerMedia(media,{db:store,secrets} as AppDependencies);
      const mock=vi.fn().mockResolvedValue(new Response(JSON.stringify({text:'音轨夹具'})));
      vi.stubGlobal('fetch',mock);
      const {items}=await (await media.request('/api/lab/media/providers')).json() as {items:{identity:string}[]};
      const body={provider:'media',task:{kind:'speech',wav:'data:audio/wav;base64,'+silentWave(16000).toString('base64')},model:'test',expected:items[0]!.identity,key:'one'};
      const submit=(data:unknown)=>media.request('/api/lab/global/media',{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json'}});
      expect((await submit({...body,expected:'old'})).status).toBe(409);
      expect((await submit({...body,task:{kind:'speech',wav:'data:audio/wav;base64,UklGRg=='}})).ok).toBe(false);
      expect(mock).not.toHaveBeenCalled();
      expect(await (await submit(body)).json()).toMatchObject({value:'音轨夹具'});
      expect((await submit(body)).status).toBe(409);expect(mock).toHaveBeenCalledTimes(1);
      expect(await (await media.request('/api/lab/media/usage')).json()).toMatchObject({items:[{key:'one',kind:'speech',units:1,state:'ready'}]});
      expect(mock.mock.calls[0]?.[0]).toContain('/v1/audio/transcriptions');
    }finally{store.close();}
  });
});

