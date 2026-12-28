import { openDeskTool } from './desk-tools';
import { expect, test } from '@playwright/test';

test('章内助手用真实选区和离线模型完成讨论、候选、撤销与用量查询', async ({page,request})=>{
  const errors:string[]=[];
  page.on('pageerror',e=>errors.push(e.message));
  const create=async (url:string,data:Record<string,unknown>)=>{
    const res=await request.post('/api/'+url,{data});
    expect(res.ok(),url).toBeTruthy();
    return res.json();
  };
  const {bookId}=await create('books',{title:'章内助手夹具',genre:'诡秘悬疑',synopsis:'旧车票'});
  const {volume}=await create('volumes',{bookId,title:'起'});
  const {unit}=await create('units',{volumeId:volume.id,title:'初遇'});
  const {chapter}=await create('chapters',{unitId:unit.id,title:'旧车票'});
  const original='她把票翻回来，盯住日期。\n门缝里有光。';
  await create(`chapters/${chapter.id}/paste-draft`,{body:original});
  const providerId='writer-local';
  expect((await request.put('/api/settings/providers',{data:{id:providerId,label:'离线测试',type:'openai-compatible',baseURL:'http://127.0.0.1:1/v1',apiKey:crypto.randomUUID()}})).ok()).toBeTruthy();
  const role={providerId,model:'fixture-writer',contextWindow:64000,maxOutputTokens:4096,temperature:null,structuredMode:'prompt',priceInputPerM:10,priceOutputPerM:20};
  expect((await request.put('/api/settings/models',{data:{applyToAllCore:role}})).ok()).toBeTruthy();
  await page.goto(`/books/${bookId}/chapters/1`);
  const editor=page.locator('.ProseMirror');
  const side=page.locator('.wa-desk');
  const launch=page.getByRole('toolbar',{name:'章内写作工具'});
  const button=(name:string)=>side.getByRole('button',{name,exact:true});
  await expect(editor).toContainText('门缝里有光。');
  await launch.getByText('自由续写').click();
  await side.getByPlaceholder('写到电话响起就停，别揭晓来电人。').fill('让电话响起');
  await button('生成续写稿').click();
  const candidate=side.getByLabel('微调候选稿');
  await expect(candidate).toHaveValue('电话响了。');
  await expect(editor).not.toContainText('电话响了。');
  await candidate.fill('门边的电话响了。');
  await button('留便笺').click();
  await button('收藏').click();
  await expect(button('已收藏')).toBeVisible();
  await button('关闭写作助手').click();
  await openDeskTool(page,'生成历史');
  await button('打开记录').first().click();
  await expect(candidate).toHaveValue('门边的电话响了。');
  await button('采纳 · 追加到章末').click();
  await expect(editor).toContainText('门边的电话响了。');
  await button('关闭写作助手').click();
  await openDeskTool(page,'生成历史');
  await button('打开记录').first().click();
  await button('撤销采纳').click();
  await expect(editor).not.toContainText('电话响了。');
  await button('关闭写作助手').click();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByRole('button',{name:'扩写这段',exact:true}).click();
  await button('生成扩写稿').click();
  await expect(candidate).toHaveValue('灯忽然灭了，门缝里却漏出一线光。');
  await button('对比').click();
  await expect(side.locator('.wa-prose del').first()).toBeVisible();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('新增一句。');
  await expect(button('采纳 · 替换选区')).toBeDisabled();
  await expect(editor).toContainText('新增一句。');
  await button('关闭写作助手').click();
  await launch.getByText('AI 对话').click();
  await side.getByRole('textbox').first().fill('人物动机？');
  await button('发送问题').click();
  await expect(side.getByText('先让她核对日期，再安排电话响起。',{exact:true})).toBeVisible();
  await button('继续追问').click();
  await side.locator('textarea').fill('然后呢？');
  await button('发送问题').click();
  await expect(side.getByText('这次再增加一处反证。',{exact:true})).toBeVisible();
  await expect(side.getByText('采纳 · 追加到章末')).toHaveCount(0);
  const usage=await (await request.get(`/api/books/${bookId}/usage`)).json();
  expect(usage.byChapter.find((ch:{seq:number})=>ch.seq===1).calls).toBe(4);
  expect(usage.total.cost).toBeGreaterThan(0);
  await request.put('/api/settings/models',{data:{applyToAllCore:{...role,priceOutputPerM:9000}}});
  expect((await (await request.get(`/api/books/${bookId}/usage`)).json()).total.cost).toBe(usage.total.cost);
  await page.goto(`/books/${bookId}/settings`);
  await page.getByRole('button',{name:'逐次调用'}).click();
  await expect(page.locator('.wa-call')).toHaveCount(4);
  await page.goto(`/books/${bookId}/chapters/1`);
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.getByPlaceholder('想怎么改？如：更有张力、删掉空话').fill('写短一些');
  await page.getByRole('button',{name:'改这段',exact:true}).click();
  await expect(button('选入微调区')).toHaveCount(2);
  await button('选入微调区').last().click();
  await expect(candidate).toHaveValue('门后有轻微的敲击声。');
  await button('采纳 · 替换选区').click();
  await expect(editor).toHaveText('门后有轻微的敲击声。');
  await button('撤销采纳').click();
  await expect(editor).toContainText('新增一句。');
  expect(errors).toEqual([]);
});

