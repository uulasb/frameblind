// Captures the README images in docs/screenshots from a running dev or preview server.
// Usage: node scripts/screenshots.mjs [baseUrl]
//
// Each image is a crop of the real interface, captured at two or three times its CSS size and
// saved as WebP, at most twice the width it is shown at in the README, with rounded corners so it
// sits on both GitHub themes. Nothing is drawn in: the only change to the page is hiding the opening screen's
// small caption, which would be unreadable at README width and is restated in the hero's alt text.
import { chromium } from '@playwright/test';

const base = process.argv[2] ?? 'http://localhost:5173';
const out = new URL('../docs/screenshots/', import.meta.url).pathname;
/** CSS width of the README's content column on github.com; images are saved at twice this. */
const README_WIDTH = 880;
const browser = await chromium.launch();

/** Saves a PNG screenshot as WebP, at most `maxWidth` pixels wide, with rounded corners. */
async function save(png, name, { maxWidth = README_WIDTH * 2, radius = 12, quality = 0.88 } = {}) {
  const page = await browser.newPage();
  const webp = await page.evaluate(
    async ({ src, maxWidth, radius, quality }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const scale = Math.min(1, maxWidth / img.width);
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingQuality = 'high';
      // Corner radius in output pixels: `radius` CSS px at the README's 2× density.
      ctx.beginPath();
      ctx.roundRect(0, 0, canvas.width, canvas.height, radius * 2);
      ctx.clip();
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/webp', quality);
    },
    { src: `data:image/png;base64,${png.toString('base64')}`, maxWidth, radius, quality },
  );
  await page.close();
  const { writeFile } = await import('node:fs/promises');
  await writeFile(out + name, Buffer.from(webp.split(',')[1], 'base64'));
}

/** The union of the elements' boxes, grown by `pad` CSS px. */
async function boxOf(page, selectors, pad = 0) {
  return page.evaluate(
    ({ selectors, pad }) => {
      const rects = selectors.map((s) => document.querySelector(s).getBoundingClientRect());
      const x = Math.min(...rects.map((r) => r.left)) - pad;
      const y = Math.min(...rects.map((r) => r.top)) - pad;
      const right = Math.max(...rects.map((r) => r.right)) + pad;
      const bottom = Math.max(...rects.map((r) => r.bottom)) + pad;
      return { x, y, width: right - x, height: bottom - y };
    },
    { selectors, pad },
  );
}

// Hero: the opening screen's headline and figure, the moment the playhead crosses the flash.
{
  const page = await browser.newPage({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  await page.goto(base);
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('figure img')].filter((i) => i.complete && i.naturalWidth)
        .length >= 16,
    null,
    { timeout: 30_000 },
  );
  await page.addStyleTag({ content: '.opening-caption { visibility: hidden; }' });
  await page.waitForTimeout(1500);
  // The sweep and the flash share a 7 s cycle after a 0.6 s delay; the playhead is in the flash
  // at 62.5% of it. The entrance animations have long finished by then.
  await page.evaluate(() => {
    for (const a of document.getAnimations()) {
      a.pause();
      a.currentTime = 600 + 0.625 * 7000;
    }
  });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(300);
  const title = await boxOf(page, ['h1']);
  const figure = await boxOf(page, ['figure', '.opening-never-text']);
  const top = title.y - 56;
  const clip = { x: 0, y: top, width: 1440, height: figure.y + figure.height + 32 - top };
  await save(await page.screenshot({ clip }), 'hero.webp', { radius: 16, quality: 0.86 });
  await page.close();
}

// The workspace with the sample clip, at the narrowest desktop width that keeps the lanes clear,
// so the crops are shown near their own size.
// Captured at 3× so the narrow Findings card stays sharp when the README shows it wider.
const page = await browser.newPage({
  viewport: { width: 1120, height: 980 },
  deviceScaleFactor: 3,
});
const thumbs = (n) =>
  page.waitForFunction(
    (n) => document.querySelectorAll('[data-testid^="thumb-"][data-status="ok"]').length >= n,
    n,
  );
// Waits until the frame rate is measured, so every readout on screen is settled.
const settled = () =>
  page.waitForFunction(() => !document.querySelector('[data-testid="fps-pending"]'), null, {
    timeout: 30_000,
  });

await page.goto(base);
await page.getByTestId('load-sample').click();
await thumbs(16);
await settled();
// The sample opens with its red flash (7.30-7.70 s) already marked as a preset event.
await page.waitForFunction(() =>
  [...document.querySelectorAll('input')].some((i) => i.value === '7.300'),
);
await page.mouse.move(2, 2);
await page.waitForTimeout(800);

// Lanes: both strategies over the whole clip, with the event row.
await save(
  await page.screenshot({ clip: await boxOf(page, ['[data-testid="timeline"]']) }),
  'lanes.webp',
);

// Findings and coverage across budgets, for the red flash.
const panel = await page.evaluate(() => {
  const a = document.querySelector('[data-testid="findings"]').closest('section');
  const b = document.querySelector('[data-testid="sweep-note"]').closest('section');
  const ra = a.getBoundingClientRect();
  const rb = b.getBoundingClientRect();
  return { x: ra.left, y: ra.top, width: ra.width, height: rb.bottom - ra.top };
});
await save(await page.screenshot({ clip: panel }), 'coverage.webp', { maxWidth: README_WIDTH });

// Between, around the event: the frames no uniform sample lands on. At the narrowest desktop
// width, so the full-width strip is shown close to its own size.
await page.setViewportSize({ width: 1024, height: 900 });
await page.getByTestId('thumb-uniform').nth(4).click();
await page.getByTestId('open-between').click();
await page.getByTestId('between-event').click();
await page.waitForFunction(
  () =>
    document.querySelectorAll('[data-testid="between-items"] img').length >= 5 &&
    document.querySelector('[data-testid="between-progress"]')?.textContent === '',
  null,
  { timeout: 30_000 },
);
await page.mouse.move(2, 2);
await page.waitForTimeout(800);
await save(
  await page.screenshot({ clip: await boxOf(page, ['[data-testid="between"]']) }),
  'between.webp',
);
await page.getByTestId('between-close').click();
await page.setViewportSize({ width: 1120, height: 980 });

// Token X-Ray, on the sampled frame inside the flash, with a block of patches selected.
await page.getByTestId('thumb-random').nth(5).click();
await page.getByRole('tab', { name: /Token X-Ray/ }).click();
await page.waitForTimeout(800);
const grid = await page.getByTestId('xray-grid').boundingBox();
const cell = grid.width / 14;
await page.mouse.move(grid.x + cell * 3.5, grid.y + cell * 4.5);
await page.mouse.down();
await page.mouse.move(grid.x + cell * 6, grid.y + cell * 6, { steps: 4 });
await page.mouse.move(grid.x + cell * 8.5, grid.y + cell * 7.5, { steps: 4 });
await page.mouse.up();
await page.mouse.move(2, 2);
await page.waitForTimeout(300);
// The source frame and patch grid with their labels, the sequence and its note, and the
// selection readout beside them.
const xray = await page.evaluate(() => {
  const r = (id) => document.querySelector(`[data-testid="${id}"]`).getBoundingClientRect();
  const source = r('xray-source');
  const note = document
    .querySelector('[data-testid="xray-banner"]')
    .parentElement.getBoundingClientRect();
  const left = source.left - 20;
  const top = source.top - 42;
  return { x: left, y: top, width: innerWidth - 2 * left, height: note.bottom + 16 - top };
});
await save(await page.screenshot({ clip: xray }), 'xray.webp');
await browser.close();
