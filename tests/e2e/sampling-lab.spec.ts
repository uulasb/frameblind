import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

type Lane = 'uniform' | 'random' | 'rate' | 'custom';

const thumbTimes = (page: Page, lane: Lane) =>
  page
    .getByTestId(`thumb-${lane}`)
    .evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.time)));

async function waitForThumbs(page: Page, lane: Lane, count: number) {
  await expect(page.locator(`[data-testid="thumb-${lane}"][data-status="ok"]`)).toHaveCount(count, {
    timeout: 30_000,
  });
}

async function open(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await expect(page.getByTestId('clock')).toContainText('0:00.750');
}

async function pasteCustom(page: Page, text: string) {
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-lane-custom').click();
  const dialog = page.getByRole('dialog', { name: 'Custom timestamps' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Timestamps', { exact: true }).fill(text);
  return dialog;
}

test('fixed rate: grid from 0, capped by the budget, spread or first frames', async ({ page }) => {
  await open(page);
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-lane-rate').click();
  // 1 fps on a 12 s clip: 0, 1, ..., 11 is 12 points, over the budget of 8.
  await expect(page.getByTestId('rate-plan')).toContainText('12 → 8 kept');
  await waitForThumbs(page, 'rate', 8);
  expect(await thumbTimes(page, 'rate')).toEqual([0, 2, 3, 5, 6, 8, 9, 11]);

  await page.getByTestId('rate-overcap').selectOption('first');
  await expect.poll(() => thumbTimes(page, 'rate')).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  await expect(page.getByTestId('rate-plan')).toContainText('not sampled');

  // Within the budget every grid point is used and the lane says how many.
  await page.getByTestId('rate-fps').fill('0.5');
  await page.getByTestId('rate-fps').press('Enter');
  await expect(page.getByTestId('rate-plan')).toContainText('6 frames');
  await expect.poll(() => thumbTimes(page, 'rate')).toEqual([0, 2, 4, 6, 8, 10]);

  // An out-of-range rate is flagged and not applied.
  await page.getByTestId('rate-fps').fill('0');
  await expect(page.getByTestId('rate-fps')).toHaveAttribute('aria-invalid', 'true');
  await expect.poll(() => thumbTimes(page, 'rate')).toEqual([0, 2, 4, 6, 8, 10]);
  await page.getByTestId('rate-fps').blur();
  await expect(page.getByTestId('rate-fps')).toHaveValue('0.5');

  // The budget sweep has a row for the rate lane.
  await expect(page.getByTestId('sweep-rate')).toBeVisible();
});

test('custom: validation lists every excluded entry; boundaries are kept, never clamped', async ({
  page,
}) => {
  await open(page);
  const raw = 'time\n0\n7.45\n3.2\nfoo\n3.2\n-1\n11.99\n12\n12.001';
  const dialog = await pasteCustom(page, raw);
  const summary = dialog.getByTestId('custom-summary');
  await expect(summary).toContainText('CSV, column “time”: 9 entries read, 5 used.');
  await expect(summary).toContainText('Sorted into time order.');
  await expect(summary).toContainText('0:12.000 is the clip’s exact end. It is kept as requested');
  const excluded = dialog.getByTestId('custom-excluded').locator('li');
  await expect(excluded).toHaveText([
    'line 5: foo, not a timestamp',
    'line 6: 3.2, duplicate of line 4',
    'line 7: -1, before 0',
    'line 10: 12.001, after the end',
  ]);
  await dialog.getByTestId('custom-apply').click();
  await expect(dialog).toBeHidden();
  await waitForThumbs(page, 'custom', 5);
  expect(await thumbTimes(page, 'custom')).toEqual([0, 3.2, 7.45, 11.99, 12]);
  await expect(page.getByTestId('custom-lane-summary')).toHaveText('5 timestamps, 4 left out');

  // The sample at the exact end keeps its requested time and says it shows the last frame.
  await page.getByTestId('thumb-custom').last().click();
  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  const measurements = page.getByTestId('measurements');
  await expect(measurements.getByTestId('at-end-note')).toContainText('exact end');
  await expect(measurements).toContainText(/Requested timestamp\s*12\.000000\s*s/);
  await page.getByRole('button', { name: 'Close measurements' }).click();

  // Reopening shows the text exactly as pasted.
  await page.getByRole('button', { name: 'Edit list' }).click();
  await expect(page.getByLabel('Timestamps', { exact: true })).toHaveValue(raw);
  await page.getByRole('button', { name: 'Cancel' }).click();

  // The custom list does not follow the budget, and is not in the budget sweep.
  await page.getByLabel('Frame budget value').fill('4');
  await page.getByLabel('Frame budget value').press('Enter');
  await expect.poll(() => thumbTimes(page, 'custom')).toEqual([0, 3.2, 7.45, 11.99, 12]);
  await expect(page.getByTestId('sweep-custom')).toHaveCount(0);
});

test('custom: nothing usable cannot be applied, and milliseconds convert', async ({ page }) => {
  await open(page);
  const dialog = await pasteCustom(page, 'a, b');
  await expect(dialog.getByTestId('custom-apply')).toBeDisabled();
  await expect(dialog.getByTestId('custom-apply')).toHaveText('No timestamps to use');
  await dialog.getByLabel('Timestamps', { exact: true }).fill('500 7500 11000');
  await expect(dialog.getByTestId('custom-summary')).toContainText('0 used');
  await expect(dialog.getByTestId('custom-summary')).toContainText('would fit as milliseconds');
  await dialog.getByRole('radio', { name: 'Milliseconds' }).click();
  await expect(dialog.getByTestId('custom-summary')).toContainText('3 used');
  await dialog.getByTestId('custom-apply').click();
  await expect.poll(() => thumbTimes(page, 'custom')).toEqual([0.5, 7.5, 11]);
});

test('custom: imports CSV and JSON files and names the source', async ({ page }) => {
  await open(page);
  const dialog = await pasteCustom(page, '');
  await dialog.getByTestId('custom-file').setInputFiles({
    name: 'frames.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('frame,pts_time\n0,0.5\n1,7.4\n2,9.0\n'),
  });
  await expect(dialog.getByTestId('custom-source')).toHaveText('frames.csv');
  await expect(dialog.getByTestId('custom-summary')).toContainText('CSV, column “pts_time”: 3');
  await dialog.getByTestId('custom-file').setInputFiles({
    name: 'frames.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ timestamps: [{ t: 1 }, { t: 7.6 }] })),
  });
  await expect(dialog.getByTestId('custom-source')).toHaveText('frames.json');
  await expect(dialog.getByTestId('custom-summary')).toContainText('JSON');
  await dialog.getByTestId('custom-apply').click();
  await expect.poll(() => thumbTimes(page, 'custom')).toEqual([1, 7.6]);
});

test('custom and fixed-rate lanes in Findings, Between, manual moves and export', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page);
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-lane-rate').click();
  await page.getByTestId('rate-fps').fill('2');
  await page.getByTestId('rate-fps').press('Enter');
  const dialog = await pasteCustom(page, '1\n5\n7.45\n10');
  await dialog.getByTestId('custom-apply').click();
  await waitForThumbs(page, 'custom', 4);

  // Coverage per lane and Findings for every lane.
  await expect(page.getByTestId('coverage-custom')).toHaveAttribute('data-covered', 'true');
  await expect(page.getByTestId('coverage-rate')).toHaveAttribute('data-covered', 'false');
  const findings = page.getByTestId('findings');
  await expect(findings).toContainText('Fixed rate: no sample inside');
  await expect(findings).toContainText('Custom: 1 sample inside');
  await expect(findings).toContainText('#3 at 0:07.450 of 4 timestamps (pasted list)');

  // Between on the custom lane: the event holds custom #3.
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  await view
    .getByRole('radiogroup', { name: 'Strategy to look between' })
    .getByRole('radio', { name: 'Custom' })
    .click();
  await expect(view.getByTestId('between-title')).toContainText('Custom');
  await expect(view.locator('li[data-kind="sample"][data-time="7.45"]')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(view).toBeHidden();

  // Move custom #1 by hand; it survives a budget change, unlike algorithmic lanes.
  await page.getByTestId('thumb-custom').first().click();
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 2.5));
  await page.getByTestId('replace-sample').click();
  await expect.poll(() => thumbTimes(page, 'custom')).toEqual([2.5, 5, 7.45, 10]);
  await expect(page.getByTestId('lane-custom')).toContainText('1 moved by hand');
  await page.getByLabel('Frame budget value').fill('10');
  await page.getByLabel('Frame budget value').press('Enter');
  await waitForThumbs(page, 'rate', 10);
  await expect.poll(() => thumbTimes(page, 'custom')).toEqual([2.5, 5, 7.45, 10]);

  // Export: lanes, the rate grid and the verbatim custom input.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(report.sampling.lanes).toEqual(['uniform', 'random', 'rate', 'custom']);
  expect(report.sampling.strategies.rate.config).toMatchObject({
    fps: 2,
    gridCount: 24,
    frameCap: 10,
    capped: true,
  });
  expect(report.sampling.strategies.custom.config.input).toBe('1\n5\n7.45\n10');
  expect(report.sampling.strategies.custom.requestedTimestampsSec).toEqual([2.5, 5, 7.45, 10]);
  expect(report.sampling.strategies.custom.samples[0]).toMatchObject({
    requestedSec: 2.5,
    manuallyReplaced: true,
    algorithmSec: 1,
  });
  expect(report.temporalSamplingCoverage.perStrategy.custom.events[0].hasTimestampInside).toBe(
    true,
  );
});

test('lanes can be removed down to one, and the active lane moves on', async ({ page }) => {
  await open(page);
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-lane-rate').click();
  await expect(page.getByTestId('thumb-rate').first()).toBeVisible();
  await page.getByTestId('remove-lane-rate').click();
  await expect(page.getByTestId('thumb-rate')).toHaveCount(0);
  await expect(page.getByTestId('add-lane-rate')).toBeAttached();
  await page.getByTestId('remove-lane-random').click();
  await expect(page.getByTestId('remove-lane-uniform')).toHaveCount(0);
  await expect(page.getByTestId('findings')).not.toContainText('Seeded random');
});
