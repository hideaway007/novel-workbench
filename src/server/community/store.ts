import {randomBytes,randomUUID,createHash} from 'node:crypto';
import type {SqliteDb} from '../db/connection.js';
import type {HubState,Listing,LocalVaultPlan,Plan,Resource} from '../../shared/community.js';

export class CommunityError extends Error{
  constructor(message:string,readonly status:400|403|404|409|429|502=400){super(message);}
}
export const opaque=()=>randomBytes(32).toString('hex');
export const fingerprint=(secret:string)=>createHash('sha256').update(secret).digest('hex');
export const date=()=>new Date().toISOString();
export function initialize(db:SqliteDb){
  db.exec(`CREATE TABLE IF NOT EXISTS hub_accounts(
    id TEXT PRIMARY KEY, name TEXT NOT NULL COLLATE NOCASE UNIQUE, salt TEXT, digest TEXT, wx TEXT UNIQUE,
    credits INTEGER NOT NULL DEFAULT 0 CHECK(credits>=0),quota INTEGER NOT NULL DEFAULT 52428800, created TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hub_sessions(
    fingerprint TEXT PRIMARY KEY, account TEXT NOT NULL REFERENCES hub_accounts(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS hub_wechat(
    state TEXT PRIMARY KEY, device TEXT NOT NULL, expires INTEGER NOT NULL, account TEXT REFERENCES hub_accounts(id)
  );
  CREATE TABLE IF NOT EXISTS hub_resources(
    id TEXT PRIMARY KEY,author TEXT NOT NULL REFERENCES hub_accounts(id),kind TEXT NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,
    tags TEXT NOT NULL, price INTEGER NOT NULL CHECK(price>=0), content TEXT NOT NULL, created TEXT NOT NULL,active INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS hub_resources_author ON hub_resources(author,created);
  CREATE TABLE IF NOT EXISTS hub_replies(
    id TEXT PRIMARY KEY,resource TEXT NOT NULL REFERENCES hub_resources(id),author TEXT NOT NULL REFERENCES hub_accounts(id),body TEXT NOT NULL,created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hub_replies_resource ON hub_replies(resource,created);
  CREATE TABLE IF NOT EXISTS hub_marks(
    resource TEXT NOT NULL REFERENCES hub_resources(id),account TEXT NOT NULL REFERENCES hub_accounts(id),action TEXT NOT NULL,
    created TEXT NOT NULL,PRIMARY KEY(resource,account,action)
  );
  CREATE TABLE IF NOT EXISTS hub_ledger(
    id TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES hub_accounts(id),ref TEXT NOT NULL,amount INTEGER NOT NULL,reason TEXT NOT NULL,
    created TEXT NOT NULL,UNIQUE(account,ref)
  );
  CREATE TABLE IF NOT EXISTS hub_vault(
    id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES hub_accounts(id),name TEXT NOT NULL,contents TEXT NOT NULL,bytes INTEGER NOT NULL,created TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hub_vault_owner ON hub_vault(owner,created);
  CREATE TABLE IF NOT EXISTS hub_memberships(
    order_id TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES hub_accounts(id),title TEXT NOT NULL,extraMB INTEGER NOT NULL,ends TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hub_active_members ON hub_memberships(account,ends);
  CREATE TABLE IF NOT EXISTS hub_orders(
    id TEXT PRIMARY KEY,account TEXT NOT NULL REFERENCES hub_accounts(id),plan TEXT NOT NULL,checkout TEXT UNIQUE,
    state TEXT NOT NULL DEFAULT 'pending',created TEXT NOT NULL
  );`);
}
export interface Member{id:string;name:string;credits:number;quota:number;memberships:NonNullable<HubState['user']>['memberships']}

