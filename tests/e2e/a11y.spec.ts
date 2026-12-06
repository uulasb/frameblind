import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const MIXED = fileURLToPath(new URL('../fixtures/mixed-rate-4s.webm', import.meta.url));
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function noViolations(page: Page, state: string) {
  // Colours mid-transition (a tab that was just selected) or mid-fade (the opening's "never
  // saw", which fades in after a delay) are not what a reader sees. Looping animations never end,
  // and Firefox keeps an animation on an element that is not rendered (a closed menu) running.
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => {
      if (a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)
        return true;
      const target = (a.effect as KeyframeEffect | null)?.target;
      return !!target && !target.checkVisibility();
    }),
  );
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const found = violations.map(
    (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
  );
  expect(found, state).toEqual([]);
}

const workspace = (page: Page) => page.getByTestId('workspace').filter({ visible: true });

async function openSample(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await expect(page.locator('[data-testid^="thumb-"][data-status="ok"]')).toHaveCount(16, {
    timeout: 30_000,
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test.describe(`${width} px`, () => {
    test.use({ viewport: { width, height } });

    test('opening screen and its error state have no axe violations', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByTestId('load-sample')).toBeVisible();
      await noViolations(page, 'opening');
      await page.getByTestId('file-input').setInputFiles({
        name: 'notes.mp4',
        mimeType: 'video/mp4',
        buffer: Buffer.from('not a video'),
      });
      await expect(page.getByRole('alert')).toBeVisible({ timeout: 15_000 });
      await noViolations(page, 'opening error');
    });

    test('four lanes and the custom timestamp dialog have no axe violations', async ({ page }) => {
      await openSample(page);
      await page.getByTestId('add-lane').click();
      await page.getByTestId('add-lane-rate').click();
      await page.getByTestId('add-lane').click();
      await page.getByTestId('add-lane-custom').click();
      const dialog = page.getByRole('dialog', { name: 'Custom timestamps' });
      await dialog.getByLabel('Timestamps', { exact: true }).fill('0\nfoo\n7.45\n7.45\n20');
      await expect(dialog.getByTestId('custom-excluded').locator('li')).toHaveCount(3);
      await noViolations(page, 'custom dialog');
      await dialog.getByTestId('custom-apply').click();
      await expect(page.locator('[data-testid="thumb-custom"][data-status="ok"]')).toHaveCount(2, {
        timeout: 30_000,
      });
      await expect(page.locator('[data-testid="thumb-rate"][data-status="ok"]')).toHaveCount(8, {
        timeout: 30_000,
      });
      await noViolations(page, 'four lanes');
    });

    test('every workspace view has no axe violations', async ({ page }) => {
      await openSample(page);
      await noViolations(page, 'sampling');

      await page.keyboard.press('b');
      await expect(workspace(page).getByTestId('between')).toBeVisible();
      await noViolations(page, 'between');
      await page.keyboard.press('Escape');

      await page.keyboard.press('Shift+Slash');
      await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
      await noViolations(page, 'shortcuts');
      await page.keyboard.press('Escape');

      await page.getByRole('tab', { name: /Token X-Ray/ }).click();
      await expect(workspace(page).getByTestId('frame-pick')).toHaveCount(8);
      await noViolations(page, 'x-ray');

      await page.getByRole('tab', { name: 'Lanes' }).click();
      await page.getByTestId('open-input').setInputFiles(MIXED);
      await expect(
        page.getByRole('list', { name: 'Open videos' }).getByRole('listitem'),
      ).toHaveCount(2);
      // Scanned once extraction settles: Firefox's content process has crashed (SIGSEGV) under
      // axe's target-size pass while frames were still being captured.
      await expect(
        workspace(page).locator('[data-testid^="thumb-"][data-status="ok"]'),
      ).toHaveCount(16, { timeout: 30_000 });
      await expect(workspace(page).getByTestId('fps-pending')).toHaveCount(0, { timeout: 25_000 });
      await noViolations(page, 'two documents');
    });
  });
}

test('one main landmark and unique ids with several documents open', async ({ page }) => {
  await openSample(page);
  await page.getByTestId('open-input').setInputFiles(MIXED);
  await expect(page.getByRole('list', { name: 'Open videos' }).getByRole('listitem')).toHaveCount(
    2,
  );
  await expect(page.getByRole('main')).toHaveCount(1);
  const duplicates = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    return ids.filter((id, i) => ids.indexOf(id) !== i);
  });
  expect(duplicates).toEqual([]);
});

test('view tabs follow the tab pattern and name their panel', async ({ page }) => {
  await openSample(page);
  const tabs = page.getByRole('tablist', { name: 'Views' }).getByRole('tab');
  await expect(tabs).toHaveCount(3);
  const lanes = tabs.nth(0);
  await expect(lanes).toHaveAttribute('aria-selected', 'true');
  await expect(lanes).toHaveAttribute('tabindex', '0');
  await expect(tabs.nth(1)).toHaveAttribute('tabindex', '-1');
  await expect(tabs.nth(2)).toHaveAttribute('tabindex', '-1');
  await expect(workspace(page).getByRole('tabpanel', { name: 'Lanes' })).toBeVisible();

  await lanes.focus();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(1)).toBeFocused();
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(workspace(page).getByRole('tabpanel', { name: 'Between' })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(tabs.nth(2)).toBeFocused();
  await expect(tabs.nth(2)).toHaveAttribute('aria-selected', 'true');
  await expect(workspace(page).getByRole('tabpanel', { name: /Token X-Ray/ })).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(lanes).toBeFocused();
  await expect(lanes).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(tabs.nth(2)).toBeFocused();
});

test('document switcher marks the open video and every control is named', async ({ page }) => {
  await openSample(page);
  await page.getByTestId('open-input').setInputFiles(MIXED);
  const items = page.getByRole('list', { name: 'Open videos' }).getByRole('listitem');
  await expect(items).toHaveCount(2);
  const second = items
    .nth(1)
    .getByRole('button', { name: /mixed-rate-4s\.webm/ })
    .first();
  await expect(second).toHaveAttribute('aria-current', 'true');
  await expect(
    items.nth(1).getByRole('button', { name: 'Close mixed-rate-4s.webm' }),
  ).toBeVisible();
  await second.focus();
  await page.keyboard.press('ArrowLeft');
  const first = items
    .nth(0)
    .getByRole('button', { name: /flash-12s\.webm/ })
    .first();
  await expect(first).toBeFocused();
  await expect(first).toHaveAttribute('aria-current', 'true');
  await expect(second).not.toHaveAttribute('aria-current', /.+/);
});

test('X-Ray sample buttons are named by what they show', async ({ page }) => {
  await openSample(page);
  await page.getByRole('tab', { name: /Token X-Ray/ }).click();
  const picks = workspace(page).getByTestId('frame-pick');
  await expect(picks).toHaveCount(8);
  await expect(picks.nth(0)).toHaveAccessibleName(
    /^Uniform sample 1 of 8, patch positions 0 to \d+, at 0:00\.750$/,
  );
});

test('keyboard focus returns to the control that opened a panel', async ({ page }) => {
  await openSample(page);
  const shortcuts = page.getByRole('button', { name: 'Keyboard shortcuts' });
  await shortcuts.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(shortcuts).toBeFocused();

  const between = page.getByTestId('open-between');
  await between.focus();
  await page.keyboard.press('Enter');
  await expect(workspace(page).getByTestId('between')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(between).toBeFocused();
});
