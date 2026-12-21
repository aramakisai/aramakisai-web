import { expect, test } from '@playwright/test';

// ステージング CMS は Access の背後にあり、ブラウザが直接読むと画像が出ない。
// プレビューでは Worker の中継だけで表示できることを確かめる
test('/topics の CMS 画像が中継経由で表示され、ブラウザは cms-dev を直接読まない', async ({
  page,
}) => {
  const cmsHost = new URL(
    process.env.NEXT_PUBLIC_CMS_URL ?? 'https://cms-dev.aramakisai.com',
  ).host;
  const direct: string[] = [];
  page.on('request', (req) => {
    if (new URL(req.url()).host === cmsHost) direct.push(req.url());
  });

  await page.goto('/topics');
  const images = page.locator('img[src^="/cms-media/"]');
  await expect(images.first()).toBeAttached();

  const count = await images.count();
  for (let i = 0; i < count; i++) {
    const img = images.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBeGreaterThan(0);
  }
  expect(direct).toEqual([]);
});
