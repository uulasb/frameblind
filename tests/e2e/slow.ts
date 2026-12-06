import type { Page } from '@playwright/test';

/**
 * Slows Chromium's renderer so work in progress stays observable on fast machines. Returns a
 * function that restores full speed. Other browsers run as they are.
 */
export async function slowDown(page: Page, rate = 6): Promise<() => Promise<void>> {
  if (page.context().browser()?.browserType().name() !== 'chromium') return async () => {};
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate });
  return async () => {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await cdp.detach();
  };
}
