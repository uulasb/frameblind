import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { slowDown } from './slow';

const FIXTURE = fileURLToPath(new URL('../../public/sample/flash-12s.webm', import.meta.url));

async function thumbTimes(page: Page, strategy: 'uniform' | 'random'): Promise<number[]> {
  return page
    .getByTestId(`thumb-${strategy}`)
    .evaluateAll((els) => els.map((el) => Number((el as HTMLElement).dataset.time)));
}

async function waitForThumbs(page: Page, strategy: 'uniform' | 'random', count: number) {
  await expect(page.locator(`[data-testid="thumb-${strategy}"][data-status="ok"]`)).toHaveCount(
    count,
    {
      timeout: 30_000,
    },
  );
}

/**
 * Waits for the app to say the frame rate is no longer being estimated. The app gives up after
 * 20 s, and a browser busy extracting frames may need a second measurement, so the wait follows
 * the app's own state rather than a guess at how long measuring takes.
 */
async function frameRateSettled(page: Page) {
  const workspace = page.getByTestId('workspace').filter({ visible: true });
  await expect(workspace).toBeVisible();
  await expect(workspace.getByTestId('fps-pending')).toHaveCount(0, { timeout: 25_000 });
}

const formatClock = (t: number) => {
  const m = Math.floor(t / 60);
  return `${m}:${(t - m * 60).toFixed(3).padStart(6, '0')}`;
};

test('main flow: load, sample, compare, mark an event, x-ray, export', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: /See what your video model/ })).toBeVisible();

  // 1-2. Upload a real video.
  await page.getByTestId('file-input').setInputFiles(FIXTURE);
  await expect(page.getByTestId('file-name')).toHaveText('flash-12s.webm');
  await expect(page.getByTestId('clock')).toContainText('0:12.000');

  // 4. Eight uniform samples with real thumbnails.
  await waitForThumbs(page, 'uniform', 8);
  expect(await thumbTimes(page, 'uniform')).toEqual([
    0.75, 2.25, 3.75, 5.25, 6.75, 8.25, 9.75, 11.25,
  ]);
  const firstThumb = page.locator('[data-testid="thumb-uniform"] img').first();
  expect(await firstThumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

  // 3. Clicking a thumbnail seeks the player.
  await page.getByTestId('thumb-uniform').nth(2).click();
  await expect(page.getByTestId('clock')).toContainText('0:03.750');
  expect(
    await page.getByTestId('player').evaluate((v: HTMLVideoElement) => v.currentTime),
  ).toBeCloseTo(3.75, 2);

  // 5-6. Seeded random sampling gives different, reproducible timestamps.
  await page.getByRole('button', { name: 'Seeded random', exact: true }).click();
  await waitForThumbs(page, 'random', 8);
  const random42 = await thumbTimes(page, 'random');
  expect(random42).not.toEqual(await thumbTimes(page, 'uniform'));
  expect([...random42].sort((a, b) => a - b)).toEqual(random42);
  await page.getByLabel('Seed', { exact: true }).fill('7');
  await expect.poll(() => thumbTimes(page, 'random')).not.toEqual(random42);
  await page.getByLabel('Seed', { exact: true }).fill('42');
  await expect.poll(() => thumbTimes(page, 'random')).toEqual(random42);
  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  await expect(page.getByTestId('compare-table')).toContainText('Largest unsampled');
  await page.getByRole('button', { name: 'Close measurements' }).click();

  // Budget changes update the sample set.
  await page.getByLabel('Frame budget value').fill('12');
  await expect(page.getByTestId('thumb-uniform')).toHaveCount(12);
  await page.getByLabel('Frame budget value').fill('8');
  await expect(page.getByTestId('thumb-uniform')).toHaveCount(8);

  // 7. Mark the red flash (7.30-7.70 s): uniform sampling has no timestamp inside it.
  await page.getByRole('button', { name: 'Uniform', exact: true }).click();
  await page.getByTestId('mark-event').click();
  await page.getByLabel('Start', { exact: true }).fill('7.3');
  // A half-typed value that crosses the other boundary must not move it permanently.
  await page.getByLabel('End', { exact: true }).fill('');
  await page.getByLabel('End', { exact: true }).pressSequentially('10');
  await page.getByLabel('End', { exact: true }).blur();
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await page.getByLabel('End', { exact: true }).fill('7.7');
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');
  await expect(page.getByTestId('coverage-uniform')).toContainText('0 of 8 inside');
  await expect(page.getByTestId('event-band')).toBeVisible();

  // Editing the interval updates coverage immediately.
  await page.getByLabel('Start', { exact: true }).fill('6.5');
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'true');
  await page.getByLabel('Start', { exact: true }).fill('7.3');
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');

  // Manual replacement: move a sample into the event.
  await page.getByTestId('thumb-uniform').nth(4).click();
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.5));
  await page.getByTestId('replace-sample').click();
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'true');
  await waitForThumbs(page, 'uniform', 8);

  // 8. Token X-Ray: 224x224 at 16 px is 196 patches, labelled as a simulation.
  await page.getByRole('tab', { name: /Token X-Ray/ }).click();
  await expect(page.getByTestId('xray-banner')).toHaveText(/Patch geometry simulation/i);
  await expect(page.getByTestId('patch-count')).toHaveText('196');
  await page.getByRole('button', { name: '336', exact: true }).click();
  await page.getByRole('button', { name: '14', exact: true }).click();
  await expect(page.getByTestId('patch-count')).toHaveText('576');
  const canvas = page.getByTestId('xray-canvas');
  expect(await canvas.evaluate((c: HTMLCanvasElement) => c.width)).toBe(336);
  await expect
    .poll(() =>
      canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i]! + data[i + 1]! + data[i + 2]!;
        return sum;
      }),
    )
    .toBeGreaterThan(0);

  // 9. Export.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  expect(download.suggestedFilename()).toBe('flash-12s.frameblind-report.json');
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(report.schema).toBe('frameblind.report/v1');
  expect(report.video).toMatchObject({
    fileName: 'flash-12s.webm',
    width: 640,
    height: 360,
    embedded: false,
  });
  expect(report.video.durationSec).toBeCloseTo(12, 1);
  expect(report.sampling.strategies.random.config.seed).toBe(42);
  expect(report.sampling.strategies.random.requestedTimestampsSec).toEqual(random42);
  const uniform = report.sampling.strategies.uniform;
  expect(
    uniform.samples.filter((s: { manuallyReplaced: boolean }) => s.manuallyReplaced),
  ).toHaveLength(1);
  expect(uniform.samples[0].extraction.status).toBe('ok');
  expect(report.events).toEqual([
    { index: 0, label: 'Event 1', startSec: 7.3, endSec: 7.7, active: true, overlapsWith: [] },
  ]);
  expect(report.temporalSamplingCoverage.perStrategy.uniform.events[0].hasTimestampInside).toBe(
    true,
  );
  expect(report.tokenXRay.result.patchesPerFrame).toBe(576);
});

test('rejects a file that is not a decodable video', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles({
    name: 'broken.mp4',
    mimeType: 'video/mp4',
    buffer: Buffer.from('this is not a video'),
  });
  await expect(page.getByTestId('load-error')).toBeVisible();
  await expect(page.getByTestId('load-sample')).toBeVisible();
});

test('bundled sample clip loads', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
});

/** Which thumbnails of a lane show the sample's red flash, read from their decoded pixels. */
async function redThumbs(page: Page, strategy: 'uniform' | 'random'): Promise<boolean[]> {
  return page.locator(`[data-testid="thumb-${strategy}"] img`).evaluateAll((imgs) =>
    imgs.map((img) => {
      const im = img as HTMLImageElement;
      const c = document.createElement('canvas');
      c.width = im.naturalWidth;
      c.height = im.naturalHeight;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(im, 0, 0);
      const [r, g, b] = ctx.getImageData(
        Math.floor(c.width * 0.49),
        Math.floor(c.height * 0.08),
        1,
        1,
      ).data;
      return r! > 150 && g! < 90 && b! < 90;
    }),
  );
}

test('a sample counts as inside the preset event exactly when its frame shows the flash', async ({
  page,
}) => {
  await loadWithEvent(page);
  expect(await redThumbs(page, 'uniform')).toEqual(Array(8).fill(false));
  expect(await redThumbs(page, 'random')).toEqual([
    false,
    false,
    false,
    false,
    false,
    true,
    false,
    false,
  ]);

  // At 7 midpoints, #5 falls at 7.714 s: just after the flash, so neither red nor inside.
  await page.getByLabel('Frame budget value').fill('7');
  await waitForThumbs(page, 'uniform', 7);
  await waitForThumbs(page, 'random', 7);
  expect((await thumbTimes(page, 'uniform'))[4]).toBeCloseTo(7.714286, 5);
  expect(await redThumbs(page, 'uniform')).toEqual(Array(7).fill(false));
  const randomRed = (await redThumbs(page, 'random')).filter(Boolean).length;

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  const coverage = report.temporalSamplingCoverage.perStrategy;
  expect(coverage.uniform.events[0]).toMatchObject({
    hasTimestampInside: false,
    timestampsInside: 0,
  });
  expect(coverage.random.events[0].timestampsInside).toBe(randomRed);
});

test('a sample moved to exactly the end of the event is outside it, everywhere', async ({
  page,
  browserName,
}) => {
  await loadWithEvent(page);
  await page.getByTestId('thumb-uniform').nth(4).click();
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.7));
  await expect(page.getByTestId('clock')).toContainText('0:07.700');
  await page.keyboard.press('r');
  await expect.poll(async () => (await thumbTimes(page, 'uniform'))[4]).toBe(7.7);
  await waitForThumbs(page, 'uniform', 8);

  // The frame shown from 7.700 s on is the first one after the flash. Within about a millisecond
  // of a frame boundary Linux WebKit draws the preceding (red) frame; see the README.
  if (browserName !== 'webkit') expect((await redThumbs(page, 'uniform'))[4]).toBe(false);
  const lane = page.getByTestId('coverage-uniform');
  await expect(lane).toHaveAttribute('data-covered', 'false');
  await expect(lane).toContainText('No sample inside the event');
  await expect(lane).toContainText('on the excluded end');
  const finding = page.getByTestId('findings').locator('li').first();
  await expect(finding).toContainText('Uniform: no sample inside');
  await expect(finding).toContainText(
    "0:07.700 (moved by hand), on the event's end, which is excluded",
  );

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(report.sampling.strategies.uniform.requestedTimestampsSec[4]).toBe(7.7);
  expect(report.sampling.strategies.uniform.samples[4].manuallyReplaced).toBe(true);
  expect(report.temporalSamplingCoverage.perStrategy.uniform.events[0]).toMatchObject({
    timestampsInside: 0,
    hasTimestampInside: false,
    nearestSampleIndex: 4,
    nearestSampleDistanceSec: 0,
  });
  expect(report.temporalSamplingCoverage.definition).toMatch(/startSec <= t < endSec/);
});

test('the transport stays in place while the held frames fill in during playback', async ({
  page,
}) => {
  await loadWithEvent(page);
  const player = page.getByTestId('player');
  const transport = () => page.getByRole('button', { name: /^(Play|Pause)$/ }).boundingBox();
  // Before any sample: neither held frame has a number or an age yet.
  await player.evaluate((v: HTMLVideoElement) => (v.currentTime = 0));
  await expect(page.getByTestId('readout-uniform')).toHaveText('no frame yet');
  await expect(page.getByTestId('readout-random')).toHaveText('no frame yet');
  const before = (await transport())!;
  // Late in the clip both hold a frame, with two-digit ages and the event long gone.
  await player.evaluate((v: HTMLVideoElement) => (v.currentTime = 11.9));
  await expect(page.getByTestId('readout-uniform')).toHaveText(/^held \d\.\d{3} s$/);
  await expect(page.getByTestId('monitor-random')).toContainText(/#\d of 8/);
  const after = (await transport())!;
  expect(after.x).toBe(before.x);
  expect(after.y).toBe(before.y);
});

test('tabs keep the order the files were chosen in, whichever loads first', async ({ page }) => {
  await page.goto('/');
  const PORTRAIT = fileURLToPath(new URL('../fixtures/portrait-3s.webm', import.meta.url));
  // The larger file is chosen first; the small one usually finishes loading before it.
  await page.getByTestId('file-input').setInputFiles([FIXTURE, PORTRAIT]);
  const names = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('header button[title]')]
        .map((b) => b.getAttribute('title')!)
        .filter((t) => / × /.test(t))
        .map((t) => t.split(',')[0]),
    );
  await expect.poll(names, { timeout: 30_000 }).toEqual(['flash-12s.webm', 'portrait-3s.webm']);
});

