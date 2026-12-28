import { expect, test } from '@playwright/test';

test('轮椅级零问卷全流程验收：点标签开书 -> 点选四关卡片 -> 自动出细纲与流式写稿 -> 连写 3 章 -> 导出逐字一致', async ({ page, request }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // 先在设置页配置好离线假模型并一键应用六角色
  await page.goto('/settings');
  await page.getByRole('button', { name: 'DeepSeek', exact: true }).click();
  await page.locator('input[type="password"]').fill('sk-e2e-offline-demo');
  await page.getByRole('button', { name: '保存服务商' }).click();
  await page.getByRole('button', { name: '一键应用到六个核心角色' }).click();
  await expect(page.getByText('已将该模型一键应用到六个核心角色。')).toBeVisible();

  // 回到书架：不打一个字！直接点选赛道与钩子标签 -> 生成 3 个开书脑洞
  await page.getByRole('button', { name: '书架' }).click();
  await page.getByRole('button', { name: '新建小说' }).click();
  await page.getByRole('button', { name: /武侠江湖 刀光/ }).click();
  await page.getByRole('button', { name: '名剑噬主记忆' }).click();
  await page.getByRole('button', { name: '生成 3 个开书脑洞' }).click();

  // 四关全自动出卡，客户一路只管点选！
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

  // 第 1 章：自动弹出 3 张细纲卡 -> 点“就按这个写 →”自动备料并直接流式出双稿 -> 选稿 -> 检查 -> 定稿 -> 确认变化 -> 下一章
  await expect(page.getByRole('button', { name: '就按这个写 →' }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '就按这个写 →' }).first().click();

  await expect(page.getByRole('button', { name: '选这一稿' }).first()).toBeVisible({ timeout: 15_000 });
  await page.getByRole('button', { name: '选这一稿' }).first().click();

  await expect(page.getByRole('button', { name: '定稿', exact: true })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: '定稿', exact: true }).click();

  // 若存在需要拍板的新实体或高风险事件，显式点击确认
  await expect(page.getByText('确认要记入故事的变化')).toBeVisible({ timeout: 15_000 });
  const remBtns = page.getByRole('button', { name: '记住', exact: true });
  for (let i = 0; i < (await remBtns.count()); i++) await remBtns.nth(i).click();
  const cnfBtns = page.getByRole('button', { name: '确认', exact: true });
  for (let i = 0; i < (await cnfBtns.count()); i++) await cnfBtns.nth(i).click();

  await expect(page.getByRole('button', { name: '确认并进入下一章' })).toBeEnabled({ timeout: 15_000 });
  await page.getByRole('button', { name: '确认并进入下一章' }).click();

  await expect(page.getByRole('button', { name: '去写第 2 章' })).toBeVisible({ timeout: 10_000 });
  await page.getByRole('button', { name: '去写第 2 章' }).click();

  const ch1Body =
    '夜色漫过旧巷，陆沉停在半掩的木门前，指尖轻轻拂过门框上的新鲜刻痕。\n屋檐滴水落在青石板上，巷尾的灯笼忽然晃了一下。';
  const ch2Body = '第二章正文：天色微亮，桌上多了一枚刻着旧字的铜钱。';
  const ch3Body = '第三章正文：午后巷口风起，陆沉收起铜钱转身离开。';

  // 第 2、3 章：粘贴正文 -> 定稿 -> 零中高风险自动入库
  for (const { seq, body } of [
    { seq: 2, body: ch2Body },
    { seq: 3, body: ch3Body },
  ]) {
    await expect(page).toHaveURL(new RegExp(`/chapters/${seq}$`));
    await page.getByRole('button', { name: '跳过，直接贴自己写的正文' }).click();
    await page.getByPlaceholder('把写好的正文粘贴到这里，保存后即可检查和定稿…').fill(body);
    await page.getByRole('button', { name: '放进编辑区' }).click();
    await expect(page.getByText(body)).toBeVisible();

    await page.getByRole('button', { name: '定稿', exact: true }).click();
    if (seq === 2) {
      await expect(page.getByRole('button', { name: '去写第 3 章' })).toBeVisible({ timeout: 15_000 });
      await page.getByRole('button', { name: '去写第 3 章' }).click();
    } else {
      await expect(page.getByText('已记入故事记忆', {exact:true})).toBeVisible({ timeout: 15_000 });
    }
  }

  // 导出纯正文 TXT，验证与 3 章定稿逐字一致
  const expRes = await request.get(`http://127.0.0.1:3499/api/books/${encodeURIComponent(bookId)}/export?format=txt&titles=0`, {
    headers: { Host: '127.0.0.1:3499' },
  });
  expect(expRes.status()).toBe(200);
  expect(await expRes.text()).toBe([ch1Body, ch2Body, ch3Body].join('\n\n'));

  expect(consoleErrors).toEqual([]);
});
