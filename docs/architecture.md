# Architecture

Frameblind is a static single-page app: React 19, TypeScript, Vite and Tailwind CSS 4. There is no
backend. Videos are decoded by the browser's own `<video>` element and drawn to canvases; nothing
leaves the tab.

## Principles

- **Pure logic in `src/lib`.** Sampling, coverage, layout arithmetic, patch geometry, the picture
  change track and every file format are plain functions with unit tests that run without a
  browser. Components render their results and hold no analytical logic of their own.
- **Derived, not stored.** Components derive sample lists, coverage and geometry from reducer state
  and the video's metadata on every render. Only user choices are state.
- **One clock.** The visible player is the only playhead. Frame extraction, film tiles and the
  picture change scan each use a private `<video>` element, so they can never move it.
- **Measurements keep their provenance.** Every extracted frame records what was requested, where
  the browser seeked, and what it reports presenting, as separate values.

## Source layout

```
src/
  main.tsx, App.tsx          Entry, document tabs, opening page, project open and relink
  Workspace.tsx              One open video: views, layout, keyboard, export actions
  transition.ts              View transitions where the browser has them and motion is welcome
  index.css, console.css     Design tokens (@theme) and component classes
  state/store.ts             One reducer for a document's configuration
  lib/
    sampling/                Strategies as pure functions, registered in index.ts
      uniform.ts, random.ts, prng.ts, rate.ts, custom.ts
      overrides.ts           Manual replacement of single samples
      lanes.ts               The samples of every lane on the timeline
    coverage.ts              Gaps and event coverage, [start, end)
    budgetCoverage.ts        Coverage at every budget from 2 to 32
    events.ts, findings.ts   Marked events and the sentences written about them
    between.ts               Stretches between samples or around an event
    change/                  Picture change: scanner, track, threshold, summary, report section
    xray/                    Patch geometry, selection mapping, model adapter interface
    video/                   loadVideo, frame-rate estimate, extractor and extractor pool
    project/                 Project format v1, media fingerprint, SHA-256, stored ZIP writer
    export/                  Frame export manifest, ZIP and contact sheet
    report.ts                The JSON report, frameblind.report/v1
    time.ts, timeView.ts     Rounding to 1 µs; the timeline's visible range, zoom and pan
    laneLayout.ts, laneSize.ts, laneNumbers.ts, stageLayout.ts, workspaceLayout.ts
                             Layout arithmetic: thumbnails stay centred on exact timestamps
  hooks/                     Players, captures, film strips, picture change, timeline view
  components/                Stage, FrameWell, Timeline, Lane, Overview, Inspector, BudgetSweep,
                             BetweenView, ChangeLane, XRay (+ xray/), Measurements,
                             CustomTimestamps, ProjectDialog, Opening, Shortcuts
```

## Adding a sampling strategy

A strategy is `(duration, budget, config) -> sorted timestamps` and never touches the DOM. Start with
a file in `src/lib/sampling/` with unit tests beside it, and register it in
`src/lib/sampling/index.ts`. Coverage, Findings, the budget sweep and Between work from the
registry. The strategy's settings then need a place in `src/state/store.ts`, a colour token
(`--color-<id>` in `src/index.css`) and label in `src/components/strategyMeta.ts`, controls in
`src/components/Lane.tsx`, a row in `src/components/Measurements.tsx`, and their serialised form in
`src/lib/project/format.ts`, `src/lib/report.ts` and `src/lib/export/manifest.ts`. The fixed-rate
strategy (`rate`) is a complete example to follow.

## Frame extraction

`src/lib/video/extractor.ts` serialises seeks on a private `<video>` element and captures each frame
to a canvas, recording the requested time, `currentTime` after the seek, and the `mediaTime` the
browser reports through `requestVideoFrameCallback`. `pool.ts` shares a document's decoders: focus
requests go before samples, samples before film, and then frames nearer the moment under
inspection first. Requests are cancellable with an `AbortController`; results of aborted
work are dropped, and object URLs are revoked on eviction, on video change and on unmount.
Background documents release their decoders and restore them when brought forward.

## Model-specific preprocessing

`src/lib/xray/adapters.ts` is the extension point for model-specific resize, tiling or merging
rules. None is implemented: Token X-Ray shows a generic square grid only. An adapter should cite the
published reference it implements and come with tests against it.

## Tests

- `npm test` runs the Vitest unit tests in `src/**/*.test.ts`. They cover every module in `src/lib`
  and the reducer, and include a wording check (`src/lib/wording.test.ts`) that keeps analytical
  text in components from claiming that a model saw or perceived anything.
- `npm run test:e2e` runs the Playwright suite in `tests/e2e` against a production build, including
  axe accessibility scans. The fixtures in `public/sample` and `tests/fixtures` are synthetic test
  patterns.