test('between samples opens on demand in place of the timeline, and closes back to it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await loadWithEvent(page);
  // Context is respaced once the frame rate is known: read the strip after that.
  await expect(page.getByTestId('fps-pending')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.getByTestId('between')).toHaveCount(0);
  const stage = await box(page, 'stage-box');
  const selectedBefore = await page.getByTestId('frame-well').textContent();
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  await expect(view).toBeVisible();
  await expect(page.getByTestId('timeline')).toBeHidden();
  await expect(page.getByTestId('between-title')).toBeFocused();
  // The picture keeps its size: the view takes the timeline's place, not the stage's.
  const open = await box(page, 'stage-box');
  expect(open.height).toBeGreaterThanOrEqual(stage.height - 1);
  // The flash falls between two consecutive samples: a gap, opened on the event.
  await expect(view.getByTestId('between-title')).toContainText(
    'Event in the gap between Uniform #5 and #6',
  );
  await expect(view).toHaveAttribute('data-target', 'event');
  await expect(view).toHaveAttribute('data-span', 'event-gap');
  await expect(view.getByTestId('between-extent')).toContainText('no sample inside the event');

  const items = view.getByTestId('between-items').locator('li');
  await expect(items.first()).toHaveAttribute('data-kind', 'sample');
  await expect(items.first()).toHaveAttribute('data-time', '6.75');
  await expect(items.last()).toHaveAttribute('data-time', '8.25');
  const ctx = view.locator('li[data-kind="context"]');
  // The strip settles its width before choosing how many frames fit: wait until each is drawn.
  await expect
    .poll(
      async () =>
        (await ctx.count()) > 0 && (await ctx.locator('img').count()) === (await ctx.count()),
      {
        timeout: 30_000,
      },
    )
    .toBe(true);
  // Few by default: a smaller selection says the same on most footage.
  expect(await ctx.count()).toBeLessThanOrEqual(5);
  const times = (await ctx.evaluateAll((e) => e.map((x) => Number(x.dataset.time)))) as number[];
  for (const t of times) expect(t > 6.75 && t < 8.25).toBe(true);
  for (let k = 1; k < times.length; k++)
    expect(times[k]! - times[k - 1]!).toBeGreaterThanOrEqual(1 / 31);
  expect(times.filter((t) => t >= 7.3 && t < 7.7).length).toBeGreaterThanOrEqual(
    Math.ceil(times.length / 2),
  );
  await expect(ctx.first().getByRole('button')).toHaveAccessibleName(/not a sample/);
  await expect(view.getByTestId('between-note')).toContainText('did not choose them');

  // A context frame only moves the playhead: samples, selection and coverage stay.
  await expect(ctx.locator('img')).toHaveCount(times.length, { timeout: 30_000 });
  const first = times.find((t) => t >= 7.3)!;
  await view.locator(`li[data-time="${first}"]`).getByRole('button').click();
  await expect(page.getByTestId('clock')).toContainText(formatClock(first));
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');

  // More context, then a plain gap, stepped with the keyboard-reachable buttons.
  await view.getByRole('radio', { name: 'More' }).click();
  await expect.poll(() => ctx.count()).toBeGreaterThan(times.length);
  await view.getByTestId('between-next').click();
  await expect(view).toHaveAttribute('data-target', 'gap-6');
  await expect(view.getByTestId('between-title')).toContainText('Gap between Uniform #6 and #7');
  await expect(view.getByTestId('between-gap-number')).toHaveText('Gap 7 of 9');
  // The other strategy opens on its own gap around the same moment (8.25–9.75 s).
  await view.getByRole('radio', { name: 'Seeded random' }).click();
  await expect(view.getByTestId('between-title')).toContainText('Seeded random');
  const span = await view.getByTestId('between-extent').textContent();
  const [a, b] = span!.match(/\d+:\d+\.\d+/g)!.map((t) => Number(t.split(':')[1]));
  expect(a! < 9 && b! > 9).toBe(true);

  // Arrow keys move between the frames of the strip.
  await view.getByTestId('between-items').getByRole('button').first().focus();
  await page.keyboard.press('ArrowRight');
  await expect(view.getByTestId('between-items').getByRole('button').nth(1)).toBeFocused();

  // Escape closes it, focus goes back to the button that opened it, and nothing was selected.
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('between')).toBeHidden();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('open-between')).toBeFocused();
  await page.mouse.move(0, 0);
  expect(await page.getByTestId('frame-well').textContent()).toBe(selectedBefore);
  await expect(page.getByTestId('thumb-uniform')).toHaveCount(8);
  // B opens it again where it was left.
  await page.keyboard.press('b');
  await expect(page.getByTestId('between-extent')).toHaveText(span!);
});

test('between samples opens on the gap after the selected sample when no event is marked', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(FIXTURE);
  await waitForThumbs(page, 'uniform', 8);
  await page.getByTestId('thumb-uniform').nth(2).click();
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  await expect(view).toHaveAttribute('data-target', 'gap-3');
  await expect(view.getByTestId('between-event')).toBeDisabled();
  await expect(view.getByTestId('between-title')).toContainText('Gap between Uniform #3 and #4');
});

const extentTimes = async (page: Page) => {
  const text = await page.getByTestId('between-extent').textContent();
  return text!
    .match(/\d+:\d+\.\d+/g)!
    .slice(0, 2)
    .map((t) => Number(t.split(':')[0]) * 60 + Number(t.split(':')[1]));
};

test('between samples keeps the inspected moment when the budget changes or a sample moves', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(FIXTURE);
  await waitForThumbs(page, 'uniform', 8);
  await page.getByTestId('thumb-uniform').nth(2).click();
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  // 8 midpoints: the gap after #3 is 3.75–5.25 s, anchored at its middle, 4.5 s.
  expect(await extentTimes(page)).toEqual([3.75, 5.25]);
  const budget = page.getByLabel('Frame budget value');
  for (const [n, from, to] of [
    [5, 3.6, 6],
    [16, 4.125, 4.875],
    [8, 3.75, 5.25],
  ] as const) {
    await budget.fill(String(n));
    await budget.press('Enter');
    await expect.poll(() => extentTimes(page)).toEqual([from, to]);
    await expect(view).toHaveAttribute('data-span', 'gap');
    // A gap: its two bounding samples and no sample inside.
    await expect(view.locator('li[data-kind="sample"]')).toHaveCount(2);
  }
  // Moving the selected sample (#3) to the playhead re-bounds the gap around the same moment.
  const ctx = view.locator('li[data-kind="context"]');
  // Context times are respaced once the frame rate is known, so read the time that was clicked.
  let t = 0;
  await expect(async () => {
    t = Number(await ctx.first().getAttribute('data-time'));
    await ctx.first().getByRole('button').click();
    await expect(page.getByTestId('clock')).toContainText(formatClock(t), { timeout: 1500 });
  }).toPass();
  await page.getByRole('button', { name: 'Move to playhead' }).click();
  // The extent reads to the millisecond; the sample keeps the exact time.
  await expect.poll(() => extentTimes(page)).toEqual([Number(t.toFixed(3)), 5.25]);
  await expect(view.locator('li[data-kind="sample"]').first()).toHaveAttribute(
    'data-time',
    String(t),
  );
});

test('between samples: an event holding samples is event context, and each one stays a sample', async ({
  page,
}) => {
  await loadWithEvent(page);
  // Context is respaced once the frame rate is known: read the strip after that.
  await expect(page.getByTestId('fps-pending')).toHaveCount(0, { timeout: 15_000 });
  const budget = page.getByLabel('Frame budget value');
  await budget.fill('4');
  await budget.press('Enter');
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  // 4 midpoints: #3 at 7.5 s is inside the flash, so the event spans #2 to #4, two gaps.
  await expect(view).toHaveAttribute('data-span', 'event-context');
  await expect(view.getByTestId('between-title')).toHaveText(/Event context: Uniform #2 to #4/);
  await expect(view.getByTestId('between-extent')).toContainText('1 sample inside the event (#3)');
  await expect(view.getByTestId('between-extent')).toContainText('2 gaps');
  await expect(view.getByTestId('between-gap-number')).toHaveText('Gap 3–4 of 5');
  const kinds = view.getByTestId('between-items').locator('li');
  await expect(view.locator('li[data-kind="sample"]')).toHaveCount(3);
  await expect(view.locator('li[data-kind="sample"][data-time="7.5"]')).toHaveAttribute(
    'data-inside',
    'true',
  );
  // The strip settles its width before choosing how many frames fit: wait until each is drawn.
  const drawn = view.locator('li[data-kind="context"]');
  await expect
    .poll(
      async () =>
        (await drawn.count()) > 0 && (await drawn.locator('img').count()) === (await drawn.count()),
      { timeout: 30_000 },
    )
    .toBe(true);
  // No context frame shows a sample's frame: none is within a frame period of one.
  const ctx = (await view
    .locator('li[data-kind="context"]')
    .evaluateAll((e) => e.map((x) => Number(x.dataset.time)))) as number[];
  for (const c of ctx)
    for (const s of [4.5, 7.5, 10.5]) expect(Math.abs(c - s)).toBeGreaterThan(1 / 31);
  expect(await kinds.count()).toBe(3 + ctx.length);
  // At 8 the flash falls in one gap again: the same event, now between consecutive samples.
  await budget.fill('8');
  await budget.press('Enter');
  await expect(view).toHaveAttribute('data-span', 'event-gap');
  await expect(view.locator('li[data-kind="sample"]')).toHaveCount(2);
  // Stepping past an event context leaves it by its outer samples.
  await budget.fill('4');
  await budget.press('Enter');
  await view.getByTestId('between-next').click();
  await expect(view).toHaveAttribute('data-span', 'gap');
  expect(await extentTimes(page)).toEqual([10.5, 12]);
});

test('closing between samples restores the timeline, its zoom and the selection', async ({
  page,
}) => {
  await loadWithEvent(page);
  await page.getByTestId('zoom-event').click();
  await expect(page.getByTestId('zoom-span')).toHaveText('1.600 s shown');
  const shown = await page.getByTestId('zoom-span').textContent();
  const well = await page.getByTestId('frame-well').textContent();
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  // A tap on the overview picks the gap there.
  const track = await box(page, 'between-track');
  await page.getByTestId('between-track').dispatchEvent('pointerdown', {
    clientX: track.x + track.width * (2.9 / 12),
    clientY: track.y + track.height / 2,
    pointerType: 'touch',
    isPrimary: true,
  });
  await expect(view).toHaveAttribute('data-target', 'gap-2');
  await page.getByTestId('between-close').click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('zoom-span')).toHaveText(shown!);
  await page.mouse.move(0, 0);
  expect(await page.getByTestId('frame-well').textContent()).toBe(well);
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');
});

test('escape closes the measurements drawer before between samples', async ({ page }) => {
  await loadWithEvent(page);
  await page.getByTestId('open-between').click();
  await expect(page.getByTestId('between')).toBeVisible();
  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  await expect(page.getByTestId('measurements')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('measurements')).toBeHidden();
  await expect(page.getByTestId('between')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('between')).toBeHidden();
  await expect(page.getByTestId('timeline')).toBeVisible();
});

test('when both lanes miss the event, one label carries the "never saw" transition', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(e.message));
  await loadWithEvent(page);
  await page.getByLabel('End', { exact: true }).fill('1.05');
  await page.getByLabel('Start', { exact: true }).fill('1');
  await page.getByLabel('Start', { exact: true }).blur();
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');
  await expect(page.getByTestId('coverage-random')).toHaveAttribute('data-covered', 'false');
  await page.getByRole('tab', { name: 'Token X-Ray' }).click();
  // Count the labels carrying the name on the way back, on a timer: a browser may hold animation
  // frames during a transition.
  await page.evaluate(() => {
    const w = window as unknown as { named: number[] };
    w.named = [];
    const id = setInterval(() => {
      w.named.push(
        [...document.querySelectorAll<HTMLElement>('[data-testid="no-sample"]')].filter(
          (el) => el.style.viewTransitionName === 'never-saw',
        ).length,
      );
      if (w.named.length >= 120) clearInterval(id);
    }, 16);
  });
  await page.getByRole('tab', { name: 'Lanes' }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { named: number[] }).named.length), {
      timeout: 15_000,
    })
    .toBe(120);
  const named = await page.evaluate(() => (window as unknown as { named: number[] }).named);
  expect(Math.max(...named)).toBe(1);
  expect(errors.filter((e) => /view-transition-name/i.test(e))).toEqual([]);
});

test('inspect nearest: one action per strategy, and marking an event selects nothing', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  // The preset event is marked; the selection stays on the first sample.
  await expect(page.getByTestId('frame-well')).toContainText('#1 of 8');
  await page.getByTestId('inspect-nearest-uniform').click();
  await expect(page.getByTestId('frame-well')).toContainText('#5 of 8');
  await expect(page.getByTestId('clock')).toContainText('0:06.750');
  await expect(page.getByTestId('inspect-nearest-uniform')).toHaveAccessibleName(
    'Select Uniform #5, the sample nearest the event',
  );
  await expect(page.getByTestId('inspect-nearest-uniform')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('inspect-nearest-random').click();
  await expect(page.getByTestId('clock')).toContainText('0:07.497');
  await expect(page.getByTestId('inspect-nearest-random')).toHaveAccessibleName(
    'Select Seeded random #6, the first sample inside the event',
  );
  await expect(page.getByTestId('inspect-nearest-uniform')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  // The strategy it belongs to becomes the active one.
  await expect(page.getByTestId('lane-random')).toHaveAttribute('data-active', 'true');
});

test('dense lanes: a few numbers, always the selected and focused sample', async ({ page }) => {
  await loadWithEvent(page);
  const value = page.getByLabel('Frame budget value');
  await value.fill('32');
  await value.press('Enter');
  await waitForThumbs(page, 'uniform', 32);
  const numbers = page.getByTestId('number-uniform');
  const shown = await numbers.count();
  expect(shown).toBeGreaterThan(3);
  expect(shown).toBeLessThan(32);

  await page.getByTestId('thumb-uniform').nth(20).click();
  await expect(numbers.and(page.locator('[data-number="21"]'))).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('thumb-uniform').nth(21)).toBeFocused();
  await expect(numbers.and(page.locator('[data-number="22"]'))).toBeVisible();
  // No two printed numbers overlap.
  const boxes = await numbers.evaluateAll((els) =>
    els.map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left),
  );
  for (let k = 1; k < boxes.length; k++)
    expect(boxes[k]!.left).toBeGreaterThanOrEqual(boxes[k - 1]!.right);
});

test('coverage across budgets: the sample flash, chosen by click and by keyboard', async ({
  page,
}) => {
  await loadWithEvent(page);
  const uniform = page.getByTestId('sweep-uniform');
  const cell = (row: string, budget: number) =>
    page.getByTestId(`sweep-${row}`).locator(`[data-budget="${budget}"]`);
  // Uniform midpoints over 12 s: 4 frames put 7.5 s inside, 8 frames do not, 9 do again.
  await expect(cell('uniform', 4)).toHaveAttribute('data-inside', '1');
  await expect(cell('uniform', 8)).toHaveAttribute('data-inside', '0');
  await expect(cell('uniform', 9)).toHaveAttribute('data-inside', '1');
  await expect(cell('uniform', 8)).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('sweep-note')).toBeVisible();
  await expect(page.getByTestId('sweep-random')).toContainText('Inside from 8 frames up.');

  // A click sets the frame budget, and the lanes follow.
  await cell('uniform', 4).click();
  await expect(page.getByLabel('Frame budget value')).toHaveValue('4');
  await waitForThumbs(page, 'uniform', 4);
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'true');

  // Arrow keys move along the row and set the budget.
  await cell('uniform', 4).focus();
  await page.keyboard.press('ArrowRight');
  await expect(cell('uniform', 5)).toBeFocused();
  await expect(page.getByLabel('Frame budget value')).toHaveValue('5');
  await expect(uniform.getByRole('radio', { checked: true })).toHaveAttribute('data-budget', '5');

  // A sample moved by hand changes the lane, not the sweep, and the sweep says so.
  await cell('uniform', 8).click();
  await waitForThumbs(page, 'uniform', 8);
  await page.getByTestId('thumb-uniform').nth(4).click();
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.5));
  await expect(page.getByTestId('clock')).toContainText('0:07.500');
  await page.keyboard.press('r');
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'true');
  await expect(cell('uniform', 8)).toHaveAttribute('data-inside', '0');
  await expect(uniform).toContainText('the sample you moved by hand is not included');
});

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
]) {
  test(`at ${viewport.width}×${viewport.height} the budget sweep keeps its markers and note, and Findings stays in view`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await loadWithEvent(page);
    const ticks = page.getByTestId('sweep-ticks');
    for (const t of ['2', '8', '16', '32'])
      await expect(ticks.getByText(t, { exact: true })).toBeVisible();
    await expect(page.getByTestId('sweep-note')).toBeVisible();
    const inspector = page.getByRole('complementary', { name: 'Findings and selected frame' });
    await expect(inspector.getByTestId('findings')).toBeInViewport();
    // A budget between the markers gets its own label under the chosen cell.
    const cell = page.getByTestId('sweep-uniform').locator('[data-budget="12"]');
    await cell.click();
    await expect(ticks.getByText('12', { exact: true })).toBeVisible();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByLabel('Frame budget value')).toHaveValue('13');
    await expect(ticks.getByText('13', { exact: true })).toBeVisible();
    await expect(ticks.getByText('12', { exact: true })).toHaveCount(0);
    // Both rows share one axis: the chosen budget sits at the same place in each.
    const x = async (row: string) => {
      const b = (await page
        .getByTestId(`sweep-${row}`)
        .locator('[data-budget="13"]')
        .boundingBox())!;
      return b.x + b.width / 2;
    };
    expect(Math.abs((await x('uniform')) - (await x('random')))).toBeLessThan(0.5);
    const label = (await ticks.getByText('13', { exact: true }).boundingBox())!;
    expect(Math.abs(label.x + label.width / 2 - (await x('uniform')))).toBeLessThan(1.5);
  });
}

