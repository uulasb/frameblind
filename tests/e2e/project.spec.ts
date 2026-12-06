import { expect, test, type Download, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unzipStored } from '../../src/lib/project/zip';

const SAMPLE = fileURLToPath(new URL('../../public/sample/flash-12s.webm', import.meta.url));
const OTHER = fileURLToPath(new URL('../fixtures/mixed-rate-4s.webm', import.meta.url));
const workspace = (page: Page) => page.getByTestId('workspace').filter({ visible: true });

async function waitForThumbs(page: Page, lane: string, n: number) {
  await expect(
    workspace(page).locator(`[data-testid="thumb-${lane}"][data-status="ok"]`),
  ).toHaveCount(n, { timeout: 30_000 });
}

async function open(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  await waitForThumbs(page, 'uniform', 8);
}

async function fromMenu(page: Page, item: string): Promise<Download> {
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    workspace(page)
      .page()
      .getByTestId('export')
      .click()
      .then(() => page.locator(`[data-testid="${item}"]:visible`).click()),
  ]);
  return dl;
}
const read = async (dl: Download) => readFileSync((await dl.path())!);
const json = async (dl: Download) => JSON.parse((await read(dl)).toString('utf8'));
const pngSize = (b: Uint8Array) => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  expect(v.getUint32(0)).toBe(0x89504e47);
  return { width: v.getUint32(16), height: v.getUint32(20) };
};

