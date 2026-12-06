import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

async function open(page: Page) {
  await page.goto('/');
  await page.getByTestId('load-sample').click();
  for (const lane of ['uniform', 'random']) {
    await expect(page.locator(`[data-testid="thumb-${lane}"][data-status="ok"]`)).toHaveCount(8, {
      timeout: 30_000,
    });
  }
  // The sample clip opens with its red flash (7.30-7.70 s) marked as the one event.
  await expect(page.getByTestId('event-chip')).toHaveText(['Red flash']);
  await expect(page.getByTestId('clock')).toContainText('0:00.750');
}

const chip = (page: Page, name: string) =>
  page.getByRole('group', { name: 'Marked events' }).getByRole('button', { name, exact: true });

async function setField(page: Page, label: 'Start' | 'End', value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.blur();
}

test('create, rename, select, edit and delete events; overlaps; Findings, sweep and export', async ({
  page,
  browserName,
}) => {
  await open(page);

  // A new event starts at the playhead and becomes the active one.
  await page.getByTestId('mark-event').click();
  await expect(page.getByTestId('event-chip')).toHaveCount(2);
  await expect(chip(page, 'Event 1')).toHaveAttribute('aria-pressed', 'true');
  await expect(chip(page, 'Red flash')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('0.750');

  // Rename: Enter keeps the name, Escape keeps the old one.
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Wide');
  await name.press('Enter');
  await expect(chip(page, 'Wide')).toBeVisible();
  await name.fill('Discarded');
  await name.press('Escape');
  await expect(name).toHaveValue('Wide');

  // Edit it to overlap the flash: the lane stacks the two, and says so.
  await setField(page, 'End', '8');
  await setField(page, 'Start', '6');
  await expect(page.getByTestId('event-overlaps')).toHaveText('overlaps Red flash');
  const track = page.getByTestId('event-band').locator('..');
  await expect(track).toHaveAttribute('data-rows', '2');
  await expect(page.getByTestId('event-band')).toHaveAttribute('data-label', 'Wide');
  await expect(page.getByTestId('event-band-other')).toHaveAttribute('data-label', 'Red flash');

  // Findings: one line per event, and the full findings for the active one.
  const summaries = page.getByTestId('event-summary');
  await expect(summaries).toHaveCount(2);
  await expect(summaries.nth(0)).toContainText('Wide');
  await expect(summaries.nth(0)).toContainText('Overlaps Red flash.');
  await expect(summaries.nth(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(summaries.nth(1)).toContainText('No sample inside from Uniform.');
  await expect(page.getByTestId('findings-event')).toHaveText('In Wide:');
  await expect(page.getByTestId('findings')).toContainText('Uniform: 1 sample inside');
  await expect(page.getByTestId('sweep-event')).toContainText('Coverage of Wide at each budget');
  await expect(page.getByLabel('Uniform: coverage of Wide at each frame budget')).toBeVisible();

  // Selecting another event moves the editor, Findings and sweep to it.
  await chip(page, 'Red flash').click();
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await expect(page.getByTestId('findings')).toContainText('Uniform: no sample inside');
  await expect(page.getByTestId('sweep-event')).toContainText('Red flash');
  await summaries.nth(0).click();
  await expect(chip(page, 'Wide')).toHaveAttribute('aria-pressed', 'true');
  await chip(page, 'Red flash').click();

  // I moves only the active event's start.
  await page.keyboard.press('i');
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('0.750');
  await expect(page.getByLabel('End', { exact: true })).toHaveValue('7.700');
  await expect(chip(page, 'Wide')).toHaveAttribute('title', 'Wide, 0:06.000–0:08.000');

  // Firefox's content process crashes under axe on the sample clip on main too, before any
  // event work, so the scan runs where it can finish.
  if (browserName !== 'firefox')
    await expect
      .poll(
        async () => {
          const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
          return violations.map((v) => v.id);
        },
        { timeout: 20_000 },
      )
      .toEqual([]);

  // The report lists every event in time order, with its overlaps and per-lane coverage.
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByTestId('export')
      .click()
      .then(() => page.locator('[data-testid="export-report"]:visible').click()),
  ]);
  const report = JSON.parse(readFileSync(await download.path(), 'utf8'));
  expect(report.events).toEqual([
    { index: 0, label: 'Red flash', startSec: 0.75, endSec: 7.7, active: true, overlapsWith: [1] },
    { index: 1, label: 'Wide', startSec: 6, endSec: 8, active: false, overlapsWith: [0] },
  ]);
  const uniform = report.temporalSamplingCoverage.perStrategy.uniform.events;
  expect(uniform.map((e: { label: string }) => e.label)).toEqual(['Red flash', 'Wide']);
  expect(uniform[1].timestampsInside).toBe(1);

  // Deleting the active event activates the next one; deleting the last leaves none.
  await page.getByRole('button', { name: 'Delete Red flash' }).click();
  await expect(page.getByTestId('event-chip')).toHaveText(['Wide']);
  await expect(chip(page, 'Wide')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('event-summaries')).toHaveCount(0);
  await page.getByRole('button', { name: 'Delete Wide' }).click();
  await expect(page.getByTestId('event-chip')).toHaveCount(0);
  await expect(page.getByTestId('mark-event')).toHaveText('Mark 0.5 s at playhead');
});

test('drag on the empty lane makes an event, a click selects one, Between follows it', async ({
  page,
}) => {
  await open(page);
  const lane = page.getByTestId('event-band').locator('..');
  const box = (await lane.boundingBox())!;
  const at = (t: number) => box.x + (t / 12) * box.width;
  const y = box.y + box.height / 2;

  // A click on the empty lane makes nothing.
  await page.mouse.click(at(10), y);
  await expect(page.getByTestId('event-chip')).toHaveCount(1);

  // A drag across it makes a new active event.
  await page.mouse.move(at(2), y);
  await page.mouse.down();
  await page.mouse.move(at(3), y, { steps: 4 });
  await page.mouse.move(at(4), y, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByTestId('event-chip')).toHaveCount(2);
  await expect(chip(page, 'Event 1')).toHaveAttribute('aria-pressed', 'true');
  const start = Number(await page.getByLabel('Start', { exact: true }).inputValue());
  const end = Number(await page.getByLabel('End', { exact: true }).inputValue());
  expect(Math.abs(start - 2)).toBeLessThan(0.1);
  expect(Math.abs(end - 4)).toBeLessThan(0.1);
  // They do not share time, so they share a row.
  await expect(lane).toHaveAttribute('data-rows', '1');

  // Between opens on the active event.
  await page.getByTestId('open-between').click();
  const view = page.getByTestId('between');
  await expect(view).toHaveAttribute('data-span', 'event-context');
  await expect(view.getByTestId('between-extent')).toContainText('2 samples inside the event');
  await page.getByTestId('between-close').click();

  // Clicking the other band makes it active, without moving it, and Between follows.
  const other = page.getByTestId('event-band-other');
  await expect(other).toHaveAttribute('data-label', 'Red flash');
  const ob = (await other.boundingBox())!;
  await page.mouse.click(ob.x + ob.width / 2, ob.y + ob.height / 2);
  await expect(page.getByTestId('event-band')).toHaveAttribute('data-label', 'Red flash');
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('7.300');
  await expect(page.getByLabel('End', { exact: true })).toHaveValue('7.700');
  await page.getByTestId('open-between').click();
  await expect(view.getByTestId('between-extent')).not.toContainText('2 samples inside');
});

test('a name being typed is kept when another band is pressed; many overlaps stay compact', async ({
  page,
}) => {
  await open(page);
  await page.getByTestId('mark-event').click();
  await setField(page, 'End', '3');
  await setField(page, 'Start', '2');
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Typed');
  const other = page.getByTestId('event-band-other');
  const ob = (await other.boundingBox())!;
  await page.mouse.click(ob.x + ob.width / 2, ob.y + ob.height / 2);
  await expect(page.getByTestId('event-band')).toHaveAttribute('data-label', 'Red flash');
  await expect(chip(page, 'Typed')).toBeVisible();

  // Six events sharing time: the lane holds them in three rows' height.
  for (let i = 0; i < 5; i++) {
    await page.getByTestId('mark-event').click();
    await setField(page, 'End', '8');
    await setField(page, 'Start', String(6 + i * 0.1));
  }
  const lane = page.getByTestId('event-band').locator('..');
  await expect(lane).toHaveAttribute('data-rows', '6');
  expect((await lane.boundingBox())!.height).toBeLessThanOrEqual(72);
});