test('an event with no duration states no coverage and says why', async ({ page }) => {
  await loadWithEvent(page);
  const end = page.getByLabel('End', { exact: true });
  await end.fill('7.3');
  await end.blur();
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await expect(end).toHaveValue('7.300');

  for (const id of ['uniform', 'random']) {
    await expect(page.getByTestId(`coverage-${id}`)).toHaveText('Event has no duration');
    await expect(page.getByTestId(`coverage-${id}`)).not.toHaveAttribute('data-covered');
  }
  await expect(page.getByTestId('findings-no-duration')).toBeVisible();
  await expect(page.getByTestId('findings')).toHaveCount(0);
  await expect(page.getByTestId('copy-finding')).toHaveCount(0);

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(report.events).toEqual([
    { index: 0, label: 'Red flash', startSec: 7.3, endSec: 7.3, active: true, overlapsWith: [] },
  ]);
  expect(report.temporalSamplingCoverage.perStrategy.uniform.events).toEqual([]);
  expect(report.temporalSamplingCoverage.perStrategy.random.events).toEqual([]);

  // Giving it a duration again brings the findings back.
  await end.fill('7.7');
  await end.blur();
  await expect(page.getByTestId('findings')).toBeVisible();
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');
});

/**
 * The frame well has its own area: it overlaps no control, no lane and not the source picture,
 * and nothing is drawn over it. On a narrow page the well docks to the top of the timeline once
 * the page scrolls past it; what has scrolled up beneath the docked well is hidden by it, not
 * overlapping it.
 */
async function wellIsClear(page: Page) {
  // While a view transition plays, its snapshot covers the page and hit tests land on the root.
  await page.waitForFunction(
    () =>
      !document
        .getAnimations()
        .some((a) =>
          String((a.effect as KeyframeEffect | null)?.pseudoElement).includes('view-transition'),
        ),
  );
  const hits = await page.evaluate(() => {
    const shown = (e: Element) => (e as HTMLElement).offsetParent !== null;
    const well = [...document.querySelectorAll('[data-testid="frame-well"]')].find(shown)!;
    const w = well.getBoundingClientRect();
    const others = [
      ...document.querySelectorAll(
        'button, input, select, a[href], [role="slider"], [data-testid="player"], [data-testid^="lane-"], [data-testid="overview"]',
      ),
    ].filter((e) => shown(e) && !well.contains(e) && !e.contains(well));
    const dock = well.closest('.well-dock');
    const timeline = dock?.closest('[data-testid="timeline"]');
    const docked =
      !!dock &&
      !!timeline &&
      timeline.getBoundingClientRect().top < dock.getBoundingClientRect().top - 0.5;
    const beneath = (r: DOMRect) => {
      const x = (Math.max(r.left, w.left) + Math.min(r.right, w.right)) / 2;
      const y = (Math.max(r.top, w.top) + Math.min(r.bottom, w.bottom)) / 2;
      const top = document.elementFromPoint(x, y);
      return docked && !!top && dock!.contains(top);
    };
    const over = others
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.height > 0 &&
          r.left < w.right - 0.5 &&
          r.right > w.left + 0.5 &&
          r.top < w.bottom - 0.5 &&
          r.bottom > w.top + 0.5 &&
          !beneath(r)
        );
      })
      .map((e) => e.getAttribute('data-testid') ?? e.getAttribute('aria-label') ?? e.tagName);
    const top = document.elementFromPoint(w.left + w.width / 2, w.top + Math.min(20, w.height / 2));
    if (w.top >= 0 && w.bottom <= innerHeight && top && !well.contains(top)) over.push('covered');
    return over;
  });
  expect(hits).toEqual([]);
}

test('the frame well follows the pointer from a lane frame straight to a held frame', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.5));
  await expect(page.getByTestId('monitor-random')).toContainText('#6 of 8');
  const well = page.getByTestId('frame-well').filter({ visible: true });
  await page.getByTestId('thumb-uniform').nth(2).hover();
  await expect(well).toHaveAttribute('data-role', 'pointed');
  await expect(well).toContainText('#3 of 8');
  // Leaving the lane must not clear what the held frame has just shown.
  await page.getByTestId('monitor-random').hover();
  await expect(well).toHaveAttribute('data-role', 'held');
  await expect(well).toContainText('#6 of 8');
  // The held frame changes as the playhead moves on; the well follows it.
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 9.5));
  await expect(page.getByTestId('monitor-random')).not.toContainText('#6 of 8');
  const now = (await page.getByTestId('monitor-random').innerText()).match(/#\d+ of 8/)![0];
  await expect(well).toHaveAttribute('data-role', 'held');
  await expect(well).toContainText(now);
  await page.getByTestId('thumb-random').nth(1).hover();
  await expect(well).toHaveAttribute('data-role', 'pointed');
  await expect(well).toContainText('#2 of 8');
});

test('monitors hold the latest sample, and dragging a sample into the event covers it', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  // The sample clip opens with its red flash already marked, as the opening promises.
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await expect(page.getByLabel('End', { exact: true })).toHaveValue('7.700');
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');
  await expect(page.getByTestId('no-sample').first()).toBeVisible();

  // Inside the event the uniform monitor still holds sample 5, taken before it began.
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.5));
  await expect(page.getByTestId('monitor-uniform')).toContainText('#5 of 8');
  await expect(page.getByTestId('monitor-uniform')).toContainText(/from before the event began/i);
  await expect(page.getByTestId('monitor-random')).toContainText('#6 of 8');

  // Drag uniform sample 5 onto the event band.
  const thumb = (await page.getByTestId('thumb-uniform').nth(4).boundingBox())!;
  const band = (await page.getByTestId('event-band').boundingBox())!;
  const y = thumb.y + thumb.height / 2;
  await page.mouse.move(thumb.x + thumb.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(thumb.x + thumb.width / 2 + 20, y, { steps: 3 });
  await page.mouse.move(band.x + band.width / 2, y, { steps: 6 });
  // The verdict follows the drag before the sample is dropped.
  await expect(page.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'true');
  await page.mouse.up();
  await expect(page.getByTestId('coverage-uniform')).toContainText('1 of 8 inside');
  const moved = await thumbTimes(page, 'uniform');
  expect(moved.filter((t) => t >= 7.3 && t < 7.7)).toHaveLength(1);

  // Restoring puts the algorithm's output back.
  await page.getByRole('button', { name: 'Restore all' }).click();
  expect(await thumbTimes(page, 'uniform')).toEqual([
    0.75, 2.25, 3.75, 5.25, 6.75, 8.25, 9.75, 11.25,
  ]);
});

test('a dragged sample previews the frame at its new timestamp, and Escape cancels', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  const before = await thumbTimes(page, 'uniform');

  const thumb = (await page.getByTestId('thumb-uniform').nth(4).boundingBox())!;
  const y = thumb.y + thumb.height / 2;
  await page.mouse.move(thumb.x + thumb.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(thumb.x + thumb.width / 2 + 90, y, { steps: 6 });
  // The sample in flight shows a frame extracted for where it would land, not its old picture.
  await expect(page.getByTestId('drag-preview')).toHaveAttribute('data-status', 'ok');
  const flying = page.getByTestId('drag-preview').locator('img');
  const resting = page.getByTestId('thumb-uniform').nth(4).locator('img');
  expect(await flying.getAttribute('src')).not.toBe(await resting.getAttribute('src'));
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(page.getByTestId('drag-preview')).toHaveCount(0);
  expect(await thumbTimes(page, 'uniform')).toEqual(before);

  // Keyboard counterpart of the drag: Alt+Shift+ArrowRight moves the focused sample by 0.5 s.
  await page.getByTestId('thumb-uniform').nth(4).focus();
  await page.keyboard.press('Alt+Shift+ArrowRight');
  await expect.poll(() => thumbTimes(page, 'uniform')).toContain(7.25);
  await expect(page.getByTestId('thumb-uniform').nth(4)).toBeFocused();
});

test('at the full budget every frame stays on its exact time and narrows instead of moving', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'random', 8);
  await page.getByLabel('Frame budget value').fill('32');
  await expect(page.getByTestId('thumb-random')).toHaveCount(32);
  await expect(async () => {
    const lane = (await page.getByTestId('track-random').boundingBox())!;
    const boxes = await page
      .getByTestId('thumb-random')
      .evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect()).map((r) => [r.left, r.right]),
      );
    const centres = await page
      .getByTestId('marker-random')
      .evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect()).map((r) => r.left + r.width / 2),
      );
    boxes.forEach(([left, right], i) => {
      // A frame is centred on its timestamp unless the lane's edge cuts it short.
      const clipped = left! <= lane.x + 0.5 || right! >= lane.x + lane.width - 0.5;
      if (!clipped) expect(Math.abs((left! + right!) / 2 - centres[i]!)).toBeLessThan(1);
      expect(right! - left!).toBeGreaterThan(0);
      // Neighbours give way by narrowing; only near-coincident samples share a few pixels.
      if (i > 0) expect(left!).toBeGreaterThanOrEqual(boxes[i - 1]![1]! - 5.5);
    });
  }).toPass({ timeout: 5000 });

  // Ticks sit at time / duration of the lane's width, whatever the thumbnails had to do.
  const times = await thumbTimes(page, 'random');
  const lane = (await page.getByTestId('track-random').boundingBox())!;
  const ticks = await page
    .getByTestId('marker-random')
    .evaluateAll((els) =>
      els.map((el) => el.getBoundingClientRect()).map((r) => r.left + r.width / 2),
    );
  times.forEach((t, i) => {
    expect(Math.abs(ticks[i]! - (lane.x + (t / 12) * lane.width))).toBeLessThan(1.5);
  });
});

