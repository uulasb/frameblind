// Measures how long a video takes to become usable: when the stage has a picture, when the
// first and the last sample thumbnail appear, when all extraction (film included) goes quiet,
// where the extractors spent their time, and peak renderer memory.
//
// Usage: node scripts/measure-loading.mjs <video-file> [runs=3] [baseUrl=http://localhost:4173]
// Needs a running build (`npm run build && npm run preview -- --port 4173`).
// Set CHROME=/path/to/chrome to use a browser with H.264 (Playwright's Chromium has none).
// Memory is the resident set reported by `ps` (Linux and macOS).
import { chromium } from '@playwright/test';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const file = resolve(process.argv[2] ?? 'public/sample/flash-12s.webm');
const runs = Number(process.argv[3] ?? 3);
const base = process.argv[4] ?? 'http://localhost:4173';
const ps = () =>
  execSync('ps -eo pid,rss,args', { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
const pidOf = (line) => line.trim().split(/\s+/)[0];

const results = [];
for (let run = 0; run < runs; run++) {
  const before = new Set(ps().map(pidOf));
  const browser = await chromium.launch(
    process.env.CHROME ? { executablePath: process.env.CHROME } : {},
  );
  const rss = () =>
    ps()
      .filter((l) => !before.has(pidOf(l)) && /--type=(renderer|gpu-process)/.test(l))
      .reduce((kb, l) => kb + Number(l.trim().split(/\s+/)[1]), 0) / 1024;
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(base);
  await page.waitForTimeout(3500); // let the opening finish its own extraction
  await page.evaluate(() => performance.clearMeasures());
  let peak = 0;
  const sampler = setInterval(() => (peak = Math.max(peak, rss())), 200);

  const t0 = Date.now();
  await page.evaluate(() => (window.__t0 = performance.now()));
  await page.getByTestId('open-input').setInputFiles(file);
  const mark = async (fn, arg) => {
    await page.waitForFunction(fn, arg, { timeout: 120_000, polling: 25 });
    return Date.now() - t0;
  };
  const ok = (n) =>
    document.querySelectorAll(
      '[data-testid="workspace"][data-active="true"] [data-testid^="thumb-"][data-status="ok"]',
    ).length >= n;
  const stage = await mark(() => {
    const v = document.querySelector('[data-testid="workspace"][data-active="true"] video');
    return !!v && v.readyState >= 2;
  });
  const firstThumb = await mark(ok, 1);
  const allThumbs = await mark(ok, 16);
  // Quiet: no extractor measure for 1.5 s.
  let last = -1;
  let quietAt = 0;
  for (;;) {
    const m = await page.evaluate(() => {
      const e = performance
        .getEntriesByType('measure')
        .filter((x) => x.name.startsWith('frameblind:'));
      return e.length ? Math.max(...e.map((x) => x.startTime + x.duration)) - window.__t0 : 0;
    });
    if (m === last) break;
    last = m;
    quietAt = m;
    await page.waitForTimeout(1500);
  }
  clearInterval(sampler);
  const stages = await page.evaluate(() => {
    const out = {};
    for (const e of performance.getEntriesByType('measure')) {
      if (!e.name.startsWith('frameblind:')) continue;
      const k = e.name.slice(11);
      out[k] ??= { n: 0, ms: 0 };
      out[k].n++;
      out[k].ms += e.duration;
    }
    return out;
  });
  results.push({
    stage,
    firstThumb,
    allThumbs,
    quiet: Math.round(quietAt),
    peakMB: Math.round(peak),
    stages,
  });
  await browser.close();
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const col = (k) => results.map((r) => r[k]);
console.log(file);
for (const k of ['stage', 'firstThumb', 'allThumbs', 'quiet', 'peakMB'])
  console.log(
    k.padEnd(11),
    'median',
    String(median(col(k))).padStart(6),
    ' runs',
    col(k).join(', '),
  );
const names = [...new Set(results.flatMap((r) => Object.keys(r.stages)))];
for (const n of names) {
  const ms = results.map((r) => Math.round(r.stages[n]?.ms ?? 0));
  const count = results.map((r) => r.stages[n]?.n ?? 0);
  console.log(
    `  ${n.padEnd(13)} total ms ${median(ms)}  count ${median(count)}  per call ${(median(ms) / Math.max(1, median(count))).toFixed(0)}`,
  );
}
