// 仅挂载作者服务。此进程不读取本机书库、模型配置或密钥。
import {serve} from '@hono/node-server';
import fs from 'node:fs';
import path from 'node:path';
import {openDatabase} from './db/connection.js';
import {community} from './community/app.js';
import {hostedOptions} from './community/integrations.js';

const opts=hostedOptions(process.env),dir=path.resolve(process.env.CREATOR_DIR||'creator-hub');
fs.mkdirSync(dir,{recursive:true,mode:0o700});
const db=openDatabase(path.join(dir,'authors.sqlite3'));
const app=community(db,opts);
const server=serve({fetch:app.fetch,hostname:'127.0.0.1',port:Number(process.env.CREATOR_PORT||3847)});
const close=()=>server.close(()=>db.close());
process.on('SIGINT',close);process.on('SIGTERM',close);