test('Token X-Ray stacks without horizontal overflow on narrow screens', async ({ page }) => {
  for (const width of [820, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    await page.getByTestId('load-sample').click();
    await waitForThumbs(page, 'uniform', 8);
    await page.getByRole('tab', { name: /Token X-Ray/ }).click();
    await expect(page.getByTestId('patch-count')).toHaveText('196');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    // Source, grid, readout and sequence stack on one left edge. The three boxes are read one
    // after another, so retry while the source picture is still arriving and moving them.
    await expect(async () => {
      const source = (await page.getByTestId('xray-source').boundingBox())!;
      const canvas = (await page.getByTestId('xray-canvas').boundingBox())!;
      const sequence = (await page.getByTestId('xray-sequence').boundingBox())!;
      expect(Math.abs(canvas.x - source.x)).toBeLessThan(1);
      expect(Math.abs(sequence.x - source.x)).toBeLessThan(1);
      expect(canvas.y).toBeGreaterThan(source.y + source.height);
      expect(sequence.y).toBeGreaterThan(canvas.y + canvas.height);
    }).toPass({ timeout: 5000 });
  }
});

// ---- Timeline zoom ---------------------------------------------------------------------------

const DURATION = 12;

async function timelineView(page: Page): Promise<{ start: number; span: number }> {
  return page.getByTestId('timeline').evaluate((el) => ({
    start: Number((el as HTMLElement).dataset.viewStart),
    span: Number((el as HTMLElement).dataset.viewSpan),
  }));
}

/** Worst distance in px between where things are drawn and where the linear time axis puts them. */
async function axisError(page: Page): Promise<number> {
  const view = await timelineView(page);
  let worst = 0;
  for (const id of ['uniform', 'random'] as const) {
    const lane = (await page.getByTestId(`track-${id}`).boundingBox())!;
    const want = (t: number) => lane.x + ((t - view.start) / view.span) * lane.width;
    const ticks = await page
      .getByTestId(`marker-${id}`)
      .evaluateAll((els) =>
        els.map((el) => el.getBoundingClientRect()).map((r) => r.left + r.width / 2),
      );
    const times = await thumbTimes(page, id);
    expect(ticks).toHaveLength(times.length);
    times.forEach((t, i) => (worst = Math.max(worst, Math.abs(ticks[i]! - want(t)))));
    const ruler = await page
      .getByTestId('ruler-tick')
      .evaluateAll((els) =>
        els.map((el) => [
          Number((el as HTMLElement).dataset.time),
          el.getBoundingClientRect().left,
        ]),
      );
    ruler.forEach(([t, left]) => (worst = Math.max(worst, Math.abs(left! - want(t!)))));
  }
  const band =
    (await page.getByTestId('event-band').count()) > 0
      ? await page.getByTestId('event-band').boundingBox()
      : null;
  if (band) {
    const lane = (await page.getByTestId('track-uniform').boundingBox())!;
    const start = Number(await page.getByLabel('Start', { exact: true }).inputValue());
    worst = Math.max(
      worst,
      Math.abs(band.x - (lane.x + ((start - view.start) / view.span) * lane.width)),
    );
  }
  return worst;
}

async function loadWithEvent(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  // The sample clip opens with its red flash (7.30-7.70 s) already marked.
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await expect(page.getByLabel('End', { exact: true })).toHaveValue('7.700');
  // A new clip starts on its first sample; let that seek land before touching the view.
  await expect(page.getByTestId('clock')).toContainText('0:00.750');
}

test('zoom keeps ticks, ruler and event on one linear axis and never changes the data', async ({
  page,
}) => {
  await loadWithEvent(page);
  const samples = {
    uniform: await thumbTimes(page, 'uniform'),
    random: await thumbTimes(page, 'random'),
  };
  expect(await timelineView(page)).toEqual({ start: 0, span: DURATION });
  expect(await axisError(page)).toBeLessThan(1);

  // Zoom to the event: it takes about a quarter of the track, centred.
  await page.getByTestId('zoom-event').click();
  // Four times the closest zoom, which is twelve measured frame periods: 1.6 s at exactly 30 fps.
  // The measured rate is within a percent of that in every browser.
  await expect.poll(async () => (await timelineView(page)).span).toBeCloseTo(1.6, 1);
  // The view glides there: read it once it is centred on the event.
  await expect
    .poll(async () => {
      const v = await timelineView(page);
      return v.start + v.span / 2;
    })
    .toBeCloseTo(7.5, 6);
  expect(await axisError(page)).toBeLessThan(1);

  // Upper bound: zoom in until it stops. The view stays inside the clip.
  for (let i = 0; i < 24; i++) await page.keyboard.press('+');
  await expect(page.getByTestId('zoom-in')).toBeDisabled();
  const closest = await timelineView(page);
  expect(closest.span).toBeGreaterThan(0.39);
  expect(closest.span).toBeLessThan(0.41);
  expect(closest.start).toBeGreaterThanOrEqual(0);
  expect(closest.start + closest.span).toBeLessThanOrEqual(DURATION + 1e-9);
  expect(await axisError(page)).toBeLessThan(1);

  // Lower bound: zooming out stops at the whole clip.
  for (let i = 0; i < 30; i++) await page.keyboard.press('-');
  await expect(page.getByTestId('zoom-out')).toBeDisabled();
  await expect(page.getByTestId('zoom-fit')).toBeDisabled();
  expect(await timelineView(page)).toEqual({ start: 0, span: DURATION });
  await expect(page.getByTestId('zoom-level')).toHaveText('×1.0');

  // None of that touched a timestamp, the event or coverage.
  expect(await thumbTimes(page, 'uniform')).toEqual(samples.uniform);
  expect(await thumbTimes(page, 'random')).toEqual(samples.random);
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await expect(page.getByLabel('End', { exact: true })).toHaveValue('7.700');
  await expect(page.getByTestId('coverage-uniform')).toContainText('0 of 8 inside');
});

test('wheel zoom holds the timestamp under the pointer, and the lens pans', async ({ page }) => {
  await loadWithEvent(page);
  const lane = (await page.getByTestId('track-uniform').boundingBox())!;
  // Mouse events land on whole pixels, so anchor on the pixel actually pointed at.
  const px = Math.round(lane.x + lane.width * 0.6);
  const at = (px - lane.x) / lane.width;
  await page.mouse.move(px, lane.y + lane.height - 10);
  const before = await timelineView(page);
  const under = before.start + at * before.span;
  // Playwright's wheel() returns before the page has the event, and under load WebKit and
  // Firefox deliver it up to a second later. Count arrivals instead of waiting a fixed time.
  await page.evaluate(() => {
    const w = window as unknown as { wheels: number };
    w.wheels = 0;
    window.addEventListener('wheel', () => w.wheels++, { capture: true, passive: true });
  });
  await page.keyboard.down('Control');
  for (let i = 0; i < 5; i++) await page.mouse.wheel(0, -40);
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { wheels: number }).wheels))
    .toBe(5);
  await page.keyboard.up('Control');
  // Five steps of e^-0.4 each.
  const zoomed = DURATION * Math.exp(-2);
  await expect.poll(async () => (await timelineView(page)).span).toBeCloseTo(zoomed, 6);
  const after = await timelineView(page);
  expect(after.start + at * after.span).toBeCloseTo(under, 4);
  expect(await axisError(page)).toBeLessThan(1);

  // Keyboard on the lens moves along the clip without changing the span.
  await page.getByTestId('overview-lens').focus();
  await page.keyboard.press('Home');
  await expect.poll(async () => (await timelineView(page)).start).toBe(0);
  expect((await timelineView(page)).span).toBeCloseTo(after.span, 9);
  await page.keyboard.press('End');
  await expect
    .poll(async () => {
      const v = await timelineView(page);
      return v.start + v.span;
    })
    .toBeCloseTo(DURATION, 6);

  // The playhead is now off screen, and says so. Its marker brings it back.
  await expect(page.getByTestId('playhead-offscreen')).toContainText('Playhead 0:00.750');
  await page.getByTestId('playhead-offscreen').click();
  await expect(page.getByTestId('playhead-offscreen')).toHaveCount(0);
  const back = await timelineView(page);
  expect(back.start).toBeLessThanOrEqual(0.75);
  expect(back.start + back.span).toBeGreaterThanOrEqual(0.75);
});

test('dragging a sample while zoomed moves it by exactly the distance dragged', async ({
  page,
}) => {
  await loadWithEvent(page);
  await page.getByTestId('zoom-event').click();
  await page.keyboard.press('-');
  await page.keyboard.press('-');
  await expect.poll(async () => (await timelineView(page)).span).toBeCloseTo(3.2, 6);
  // The view's span is set at once, but the frames glide to their new places over 220 ms. A
  // frame measured mid-glide is no longer under the pointer when the button goes down.
  await expect.poll(() => axisError(page)).toBeLessThan(1);
  const view = await timelineView(page);
  const lane = (await page.getByTestId('track-uniform').boundingBox())!;

  const thumb = (await page.getByTestId('thumb-uniform').nth(4).boundingBox())!;
  const y = Math.round(thumb.y + thumb.height / 2);
  // Whole pixels: the centre of a frame can fall on a half pixel, which browsers report to the
  // page rounded either way, so the wait below for the last move would never be satisfied.
  const x = Math.round(thumb.x + thumb.width / 2);
  const travel = 180;
  await page.evaluate(() =>
    window.addEventListener(
      'pointermove',
      (e) => ((window as unknown as { lastX: number }).lastX = Math.round(e.clientX)),
      { capture: true },
    ),
  );
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 4 });
  await page.mouse.move(x + travel, y, { steps: 6 });

  // WebKit can deliver pointer moves after mouse.move() has returned: let the last one arrive
  // before letting go.
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { lastX: number }).lastX))
    .toBe(x + travel);
  await page.mouse.up();

  const expected = 6.75 + (travel / lane.width) * view.span;
  await expect
    .poll(async () => (await thumbTimes(page, 'uniform')).find((t) => t > 6.76 && t < 8.2) ?? NaN)
    .toBeCloseTo(expected, 3);
  const moved = (await thumbTimes(page, 'uniform')).find((t) => t > 6.76 && t < 8.2)!;
  // Dropping a sample does not move the view, and everything is still on the axis.
  expect(await timelineView(page)).toEqual(view);
  await expect.poll(() => axisError(page)).toBeLessThan(1);

  // Keyboard adjustment still works at this zoom.
  await page.getByTestId('thumb-uniform').nth(4).focus();
  await page.keyboard.press('Alt+Shift+ArrowLeft');
  await expect
    .poll(() => thumbTimes(page, 'uniform'))
    .toContain(Math.round((moved - 0.5) * 1e6) / 1e6);
});

test('zoom controls stay usable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await page.getByTestId('zoom-in').click();
  await page.getByTestId('zoom-in').click();
  await expect(page.getByTestId('zoom-level')).toHaveText('×2.0');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(0);
  const overview = (await page.getByTestId('overview').boundingBox())!;
  expect(overview.width).toBeGreaterThan(240);
  expect(await axisError(page)).toBeLessThan(1);
});

// ---- Token X-Ray: linked views ---------------------------------------------------------------

async function openXRay(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  await page.getByTestId('thumb-uniform').nth(2).click();
  await page.getByRole('tab', { name: /Token X-Ray/ }).click();
  await expect(page.getByTestId('patch-count')).toHaveText('196');
  // Moving between views plays a short shared-element transition; pointer input waits for it.
  await page.waitForFunction(() => !('moving' in document.documentElement.dataset));
}

/** Drags from the centre of one grid cell to the centre of another (14 x 14 grid). */
async function dragGrid(page: Page, from: [number, number], to: [number, number]) {
  const grid = (await page.getByTestId('xray-grid').boundingBox())!;
  const cell = grid.width / 14;
  const at = ([row, col]: [number, number]) =>
    [grid.x + (col + 0.5) * cell, grid.y + (row + 0.5) * cell] as const;
  await page.mouse.move(...at(from));
  await page.mouse.down();
  await page.mouse.move(...at([(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), { steps: 3 });
  await page.mouse.move(...at(to), { steps: 3 });
  await page.mouse.up();
  await page.mouse.move(2, 2);
}

test('a region selected on the grid is the same patches on the source and in the sequence', async ({
  page,
}) => {
  await openXRay(page);
  await dragGrid(page, [4, 3], [7, 8]);

  // 6 x 4 patches: one block in the image, four separate runs in the sequence.
  await expect(page.getByTestId('selected-count')).toHaveText('24');
  await expect(page.getByTestId('selected-runs')).toHaveText('4 separate runs of 6');
  await expect(page.getByTestId('xray-readout')).toContainText('59 to 106');
  await expect(page.getByTestId('xray-readout')).toContainText('≈ 274 × 103 px at (137, 103)');
  await expect(page.getByTestId('row-stride')).toHaveText('14 positions later');

  // The outline on the source frame covers the same fraction of the picture as on the grid.
  const fraction = async (inner: string, outer: string) => {
    const a = (await page.getByTestId(inner).boundingBox())!;
    const b = (await page.getByTestId(outer).boundingBox())!;
    return [(a.x - b.x) / b.width, (a.y - b.y) / b.height, a.width / b.width, a.height / b.height];
  };
  const onGrid = await fraction('xray-grid-selection', 'xray-grid');
  const onSource = await fraction('xray-source-selection', 'xray-source');
  [3 / 14, 4 / 14, 6 / 14, 4 / 14].forEach((want, i) => {
    expect(onGrid[i]!).toBeCloseTo(want, 1);
    expect(onSource[i]!).toBeCloseTo(want, 1);
  });

  // Crop to fill: the same block now comes from a narrower part of the frame, and the
  // discarded edges are drawn on the source.
  await page.getByRole('radio', { name: 'Crop to fill' }).click();
  await expect(page.getByTestId('xray-cropped')).toBeVisible();
  await expect(page.getByTestId('xray-readout')).toContainText('≈ 154 × 103 px at (217, 103)');
  const cropped = await fraction('xray-source-selection', 'xray-source');
  expect(cropped[0]!).toBeCloseTo(217 / 640, 1);
  expect(cropped[2]!).toBeCloseTo(154 / 640, 1);

  // Pad to fit: rows 0 to 2 are padding, so a block there has no source pixels.
  await page.getByRole('radio', { name: 'Pad to fit' }).click();
  await expect(page.getByTestId('xray-padding')).toBeVisible();
  await dragGrid(page, [0, 2], [1, 5]);
  await expect(page.getByTestId('xray-readout')).toContainText('padding only');

  // Escape on the grid clears the selection.
  await page.getByTestId('xray-grid').focus();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('selected-count')).toHaveCount(0);
});

test('a stretch selected on the sequence maps back to the image, and the sequence zooms', async ({
  page,
}) => {
  await openXRay(page);
  const seq = (await page.getByTestId('xray-sequence').boundingBox())!;
  const xOf = (index: number) => seq.x + ((index + 0.5) / 196) * seq.width;
  await page.mouse.move(xOf(59), seq.y + 44);
  await page.mouse.down();
  await page.mouse.move(xOf(80), seq.y + 44, { steps: 4 });
  await page.mouse.move(xOf(106), seq.y + 44, { steps: 4 });
  await page.mouse.up();
  await page.mouse.move(2, 2);

  // Positions 59 to 106: one run in the sequence, three blocks over four rows of the image.
  await expect(page.getByTestId('selected-count')).toHaveText('48');
  await expect(page.getByTestId('selected-runs')).toHaveText('one run of 48');
  await expect(page.getByTestId('xray-readout')).toContainText('3 blocks over 4 rows');

  // Keyboard on the sequence: down moves one row, which is 14 positions.
  await page.getByTestId('xray-sequence').focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('selected-count')).toHaveText('1');
  await expect(page.getByTestId('xray-readout')).toContainText('15');

  // Zoom stops at a dozen patches and at the whole sequence; the selection is untouched.
  const span = () =>
    page
      .getByTestId('xray-sequence')
      .evaluate((el) => Number((el as HTMLElement).dataset.viewSpan));
  for (let i = 0; i < 12; i++) await page.keyboard.press('+');
  await expect(page.getByTestId('seq-zoom-in')).toBeDisabled();
  expect(await span()).toBeCloseTo(12, 6);
  await page.keyboard.press('0');
  await expect(page.getByTestId('seq-fit')).toBeDisabled();
  expect(await span()).toBe(196);
  await expect(page.getByTestId('selected-count')).toHaveText('1');
});

test('the frame picker changes the frame under inspection and leads back to Sampling', async ({
  page,
}) => {
  await openXRay(page);
  await expect(page.getByTestId('frame-pick')).toHaveCount(8);
  await expect(page.getByTestId('frame-position')).toContainText(
    'Uniform #3 at 0:03.750 holds positions 392 to 587',
  );
  await dragGrid(page, [4, 3], [7, 8]);

  // Picking another frame keeps the selected region and moves the player to that sample.
  await page.getByTestId('frame-pick').nth(5).click();
  await expect(page.getByTestId('frame-position')).toContainText(
    'Uniform #6 at 0:08.250 holds positions 980 to 1,175',
  );
  await expect(page.getByTestId('selected-count')).toHaveText('24');
  expect(
    await page.getByTestId('player').evaluate((v: HTMLVideoElement) => v.currentTime),
  ).toBeCloseTo(8.25, 2);

  // The other strategy's frames, at their own timestamps.
  await page.getByRole('radio', { name: 'Seeded random' }).click();
  await expect(page.getByTestId('frame-position')).toContainText('Seeded random #6 at 0:07.497');

  // Back in Sampling, the same sample is selected on the timeline.
  await page.getByRole('button', { name: 'Open in Lanes' }).click();
  await expect(page.getByTestId('timeline')).toBeVisible();
  await expect(page.getByTestId('thumb-random').nth(5)).toHaveAttribute('aria-pressed', 'true');
});