// 本机扩容和付费订单共享到期、配额逻辑。独立前缀只记录本机开通，不写入订单和积分流水。
export const localVaultOffer={id:'local-vault-200-v1',name:'本机扩容',extraMB:200,memberDays:30};
const localPrefix=localVaultOffer.id+'/';
const localDuration=localVaultOffer.memberDays*86400000;
export function localVaultPlan(db:SqliteDb,account?:string):LocalVaultPlan{
  const now=date();
  const rows=account?db.prepare(`SELECT ends FROM hub_memberships
    WHERE account=? AND order_id LIKE ? ORDER BY ends DESC LIMIT 30`)
    .all(account,localPrefix+'%') as {ends:string}[]:[];
  return {...localVaultOffer,records:rows.map(({ends})=>({
    started:new Date(Date.parse(ends)-localDuration).toISOString(),until:ends,active:ends>now
  }))};
}
export function activateLocalVault(db:SqliteDb,account:string,requestId:string){
  const key=localPrefix+account+'/'+requestId;
  const current=db.prepare(`SELECT ends FROM hub_memberships WHERE account=? AND order_id LIKE ?
    AND (ends>? OR order_id=?) ORDER BY ends DESC LIMIT 1`).get(account,localPrefix+'%',date(),key) as {ends:string}|undefined;
  if(current)return {activated:false,until:current.ends};
  const until=new Date(Date.now()+localDuration).toISOString();
  db.prepare('INSERT INTO hub_memberships(order_id,account,title,extraMB,ends) VALUES(?,?,?,?,?)')
    .run(key,account,localVaultOffer.name,localVaultOffer.extraMB,until);
  return {activated:true,until};
}
export function loginToken(db:SqliteDb,id:string){
  const token=opaque();
  db.prepare('DELETE FROM hub_sessions WHERE expires<=?').run(Date.now());
  db.prepare('INSERT INTO hub_sessions VALUES(?,?,?)').run(fingerprint(token),id,Date.now()+7*86400000);
  return token;
}
export function member(db:SqliteDb,token:string){
  if(!token||token.length!==64)return null;
  const row=db.prepare(`SELECT a.id,a.name,a.credits,a.quota FROM hub_accounts a JOIN hub_sessions s ON a.id=s.account
      WHERE s.fingerprint=? AND s.expires>?`).get(fingerprint(token),Date.now()) as Omit<Member,'memberships'>|undefined;
  if(!row)return null;
  const memberships=db.prepare('SELECT title,extraMB,ends AS until FROM hub_memberships WHERE account=? AND ends>? ORDER BY ends')
    .all(row.id,date()) as Member['memberships'];
  return {...row,memberships,quota:row.quota+memberships.reduce((sum,m)=>sum+m.extraMB*1048576,0)};
}
export const used=(db:SqliteDb,user:string)=>db.prepare('SELECT COALESCE(SUM(bytes),0) FROM hub_vault WHERE owner=?').pluck().get(user) as number;
export function overview(db:SqliteDb,u:Member,moderator:boolean):NonNullable<HubState['user']>{
  const id=u.id;
  const metric=(sql:string)=>db.prepare(sql).pluck().get(id) as number;
  const count=(action:string)=>metric("SELECT COUNT(*) FROM hub_marks m JOIN hub_resources r ON m.resource=r.id WHERE r.author=? AND m.account<>r.author AND m.action='"+action+"'");
  const orders=db.prepare('SELECT id AS orderId,state,created,plan FROM hub_orders WHERE account=? AND checkout IS NOT NULL ORDER BY rowid DESC LIMIT 60')
    .all(id) as {orderId:string;state:'pending'|'paid'|'expired';created:string;plan:string}[];
  return {id,name:u.name,memberships:u.memberships,balance:u.credits,quota:u.quota,used:used(db,id),moderator,
    ledger:db.prepare('SELECT id,amount,created,reason FROM hub_ledger WHERE account=? ORDER BY rowid DESC LIMIT 120').all(id) as NonNullable<HubState['user']>['ledger'],
    vault:db.prepare('SELECT id,name,bytes,created FROM hub_vault WHERE owner=? ORDER BY rowid DESC').all(id) as NonNullable<HubState['user']>['vault'],
    orders:orders.map(({plan,...order})=>({...order,...JSON.parse(plan) as Plan})),
    count:metric('SELECT COUNT(*) FROM hub_resources WHERE active=1 AND author=?'),stars:count('star'),uses:count('use'),sales:count('buy'),
    earned:metric("SELECT COALESCE(SUM(amount),0) FROM hub_ledger WHERE ref LIKE 'sale/%' AND account=?"),
    replies:metric('SELECT COUNT(*) FROM hub_replies m JOIN hub_resources r ON m.resource=r.id WHERE r.author=? AND m.author<>r.author')};
}
export function entries(db:SqliteDb,user:string='',filter:'all'|'mine'|'stars'|'bought'='all',target='',q=''):Listing[]{
  const where=filter==='mine'?'r.author=@u':filter==='bought'?"EXISTS(SELECT 1 FROM hub_marks WHERE resource=r.id AND account=@u AND action='buy')":
    filter==='stars'?"EXISTS(SELECT 1 FROM hub_marks WHERE resource=r.id AND account=@u AND action='star')":'r.active=1';
  const stats=(action:string)=>`(SELECT COUNT(*) FROM hub_marks WHERE resource=r.id AND action='${action}' AND account<>r.author)`;
  const sql=`SELECT r.id,r.kind,r.title,r.summary,r.price,r.tags,r.created,r.active,u.name AS author,r.author=@u AS owner,
    (r.price=0 OR r.author=@u OR EXISTS(SELECT 1 FROM hub_marks WHERE resource=r.id AND account=@u AND action='buy')) AS access,
    EXISTS(SELECT 1 FROM hub_marks WHERE resource=r.id AND account=@u AND action='star') AS starred,
    ${stats('star')} AS stars,${stats('use')} AS uses,${stats('buy')} AS buyers,
    (SELECT COUNT(*) FROM hub_replies WHERE resource=r.id) AS comments
    FROM hub_resources r JOIN hub_accounts u ON u.id=r.author
    WHERE (r.active=1 OR r.author=@u OR EXISTS(SELECT 1 FROM hub_marks WHERE resource=r.id AND account=@u AND action='buy'))
    AND (${target?'r.id=@target':where}) AND instr(lower(r.title||r.summary||r.tags||u.name),lower(@q))>0
    ORDER BY r.rowid DESC LIMIT 500`;
  const rows=db.prepare(sql).all(target?{u:user,target,q}:{u:user,q}) as Listing[];
  return rows.map(x=>({...x,active:!!x.active,owner:!!x.owner,access:!!x.access,starred:!!x.starred}));
}
export function one(db:SqliteDb,id:string,user=''){
  const item=entries(db,user,'all',id)[0];
  if(!item||!id)throw new CommunityError('这份资源已下架或不存在。',404);
  return item;
}
export function readResource(db:SqliteDb,id:string):Resource{
  return JSON.parse(db.prepare('SELECT content FROM hub_resources WHERE id=?').pluck().get(id) as string) as Resource;
}
export function credit(db:SqliteDb,account:string,amount:number,ref:string,reason:string){
  db.prepare('INSERT INTO hub_ledger VALUES(?,?,?,?,?,?)').run(randomUUID(),account,ref,amount,reason,date());
  if(!db.prepare('UPDATE hub_accounts SET credits=credits+? WHERE id=? AND credits+?>=0').run(amount,account,amount).changes)
    throw new CommunityError('可用积分不足，未完成交易。',409);
}
