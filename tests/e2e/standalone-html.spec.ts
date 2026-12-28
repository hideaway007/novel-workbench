import { expect, test } from '@playwright/test';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

test('单文件离线 HTML 体验版：file:// 零报错运行、非武侠赛道专属人设、流式写稿、红绿改字对比与防剧透双视图', async ({ page }) => {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  const htmlPath = path.resolve(process.cwd(), 'release', '叙事工坊-互动体验版.html');
  await page.goto(pathToFileURL(htmlPath).href);

  // 1. 书架预置《玉佩疑云（示例书）》与零打字灵感起爆器
  await expect(page.getByText('我的书架').first()).toBeVisible();
  await expect(page.getByText('玉佩疑云（示例书）')).toBeVisible();

  // 2. 点开《玉佩疑云》验证故事记忆：作者全知 vs 写手可见防剧透
  await page.getByRole('button', { name: '故事记忆' }).first().click();
  await page.getByRole('button', { name: '沈岳 人物' }).click();
  await expect(page.getByText('黑袍人').first()).toBeVisible();
  await page.getByRole('button', { name: '写手可见视图' }).click();
  await page.getByRole('button', { name: '沈岳 人物' }).click();
  await expect(page.getByText('沈岳就是黑袍人')).toHaveCount(0);
  await expect(page.getByText('内奸')).toHaveCount(0);

  // 3. 返回书架 -> 选“诡秘悬疑”（验证绝不串戏到武侠人物！）
  await page.getByRole('button', { name: '书架' }).click();
  await page.getByRole('button', { name: '新建小说' }).click();
  await page.getByRole('button', { name: /诡秘悬疑/ }).click();
  await page.getByRole('button', { name: '守夜灯每灭一盏少一段记忆' }).click();
  await page.getByRole('button', { name: '生成 3 个开书脑洞' }).click();

  // 4. 第 1 关：挑脑洞 -> 校验是诡秘悬疑专属《守夜灯》
  await expect(page.getByText('《守夜灯》')).toBeVisible();
  await page.getByRole('button', { name: '就写这个方向' }).first().click();

  // 5. 第 2 关：专属人物班底（周叙、唐鸢、许明城），绝无陆沉/岳松涛
  await expect(page.getByText('周叙').first()).toBeVisible();
  await expect(page.getByText('唐鸢').first()).toBeVisible();
  await expect(page.getByText('陆沉')).toHaveCount(0);
  await page.getByRole('button', { name: '班底定好了，试看文风' }).click();

  // 6. 第 3 关：专属文风盲测
  await expect(page.getByText('冷冽密室流')).toBeVisible();
  await page.getByRole('button', { name: '就是这个味儿 →' }).first().click();

  // 7. 第 4 关：黄金三章 -> 开写第 1 章
  await expect(page.getByText('别信镜子里的自己').first()).toBeVisible();
  await page.getByRole('button', { name: '太棒了，去写第 1 章 →' }).click();

  // 8. 写作台：点“体验写这一章（流式演示） →” -> 逐字流式出现 -> 进入编辑器
  await page.getByRole('button', { name: /体验写这一章/ }).first().click();
  await expect(page.getByRole('button', { name: '定稿', exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('别信镜子里的自己。昨晚亲手吹灭第七盏灯的人，是你。')).toBeVisible();

  // 9. 点右侧「帮我修好这句」-> 出现红绿对比 -> 采用修改
  await page.getByRole('button', { name: '帮我修好这句' }).first().click();
  await expect(page.getByRole('button', { name: '采用修改' }).first()).toBeVisible();
  await page.getByRole('button', { name: '采用修改' }).first().click();

  // 10. 定稿 -> 验证高风险变化与新实体默认不自动确认，逐条拍板后才能入库 -> 进入第 2 章
  await page.getByRole('button', { name: '定稿', exact: true }).click();
  await expect(page.getByRole('button', { name: /项重要变化待拍板/ })).toBeDisabled();
  const rememberBtns = page.getByRole('button', { name: '记住', exact: true });
  const rCount = await rememberBtns.count();
  for (let i = 0; i < rCount; i++) await rememberBtns.nth(i).click();
  const confirmBtns = page.getByRole('button', { name: '确认', exact: true });
  const cCount = await confirmBtns.count();
  for (let i = 0; i < cCount; i++) await confirmBtns.nth(i).click();
  await expect(page.getByRole('button', { name: '确认并进入下一章' })).toBeEnabled();
  await page.getByRole('button', { name: '确认并进入下一章' }).click();
  await expect(page.getByRole('button', { name: '去写第 2 章' })).toBeVisible();

  expect(pageErrors).toEqual([]);
  expect(consoleErrors).toEqual([]);
});