test('unfold can be scrubbed, paused and closed, and leaves the views as they were', async ({
  page,
}) => {
  await openXRay(page);
  await dragGrid(page, [4, 3], [7, 8]);
  await page.getByTestId('unfold').click();
  await expect(page.getByTestId('unfold-controls')).toBeVisible();

  // Scrubbing takes over from playback: rows land in reading order.
  await page.getByTestId('unfold-slider').fill('0');
  await expect(page.getByTestId('unfold-status')).toHaveText('0 of 14 rows in reading order');
  await page.getByTestId('unfold-slider').fill('0.5');
  await expect(page.getByTestId('unfold-status')).toHaveText('6 of 14 rows in reading order');
  await page.getByTestId('unfold-slider').fill('1');
  await expect(page.getByTestId('unfold-status')).toHaveText('14 of 14 rows in reading order');

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('unfold-controls')).toHaveCount(0);
  await expect(page.getByTestId('selected-count')).toHaveText('24');

  // Left to play, it finishes and closes on its own.
  await page.getByTestId('unfold').click();
  await expect(page.getByTestId('unfold-controls')).toHaveCount(0, { timeout: 10_000 });
});

test('with reduced motion, unfold steps row by row instead of animating', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openXRay(page);
  await page.getByTestId('unfold').click();
  await expect(page.getByTestId('unfold-status')).toHaveText('0 of 14 rows in reading order');
  // Nothing plays on its own.
  await page.waitForTimeout(600);
  await expect(page.getByTestId('unfold-status')).toHaveText('0 of 14 rows in reading order');
  await expect(page.getByRole('button', { name: 'Pause' })).toHaveCount(0);
  await page.getByTestId('unfold-slider').focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('unfold-status')).not.toHaveText('0 of 14 rows in reading order');
});

// ---- Documents -------------------------------------------------------------------------------

test('each open video keeps its own settings, and a closed tab can be reopened', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  const front = page.locator('[data-testid="workspace"][data-active="true"]');
  await expect(front.locator('[data-testid="thumb-uniform"]')).toHaveCount(8);
  await front.getByLabel('Frame budget value').fill('12');
  await expect(front.locator('[data-testid="thumb-uniform"]')).toHaveCount(12);

  // A second document from the same file starts from defaults.
  await page
    .getByTestId('open-video')
    .evaluate((el) => el.closest('details')?.setAttribute('open', ''));
  await page.getByTestId('open-input').setInputFiles(FIXTURE);
  const docTabs = page.getByRole('list', { name: 'Open videos' }).getByRole('listitem');
  await expect(docTabs).toHaveCount(2);
  await expect(docTabs.nth(1).getByRole('button').first()).toHaveAttribute('aria-current', 'true');
  await expect(front.locator('[data-testid="thumb-uniform"]')).toHaveCount(8);

  // Back to the first: its budget is still 12.
  await docTabs.nth(0).getByRole('button').first().click();
  await expect(front.locator('[data-testid="thumb-uniform"]')).toHaveCount(12);

  // Closing offers a way back, with the document as it was.
  await page.getByRole('button', { name: 'Close flash-12s.webm', exact: true }).click();
  await expect(docTabs).toHaveCount(1);
  await page.getByTestId('reopen').click();
  await expect(docTabs).toHaveCount(2);
  await expect(front.locator('[data-testid="thumb-uniform"]')).toHaveCount(12);
});

test('shortcuts open in a dialog and measurements in a drawer', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await page.keyboard.press('Shift+Slash');
  await expect(page.getByTestId('shortcuts')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shortcuts')).toBeHidden();
  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  await expect(page.getByTestId('measurements')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('measurements')).toHaveCount(0);
});

/** Opens the bundled fixture as another document from inside the workspace. */
async function openAnother(page: Page) {
  await page.getByTestId('open-input').setInputFiles(FIXTURE);
}

const docTabs = (page: Page) =>
  page.getByRole('list', { name: 'Open videos' }).getByRole('listitem');
const front = (page: Page) => page.locator('[data-testid="workspace"][data-active="true"]');

test('analytical results count timestamps and never claim perception', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  // The sample clip's interval is named as a preset, not as something the user marked.
  await expect(page.getByTestId('event-preset')).toHaveText('Preset');
  await expect(page.getByTestId('coverage-uniform')).toContainText('No sample inside the event');
  await expect(page.getByTestId('coverage-random')).toContainText('1 sample inside the event');
  await expect(page.getByTestId('no-sample')).toHaveText('no sample');
  const text = await front(page).innerText();
  expect(text).not.toMatch(/\b(saw|sees|seen|perceived)\b/i);
  expect(text).toContain('Timestamp coverage, not perception');

  // Editing the interval makes it the user's own.
  await page.getByLabel('End', { exact: true }).fill('8');
  await expect(page.getByTestId('event-preset')).toHaveCount(0);
});

test('every gap on a lane states its length, and X-Ray frames state their time', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'random', 8);
  // The lane being read dimensions every gap; the other one states only its longest.
  const gaps = page.getByTestId('gap-random');
  await expect(gaps).toHaveCount(1);
  await front(page).getByTestId('lane-random').locator('[aria-pressed]').first().click();
  await expect.poll(() => gaps.count()).toBeGreaterThanOrEqual(5);
  await front(page).getByTestId('lane-uniform').locator('[aria-pressed]').first().click();
  await expect(page.locator('[data-testid="gap-random"][data-strong="true"]')).toContainText(
    '2.19 s',
  );
  // Equal gaps are not repeated: uniform states the interior spacing once, plus the two ends
  // where the film left showing has room for them.
  await expect(page.getByTestId('gap-uniform').filter({ hasText: '1.50 s' })).toHaveCount(1);
  expect(await page.getByTestId('gap-uniform').count()).toBeLessThanOrEqual(3);

  await page.getByRole('tab', { name: 'Token X-Ray' }).click();
  const times = page.getByTestId('frame-pick-time');
  await expect(times).toHaveCount(8);
  await expect(times.first()).toHaveText('0:00.750');
});

test('stage controls sit under the picture, not on it', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  const picture = (await page.getByTestId('player').boundingBox())!;
  for (const control of [
    page.getByRole('radiogroup', { name: 'Stage shows' }),
    page.getByTestId('clock'),
    page.getByRole('button', { name: 'Play', exact: true }),
  ]) {
    const box = (await control.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(picture.y + picture.height);
  }
});

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 1366, height: 768 },
  { width: 1440, height: 900 },
]) {
  test(`at ${viewport.width}×${viewport.height} the workspace fits and Findings is in view`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await page.getByTestId('load-sample').click();
    await waitForThumbs(page, 'uniform', 8);
    const overflow = await page.evaluate(() => {
      const de = document.documentElement;
      return [de.scrollWidth - de.clientWidth, de.scrollHeight - de.clientHeight];
    });
    expect(overflow).toEqual([0, 0]);
    const inspector = page.getByRole('complementary', { name: 'Findings and selected frame' });
    // A little inspector scrolling is accepted so the budget sweep keeps its markers and note,
    // and the strategy list its row for adding lanes.
    const scroll = await inspector.evaluate((el) => el.scrollHeight - el.clientHeight);
    expect(scroll).toBeLessThanOrEqual(150);
    await expect(inspector.getByText('Seeded random: 1 sample inside')).toBeInViewport();
  });
}

test('the measurements drawer opens below a wrapped title bar on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await page.getByLabel('Document tools').click();
  await page.locator('.menu-item', { hasText: 'Measurements' }).click();
  // Wait for the drawer to finish sliding in.
  const right = async () => {
    const box = (await page.locator('.drawer').boundingBox())!;
    return box.x + box.width;
  };
  await expect.poll(right).toBeLessThanOrEqual(390);
  const drawer = (await page.locator('.drawer').boundingBox())!;
  const header = (await page.locator('header').first().boundingBox())!;
  expect(drawer.y).toBeGreaterThanOrEqual(header.y + header.height);
});

test('open documents never share an element id, and keys reach only the front one', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await openAnother(page);
  await expect(docTabs(page)).toHaveCount(2);
  await waitForThumbs(page, 'uniform', 16);
  const duplicates = await page.evaluate(() => {
    const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
    return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
  });
  expect(duplicates).toEqual([]);
  // Each seed label points at the field in its own document.
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('[data-testid="workspace"]')].every((ws) => {
        const label = [...ws.querySelectorAll('label')].find((l) => l.textContent === 'Seed');
        return !!label && ws.contains(document.getElementById(label.htmlFor));
      }),
    ),
  ).toBe(true);

  // Stepping a frame moves the front document's clock only.
  const clocks = () =>
    page
      .locator('[data-testid="workspace"] [data-testid="clock"]')
      .evaluateAll((els) => els.map((el) => el.textContent));
  const before = await clocks();
  await page.locator('body').click({ position: { x: 4, y: 300 } });
  await page.keyboard.press('.');
  await expect.poll(async () => (await clocks())[1]).not.toBe(before[1]);
  expect((await clocks())[0]).toBe(before[0]);
});

test('the reload warning follows every setting a reload would lose', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  // Whether leaving is blocked: dispatch the event the browser would and see if it is cancelled.
  const warns = () =>
    page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
  expect(await warns()).toBe(false);

  // Navigation alone is not work.
  await page.getByTestId('thumb-random').nth(2).click();
  expect(await warns()).toBe(false);

  await front(page).getByLabel('Frame budget value').fill('12');
  await expect.poll(warns).toBe(true);
  await front(page).getByLabel('Frame budget value').fill('8');
  await expect.poll(warns).toBe(false);

  await page.getByLabel('Seed', { exact: true }).fill('7');
  await expect.poll(warns).toBe(true);
  await page.getByLabel('Seed', { exact: true }).fill('42');
  await expect.poll(warns).toBe(false);

  await page.getByRole('tab', { name: 'Token X-Ray' }).click();
  await page.getByRole('button', { name: '336', exact: true }).click();
  await expect.poll(warns).toBe(true);
});

test('several files open at once, and closing them releases every object URL', async ({ page }) => {
  await page.addInitScript(() => {
    const live = new Set<string>();
    const create = URL.createObjectURL.bind(URL);
    const revoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (o: Blob | MediaSource) => {
      const u = create(o);
      live.add(u);
      return u;
    };
    URL.revokeObjectURL = (u: string) => {
      live.delete(u);
      revoke(u);
    };
    (window as unknown as { liveUrls: () => number }).liveUrls = () => live.size;
  });
  const liveUrls = () =>
    page.evaluate(() => (window as unknown as { liveUrls: () => number }).liveUrls());
  const mediaVideos = () =>
    page.evaluate(
      // Visible players only: where a browser needs capture decoders in the page, they are
      // marked aria-hidden.
      () =>
        [...document.querySelectorAll('video:not([aria-hidden])')].filter(
          (v) => (v as HTMLVideoElement).readyState > 0,
        ).length,
    );

  await page.goto('/');
  // Let the opening finish drawing the sample clip, then count what it alone holds.
  await expect.poll(liveUrls, { timeout: 20_000 }).toBeGreaterThan(8);
  let baseline = await liveUrls();
  await expect
    .poll(
      async () => {
        const last = baseline;
        await page.waitForTimeout(1500);
        baseline = await liveUrls();
        return baseline === last;
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  await page.getByTestId('open-input').setInputFiles([FIXTURE, FIXTURE, FIXTURE]);
  await expect(docTabs(page)).toHaveCount(3);
  await expect(front(page).locator('[data-testid^="thumb-"][data-status="ok"]')).toHaveCount(16, {
    timeout: 40_000,
  });
  expect(await liveUrls()).toBeGreaterThan(baseline);

  // Documents left in the background give up their visible player's decoder.
  await expect.poll(mediaVideos, { timeout: 20_000 }).toBe(1);

  // A rested document comes back where it was, and can still extract frames.
  await docTabs(page).nth(0).click();
  await expect(front(page).getByTestId('player')).toHaveJSProperty('readyState', 4);
  await front(page).getByLabel('Frame budget value').fill('10');
  await expect(front(page).locator('[data-testid^="thumb-"][data-status="ok"]')).toHaveCount(20, {
    timeout: 20_000,
  });

  for (let i = 0; i < 3; i++) {
    await page
      .getByRole('button', { name: /^Close / })
      .first()
      .click();
  }
  await expect(docTabs(page)).toHaveCount(0);
  // Closed documents are kept for Reopen for a few seconds, then released completely.
  await expect.poll(liveUrls, { timeout: 20_000 }).toBeLessThanOrEqual(baseline);
  expect(await mediaVideos()).toBe(0);
});

test('a rested background document returns to its own clock', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await page.getByTestId('thumb-uniform').nth(3).click();
  await expect(front(page).getByTestId('clock')).toContainText('0:05.250');
  await openAnother(page);
  await expect(docTabs(page)).toHaveCount(2);
  const first = page.locator('[data-testid="workspace"]').first().getByTestId('player');
  await expect(first).toHaveJSProperty('readyState', 0, { timeout: 20_000 });
  await docTabs(page).nth(0).click();
  await expect(front(page).getByTestId('player')).toHaveJSProperty('readyState', 4);
  await expect(front(page).getByTestId('clock')).toContainText('0:05.250');
  expect(
    await front(page)
      .getByTestId('player')
      .evaluate((v: HTMLVideoElement) => v.currentTime),
  ).toBeCloseTo(5.25, 2);
});

test('a patch larger than the target leaves no grid, says so, and keeps the workspace alive', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await openXRay(page);
  await dragGrid(page, [4, 3], [7, 8]);
  await expect(page.getByTestId('selected-count')).toHaveText('24');

  await page.getByRole('button', { name: 'Custom sizes' }).click();
  await page.getByRole('spinbutton', { name: 'Patch size' }).fill('300');
  await page.keyboard.press('Enter');

  await expect(page.getByTestId('patch-count')).toHaveText('0');
  await expect(page.getByTestId('xray-no-grid')).toContainText('larger than the 224 × 224 target');
  await expect(page.getByTestId('selected-count')).toHaveCount(0);
  await expect(page.getByTestId('xray-source')).toBeVisible();
  // Nothing that depends on a grid is left stating numbers.
  await expect(page.getByTestId('row-stride')).toHaveCount(0);
  await expect(page.getByTestId('frame-position')).toContainText('holds no positions');
  await expect(page.getByTestId('unfold')).toBeDisabled();
  expect(errors).toEqual([]);

  // Coming back to a size that fits restores a working grid with nothing selected.
  await page.getByRole('spinbutton', { name: 'Patch size' }).fill('16');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('patch-count')).toHaveText('196');
  await expect(page.getByTestId('xray-no-grid')).toHaveCount(0);
  expect(errors).toEqual([]);
});

