import {test,expect,type Page,type APIRequestContext} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {unzipSync,strFromU8} from 'fflate';
const b=(p:Page,name:string)=>p.getByRole('button',{name,exact:true});
const draft='小陈说：“这不是我的信。”\n她却拿起了信封。';
async function book(request:APIRequestContext){
  const result=await request.post('/api/library/import',{data:{title:'创作中心隔离稿',synopsis:'试写',batch:crypto.randomUUID(),
    chapters:[{title:'信封',body:draft},{title:'来客',body:'清晨，门外站着拿伞的人。'}]}});
  expect(result.ok()).toBeTruthy();return (await result.json()).bookId as string;
}
async function stub(request:APIRequestContext){
  const providerId='lab-test';
  await request.put('/api/settings/providers',{data:{id:providerId,label:'创作测试',type:'openai-compatible',baseURL:'http://127.0.0.1:1/v1',apiKey:crypto.randomUUID()}});
  const role={providerId,model:'fixture-writer',contextWindow:64000,maxOutputTokens:4096,temperature:null,structuredMode:'prompt',priceInputPerM:10,priceOutputPerM:20};
  expect((await request.put('/api/settings/models',{data:{applyToAllCore:role}})).ok()).toBeTruthy();
}
test('选题到候选、书测、采用与交付，只修改书名和简介',async({page,request})=>{
  const id=await book(request);
  await page.goto('/lab/'+id+'/radar');
  await page.getByLabel('榜单文本').fill('雾港来信\n雾港清晨');
  await b(page,'保存榜单').click();await b(page,'提炼故事机制').click();
  await expect(page.getByLabel('故事构思')).toHaveValue(/雾港来信/);
  await b(page,'收藏选题').click();await b(page,'拟书名与简介').click();
  await b(page,'带入选题').click();
  await page.getByLabel('手动添加候选').fill('潮汐之后｜一次意外退信。\n昨日信件｜一封来自过去的信。');
  await b(page,'加入候选').click();await b(page,'去书测').click();
  await b(page,'随机盲选两版').click();await b(page,'我会打开这本').first().click();
  await expect(page.getByText(/1 票 · 书名/)).toBeVisible();
  await b(page,'用这版做封面').first().click();
  await expect(b(page,'导出 SVG')).toBeVisible();
  await page.getByRole('button',{name:/4\s*交付/}).click();
  const [download]=await Promise.all([page.waitForEvent('download'),b(page,'导出包装 ZIP').click()]);
  const archive=unzipSync(await readFile(await download.path()));
  expect(strFromU8(archive['作品资料.txt']!)).toContain('潮汐之后');expect(archive['封面.png']?.length).toBeGreaterThan(1000);
  await b(page,'预览书架变更').click();await b(page,'确认采用').click();
  await expect(page.getByText('当前书架　《潮汐之后》')).toBeVisible();
  const saved=await (await request.get('/api/books/'+id+'/manuscript')).json();
  expect(saved.rows[0].body).toBe(draft);
});
test('按章拆参考、查指定表达、本地工作流、跨工具笔记和模型记录',async({page,request})=>{
  await stub(request);await page.goto('/lab/global/reference');
  await page.getByLabel('参考稿原文').fill('第1章 留下\n她决定留下来。\n第2章 回信\n她却没寄出去。');
  await b(page,'预览分章').click();await b(page,'建立分析副本').click();await b(page,'合并分析').click();
  await expect(page.getByText('角色意图')).toBeVisible();
  await b(page,'专项审稿').click();
  await page.getByLabel('审稿选段').fill(draft);await page.getByPlaceholder(/只检查指定表达/).fill('信封');
  await expect(page.getByText(/指定表达/).last()).toBeVisible();
  await b(page,'工作流').click();await page.getByRole('button',{name:/交接清单/}).click();
  await page.getByLabel('章概要',{exact:true}).fill('一封信到了');await page.getByLabel('下章要点',{exact:true}).fill('拆信');
  await b(page,'进入运行预览').click();await b(page,'执行到停点').click();
  await expect(page.getByText('最终排版')).toBeVisible();
  await b(page,'转存').last().click();await b(page,'确认转存').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const doc=await (await request.get('/api/lab/global/docs/notes')).json();expect(doc.raw).toContain('一封信到了');
  await b(page,'我的工作流').click();await page.getByRole('button',{name:/从转折到场景/}).click();
  await page.getByLabel('本章转折',{exact:true}).fill('夜里突然起雾');
  await b(page,'进入运行预览').click();await b(page,'执行本步').click();
  await expect(page.getByLabel('校对步骤 1')).toHaveValue(/驶近的船/);
  await page.getByLabel('校对步骤 1').fill('上一步校对稿');await b(page,'保存校对').click();
  await expect(page.locator('.lab-preview').last()).toContainText('上一步校对稿');
  await b(page,'执行本步').click();await expect(page.getByText('最终排版')).toBeVisible();
  await b(page,'工具历史').click();await expect(page.getByRole('dialog')).toContainText('驶近的船');
});
test('从选章改编、分镜留稿、剧本医生与带前情的视频分场',async({page,request})=>{
  const id=await book(request);
  await page.goto('/lab/'+id+'/script');
  await b(page,'新建或改编剧本').click();await page.getByLabel('也选未入库草稿').check();
  await expect(page.getByText('预计 2 集')).toBeVisible();await b(page,'建立分集项目').click();
  await expect(page.getByLabel('本集正文')).toHaveValue(/小陈：这不是我的信/);
  await b(page,'留一稿').click();await b(page,'排分镜').click();await b(page,'从正文拆分镜').click();
  await expect(page.getByText('镜头 01',{exact:true})).toBeVisible();await b(page,'剧本医生').click();
  await expect(page.getByText(/补齐场次/)).toBeVisible();await b(page,'导出剧本').click();
  const [download]=await Promise.all([page.waitForEvent('download'),b(page,'分镜表 CSV').click()]);
  expect((await readFile(await download.path(),'utf-8'))).toContain('这不是我的信');
  await b(page,'关闭窗口').click();
  const raw=JSON.stringify({title:'转录稿',series:true,cast:'旧港',clips:[{id:'k',name:'sub.mp4',size:999,seconds:42,
    title:'第一集',subs:'1\n00:00:01,000 --> 00:00:04,000\n小周：回来了。',body:'',continuity:'',status:'待分析'}]});
  await request.put('/api/lab/'+id+'/docs/video-board',{data:{rev:0,raw}});
  await page.getByRole('navigation',{name:'创作中心工具'}).getByText('视频转剧本').click();
  await b(page,'预览本条').click();await b(page,'在本机分场').click();
  await expect(page.getByLabel('视频剧本')).toHaveValue(/小周：回来了/);
  await b(page,'合并成分集项目').click();await b(page,'建立项目').click();
  await expect(page.getByLabel('本集正文')).toHaveValue(/小周：回来了/);
  expect((await (await request.get('/api/books/'+id+'/manuscript')).json()).rows[0].body).toBe(draft);
});
test('注册本机作者、加密存档、恢复新书和本机论坛',async({page,request})=>{
  const id=await book(request);
  await page.goto('/lab/'+id+'/account');
  await b(page,'注册作者').click();await page.getByLabel('作者名',{exact:true}).fill('原创作者');
  await page.getByLabel('账号口令').fill('test-local-account-123');await b(page,'创建并登录').click();
  await expect(b(page,'退出账号')).toBeVisible();await b(page,'稿件存储').click();
  const pass=page.getByLabel('备份口令',{exact:true});await pass.fill('local-personal-file-key');
  await page.getByLabel('再次输入备份口令').fill('local-personal-file-key');await page.getByLabel('包括未入库草稿').check();
  page.once('dialog',d=>void d.accept());await b(page,'另存到本机账号').click();
  await expect(b(page,'用口令打开')).toBeVisible();await expect(pass).toHaveValue('');
  await pass.fill('local-personal-file-key');await b(page,'用口令打开').click();await b(page,'确认新建恢复稿').click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await b(page,'灵感广场').click();await b(page,'作者论坛').click();await b(page,'创作与分享').click();
  const dlg=page.getByRole('dialog');
  await dlg.getByLabel('标题',{exact:true}).fill('如何处理回忆场？');await dlg.getByLabel('简介与用法').fill('关于时间线的讨论');
  await dlg.getByLabel('正文',{exact:true}).fill('一段回忆可以写两个视角吗？');
  await b(page,'预览发布').click();await b(page,'确认发布').click();
  await expect(page.getByRole('heading',{name:'如何处理回忆场？'})).toBeVisible();
  await page.getByLabel('写回复').fill('这里用同一只怀表切换。');await b(page,'发布回复').click();
  await expect(page.getByText('这里用同一只怀表切换。',{exact:true})).toBeVisible();
  await b(page,'精选与教程').click();await b(page,'课程').click();await b(page,'标为学完').click();
  await expect(b(page,'已学完')).toBeVisible();
});

