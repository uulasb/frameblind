# Changelog

Notable changes to Frameblind. The project follows [Semantic Versioning](https://semver.org/);
file formats carry their own version numbers.

## 0.1.0 (2026-12-06)

First public release.

- Visual debugger for frame sampling in video-language models, for local MP4 and WebM files, with
  several videos open in tabs and a measured frame-rate estimate.
- Sampling lanes: uniform (segment midpoints or inclusive endpoints), seeded random, fixed rate and
  custom timestamp lists imported from text, CSV or JSON, with a frame budget of 2 to 32.
- Events with half-open `[start, end)` coverage, Findings, and coverage across every budget from
  2 to 32.
- Between: context frames between neighbouring samples or around an event.
- Picture change lane: frame-to-frame luma change with an adaptive threshold.
- Manual replacement of samples by dragging, nudging or moving to the playhead.
- Token X-Ray (experimental): linked source, patch grid and sequence views of a generic square
  patch grid.
- Timeline zoom and pan, a resizable workspace, and keyboard access throughout.
- Measurements drawer with requested, seeked and presented times for every frame.
- Project files (`frameblind-project` v1), JSON report (`frameblind.report/v1`), frame export as
  PNG, ZIP with manifest (`frameblind-frames` v1) and contact sheet.