test('指定范围导出仅包含目标定稿，前章引用排除未来章节', async({request,page})=>{
  const {bookId}=await (await request.post('/api/books/demo-mini-book')).json();
  const {chapters}=await (await request.get(`/api/books/${bookId}`)).json();
  const url=`/api/chapters/${chapters[2].id}/assist`;
  const {chapters:visible}=await (await request.get(url+'/catalog')).json();
  expect(visible.map((x:{seq:number})=>x.seq)).toEqual([2,1]);
  const input={mode:'chat',instruction:'讨论',scope:'none',from:0,to:0,target:200,
    refs:{chapters:[{id:chapters[4].id,form:'full'}],excluded:[],entityIds:[],queries:[],noteIds:[]}};
  expect((await request.post(url+'/preview',{data:{input,source:''}})).status()).toBe(400);
  await page.goto(`/books/${bookId}/settings`);
  await page.getByLabel('起始章').fill('2');
  await page.getByLabel('结束章').fill('3');
  await expect(page.getByText(/可导出 2 章/)).toBeVisible();
  const download=page.waitForEvent('download');
  await page.getByRole('button',{name:'导出 Markdown'}).click();
  const file=await download;
  expect(file.suggestedFilename()).toContain('第2至3章');
  const chunks:Buffer[]=[];
  for await(const chunk of await file.createReadStream()) chunks.push(chunk);
  const md=Buffer.concat(chunks).toString('utf8');
  expect(md.match(/^## 第 [0-9]+ 章/gm)).toEqual(['## 第 2 章','## 第 3 章']);
});

test('整章备料按所选便笺生成，双稿均可检索并且按调用计量',async({page,request})=>{
  await request.put('/api/settings/providers',{data:{id:'offline-draft',label:'离线整章测试',
    type:'openai-compatible',baseURL:'http://127.0.0.1:1/v1',apiKey:'offline'}});
  await request.put('/api/settings/models',{data:{applyToAllCore:{providerId:'offline-draft',model:'offline-writer',
    contextWindow:64000,maxOutputTokens:4096,temperature:null,structuredMode:'prompt',priceInputPerM:10,priceOutputPerM:20}}});
  await page.goto('/settings');
  await page.getByRole('button', { name: '书架' }).click();
  await page.getByRole('button', { name: '新建小说' }).click();
  await page.getByRole('button', { name: /武侠江湖 刀光/ }).click();
  await page.getByRole('button', { name: '名剑噬主记忆' }).click();
  await page.getByRole('button', { name: '生成 3 个开书脑洞' }).click();

  await expect(page).toHaveURL(/\/books\/[^/]+\/setup/);
  await expect(page.getByRole('button', { name: '就写这个方向' }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '就写这个方向' }).first().click();

  await expect(page.getByRole('button', { name: '班底定好了，试看文风' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '班底定好了，试看文风' }).click();

  await expect(page.getByRole('button', { name: '就是这个味儿 →' }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '就是这个味儿 →' }).first().click();

  await expect(page.getByRole('button', { name: '太棒了，去写第 1 章 →' })).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '太棒了，去写第 1 章 →' }).click();

  await expect(page).toHaveURL(/\/books\/[^/]+\/chapters\/1/);
  const bookUrlMatch = /\/books\/([^/]+)\/chapters\/1/.exec(page.url());
  if (!bookUrlMatch) throw new Error(`未跳转到第 1 章写作台：${page.url()}`);
  const bookId = decodeURIComponent(bookUrlMatch[1]!);

  await page.getByRole('button',{name:'选这个，先看引用'}).first().click();
  const side=page.locator('.wa-desk');
  const button=(name:string)=>side.getByRole('button',{name,exact:true});
  await button('便笺').click();
  await side.locator('textarea').fill('屋外有棵老槐树。');
  await button('存为本书便笺').click();
  await button('引用这条').click();
  await button('回到整章写作').click();
  await button('确认引用，开始写正文').click();
  await expect(page.getByRole('button',{name:'选这一稿'})).toHaveCount(2,{timeout:15000});
  const base=`/api/books/${bookId}`;
  const history=await (await request.get(base+'/assists?mode=draft')).json();
  expect(history.total).toEqual(2);
  expect(history.rows[0].jobId).toBe(history.rows[1].jobId);
  const first=await (await request.get(base+'/assists/'+history.rows[0].id)).json();
  expect(first.preview.items.some((m:{body:string})=>m.body.includes('老槐树'))).toBeTruthy();
  expect(first.result).toContain('夜色漫过旧巷');
  const usage=await (await request.get(base+'/usage')).json();
  const entries=usage.calls.filter((r:{mode:string})=>r.mode==='draft');
  expect(entries.length).toBeGreaterThan(0);
  expect(new Set(entries.map((r:{id:string})=>r.id)).size).toBe(entries.length);
  expect(entries.reduce((n:number,r:{inputTokens:number})=>n+r.inputTokens,0)).toBe(first.inputTokens);
  await openDeskTool(page,'生成历史');
  await button('打开记录').first().click();
  await button('选历史稿对比').click();
  await button('设为对比稿').last().click();
  await expect(side.getByText('对比第 1 章历史稿')).toBeVisible();
});

