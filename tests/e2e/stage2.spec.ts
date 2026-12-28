import { expect, test } from '@playwright/test';

test('阶段 2 浏览器验收：导入《玉佩疑云》、切换时光机、双视图防泄密、知情表与原文溯源高亮', async ({ page }) => {
  const consoleErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  await page.goto('/');
  await page.getByRole('button', { name: '导入示例作品《玉佩疑云》' }).click();
  await expect(page.getByRole('heading', { name: '玉佩疑云（测试用）', level: 1 })).toBeVisible();

  // 选择林凡（默认截至第 5 章：筑基初期，且没有左臂骨裂）
  await page.getByRole('button', { name: /林凡/ }).click();
  await expect(page.getByText('筑基初期')).toBeVisible();
  await expect(page.getByText('骨裂')).toHaveCount(0);

  // 点击“筑基初期”打开右侧原文溯源抽屉并高亮段落
  await page.getByRole('button', { name: /筑基初期/ }).click();
  await expect(page.getByRole('complementary', { name: '原文溯源检查器' })).toBeVisible();
  await expect(page.getByText('午时，林凡突破到筑基初期。')).toBeVisible();

  // 切换时光机到第 3 章：变成炼气九层 + 左臂骨裂
  await page.getByLabel('截至第几章').selectOption('3');
  await expect(page.getByRole('button', { name: /境界.*炼气九层/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /伤病（左臂）.*骨裂/ })).toBeVisible();

  // 切换到第 2 章 + 写手可见视图：玉佩在“黑袍人”手里，且绝无泄密禁词
  await page.getByLabel('截至第几章').selectOption('2');
  await page.getByRole('button', { name: '写手可见视图' }).click();
  await expect(page.getByText('防泄密写手视图预览')).toBeVisible();
  await page.getByRole('button', { name: /玉佩/ }).first().click();
  await expect(page.getByText('黑袍人').first()).toBeVisible();
  await expect(page.getByText('仅你可见，不会交给写手')).toHaveCount(0);

  // 回到第 5 章作者视图检查知情表
  await page.getByRole('button', { name: '作者全知视图' }).click();
  await page.getByLabel('截至第几章').selectOption('5');
  await page.getByRole('tab', { name: '知情表' }).click();
  await expect(page.getByText('玉佩出现在沈岳书房')).toBeVisible();
  const known = page.getByRole('row').filter({hasText: '玉佩出现在沈岳书房'});
  const hidden = page.getByRole('row').filter({hasText: '沈岳就是那夜的黑袍人'});
  await expect(known).toContainText('已揭晓，写手可见');
  await expect(known).not.toContainText('仅你可见');
  await expect(hidden).toContainText('仅你可见，不会交给写手');
  await page.getByRole('button', { name: '写手可见视图' }).click();
  await expect(known).toBeVisible();
  await expect(hidden).toHaveCount(0);
  await page.getByRole('button', { name: '作者全知视图' }).click();
  await expect(hidden).toBeVisible();

  // 检查双字搜索“玉佩”
  await page.getByPlaceholder('搜原文或账本（如：玉佩）').fill('玉佩');
  await page.getByPlaceholder('搜原文或账本（如：玉佩）').press('Enter');
  await expect(page.getByText(/原文命中\s*4\s*处/)).toBeVisible();

  expect(consoleErrors).toEqual([]);
});