test('pixels the crop discards select nothing; pixels it keeps select the patch that holds them', async ({
  page,
}) => {
  await openXRay(page);
  await page.getByRole('radio', { name: 'Crop to fill' }).click();
  await expect(page.getByTestId('xray-cropped')).toBeVisible();
  const source = (await page.getByTestId('xray-source').boundingBox())!;
  const y = source.y + source.height / 2;

  // 640 x 360 cropped to a square keeps x 140..500. A click at x = 5% is in the discarded strip.
  await page.mouse.click(source.x + source.width * 0.05, y);
  await expect(page.getByTestId('selected-count')).toHaveCount(0);
  await page.mouse.click(source.x + source.width * 0.95, y);
  await expect(page.getByTestId('selected-count')).toHaveCount(0);

  // Just inside the kept region: the first column, middle row.
  await page.mouse.click(source.x + source.width * (150 / 640), y);
  await expect(page.getByTestId('selected-count')).toHaveText('1');
  await expect(page.getByTestId('xray-readout')).toContainText('at (140, ');
});

const isPaused = (page: Page) =>
  front(page)
    .getByTestId('player')
    .evaluate((v: HTMLVideoElement) => v.paused);

test('activating the sample button twice while it loads opens one document', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').dblclick();
  await waitForThumbs(page, 'uniform', 8);
  await expect(docTabs(page)).toHaveCount(1);

  // Once it is open, the same clip can still be opened again on purpose.
  await page.getByLabel('Open a video').click();
  await page.getByText('Open the sample clip').click();
  await expect(docTabs(page)).toHaveCount(2);
});

test('the sample button pressed before the preload is ready still opens one document', async ({
  page,
}) => {
  // Hold the clip back so both presses land while nothing is decoded yet.
  await page.route('**/sample/flash-12s.webm', async (route) => {
    await new Promise((r) => setTimeout(r, 1200));
    await route.continue();
  });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await page
    .getByTestId('load-sample')
    .click({ timeout: 800 })
    .catch(() => undefined);
  await waitForThumbs(page, 'uniform', 8);
  await page.waitForTimeout(1500);
  await expect(docTabs(page)).toHaveCount(1);
});

test('Space on a menu toggle opens the menu and leaves playback alone', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  expect(await isPaused(page)).toBe(true);

  const toggle = page.getByLabel('Open a video');
  await toggle.focus();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('open-video')).toBeVisible();
  expect(await isPaused(page)).toBe(true);
  await page.keyboard.press('Escape');

  // Space anywhere else still plays and pauses.
  await page.locator('body').click({ position: { x: 4, y: 300 } });
  await page.keyboard.press('Space');
  await expect.poll(() => isPaused(page)).toBe(false);
  await page.keyboard.press('Space');
  await expect.poll(() => isPaused(page)).toBe(true);
});

test('keys pressed in the shortcuts dialog do not reach the workspace', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await page.getByTestId('thumb-uniform').nth(3).click();
  await expect(front(page).getByTestId('clock')).toContainText('0:05.250');
  const start = await page.getByLabel('Start', { exact: true }).inputValue();

  await page.keyboard.press('?');
  await expect(page.getByTestId('shortcuts')).toBeVisible();
  await page.getByTestId('shortcuts').locator('h2').first().click();
  for (const key of ['Space', '.', ']', 'i', 'r', '+']) await page.keyboard.press(key);
  await page.waitForTimeout(300);
  expect(await isPaused(page)).toBe(true);
  await expect(front(page).getByTestId('clock')).toContainText('0:05.250');
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue(start);

  await page.keyboard.press('Escape');
  await expect(page.getByTestId('shortcuts')).toBeHidden();
  // The same key works again once the dialog is gone.
  await page.keyboard.press(']');
  await expect(front(page).getByTestId('clock')).toContainText('0:06.750');
});

test('radio groups move with the arrow keys and keep one tab stop', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);

  // The stage switch and a segmented control behave the same way.
  const stage = page.getByRole('radiogroup', { name: 'Stage shows' }).getByRole('radio');
  await stage.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(stage.nth(1)).toBeFocused();
  await expect(stage.nth(1)).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowLeft');
  await expect(stage.nth(0)).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('tab', { name: /Token X-Ray/ }).click();
  const mode = page.getByRole('radiogroup', { name: 'Resize mode' }).getByRole('radio');
  await mode.nth(0).focus();
  await page.keyboard.press('ArrowRight');
  await expect(mode.nth(1)).toBeFocused();
  await expect(mode.nth(1)).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('xray-cropped')).toBeVisible();
});

test('the opening lets its film decoder go once the film is drawn', async ({ page }) => {
  await page.addInitScript(() => {
    const made: HTMLVideoElement[] = [];
    const create = document.createElement.bind(document);
    document.createElement = ((tag: string, opts?: ElementCreationOptions) => {
      const el = create(tag, opts);
      if (tag.toLowerCase() === 'video') made.push(el as HTMLVideoElement);
      return el;
    }) as typeof document.createElement;
    (window as unknown as { heldVideos: () => number }).heldVideos = () =>
      made.filter((v) => v.readyState > 0).length;
  });
  const held = () =>
    page.evaluate(() => (window as unknown as { heldVideos: () => number }).heldVideos());

  await page.goto('/');
  // The sample clip's own decoder and the film's are both open while the opening draws.
  await expect.poll(held, { timeout: 20_000 }).toBe(2);
  // Only the clip's stays, ready to open at once.
  await expect.poll(held, { timeout: 20_000 }).toBe(1);

  // The opening still hands the clip over, with its frames.
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await expect(docTabs(page)).toHaveCount(1);
});

test('interrupting extraction by changing the budget and switching documents leaves no stale frames', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('open-input').setInputFiles([FIXTURE, FIXTURE]);
  await expect(docTabs(page)).toHaveCount(2);
  // Let the front document finish opening first: this test is about interrupted extraction, not
  // about typing into a workspace that is still mounting.
  await expect(front(page).locator('[data-testid^="thumb-"][data-status="ok"]')).toHaveCount(16, {
    timeout: 30_000,
  });

  // Change what is wanted faster than frames can be captured, hopping between documents.
  for (const budget of ['24', '5', '32', '3']) {
    await front(page).getByLabel('Frame budget value').fill(budget);
    await docTabs(page).nth(0).click();
    await front(page).getByLabel('Frame budget value').fill(budget);
    await docTabs(page).nth(1).click();
  }
  await front(page).getByLabel('Frame budget value').fill('6');

  const ok = front(page).locator('[data-testid^="thumb-"][data-status="ok"]');
  await expect(ok).toHaveCount(12, { timeout: 30_000 });
  await expect(front(page).locator('[data-testid^="thumb-"]')).toHaveCount(12);
  // Each uniform thumbnail shows the frame of its own timestamp: the fixture burns a clock in,
  // so two different timestamps can never share a picture.
  const pictures = await front(page)
    .locator('[data-testid="thumb-uniform"] img')
    .evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src));
  expect(new Set(pictures).size).toBe(6);

  // The other document settled too, on its own budget.
  await docTabs(page).nth(0).click();
  await expect(front(page).locator('[data-testid^="thumb-"][data-status="ok"]')).toHaveCount(6, {
    timeout: 30_000,
  });
});

test('a sample moved by hand is named as moved in the findings and the copied text', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'clipboard permissions are Chromium-only in Playwright');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.getByRole('button', { name: /sample clip/i }).click();
  const ws = front(page);
  await expect(ws.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'false');
  const found = ws.getByRole('complementary', { name: 'Findings and selected frame' });
  await expect(found).toContainText('Uniform: no sample inside');
  await expect(found).not.toContainText('moved by hand');

  // Put the playhead inside the preset event and move the selected uniform sample onto it.
  await ws.getByRole('button', { name: /Uniform sample 5 of 8/ }).click();
  await ws.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.5));
  await ws.getByRole('button', { name: 'Move to playhead' }).click();

  await expect(ws.getByTestId('coverage-uniform')).toHaveAttribute('data-covered', 'true');
  await expect(found).toContainText('0:07.500 (moved by hand)');
  await expect(found).toContainText('segment midpoints, 1 moved by hand');
  await ws.getByRole('button', { name: 'Copy finding' }).click();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('Uniform: 1 sample inside. #5 at 0:07.500 (moved by hand) of 8');
});

test('choosing Measurements from the document menu keeps the page and the keyboard focus in place', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  const tools = page.getByLabel('Document tools');
  await tools.focus();
  await page.keyboard.press('Space');
  await page.keyboard.press('Tab');
  await expect(page.locator('.menu-item', { hasText: 'Measurements' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('measurements')).toBeVisible();
  // The item that was focused is gone with the menu: focus returns to the menu's button.
  await expect(tools).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('measurements')).toHaveCount(0);
  await expect(tools).toBeFocused();
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('opening a file shows the document before its frame rate, and never restarts the opening', async ({
  page,
}) => {
  let sampleRequests = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('flash-12s.webm')) sampleRequests++;
  });
  await page.goto('/');
  await expect.poll(() => sampleRequests).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  const before = sampleRequests;
  await page.getByTestId('open-input').setInputFiles(FIXTURE);
  await waitForThumbs(page, 'uniform', 8);
  // The frame rate is measured after the document is up, and fills in when it is known.
  await frameRateSettled(page);
  await expect(page.getByTestId('workspace').filter({ visible: true })).toContainText('≈30 fps');
  // The opening was not shown again in between: it would have fetched its sample clip again.
  expect(sampleRequests).toBe(before);
});

test('the preloaded sample keeps a frame rate measured before it was opened', async ({ page }) => {
  await page.goto('/');
  // Long enough for the opening to load the sample clip and measure its rate.
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(4000);
  await page.getByTestId('load-sample').click();
  await frameRateSettled(page);
  await expect(page.getByTestId('workspace').filter({ visible: true })).toContainText('≈30 fps');
});

test('frames still being extracted are counted, and the workspace stays usable meanwhile', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  const progress = front(page).getByTestId('extraction-progress');
  // Nothing is said once every frame is there.
  await expect(progress).toHaveText('');

  // Thirty-two frames per lane take long enough to be announced, with real counts. A fast
  // machine can extract them all before the check, so Chromium is slowed down while it looks.
  const slow = await slowDown(page);
  await front(page).getByLabel('Frame budget value').fill('32');
  await expect(progress).toHaveText(/^Extracting frames · \d+ of \d+$/, { timeout: 10_000 });
  const [ready, total] = (await progress.innerText()).match(/\d+/g)!.map(Number);
  expect(ready!).toBeLessThan(total!);
  // Pending frames are marked as such, not left empty, and nothing claims to have failed.
  const marked = await page.evaluate(() => {
    const pending = [
      ...document.querySelectorAll('[data-testid^="thumb-"][data-status="pending"]'),
    ];
    return {
      pending: pending.length,
      marked: pending.filter((el) => el.querySelector('.frame-pending')).length,
    };
  });
  expect(marked.pending).toBeGreaterThan(0);
  expect(marked.marked).toBe(marked.pending);
  await expect(front(page).locator('.frame-failed')).toHaveCount(0);

  // The player and the timeline answer while frames are still arriving.
  await front(page).getByTestId('zoom-in').click();
  await expect.poll(async () => (await timelineView(page)).span).toBeLessThan(DURATION);
  await front(page).getByTestId('zoom-fit').click();
  await slow();

  // Every frame arrives and the message goes away.
  await expect(front(page).locator('[data-testid^="thumb-"][data-status="ok"]')).toHaveCount(64, {
    timeout: 60_000,
  });
  await expect(progress).toHaveText('');
});

test('the frame rate says it is being estimated until it is known', async ({
  page,
  browserName,
}) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('open-input').setInputFiles(FIXTURE);
  const pending = front(page).getByTestId('fps-pending');
  await expect(pending).toHaveText('Estimating frame rate…');
  await expect(front(page)).not.toContainText('fps');
  // It ends, with a measured rate here, and never keeps saying it is estimating.
  await expect(pending).toHaveCount(0, { timeout: 25_000 });
  // WebKit under a parallel test run sometimes presents too few frames to measure. It then
  // shows no rate at all, which is the other way this may end.
  if (browserName !== 'webkit') await expect(front(page)).toContainText('≈30 fps');
  else await expect(front(page)).not.toContainText('Estimating');
});

test('a video whose frame rate cannot be measured is still fully usable', async ({ page }) => {
  // No presented-frame callbacks: the browser gives nothing to measure a frame rate from.
  await page.addInitScript(() => {
    delete (HTMLVideoElement.prototype as { requestVideoFrameCallback?: unknown })
      .requestVideoFrameCallback;
  });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  await frameRateSettled(page);
  // No rate is claimed anywhere, and the drawer says why.
  await expect(front(page)).not.toContainText(/\d\s*fps/);
  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  await expect(page.getByTestId('measurements')).toContainText('could not be measured');
  await expect(page.getByTestId('measurements')).not.toContainText(/\d\s*fps/);
  await expect(page.getByTestId('measurements')).toContainText('not verified');
  await page.getByRole('button', { name: 'Close measurements' }).click();

  // Sampling, nudging by the stand-in frame step, and resampling all still work.
  const before = await thumbTimes(page, 'uniform');
  await page.getByTestId('thumb-uniform').nth(2).focus();
  await page.keyboard.press('Alt+ArrowRight');
  await expect
    .poll(async () => (await thumbTimes(page, 'uniform'))[2]! - before[2]!)
    .toBeCloseTo(1 / 30, 3);
  await page.getByLabel('Frame budget value').fill('16');
  await waitForThumbs(page, 'uniform', 16);
  await waitForThumbs(page, 'random', 16);
});

const PORTRAIT = fileURLToPath(new URL('../fixtures/portrait-3s.webm', import.meta.url));
const box = async (page: Page, testId: string) => {
  const b = await front(page).getByTestId(testId).boundingBox();
  if (!b) throw new Error(`${testId} is not laid out`);
  return b;
};

