import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { slowDown } from './slow';

const MIXED = fileURLToPath(new URL('../fixtures/mixed-rate-4s.webm', import.meta.url));
const workspace = (page: Page) => page.getByTestId('workspace').filter({ visible: true });

async function open(page: Page, settle = true) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  if (!settle) return;
  for (const lane of ['uniform', 'random']) {
    await expect(page.locator(`[data-testid="thumb-${lane}"][data-status="ok"]`)).toHaveCount(8, {
      timeout: 30_000,
    });
  }
}

async function exportedChange(page: Page) {
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  return JSON.parse(readFileSync((await dl.path())!, 'utf8')).pictureChange;
}

type Found = { start: number; end: number; sampled: string };
const found = (page: Page) =>
  workspace(page)
    .getByTestId('change-interval')
    .evaluateAll((els) =>
      els.map((e) => ({
        start: Number((e as HTMLElement).dataset.start),
        end: Number((e as HTMLElement).dataset.end),
        sampled: (e as HTMLElement).dataset.sampled!,
      })),
    );

test('scans only when added, finds the flash, opens Between, marks an event, reports', async ({
  page,
  browserName,
}) => {
  await open(page);
  // Nothing is scanned before the lane is added.
  await expect(page.getByTestId('change-lane')).toHaveCount(0);
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-picture-change').click();
  await expect(page.getByTestId('add-picture-change')).toHaveCount(0);
  const lane = workspace(page).getByTestId('change-lane');
  await expect(lane.getByRole('radio', { name: '4×' })).toHaveAttribute('aria-checked', 'true');
  // Linux WebKit drops up to 0.7 s of frames at 4×, which can step over the whole flash.
  const rate = browserName === 'webkit' ? 1 : 4;
  if (rate === 1) await lane.getByRole('radio', { name: '1×' }).click();
  await expect(lane).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
  await expect(lane.getByTestId('change-unscanned')).toHaveCount(0);

  // The sample clip's red flash (7.30-7.70 s) starts and ends with a sudden change.
  const spans: Found[] = await found(page);
  const scanned = await exportedChange(page);
  const near = (t: number) => spans.findIndex((s) => s.start <= t + 0.1 && s.end >= t - 0.1);
  // Linux WebKit, and Firefox under heavy load, can present only a few frames a second. The scan
  // then reports the coarse resolution it reached, and a 0.4 s flash may fall between two frames.
  const coarse = scanned.temporalResolutionSec.median > 0.2;
  test.skip(
    coarse && browserName !== 'chromium' && near(7.3) < 0,
    `presented frames ${scanned.temporalResolutionSec.median} s apart; too coarse for the flash`,
  );
  expect(near(7.3)).toBeGreaterThanOrEqual(0);
  expect(near(7.7)).toBeGreaterThanOrEqual(0);
  // Uniform at 8 frames samples 0.75 s, 2.25 s, … 6.75 s, 8.25 s: none inside the flash edges.
  expect(spans[near(7.3)]!.sampled).not.toContain('uniform');

  // An interval opens Between at that moment; the lane keeps it for marking.
  await lane.getByTestId('change-interval').nth(near(7.3)).click();
  const view = page.getByTestId('between');
  await expect(view).toBeVisible();
  await expect(view).toHaveAttribute('data-target', /^gap-/);
  await page.getByTestId('between-close').click();
  await expect(lane.getByTestId('change-picked')).toContainText('0:07.');
  await lane.getByTestId('change-make-event').click();
  await expect(page.getByTestId('event-chip')).toHaveCount(2);
  // The event is named after the interval's start, which can fall before the flash when a scan
  // merges it with the motion leading into it.
  const start = spans[near(7.3)]!.start;
  const label = `Change at 0:${start < 10 ? '0' : ''}${start.toFixed(3)}`;
  await expect(page.getByTestId('event-chip').filter({ hasText: label })).toHaveCount(1);
  // The detected interval stays a measurement next to the new event.
  expect(await found(page)).toEqual(spans);

  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  const m = page.getByTestId('measure-picture-change');
  await expect(m).toContainText(new RegExp(`Playback rate\\s*${rate}×`));
  await expect(m).toContainText(/Frames observed\s*\d+/);
  await expect(m).toContainText(/Temporal resolution\s*0\.\d{3} s median/);
  await expect(m).toContainText(/Threshold\s*0\.\d{3}/);
  await expect(m).toContainText(/Scanned\s*100\.0% of the clip/);
  await page.getByRole('button', { name: 'Close measurements' }).click();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  const pc = report.pictureChange;
  expect(pc).toMatchObject({ status: 'done', playbackRate: rate, reachedClipEnd: true });
  expect(pc.method).toMatch(/requestVideoFrameCallback/);
  expect(pc.framesObserved).toBeGreaterThan(20);
  expect(pc.temporalResolutionSec.median).toBeGreaterThan(0);
  expect(pc.threshold.value).toBeGreaterThan(0);
  expect(pc.unscanned).toEqual([]);
  expect(pc.intervals).toHaveLength(spans.length);
  expect(report.events.map((e: { label: string }) => e.label)).toContain(
    report.events.find((e: { label: string }) => e.label.startsWith('Change at'))?.label,
  );
});

test('waits for extraction, cancels, rescans at 1×, pauses in the background, removes', async ({
  page,
}) => {
  // A fast machine can extract every frame before the lane is added, so Chromium is slowed
  // down until the hold is seen.
  const slow = await slowDown(page);
  await open(page, false);
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-picture-change').click();
  const lane = workspace(page).getByTestId('change-lane');
  // Sampled frames come first: the scan holds while any capture waits.
  await expect(lane).toHaveAttribute('data-hold', 'extraction');
  await slow();
  await expect(page.locator('[data-testid="thumb-uniform"][data-status="ok"]')).toHaveCount(8, {
    timeout: 30_000,
  });

  await lane.getByRole('radio', { name: '1×' }).click();
  await expect(lane.getByTestId('change-status')).toContainText('Scanning at 1×', {
    timeout: 15_000,
  });
  await page.waitForTimeout(1500);
  await lane.getByTestId('change-cancel').click();
  await expect(lane).toHaveAttribute('data-status', 'cancelled');
  await expect(lane.getByTestId('change-status')).toContainText('the rest is not scanned');
  const gap = lane.getByTestId('change-unscanned').last();
  await expect(gap).toHaveAttribute('data-end', '12');
  expect(Number(await gap.getAttribute('data-start'))).toBeGreaterThan(0.5);
  expect(Number(await gap.getAttribute('data-start'))).toBeLessThan(11);

  await lane.getByTestId('change-rescan').click();
  await expect(lane).toHaveAttribute('data-status', 'scanning');
  await page.getByTestId('open-input').setInputFiles(MIXED);
  const docs = page.getByRole('list', { name: 'Open videos' }).getByRole('listitem');
  await expect(docs).toHaveCount(2);
  const first = page.getByTestId('change-lane').first();
  await expect(first).toHaveAttribute('data-hold', 'background');
  // Only the added lane scans: the new document has none.
  await expect(workspace(page).getByTestId('change-lane')).toHaveCount(0);
  await docs.first().getByRole('button').first().click();
  await expect(workspace(page).getByTestId('change-lane')).not.toHaveAttribute(
    'data-hold',
    'background',
  );

  await workspace(page).getByTestId('change-remove').click();
  await expect(workspace(page).getByTestId('change-lane')).toHaveCount(0);
  await expect(workspace(page).getByTestId('add-picture-change')).toBeAttached();
});
