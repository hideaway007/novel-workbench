import { expect, test } from '@playwright/test';

const E2E_FAKE_KEY = 'sk-e2e-canary-DO-NOT-ECHO-12345';

test('阶段 1 完整浏览器验收：命令面板、主题切换、预设密钥、连接测试、一键六角色与手动备份', async ({ page }) => {
  const consoleErrors: string[] = [];
  const leakedResponses: string[] = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('response', async (res) => {
    if (res.url().includes('/api/')) {
      const txt = await res.text().catch(() => '');
      if (txt.includes(E2E_FAKE_KEY)) leakedResponses.push(res.url());
    }
  });

  await page.goto('/');
  await expect(page.getByRole('heading', { name: '我的书架' })).toBeVisible();
  await expect(page.getByText('第 1 步：连接模型服务商')).toBeVisible();

  // 打开 Cmd/Ctrl+K 命令面板并跳到设置中心
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: '全局命令面板' })).toBeVisible();
  await page.getByText('模型服务商与密钥').click();
  await expect(page.getByRole('heading', { name: '设置中心' })).toBeVisible();

  // 选择 DeepSeek 预设，填入假密钥保存
  await page.getByLabel('选择服务商预设').selectOption({ label: 'DeepSeek' });
  const keyInput = page.getByPlaceholder('填入服务商密钥，本地 Ollama 可留空');
  await keyInput.fill(E2E_FAKE_KEY);
  await page.getByRole('button', { name: '保存服务商' }).click();
  await expect(page.getByText('密钥已安全写入本机独立保险箱（权限 0600）')).toBeVisible();

  // 刷新页面验证密钥绝不回显
  await page.reload();
  await page.getByRole('button', { name: /DeepSeek/ }).first().click();
  await expect(page.getByText('密钥已安全存储于本机（权限 0600）；留空保存将保持不变')).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveValue('');

  // 点击测试连接看到推荐结果
  await page.getByRole('button', { name: '测试连接' }).click();
  await expect(page.getByText(/连通成功/)).toBeVisible();

  // 一键应用到六个核心角色
  await page.getByRole('button', { name: '一键应用到六个核心角色' }).click();
  await expect(page.getByText('已将该模型一键应用到六个核心角色。')).toBeVisible();

  // 切换至本地数据与阅读排版页：切换三套主题并创建手动备份
  await page.getByRole('tab', { name: '本地数据与阅读排版' }).click();
  await page.getByRole('button', { name: '护眼羊皮纸' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');
  await page.getByRole('button', { name: '暗墨深色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '暖纸浅色' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await page.getByRole('button', { name: '立即手动备份' }).click();
  await expect(page.getByText(/已生成快照备份：workbench-/)).toBeVisible();

  // 回到书架验证已就绪状态
  await page.getByRole('button', { name: '书架' }).click();
  await expect(page.getByText('六个核心写作与审校角色已配置')).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(leakedResponses).toEqual([]);
});