test('the picture keeps its size when the budget or the lanes on show change', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  // Within a pixel: text metrics can move the layout by a hundredth of a pixel, which can tip
  // rounding either way.
  const box4 = async () => {
    const b = await box(page, 'player');
    return [b.x, b.y, b.width, b.height];
  };
  const first = await box4();
  const picture = async () => (await box4()).map((v, i) => Math.abs(v - first[i]!) < 1);
  const before = [true, true, true, true];
  await page.getByLabel('Frame budget value').fill('32');
  await waitForThumbs(page, 'uniform', 32);
  expect(await picture()).toEqual(before);
  await page.getByLabel('Frame budget value').fill('2');
  await waitForThumbs(page, 'uniform', 2);
  expect(await picture()).toEqual(before);
  await page.getByTestId('fold-lane-random').click();
  await expect(front(page).getByTestId('thumb-random')).toHaveCount(0);
  expect(await picture()).toEqual(before);
});

test('between samples at 390 px with portrait footage: every label fits under its frame', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(PORTRAIT);
  await waitForThumbs(page, 'uniform', 8);
  await page.getByLabel('Frame budget value').fill('32');
  await page.getByLabel('Frame budget value').press('Enter');
  await waitForThumbs(page, 'uniform', 32);
  await page.getByTestId('open-between').click();
  const items = page.getByTestId('between-items').locator('li');
  await expect(items.first()).toBeVisible();
  const overflow = await items.evaluateAll((lis) =>
    lis.flatMap((li) =>
      [...li.querySelectorAll<HTMLElement>('.num > span')]
        .filter((t) => t.scrollWidth > li.clientWidth + 0.5)
        .map((t) => `${t.textContent} (${t.scrollWidth} > ${li.clientWidth})`),
    ),
  );
  expect(overflow).toEqual([]);
  await expect(page.getByTestId('between').locator('li[data-kind="sample"]').first()).toBeVisible();
});

test('portrait footage: held frames stay inside the stage and thumbnails stay recognisable', async ({
  page,
}) => {
  for (const size of [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
  ]) {
    await page.setViewportSize(size);
    await page.goto('/');
    await page.getByTestId('file-input').setInputFiles(PORTRAIT);
    await waitForThumbs(page, 'uniform', 8);
    const stage = await box(page, 'stage-box');
    const player = await box(page, 'player');
    expect(player.y, 'player top').toBeGreaterThanOrEqual(stage.y - 0.5);
    expect(player.y + player.height, 'player bottom').toBeLessThanOrEqual(
      stage.y + stage.height + 0.5,
    );
    // A portrait picture takes the stage's whole height; the controls sit in its side margins.
    expect(player.height, 'player height').toBeGreaterThanOrEqual(stage.height - 26);
    const clock = await box(page, 'clock');
    expect(clock.x, 'clock clear of the picture').toBeGreaterThanOrEqual(
      player.x + player.width - 0.5,
    );
    for (const id of ['monitor-uniform', 'monitor-random']) {
      const b = await box(page, id);
      expect(b.y, `${id} top`).toBeGreaterThanOrEqual(stage.y - 0.5);
      expect(b.y + b.height, `${id} bottom`).toBeLessThanOrEqual(stage.y + stage.height + 0.5);
      expect(b.x + b.width, `${id} right`).toBeLessThanOrEqual(player.x + 0.5);
    }
    // A held frame is shown larger in the frame well on focus, clear of the picture and controls.
    const well = front(page).getByTestId('frame-well');
    await expect(well).toHaveAttribute('data-role', /selected|empty/);
    await front(page).getByTestId('monitor-uniform').focus();
    await expect(well).toHaveAttribute('data-role', 'held');
    await expect(well.locator('img')).toBeVisible();
    await wellIsClear(page);
    await page.keyboard.press('Tab');
    const thumb = await front(page)
      .getByTestId('thumb-uniform')
      .first()
      .boundingBox()
      .then((b) => b!);
    expect(thumb.width).toBeGreaterThanOrEqual(18);
    // The X-Ray caption states the whole source size.
    await page.getByRole('tab', { name: 'Token X-Ray' }).click();
    // Scoped to X-Ray: until the frame rate is known, the hidden Sampling stage says the same.
    const caption = front(page)
      .getByRole('region', { name: 'Frame and patch grid' })
      .getByText('180 × 320', { exact: true });
    await expect(caption).toBeVisible();
    expect(await caption.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  }
});

test('with many videos open the active tab keeps its whole name and stays in view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  for (let i = 2; i <= 7; i++) {
    await openAnother(page);
    await expect(docTabs(page)).toHaveCount(i);
  }
  const check = async () => {
    const strip = (await page.getByRole('list', { name: 'Open videos' }).boundingBox())!;
    const name = page.getByTestId('file-name');
    await expect(name).toHaveText('flash-12s.webm');
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect
      .poll(async () => {
        const tab = (await page.locator('.doc-tab[data-active="true"]').boundingBox())!;
        return tab.x >= strip.x - 0.5 && tab.x + tab.width <= strip.x + strip.width + 0.5;
      })
      .toBe(true);
  };
  await check();
  await docTabs(page).last().getByRole('button').first().focus();
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('ArrowRight');
    await check();
  }
});

test('reduced motion stills the pending dot and the frame fade', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await page.getByLabel('Frame budget value').fill('32');
  const names = await page.evaluate(() => {
    const probe = document.createElement('span');
    probe.className = 'frame-pending';
    const img = document.createElement('img');
    img.className = 'expose';
    document.body.append(probe, img);
    const out = [
      getComputedStyle(probe, '::after').animationName,
      getComputedStyle(img).animationName,
    ];
    probe.remove();
    img.remove();
    return out;
  });
  expect(names).toEqual(['none', 'none']);
});

test('Token X-Ray says the frame is being extracted instead of drawing a grid over nothing', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await page.getByRole('tab', { name: 'Token X-Ray' }).click();
  await front(page).getByTestId('frame-pick').nth(5).click();
  // The pending state ends, and by then the canvas holds a picture.
  await expect(front(page).getByTestId('xray-pending')).toHaveCount(0);
  const drawn = await front(page)
    .getByTestId('xray-canvas')
    .evaluate((c: HTMLCanvasElement) => {
      const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
      return d.some((v, i) => i % 4 !== 3 && v > 24);
    });
  expect(drawn).toBe(true);
});

test('a narrowed frame shows the whole picture and its exact time on hover and on focus', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await front(page).getByLabel('Frame budget value').fill('32');
  const thumbs = front(page).getByTestId('thumb-uniform');
  await expect(thumbs).toHaveCount(32);
  const well = front(page).getByTestId('frame-well');
  await expect(well).toHaveAttribute('data-role', /selected|empty/);

  for (const size of [
    { width: 1280, height: 720 },
    { width: 900, height: 800 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    const slit = thumbs.nth(10);
    await slit.scrollIntoViewIfNeeded();
    // The lanes are laid out again after the resize and ease to their places, so point again
    // until the slit is where the pointer went.
    let s = (await slit.boundingBox())!;
    await expect(async () => {
      s = (await slit.boundingBox())!;
      await page.mouse.move(0, 0);
      // Crowded slits overlap by a few pixels; the leading edge belongs to this one alone.
      await page.mouse.move(s.x + 2, s.y + s.height / 2);
      // Sample 11 of 32 on a 12 s clip sits at (10 + 0.5) × 12 / 32 = 3.9375 s.
      await expect(well).toContainText(/#11 of 32\s*0:03\.93[78]/, { timeout: 500 });
      await expect(well).toHaveAttribute('data-role', 'pointed', { timeout: 500 });
    }).toPass();
    await expect(well.locator('img')).toBeVisible();
    const picture = (await well.locator('img').boundingBox())!;
    expect(picture.width).toBeGreaterThan(s.width * 2);
    await wellIsClear(page);

    await page.mouse.move(0, 0);
    await expect(well).toHaveAttribute('data-role', /selected|empty/);
    await thumbs.nth(3).focus();
    await expect(well).toContainText(/#4 of 32\s*0:01\.31[23]/);
    await wellIsClear(page);
    await front(page).getByTestId('thumb-random').nth(5).focus();
    await expect(well).toHaveAttribute('data-role', 'pointed');
    await wellIsClear(page);
    await page.keyboard.press('Escape');
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await expect(well).toHaveAttribute('data-role', /selected|empty/);
  }
  // Pointing at a slit can scroll the phone page past the top of the timeline, which docks the
  // well over the zoom controls. Docked, they pass beneath it; none is drawn over it.
  for (const past of [40, 110]) {
    await page.evaluate((past) => {
      const timeline = document.querySelector('[data-testid="timeline"]')!;
      window.scrollTo(0, timeline.getBoundingClientRect().top + window.scrollY + past);
    }, past);
    await wellIsClear(page);
  }
});

test('on a phone the frame well stays in view while the lanes are scrolled up to it', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await waitForThumbs(page, 'random', 8);
  // Scroll until the well's own place is above the top edge and the lanes fill the screen.
  await page.evaluate(() => {
    const timeline = document.querySelector('[data-testid="timeline"]')!;
    window.scrollTo(0, timeline.getBoundingClientRect().top + window.scrollY + 110);
  });
  const well = page.getByTestId('frame-well').filter({ visible: true });
  const thumb = page.getByTestId('thumb-random').nth(3);
  await thumb.click();
  await expect(well).toContainText('#4 of 8');
  await expect(well).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('ArrowRight');
  await expect(well).toContainText('#5 of 8');
  await expect(well).toBeInViewport({ ratio: 1 });
  // It is a compact strip, and it covers neither lane's frames nor the event fields.
  const dock = (await page.locator('.well-dock').filter({ visible: true }).boundingBox())!;
  expect(dock.height).toBeLessThanOrEqual(96);
  for (const target of [
    page.getByTestId('thumb-uniform').first(),
    page.getByTestId('thumb-random').nth(4),
    page.getByTestId('timeline').getByText('Events', { exact: true }),
  ]) {
    const box = (await target.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(dock.y + dock.height);
  }
});

test('a presented frame time is shown only where this browser was checked to report it', async ({
  page,
  browserName,
}) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  await frameRateSettled(page);
  await page.getByTestId('thumb-uniform').nth(1).click();
  await page.getByRole('button', { name: 'Measurements', exact: true }).click();
  const drawer = page.getByTestId('measurements');
  const row = (k: string) =>
    drawer.locator('.ledger-row').filter({ has: page.getByText(k, { exact: true }) });
  await expect(row('Browser seek position')).toContainText(/2\.250000\s?s/);
  const check = (await row('Presented frame times').locator('dd').textContent())!.trim();
  const presented = (await row('Presented frame time').locator('dd').textContent())!.trim();
  const delta = (await row('Presented − requested').locator('dd').textContent())!.trim();

  if (check === 'reported, checked') {
    // The frame drawn for a midpoint request starts before it, within one frame.
    expect(presented).toMatch(/^\d+\.\d{6}\s?s$/);
    expect(delta).toMatch(/^−\d+\.\d\s?ms$/);
    await expect(drawer.getByTestId('presented-note')).toHaveCount(0);
  } else {
    expect(['not observable', 'not verified']).toContain(check);
    expect(presented).toBe(check);
    expect(delta).toBe('unknown');
    await expect(drawer.getByTestId('presented-note')).toBeVisible();
  }
  await expect(drawer).not.toContainText(/\+0\.0\s?ms/);
  // Chromium reports the presented frame's own timestamp; Firefox reports the requested time.
  if (browserName === 'chromium') expect(check).toBe('reported, checked');
  if (browserName === 'firefox') expect(check).toBe('not observable');

  await page.getByRole('button', { name: 'Close measurements' }).click();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  const samples = report.sampling.strategies.uniform.samples as {
    extraction: { mediaTimeSec: number | null; presentedFrameSec: number | null };
  }[];
  const verified = report.video.presentedFrameTime.check === 'frame';
  expect(verified).toBe(check === 'reported, checked');
  for (const s of samples) {
    expect(s.extraction.presentedFrameSec).toBe(verified ? s.extraction.mediaTimeSec : null);
  }
});

const LONG_AUDIO = fileURLToPath(new URL('../fixtures/audio-outlasts-video.webm', import.meta.url));

/** Opens Between on the first gap of LONG_AUDIO and reads every gap's context timestamps. */
async function longAudioContext(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(LONG_AUDIO);
  await waitForThumbs(page, 'uniform', 8);
  // The end of the video is only used with a frame period, so the estimate must be done first:
  // its retry waits for the decoder to go quiet, which Between's decoding can hold off.
  await expect(page.getByTestId('fps-pending')).toHaveCount(0, { timeout: 15_000 });
  const view = page.getByTestId('between');
  const extent = view.getByTestId('between-extent');
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('b');
  await expect(view).toBeVisible();
  const previous = view.getByTitle('Previous gap');
  while (!(await previous.isDisabled())) {
    const before = await extent.innerText();
    await previous.click();
    await expect(extent).not.toHaveText(before);
  }
  const context: number[] = [];
  const next = view.getByTitle('Next gap');
  for (;;) {
    const items = view.getByTestId('between-items').locator('li');
    await expect(items.first()).toBeVisible();
    const own = await items.evaluateAll((lis) =>
      lis.map((li) => ({
        kind: (li as HTMLElement).dataset.kind,
        time: Number((li as HTMLElement).dataset.time),
        name: li.querySelector('button')?.getAttribute('aria-label') ?? '',
      })),
    );
    for (const i of own) {
      if (i.kind === 'context') {
        expect(i.name).toMatch(/not a sample/);
        context.push(i.time);
      } else expect(i.name).toMatch(/sample #\d+/i);
    }
    if (await next.isDisabled()) break;
    const before = await extent.innerText();
    await next.click();
    await expect(extent).not.toHaveText(before);
  }
  const end = await view.getAttribute('data-video-end');
  return { view, context, end: end === 'unmeasured' ? null : Number(end) };
}

test('between samples decodes no context past the end of a video its audio outlasts', async ({
  page,
  browserName,
}) => {
  // 3 s of 30 fps video in a 4.5 s file: the last video frame starts at 2.967 s and is held.
  const { context, end } = await longAudioContext(page);
  expect(context.some((t) => t < 2.9)).toBe(true);
  // Linux WebKit presents no frame past the video's end, so it gives no evidence of where it ends.
  if (browserName === 'webkit') {
    expect(end).toBeNull();
    return;
  }
  // Chromium measures the end every time. Firefox usually does once its frame rate is measured,
  // but not always; without a measurement this is the fallback the next test covers.
  if (browserName === 'chromium') expect(end).not.toBeNull();
  if (end === null) {
    test.info().annotations.push({ type: 'unmeasured', description: 'end not observed' });
    return;
  }
  expect(Math.abs(end - 89 / 30)).toBeLessThan(0.01);
  expect(context.filter((t) => t > end + 0.001)).toEqual([]);
});

test('between samples falls back honestly where the end of the video cannot be observed', async ({
  page,
}) => {
  // Without presented-frame callbacks there is no frame rate and no evidence of where the video
  // ends: context may fall past it, and nothing claims the end is known.
  await page.addInitScript(() => {
    delete (HTMLVideoElement.prototype as { requestVideoFrameCallback?: unknown })
      .requestVideoFrameCallback;
  });
  const { view, context, end } = await longAudioContext(page);
  expect(end).toBeNull();
  await expect(page.getByTestId('stage-status')).not.toContainText('fps');
  await expect(view.getByTestId('between-note')).toContainText('frame rate is not known');
  expect(context.some((t) => t < 2.9)).toBe(true);
  expect(context.some((t) => t > 89 / 30 + 0.001)).toBe(true);
});

const MIXED_RATE = fileURLToPath(new URL('../fixtures/mixed-rate-4s.webm', import.meta.url));

test('between samples measures stretches in time, never in frames counted from one frame rate', async ({
  page,
}) => {
  // 30 fps for the first 2 s, 8 fps after: one rate for the whole clip cannot count its frames.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByTestId('file-input').setInputFiles(MIXED_RATE);
  await waitForThumbs(page, 'uniform', 8);
  const view = page.getByTestId('between');
  const extent = view.getByTestId('between-extent');
  const lane = async () =>
    (await page
      .getByTestId('thumb-uniform')
      .evaluateAll((e) => e.map((x) => Number((x as HTMLElement).dataset.time)))) as number[];
  const check = async () => {
    await expect(extent).toContainText(/\d\.\d{3} s/);
    await expect(extent).not.toContainText(/frame/i);
    const times = await lane();
    // One snapshot of the strip, so a re-render while it settles cannot be read half-way.
    const wrong = () =>
      view
        .getByTestId('between-items')
        .locator('li')
        .evaluateAll(
          (lis, times) =>
            lis.flatMap((li) => {
              const t = Number((li as HTMLElement).dataset.time);
              const kind = (li as HTMLElement).dataset.kind;
              const name = li.querySelector('button')?.getAttribute('aria-label') ?? '';
              const isSample = times.includes(t);
              if (kind === 'sample' && isSample && !/sample #\d+/.test(name))
                return [`${t} ${name}`];
              if (kind === 'context' && !isSample && /not a sample/.test(name)) return [];
              return kind === 'sample' && isSample ? [] : [`${kind} ${t} ${name}`];
            }),
          times,
        );
    await expect.poll(wrong).toEqual([]);
  };

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('b');
  await expect(view).toBeVisible();
  // Every gap of the clip, across both rates.
  const next = view.getByTitle('Next gap');
  let visited = 0;
  for (;;) {
    await check();
    visited++;
    if (await next.isDisabled()) break;
    const before = await extent.innerText();
    await next.click();
    await expect(extent).not.toHaveText(before);
  }
  // 8 samples bound 7 gaps, plus the stretches before the first and after the last.
  expect(visited).toBeGreaterThanOrEqual(7);
  // An event across the change of rate: still a duration, not a count.
  await page.keyboard.press('b');
  await expect(view).toBeHidden();
  await page.getByTestId('mark-event').click();
  // Set both ends twice, so neither edit is refused for crossing the other.
  for (const [field, value] of [
    ['Start', '1.8'],
    ['End', '2.6'],
    ['Start', '1.8'],
    ['End', '2.6'],
  ] as const) {
    await page.getByLabel(field, { exact: true }).fill(value);
    await page.getByLabel(field, { exact: true }).blur();
  }
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('1.800');
  await expect(page.getByLabel('End', { exact: true })).toHaveValue('2.600');
  // Reopening keeps the last stretch looked at; the Event button goes to the marked event.
  await page.getByTestId('open-between').click();
  await view.getByTitle('Around the marked event').click();
  await expect(view).toHaveAttribute('data-target', 'event');
  // Uniform #5 (2.180 s) is inside [1.8, 2.6): event context, with #5 kept as a sample.
  await expect(view).toHaveAttribute('data-span', 'event-context');
  await check();
  // The context spacing is an estimate too, and says it may repeat a frame where the rate drops.
  // A browser that could not estimate the rate says so instead.
  await expect(view.getByTestId('between-note')).toContainText(
    /estimated frame period apart; where the real frame rate is lower, two may show the same frame|The frame rate is not known, so two may show the same frame/,
  );
  // The frame rate stays labelled an estimate wherever it is shown.
  await expect(page.getByTestId('stage-status')).not.toContainText(/(?<!≈)\b\d+ fps/);
});

// Reproduced before the fix with three pages loading at once: Chromium took a frame left over from
// playback for the first seek after it, or played every second or third frame and so probed
// across a frame it skipped; a busy Firefox or WebKit answered a seek with the previous seek's
// frame. None of that may turn into a check result: each page either reaches this browser's
// result or, if every bounded attempt was starved, says the times could not be checked.
test("pages measuring at the same time never misreport this browser's presented times", async ({
  browser,
  browserName,
}, testInfo) => {
  test.setTimeout(90_000);
  const read = async () => {
    const context = await browser.newContext({ baseURL: testInfo.project.use.baseURL });
    const page = await context.newPage();
    await page.goto('/');
    await page.getByTestId('load-sample').click();
    await waitForThumbs(page, 'uniform', 8);
    await frameRateSettled(page);
    await page.getByRole('button', { name: 'Measurements', exact: true }).click();
    const drawer = page.getByTestId('measurements');
    const value = await drawer
      .locator('.ledger-row')
      .filter({ has: page.getByText('Presented frame times', { exact: true }) })
      .locator('dd')
      .textContent();
    const note = drawer.getByTestId('presented-note');
    const unchecked =
      (await note.count()) > 0 && /could not be checked/.test(await note.innerText());
    await context.close();
    return unchecked ? 'unchecked' : value!.trim();
  };
  const results = await Promise.all([read(), read(), read()]);
  console.log(`presented-time results (${browserName}): ${results.join(', ')}`);
  const expected = browserName === 'chromium' ? 'reported, checked' : 'not observable';
  for (const r of results) expect(['unchecked', expected]).toContain(r);
});

test('the stage status drops a part that does not fit instead of cutting it', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
  const status = page.getByTestId('stage-status');
  const cut = () =>
    status.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [...el.children]
        .map((c) => ({ text: c.textContent ?? '', b: c.getBoundingClientRect() }))
        .filter(({ b }) => b.width > 0 && b.top < r.bottom - 0.5)
        .filter(({ b }) => b.left < r.left - 0.5 || b.right > r.right + 0.5)
        .map(({ text }) => text);
    });
  for (const size of [
    { width: 1280, height: 720 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
  ]) {
    await page.setViewportSize(size);
    for (const budget of ['8', '16', '32']) {
      await page.getByLabel('Frame budget value').fill(budget);
      await page.getByLabel('Frame budget value').press('Enter');
      await expect(page.getByTestId('thumb-uniform')).toHaveCount(Number(budget));
      for (const shows of ['Uniform', 'Source']) {
        await page
          .getByRole('radiogroup', { name: 'Stage shows' })
          .getByRole('radio', { name: shows })
          .click();
        await expect
          .poll(cut, { message: `${size.width}×${size.height}, ${budget} frames, ${shows}` })
          .toEqual([]);
      }
    }
  }
  await expect(status.getByText('Every frame')).toBeInViewport();
});

test('a dropped sample lands where the pointer let go, even before the drag has redrawn', async ({
  page,
}) => {
  await loadWithEvent(page);
  const thumb = page.getByTestId('thumb-uniform').nth(4);
  const box = (await thumb.boundingBox())!;
  const lane = (await page.getByTestId('track-uniform').boundingBox())!;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  // A busy page can deliver the last moves and the release in one task, before React redraws.
  await thumb.evaluate(
    (el, { x, y }) => {
      const fire = (type: string, cx: number) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            composed: true,
            pointerId: 1,
            pointerType: 'mouse',
            isPrimary: true,
            button: type === 'pointermove' ? -1 : 0,
            buttons: type === 'pointerup' ? 0 : 1,
            clientX: cx,
            clientY: y,
          }),
        );
      for (const dx of [20, 40, 60, 80, 100]) fire('pointermove', x + dx);
      fire('pointerup', x + 100);
    },
    { x, y },
  );
  await page.mouse.up();
  const expected = 6.75 + (100 / lane.width) * 12;
  await expect
    .poll(async () => (await thumbTimes(page, 'uniform')).find((t) => t > 6.76 && t < 9) ?? NaN)
    .toBeCloseTo(expected, 2);
});

