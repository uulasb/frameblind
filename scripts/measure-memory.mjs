// Measures what open documents cost: renderer memory, media-bearing <video> elements and live
// blob URLs, as documents are opened, left in the background and closed.
//
// Usage: node scripts/measure-memory.mjs <video-file> [docs=5] [baseUrl=http://localhost:4173] [rounds=1]
// Needs a running build (`npm run build && npm run preview -- --port 4173`).
//
// Memory is the resident set of Chromium's renderer and GPU processes, as reported by `ps`
// (Linux and macOS). Figures vary by a few percent between runs; compare runs made on
// the same machine with the same file.
import { chromium } from '@playwright/test';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';

const file = resolve(process.argv[2] ?? 'public/sample/flash-12s.webm');
const count = Number(process.argv[3] ?? 5);
const base = process.argv[4] ?? 'http://localhost:4173';
// A second round shows whether memory left after closing is a leak (it grows) or the
// allocator's high-water mark (it does not).
const rounds = Number(process.argv[5] ?? 1);

const ps = () =>
  execSync('ps -eo pid,rss,args', { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n');
const pidOf = (line) => line.trim().split(/\s+/)[0];
const before = new Set(ps().map(pidOf));
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.addInitScript(() => {
  const live = new Set();
  const create = URL.createObjectURL.bind(URL);
  const revoke = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = (o) => {
    const u = create(o);
    live.add(u);
    return u;
  };
  URL.revokeObjectURL = (u) => {
    live.delete(u);
    revoke(u);
  };
  const videos = new Set();
  const make = document.createElement.bind(document);
  document.createElement = (tag, ...rest) => {
    const el = make(tag, ...rest);
    if (String(tag).toLowerCase() === 'video') videos.add(new WeakRef(el));
    return el;
  };
  window.__measure = () => {
    const detached = [...videos].map((r) => r.deref()).filter(Boolean);
    const all = new Set([...detached, ...document.querySelectorAll('video')]);
    return {
      blobUrls: live.size,
      videosWithMedia: [...all].filter((v) => v.readyState > 0).length,
      heapMB: Math.round((performance.memory?.usedJSHeapSize ?? 0) / 1048576),
    };
  };
});

/** Resident memory, in MB, of this browser's processes of one type. */
function rss(type) {
  let kb = 0;
  for (const line of ps()) {
    if (before.has(pidOf(line)) || !line.includes(`--type=${type}`)) continue;
    kb += Number(line.trim().split(/\s+/)[1]);
  }
  return Math.round(kb / 1024);
}

const rows = [];
async function record(label, settleMs = 2500) {
  await page.waitForTimeout(settleMs);
  const inPage = await page.evaluate(() => window.__measure());
  rows.push({ step: label, rendererMB: rss('renderer'), gpuMB: rss('gpu-process'), ...inPage });
}

const settled = () =>
  page.waitForFunction(
    () => {
      const ws = document.querySelector('[data-testid="workspace"][data-active="true"]');
      if (!ws) return false;
      const thumbs = ws.querySelectorAll('[data-testid^="thumb-"]');
      return thumbs.length > 0 && [...thumbs].every((t) => t.dataset.status === 'ok');
    },
    null,
    { timeout: 120_000 },
  );

await page.goto(base);
await record('opening screen');
const opens = [];
let switchMs = 0;
for (let round = 1; round <= rounds; round++) {
  const tag = rounds > 1 ? `round ${round}: ` : '';
  for (let i = 1; i <= count; i++) {
    const t0 = Date.now();
    await page.getByTestId('open-input').setInputFiles(file);
    await page.waitForFunction(
      (n) => document.querySelectorAll('[aria-label="Open videos"] > li').length === n,
      i,
      { timeout: 120_000 },
    );
    await settled();
    opens.push(Date.now() - t0);
    if (i === 1 || i === 3 || i === count) await record(tag + `${i} open`);
  }
  await record(tag + `${count} open, idle 15 s`, 15_000);
  const docs = page.getByRole('list', { name: 'Open videos' }).getByRole('listitem');
  const t1 = Date.now();
  await docs.first().getByRole('button').first().click();
  await settled();
  switchMs = Date.now() - t1;
  await record(tag + 'switched to first');
  for (let i = 0; i < count; i++) {
    await page
      .getByRole('button', { name: /^Close / })
      .first()
      .click();
    await page.waitForTimeout(150);
  }
  await record(tag + 'all closed, 1 s', 1000);
  await record(tag + 'all closed, 10 s', 9000);
  await record(tag + 'all closed, 30 s', 20_000);
}
console.table(rows);
console.log('time to all sampled thumbnails per open, ms:', opens.join(', '));
console.log('switch to a background document, ms:', switchMs);
await browser.close();
