# Contributing to Frameblind

Thank you for helping. Frameblind is a measuring instrument, so a change is judged first on
whether its numbers stay correct and honestly labelled, and then on how it looks and feels.

## Setup

Node.js 22.12 or newer (`.nvmrc` names the major version).

```bash
npm ci
npx playwright install chromium   # once, for the end-to-end tests
npm run dev                       # http://localhost:5173
```

## Checks

CI runs these on every pull request, and they should pass locally first:

| Command                 | What it checks                                                 |
| ----------------------- | -------------------------------------------------------------- |
| `npm run format:check`  | Prettier formatting (`npm run format` fixes it)                |
| `npm run typecheck`     | TypeScript, including tests and config                         |
| `npm test`              | Vitest unit tests for `src/lib` and the reducer                |
| `npm run notices:check` | `THIRD_PARTY_NOTICES.md` matches the bundled dependencies      |
| `npm run test:e2e`      | Playwright end-to-end and axe accessibility tests, in Chromium |

`npm run test:e2e:all` also runs the suite in Firefox and WebKit, after
`npx playwright install firefox webkit`. The end-to-end tests build the app and serve it on port 4173.

## What a good change looks like

- **Logic in `src/lib`, with unit tests.** Components render; they do not calculate. See
  [docs/architecture.md](docs/architecture.md).
- **Measurements keep their meaning.** Do not describe sampled timestamps as what a model saw,
  thumbnails as exact frames, or patch counts as tokens. `src/lib/wording.test.ts` checks
  component text for this; documentation follows the same rule.
- **Definitions change with their docs.** A change to a formula, a default or a file format
  updates [docs/methodology.md](docs/methodology.md) or [docs/file-formats.md](docs/file-formats.md)
  in the same pull request. File formats are versioned; a breaking change needs a new version.
- **The design system stays one system.** Use the tokens in `src/index.css`, the existing component
  classes, and the one typeface. Check keyboard access, focus and reduced motion.
- **Model-specific behaviour needs a source.** A preprocessing adapter in
  `src/lib/xray/adapters.ts` must cite the published reference it reproduces.

When the interface changes, regenerate the README screenshots against a running server:

```bash
npm run dev
node scripts/screenshots.mjs http://localhost:5173
```

## Fixtures and tools

- `npm run fixture` regenerates `public/sample/flash-12s.webm` and two of the fixtures in
  `tests/fixtures` with FFmpeg (libvpx and libopus). `tests/fixtures/portrait-3s.webm`, a 3 s
  portrait test pattern, is committed as is and not produced by the script.
- `scripts/measure-loading.mjs` and `scripts/measure-memory.mjs` measure loading time and memory
  against a production build served on port 4173. Memory is read with `ps` on Linux and macOS. For
  H.264, which Playwright's Chromium cannot decode, set `CHROME` to a Chrome build when running
  `measure-loading.mjs`.
- `npm run notices` rewrites `THIRD_PARTY_NOTICES.md` from the installed packages. The build copies
  it, and `LICENSE`, into `dist/`.

## Reporting bugs

Open an issue with the browser and version, the operating system, the video's container, codec,
resolution and frame rate, and what you expected. A project file (`.frameblind.json`) or report
helps; it never contains the video. Please do not attach videos you are not free to share, and
attach a short synthetic clip that reproduces the problem where you can.

For security issues, follow [SECURITY.md](SECURITY.md) instead.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
