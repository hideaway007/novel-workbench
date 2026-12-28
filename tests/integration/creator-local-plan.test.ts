import {randomUUID} from 'node:crypto';
import {expect,it} from 'vitest';
import {community} from '../../src/server/community/app';
import {openDatabase} from '../../src/server/db/connection';
import type {HubState} from '../../src/shared/community';

it('本机扩容真实改变副本限额，重复开通不叠加，过期不删除副本，站点没有开通通道',async()=>{
  const db=openDatabase(':memory:'),hostedDB=openDatabase(':memory:');
  try{
    const app=community(db),site=community(hostedDB,{hosted:true,origin:'https://example.invalid'});
    function send(path:string,token='',body?:unknown,target=app){
      return target.request('/api/community/'+path,{method:body?'POST':'GET',
        headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    }
    async function register(name:string){
      const reply=await send('register','',{name,password:randomUUID()});
      return ((await reply.json()) as {token:string}).token;
    }
    const state=async(token:string,target=app)=>await (await send('me',token,undefined,target)).json() as HubState;
    const a=await register('本地甲'),b=await register('本地乙');
    const initial=await state(a),offer=initial.localPlan!;
    expect(initial.user!.quota).toBe(50*1048576);
    expect(offer).toMatchObject({extraMB:200,memberDays:30,records:[]});
    const input={planId:offer.id,requestId:randomUUID()};
    expect((await send('local-plan','',input)).status).toBe(403);
    expect((await send('local-plan',a,{...input,extraMB:900})).status).toBe(400);
    expect((await send('local-plan',a,input,site)).status).toBe(404);
    expect((await state('',site)).localPlan).toBeUndefined();
    // 将这个临时账号基础上限缩小，直接验证上传限制，不创建大文件。
    db.prepare('UPDATE hub_accounts SET quota=64 WHERE id=?').run(initial.user!.id);
    const file={v:1,salt:'0'.repeat(24),iv:'1'.repeat(16),content:'2'.repeat(100)};
    const upload=()=>send('vault',a,{name:'临时稿',file});
    expect((await upload()).status).toBe(409);
    const activations=await Promise.all([send('local-plan',a,input),send('local-plan',a,{...input,requestId:randomUUID()})]);
    const replies=await Promise.all(activations.map(r=>r.json() as Promise<{activated:boolean}>));
    expect(replies.filter(r=>r.activated)).toHaveLength(1);
    expect(await (await send('local-plan',a,input)).json()).toMatchObject({activated:false});
    const after=await state(a);
    expect(after.user).toMatchObject({balance:0,quota:64+200*1048576,ledger:[],orders:[]});
    expect(after.localPlan!.records).toHaveLength(1);
    const record=after.localPlan!.records[0]!;
    expect(Date.parse(record.until)-Date.parse(record.started)).toBe(30*86400000);
    expect(record.active).toBe(true);
    expect((await state(b)).localPlan!.records).toHaveLength(0);
    const stored=await upload();
    expect(stored.status).toBe(200);
    const id=((await stored.json()) as {id:string}).id;
    db.prepare("UPDATE hub_memberships SET ends='2020-01-01T00:00:00.000Z' WHERE account=?").run(initial.user!.id);
    const expired=await state(a);
    expect(expired.user!.quota).toBe(64);
    expect(expired.localPlan!.records[0]!.active).toBe(false);
    expect((await upload()).status).toBe(409);
    expect((await send('vault/'+id,b)).status).toBe(404);
    expect(await (await send('vault/'+id,a)).json()).toEqual({file});
    expect(await (await send('local-plan',a,{...input,requestId:randomUUID()})).json()).toMatchObject({activated:true});
    expect((await state(a)).localPlan!.records).toHaveLength(2);
  }finally{db.close();hostedDB.close();}
});
