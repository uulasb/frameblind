<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/favicon.svg" />
    <img src="public/favicon-light.svg" width="56" alt="" />
  </picture>
</p>

<h1 align="center">Frameblind</h1>

<p align="center">A visual debugger for frame sampling in video-language models.</p>

<p align="center">
  <!-- After publication: <a href="DEMO_URL">Live demo</a> · -->
  <a href="#run-locally">Run locally</a> · <a href="docs/guide.md">Guide</a> ·
  <a href="docs/methodology.md">Methodology</a>
</p>

<p>
  <img src="docs/screenshots/hero.webp" width="100%" alt="See what your video model never saw. Eight evenly spaced frames sampled from a 12-second clip, each tied to its place on the timeline. A 0.4-second red flash falls between the fifth and the sixth." />
</p>

Video understanding begins before inference. When video-language models receive sampled frames, the
choice of those frames determines which visual evidence is available to them.

Frameblind makes this sampling process visible, interactive, and measurable.

## Eight frames miss the flash. Four catch it.

The sample clip is 12 seconds long, with a red flash lasting 0.4 seconds. Sample eight evenly
spaced frames, and none of their timestamps falls inside the flash. Sample four, and one lands in
the middle of it. Each frame budget places its timestamps anew, so more frames do not always cover
more.

<p align="center">
  <img src="docs/screenshots/coverage.webp" width="440" alt="Findings for the red flash: none of 8 uniform timestamps falls inside, the nearest 0.550 s away; one seeded random sample inside. Below, coverage across every budget from 2 to 32 for both strategies." />
</p>

Frameblind is for researchers and developers who work with video-language models and need to know
which moments their sampled frames cover. It works on the sampling stage alone, without running or
observing a model, and entirely in your browser: videos never leave your machine.

## Where do the samples land?

Compare uniform, seeded random and fixed-rate sampling, or the exact timestamps your own pipeline
uses, as lanes on one timeline with every gap measured. Drag a sample to try another timestamp.

<p>
  <img src="docs/screenshots/lanes.webp" width="100%" alt="Uniform and seeded random lanes, eight samples each, over the 12-second sample clip. No uniform sample lies inside the red flash; the gaps between samples are labelled in seconds." />
</p>

## What falls between them?

Mark an event, and Findings shows for each strategy whether a timestamp falls inside it, how far
away the nearest is, and at which budgets from 2 to 32 it is covered. Between decodes the frames in
a gap, labelled as context rather than samples. An optional Picture change lane marks where the
picture changes sharply, as candidate events.

<p>
  <img src="docs/screenshots/between.webp" width="100%" alt="Between uniform samples 5 and 6: context frames decoded between them, two of them inside the red flash, each labelled as context with its time." />
</p>

## How is a frame cut into patches?

Token X-Ray (experimental) lays a square patch grid over a resized frame and links the frame, the
grid and the patch sequence: select a region in one, and it is marked in the others. It models a
generic grid, not any particular model's preprocessing, so patch counts are not token counts.

<p>
  <img src="docs/screenshots/xray.webp" width="100%" alt="Token X-Ray: a block of patches selected in the source frame, marked in the patch grid and in the patch sequence." />
</p>

## What the numbers mean

Coverage is about timestamps: an event is covered when a requested timestamp falls inside it,
whatever a model then does with that frame. Browsers do not guarantee frame-accurate seeking, so
every frame keeps the requested time, the browser's seek position and its reported frame time
apart, the last only where Frameblind has verified that the browser reports it correctly. The
Measurements drawer shows all three with the formulas behind every figure, and results export as a
JSON report, PNG frames with a manifest, or a contact sheet.

[Methodology](docs/methodology.md) has the definitions and a worked example on the sample clip;
[Limitations](docs/limitations.md) covers what a browser cannot guarantee.

## Run locally

```bash
git clone https://github.com/uulasb/frameblind.git
cd frameblind
npm ci
npm run dev
```

Requires Node.js 22.12 or newer. Open http://localhost:5173 and choose **Open the sample clip**, or
drop in an MP4 or WebM file. `npm run build` writes a static site to `dist/`. Chromium-based
browsers give the most complete measurements; [Limitations](docs/limitations.md) describes Firefox
and Safari.

## Documentation

- [Using Frameblind](docs/guide.md): every view, control and keyboard shortcut
- [Methodology](docs/methodology.md): sampling, coverage, frame rate, Between, Picture change and
  patch geometry
- [Limitations](docs/limitations.md): what the browser can and cannot guarantee
- [File formats](docs/file-formats.md): project files, the JSON report and frame exports
- [Architecture](docs/architecture.md): how the code is organised, and how to add a strategy

## Contributing

Bug reports, questions about the methodology and pull requests are welcome; see
[CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE). The production build includes third-party software and the Archivo typeface under
their own licenses; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
