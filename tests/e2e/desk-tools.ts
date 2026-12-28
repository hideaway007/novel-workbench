import type { Page } from '@playwright/test';

/** 从分类菜单进入，兼容常用工具自动收起的窄屏。 */
export async function openDeskTool(page: Page, name: string) {
  const tools = page.getByRole('toolbar', { name: '章内写作工具' });
  await tools.getByRole('button', { name: '全部工具', exact: true }).click();
  const menu = page.getByRole('dialog', { name: '全部写作工具' });
  await menu.getByRole('button', { name, exact: true }).click();
}
