import { expect, type Page } from '@playwright/test';

export async function verifyWindowFlow(page: Page) {
  await page.goto('/');
  const nav = page.getByRole('navigation', { name: '主菜单' });
  const trigger = (name: string) => nav.getByRole('button', { name, exact: true });
  const menu = (name: string) => nav.getByRole('menu', { name, exact: true });
  const press = (key: string) => page.keyboard.press(key);
  await expect(page.getByRole('heading', { name: '场景大纲' })).toBeVisible();
  await trigger('文件').focus();
  await press('ArrowRight');
  await expect(trigger('编辑')).toBeFocused();
  await press('Enter');
  await expect(menu('编辑').locator('button:enabled').first()).toBeFocused();
  await press('ArrowRight');
  await expect(menu('视图')).toBeVisible();
  await press('ArrowLeft');
  await expect(menu('编辑')).toBeVisible();
  await press('Escape');
  await expect(trigger('编辑')).toBeFocused();
  await press('ArrowUp');
  await expect(menu('编辑').locator('button:enabled').last()).toBeFocused();
  await press('Tab');
  await expect(trigger('视图')).toBeFocused();
  await expect(nav.getByRole('menu')).toHaveCount(0);
  await trigger('窗口').click();
  await page.setViewportSize({ width: 780, height: 300 });
  await press('End');
  const pane = menu('窗口');
  await expect(pane).toBeInViewport({ ratio: 0.99 });
  await expect(pane.locator('button:enabled').last()).toBeInViewport({ ratio: 0.95 });
  await press('Escape');
  await page.setViewportSize({ width: 1200, height: 780 });
  const detach = page.getByRole('button', { name: '移到独立窗口 · 大纲' });
  const [child] = await Promise.all([page.waitForEvent('popup'), detach.click()]);
  expect(child.url()).toBe('about:blank');
  await expect(child.getByRole('heading', { name: '场景大纲' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '场景大纲' })).toHaveCount(0);
  await child.getByRole('button', { name: '木屋主体', exact: true }).click();
  await expect(page.getByRole('region', { name: '细节' })).toContainText('木屋主体');
  const search = child.getByRole('searchbox');
  await search.fill('松树');
  await child.getByRole('button', { name: '停靠回主窗口 · 大纲' }).click();
  await expect(page.getByRole('searchbox')).toHaveValue('松树');
  await expect.poll(() => child.isClosed()).toBe(true);
  const [again] = await Promise.all([page.waitForEvent('popup'), detach.click()]);
  await expect(again.getByRole('searchbox')).toHaveValue('松树');
  await again.close();
  await expect(page.getByRole('searchbox')).toHaveValue('松树');
  await page.getByRole('searchbox').fill('');
  const [inspector] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: '移到独立窗口 · 细节' }).click(),
  ]);
  await page.getByRole('button', { name: '瓦顶与烟囱', exact: true }).click();
  await expect(inspector.getByRole('region', { name: '细节' })).toContainText('瓦顶与烟囱');
  await trigger('窗口').click();
  await menu('窗口').getByText('收回全部独立窗口', { exact: true }).click();
  await expect.poll(() => inspector.isClosed()).toBe(true);
  await expect(page.getByRole('region', { name: '细节' })).toContainText('瓦顶与烟囱');
}