test('between shows the samples of a strategy whose lane is hidden', async ({ page }) => {
  await loadWithEvent(page);
  // A seed the folded lane has never drawn, so none of its frames are already at hand.
  await page.getByLabel('Seed', { exact: true }).fill('7');
  await page.getByTestId('fold-lane-random').click();
  await expect(page.getByTestId('lane-random')).toHaveAttribute('data-open', 'false');
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  await view.getByRole('radio', { name: 'Seeded random' }).click();
  const samples = view.locator('li[data-kind="sample"]');
  await expect(samples.first()).toBeVisible();
  const n = await samples.count();
  expect(n).toBeGreaterThan(0);
  await expect(samples.locator('img')).toHaveCount(n, { timeout: 15_000 });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('short event handles keep their own targets, stay in the track and do not jump on press', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('load-sample').click();
    const ws = page.getByTestId('workspace').filter({ visible: true });
    const start = ws.getByRole('slider', { name: 'Event start' });
    const end = ws.getByRole('slider', { name: 'Event end' });
    await expect(start).toHaveAttribute('aria-valuenow', '7.3');
    const band = (await ws.getByTestId('event-band').boundingBox())!;
    expect(band.width).toBeLessThan(24);
    const a = (await start.boundingBox())!;
    const b = (await end.boundingBox())!;
    expect(a.width).toBe(24);
    expect(b.width).toBe(24);
    expect(a.x + a.width).toBeLessThanOrEqual(b.x + 0.5);

    await start.scrollIntoViewIfNeeded();
    const s = (await start.boundingBox())!;
    await page.mouse.move(s.x + 4, s.y + s.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await expect(start).toHaveAttribute('aria-valuenow', '7.3');
    await expect(end).toHaveAttribute('aria-valuenow', '7.7');

    await ws.getByRole('spinbutton', { name: 'End', exact: true }).fill('12');
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).fill('11.99');
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).press('Enter');
    await expect(start).toHaveAttribute('aria-valuenow', '11.99');
    const track = (await ws.getByTestId('event-band').locator('..').boundingBox())!;
    const e2 = (await end.boundingBox())!;
    const s2 = (await start.boundingBox())!;
    expect(e2.x + e2.width).toBeLessThanOrEqual(track.x + track.width + 0.5);
    expect(s2.x + s2.width).toBeLessThanOrEqual(e2.x + 0.5);

    // At either end of the track, part of a 1 s band is still free to move the event.
    const free = async () => {
      const r = (await ws.getByTestId('event-band').boundingBox())!;
      const a = (await start.boundingBox())!;
      const b = (await end.boundingBox())!;
      const lo = Math.max(r.x, a.x + a.width);
      const hi = Math.min(r.x + r.width, b.x);
      return hi - lo;
    };
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).fill('11');
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).press('Enter');
    await expect(start).toHaveAttribute('aria-valuenow', '11');
    expect(await free()).toBeGreaterThan(2);
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).fill('0');
    await ws.getByRole('spinbutton', { name: 'End', exact: true }).fill('1');
    await ws.getByRole('spinbutton', { name: 'End', exact: true }).press('Enter');
    await expect(end).toHaveAttribute('aria-valuenow', '1');
    expect(await free()).toBeGreaterThan(2);
  });

  test('dragging a short event handle past the track reaches the clip edge', async ({ page }) => {
    await page.goto('/');
    await page.getByTestId('load-sample').click();
    const ws = page.getByTestId('workspace').filter({ visible: true });
    const start = ws.getByRole('slider', { name: 'Event start' });
    const end = ws.getByRole('slider', { name: 'Event end' });
    await expect(start).toHaveAttribute('aria-valuenow', '7.3');
    await expect(ws.getByTestId('fps-pending')).toHaveCount(0, { timeout: 25_000 });
    const drag = async (handle: typeof start, past: 'left' | 'right') => {
      // hover() waits until the handle is stable and is the element under the pointer.
      await handle.hover({ position: { x: 4, y: 12 } });
      const track = (await ws.getByTestId('event-band').locator('..').boundingBox())!;
      const y = track.y + track.height / 2;
      await page.mouse.down();
      const x =
        past === 'left' ? Math.max(1, track.x - 10) : Math.min(389, track.x + track.width + 10);
      await page.mouse.move(x, y, { steps: 8 });
      await page.mouse.up();
    };
    await drag(start, 'left');
    await expect(start).toHaveAttribute('aria-valuenow', '0');
    await drag(end, 'right');
    await expect(end).toHaveAttribute('aria-valuenow', '12');
  });

  test('dragging a partly hidden handle outward past a zoomed track lengthens the event', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByTestId('load-sample').click();
    const ws = page.getByTestId('workspace').filter({ visible: true });
    const start = ws.getByRole('slider', { name: 'Event start' });
    await expect(ws.getByTestId('fps-pending')).toHaveCount(0, { timeout: 25_000 });
    await ws.getByRole('button', { name: /Zoom to event/ }).click();
    // The zoom animates; wait until it settles.
    let view = await timelineView(page);
    await expect
      .poll(async () => {
        const last = view;
        view = await timelineView(page);
        return view.span < 12 && view.start === last.start && view.span === last.span;
      })
      .toBe(true);
    // Starts just before the visible range, so its handle shows only partly.
    const before = Number((view.start - view.span * 0.02).toFixed(3));
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).fill(String(before));
    await ws.getByRole('spinbutton', { name: 'Start', exact: true }).press('Enter');
    await expect(start).toHaveAttribute('aria-valuenow', String(before));
    await ws.getByTestId('event-band').scrollIntoViewIfNeeded();
    const track = (await ws.getByTestId('event-band').locator('..').boundingBox())!;
    const y = track.y + track.height / 2;
    const hit = await page.evaluate(
      (p) => document.elementFromPoint(p.x, p.y)?.getAttribute('aria-label'),
      { x: track.x + 2, y },
    );
    expect(hit).toBe('Event start');
    await page.mouse.move(track.x + 2, y);
    await page.mouse.down();
    await page.mouse.move(Math.max(1, track.x - 10), y, { steps: 8 });
    await page.mouse.up();
    expect(Number(await start.getAttribute('aria-valuenow'))).toBeLessThanOrEqual(before);
  });
});
