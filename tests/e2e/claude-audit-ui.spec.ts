import { expect, test } from '@playwright/test';

test('浏览器端关键防丢字、选区改写传指令、防空章⌘S、双窗口冲突对比与重要变化显式拍板', async ({ page, context }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (err) => pageErrors.push(err.message));

  // 通过 API 快速建一本两章的书（无需配置模型）
  await page.goto('/');
  const bookId = await page.evaluate(async () => {
    const post = async (url: string, body: unknown) => {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      return r.json();
    };
    const b = await post('/api/books', { title: '审计回归书', genre: '武侠江湖', synopsis: '测试' });
    const v = await post('/api/volumes', { bookId: b.bookId, title: '卷一' });
    const u = await post('/api/units', { volumeId: v.volume.id, title: '单元一' });
    await post('/api/chapters', { unitId: u.unit.id, title: '第一章' });
    await post('/api/chapters', { unitId: u.unit.id, title: '第二章' });
    return b.bookId as string;
  });

  // 1. 打开第 1 章 -> 贴正文 -> 立刻修改并马上点定稿（不等 1 秒自动保存）-> 绝不丢最后改的字，且无模型也不会卡死！
  await page.goto(`/books/${bookId}/chapters/1`);
  await page.getByRole('button', { name: '跳过，直接贴自己写的正文' }).click();
  await page.getByPlaceholder('把写好的正文粘贴到这里，保存后即可检查和定稿…').fill('初稿第一句。');
  await page.getByRole('button', { name: '放进编辑区' }).click();
  await expect(page.getByText('初稿第一句。')).toBeVisible();

  // 修改正文并在 50ms 内立即点「定稿」
  const editor = page.locator('.ProseMirror');
  await editor.click();
  await page.keyboard.type('刚刚补上的最后一句绝不能丢！');
  await page.getByRole('button', { name: '定稿', exact: true }).click();

  // 验证未配模型不卡死在“正在整理…”，直接进入确认变化页且保留了最后补上的句子
  await expect(page.getByRole('button', { name: '确认并进入下一章' })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText('刚刚补上的最后一句绝不能丢！')).toBeVisible();
  await page.getByRole('button', { name: '确认并进入下一章' }).click();
  await expect(page.getByRole('button', { name: '标为已发布' })).toBeVisible();

  // 2. 验证「标为已发布」入口生效
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: '标为已发布' }).click();
  await expect(page.getByText('已发布 · 正文已锁定')).toBeVisible();

  // 3. 切到空白的第 2 章 -> 按 ⌘S -> 验证不会把第 1 章正文误存进第 2 章
  await page.getByRole('button', { name: '去写第 2 章' }).click();
  await expect(page).toHaveURL(`/books/${bookId}/chapters/2`);
  await page.keyboard.press('Meta+s');
  await page.waitForTimeout(300);
  const ch2Revs = await page.evaluate(async (bid) => {
    const r = await fetch(`/api/books/${bid}/chapters/2/detail`);
    const d = (await r.json()) as { revisions: unknown[] };
    return d.revisions.length;
  }, bookId);
  expect(ch2Revs).toBe(0);

  // 4. 在第 2 章测试双窗口冲突对比与恢复保存
  await page.getByRole('button', { name: '跳过，直接贴自己写的正文' }).click();
  await page.getByPlaceholder('把写好的正文粘贴到这里，保存后即可检查和定稿…').fill('第二章原始段落。');
  await page.getByRole('button', { name: '放进编辑区' }).click();
  await expect(page.getByText('第二章原始段落。')).toBeVisible();

  const page2 = await context.newPage();
  await page2.goto(`/books/${bookId}/chapters/2`);
  await expect(page2.getByText('第二章原始段落。')).toBeVisible();
  await page2.locator('.ProseMirror').click();
  await page2.keyboard.type('窗口二新增文字。');
  await page2.waitForTimeout(1300); // 等窗口二自动保存推高 version

  // 窗口一修改并触发冲突
  await page.locator('.ProseMirror').click();
  await page.keyboard.type('窗口一本地改动。');
  await page.waitForTimeout(1300);

  // 出现红绿对比与两个解决按钮，点「保留我的改动并保存」能成功落盘
  await expect(page.getByText(/保存冲突/)).toBeVisible({ timeout: 5_000 });
  await page.getByRole('button', { name: '保留我的改动并保存' }).click();
  await expect(page.getByText('已保留你的改动并保存成功。')).toBeVisible();
  await page2.close();

  // 5. 验证选区改写确实把「改成下雨天」作为 instruction 发给后端
  let capturedInstruction = '';
  await page.route('**/api/chapters/*/rewrite', async (route) => {
    const postData = route.request().postDataJSON() as { instruction?: string };
    capturedInstruction = postData.instruction ?? '';
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ options: [{ text: '暴雨倾盆而下。', note: '按要求改写' }] }),
    });
  });
  await page.locator('.ProseMirror').click();
  await page.keyboard.press('Meta+a');
  await page.getByPlaceholder('想怎么改？如：更有张力、删掉空话').fill('改成下雨天');
  await page.getByRole('button', { name: '改这段' }).click();
  await expect(page.getByText('暴雨倾盆而下。')).toBeVisible();
  expect(capturedInstruction).toBe('改成下雨天');

  expect(pageErrors).toEqual([]);
});
