# AGENTS.md

Guidance for anyone, human or tool, changing this repository. Setup and the full contribution
workflow are in [CONTRIBUTING.md](CONTRIBUTING.md).

Frameblind is a local-first React 19 + TypeScript + Vite + Tailwind CSS 4 app. There is no backend.

## Checks

These must pass before a change is merged; CI runs all of them.

- `npm run format:check` (Prettier), `npm run typecheck`, `npm test` (Vitest).
- `npm run test:e2e`: Playwright against a production build on port 4173. Run
  `npx playwright install chromium` once first.
- `npm run notices:check` after changing runtime dependencies; `npm run notices` rewrites
  `THIRD_PARTY_NOTICES.md`.

## Conventions

- Pure logic lives in `src/lib` and is unit tested without a browser. Components only render it.
- Analytical text must not say that a model or strategy saw, perceived or understood anything:
  Frameblind measures timestamps and geometry. `src/lib/wording.test.ts` enforces this in
  components; keep docs to the same rule.
- Every extracted frame keeps its requested, seeked and presented times apart. Never present a
  thumbnail as an exact decoded frame, or a patch count as a token count.
- Design tokens (colour, type scale, radii, easing) are in `src/index.css` under `@theme`.
  Component classes (`.btn`, `.field`, `.num`) live in `@layer components` so utilities can
  override them. Use the tokens; do not add raw hex values in components.
- One typeface: Archivo Variable. Changing numbers use `.num` (tabular figures, condensed width).
- When the interface changes, update `docs/` and regenerate the README screenshots with
  `node scripts/screenshots.mjs` against a running dev or preview server.