async function reopen(page: Page, projectPath: string, videoPath: string) {
  await page.getByTestId('project-input').setInputFiles(projectPath);
  const dialog = page.getByTestId('project-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByTestId('project-video-input').setInputFiles(videoPath);
  return dialog;
}

test('a project round-trips lanes, custom text, moved samples, events, X-Ray and Picture change', async ({
  page,
  browserName,
}, info) => {
  // WebKit scans at 1×, so the scan alone takes the clip's length.
  test.slow(browserName === 'webkit');
  await open(page);
  // Custom timestamps, kept exactly as typed.
  const raw = '# pipeline\n1.0\n2.5, 6\n12';
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-lane-custom').click();
  const custom = page.getByRole('dialog', { name: 'Custom timestamps' });
  await custom.getByLabel('Timestamps', { exact: true }).fill(raw);
  await custom.getByTestId('custom-apply').click();
  // A moved sample, a second event and a changed patch size.
  await page.getByTestId('thumb-uniform').nth(4).click();
  await page.getByTestId('player').evaluate((v: HTMLVideoElement) => (v.currentTime = 7.5));
  await page.getByTestId('replace-sample').click();
  await page.getByTestId('mark-event').click();
  await expect(page.getByTestId('event-chip')).toHaveCount(2);
  // Picture change at the speed this browser measures the flash at.
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-picture-change').click();
  const lane = workspace(page).getByTestId('change-lane');
  if (browserName === 'webkit') await lane.getByRole('radio', { name: '1×' }).click();
  await expect(lane).toHaveAttribute('data-status', 'done', { timeout: 30_000 });
  const intervals = await lane.getByTestId('change-interval').count();

  // The arrangement: a folded lane, Findings folded away, a larger footage share.
  await page.getByTestId('fold-lane-random').click();
  await page.getByTestId('toggle-findings').click();
  await page.getByTestId('split').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');

  const saved = await json(await fromMenu(page, 'save-project'));
  expect(saved).toMatchObject({ format: 'frameblind-project', version: 1 });
  expect(saved.workspace.layout).toMatchObject({ folded: ['random'], findingsOpen: false });
  expect(saved.workspace.layout.stageShare).toBeCloseTo(0.56);
  // Intervals depend on how finely this browser measured; the rows are what must come back.
  expect(saved.pictureChange.rows.length).toBeGreaterThan(10);
  expect(saved.media).toMatchObject({ fileName: 'flash-12s.webm', width: 640, height: 360 });
  expect(saved.media.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(saved.sampling.custom.raw).toBe(raw);
  expect(saved.sampling.overrides.uniform).toEqual([{ baseIndex: 4, time: 7.5 }]);
  expect(saved.events.items).toHaveLength(2);
  expect(saved.pictureChange.status).toBe('done');
  const path = info.outputPath('saved.frameblind.json');
  writeFileSync(path, JSON.stringify(saved));

  // Reopened from the same video, a second document has everything back, without rescanning.
  await reopen(page, path, SAMPLE);
  await expect(page.getByTestId('project-dialog')).toBeHidden({ timeout: 15_000 });
  // The reopened project is a second document beside the first.
  await expect(page.getByRole('list', { name: 'Open videos' }).getByRole('listitem')).toHaveCount(
    2,
    { timeout: 15_000 },
  );
  const w = workspace(page);
  await expect(w.getByTestId('custom-lane-summary')).toContainText('4 timestamps');
  await expect(w.getByTestId('event-chip')).toHaveCount(2);
  // Restored events are the user's own, not the sample clip's preset.
  await expect(w.getByTestId('event-preset')).toHaveCount(0);
  await expect(w.getByTestId('change-lane')).toHaveAttribute('data-status', 'done');
  await expect(w.getByTestId('change-interval')).toHaveCount(intervals);
  await waitForThumbs(page, 'uniform', 8);
  await expect(w.locator('[data-testid="thumb-uniform"][data-time="7.5"]')).toHaveCount(1);
  await expect(w.getByTestId('fold-lane-random')).toHaveAttribute('aria-expanded', 'false');
  await expect(w.getByTestId('fold-lane-uniform')).toHaveAttribute('aria-expanded', 'true');
  await expect(w.getByTestId('toggle-findings')).toHaveAttribute('aria-expanded', 'false');
  await expect(w.getByTestId('split')).toHaveAttribute('aria-valuenow', '56');
  const again = await json(await fromMenu(page, 'save-project'));
  // The frame rate is measured again on each open, and this browser may not settle on one.
  const { frameRate, ...media } = again.media;
  const { frameRate: _saved, ...savedMedia } = saved.media;
  expect(media).toEqual(savedMedia);
  for (const k of ['sampling', 'events', 'selection', 'xray', 'workspace', 'pictureChange']) {
    expect(again[k], k).toEqual(saved[k]);
  }
});

test('a different video only gets the settings, after saying so', async ({ page }, info) => {
  await open(page);
  await page.getByTestId('add-lane').click();
  await page.getByTestId('add-picture-change').click();
  await page.getByTestId('mark-event').click();
  const saved = await json(await fromMenu(page, 'save-project'));
  const path = info.outputPath('p.frameblind.json');
  writeFileSync(path, JSON.stringify(saved));
  const dialog = await reopen(page, path, OTHER);
  await expect(dialog.getByTestId('project-mismatch')).toContainText(
    'mixed-rate-4s.webm is not the video this project was saved with',
  );
  await expect(dialog.getByTestId('project-mismatch')).toContainText('size');
  await dialog.getByTestId('project-settings-only').click();
  await expect(dialog).toBeHidden();
  const w = workspace(page);
  await expect(w.getByTestId('change-lane')).toHaveCount(0);
  // Both events end before 4 s? The red flash (7.3 s) does not fit the 4 s clip and is left out.
  await expect(w.getByTestId('event-chip')).toHaveText(['Event 1']);
});

test('files that are not projects, or are newer, say why', async ({ page }, info) => {
  await open(page);
  const write = (name: string, text: string) => {
    const p = info.outputPath(name);
    writeFileSync(p, text);
    return p;
  };
  const cases: [string, string, RegExp][] = [
    ['broken.json', '{"format": ', /not JSON/],
    ['report.json', '{"tool":"frameblind"}', /not a Frameblind project/],
    ['newer.json', '{"format":"frameblind-project","version":99}', /newer Frameblind/],
    ['partial.json', '{"format":"frameblind-project","version":1,"media":{}}', /source video/],
  ];
  for (const [name, text, message] of cases) {
    await page.getByTestId('project-input').setInputFiles(write(name, text));
    await expect(page.getByTestId('load-error')).toContainText(message);
    await expect(page.getByTestId('project-dialog')).toBeHidden();
  }
});

test('frames export at source resolution, as PNG, ZIP with a manifest, and a contact sheet', async ({
  page,
}) => {
  await open(page);
  // One sampled frame from the Inspector: the video's own size, not the thumbnail's.
  await page.getByTestId('thumb-uniform').nth(2).click();
  const [one] = await Promise.all([
    page.waitForEvent('download'),
    page.getByTestId('save-frame').click(),
  ]);
  expect(one.suggestedFilename()).toBe('flash-12s_sample-uniform-3_t3.750.png');
  expect(pngSize(await read(one))).toEqual({ width: 640, height: 360 });

  // A context frame from Between is named as one.
  await page.getByTestId('open-between').click();
  const save = page.getByTestId('between-save');
  // A click while Between is still sliding in can miss; click until the playhead is there.
  await expect(async () => {
    await page
      .locator('[data-testid="between-items"] li[data-kind="context"] button')
      .first()
      .click();
    await expect(save).toHaveText('Save context frame', { timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
  const [ctx] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(ctx.suggestedFilename()).toMatch(/^flash-12s_context_t\d+\.\d{3}\.png$/);
  expect(pngSize(await read(ctx))).toEqual({ width: 640, height: 360 });
  await page.getByTestId('between-close').click();

  // The active lane's sampled frames, in order, with what the browser reported for each.
  const zipped = await fromMenu(page, 'export-frames');
  expect(zipped.suggestedFilename()).toBe('flash-12s_uniform_frames.zip');
  const entries = unzipStored(new Uint8Array(await read(zipped)));
  expect(entries[0]!.name).toBe('manifest.json');
  const manifest = JSON.parse(new TextDecoder().decode(entries[0]!.data));
  expect(manifest).toMatchObject({
    format: 'frameblind-frames',
    kind: 'sampled',
    strategy: 'uniform',
  });
  expect(manifest.frames.map((f: { sampleNumber: number }) => f.sampleNumber)).toEqual([
    1, 2, 3, 4, 5, 6, 7, 8,
  ]);
  expect(manifest.frames.map((f: { requestedSec: number }) => f.requestedSec)).toEqual([
    0.75, 2.25, 3.75, 5.25, 6.75, 8.25, 9.75, 11.25,
  ]);
  for (const f of manifest.frames) {
    const entry = entries.find((e) => e.name === f.file)!;
    expect(pngSize(entry.data)).toEqual({ width: 640, height: 360 });
    // Within a frame (1/30 s) of the request: the browser shows the frame that contains it.
    expect(Math.abs(f.reportedSec - f.requestedSec)).toBeLessThan(1 / 30 + 1e-3);
    if (f.presentedFrameSec !== null)
      expect(f.presentedFrameSec).toBeLessThanOrEqual(f.requestedSec + 1e-3);
  }
  expect(entries).toHaveLength(9);

  const sheet = await fromMenu(page, 'export-sheet');
  expect(sheet.suggestedFilename()).toBe('flash-12s_uniform_contact-sheet.png');
  expect(pngSize(await read(sheet)).width).toBeGreaterThan(1000);
});

test('Ctrl/Cmd+S while naming an event saves the name being typed', async ({ page }) => {
  await open(page);
  await workspace(page).getByLabel('Name', { exact: true }).fill('Typed, not committed');
  const [dl] = await Promise.all([
    page.waitForEvent('download'),
    page.keyboard.press('ControlOrMeta+s'),
  ]);
  const saved = await json(dl);
  expect(saved.events.items.map((e: { label: string }) => e.label)).toContain(
    'Typed, not committed',
  );
});
