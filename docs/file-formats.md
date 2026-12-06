# File formats

Frameblind reads and writes plain files. Nothing is uploaded, and no file ever contains the video
itself.

| File                                    | Written by                                         | Format                          |
| --------------------------------------- | -------------------------------------------------- | ------------------------------- |
| `<video>.frameblind.json`               | **Save and export → Save project**, `Ctrl`/`⌘`+`S` | `frameblind-project`, version 1 |
| `<video>.frameblind-report.json`        | **Save and export → Report (JSON)**                | `frameblind.report/v1`          |
| `<video>_<lane>_frames.zip`             | **Save and export → \<Lane\> frames (ZIP)**        | PNGs + `frameblind-frames` v1   |
| `<video>_<lane>_contact-sheet.png`      | **Save and export → \<Lane\> contact sheet**       | One captioned PNG               |
| `<video>_sample-…png`, `…_context_…png` | The frame well and Between                         | PNG at source resolution        |

## Project files

**Save and export → Save project** (or `Ctrl`/`⌘` + `S`) downloads
`<video name>.frameblind.json`. Open it again from the **+** menu, the opening page or by
dropping it on the window. A project never contains the video, so Frameblind asks for it and
checks it is the same file before applying anything.

Format `frameblind-project`, `version` 1 (`src/lib/project/format.ts`):

| Field                                 | Contents                                                                                                                                                                                                                                                                                    |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media`                               | `fileName`, `sizeBytes`, `mimeType`, `durationSec`, `width`, `height`, measured `frameRate`, and `fingerprint`: SHA-256 of the size (8 bytes, little-endian) followed by the first and last MiB, or the whole file under 2 MiB                                                              |
| `sampling`                            | `budget`, `lanes` in order, `active`, `compare`, each strategy's settings, `custom.raw` (the pasted or imported text, verbatim) with its `unit` and `source`, and `overrides`: hand-moved samples as `{ baseIndex, time }` per strategy                                                     |
| `events`                              | `items` (`id`, `label`, `start`, `end`), the `active` id, and `seq`, so new ids are never reused                                                                                                                                                                                            |
| `selection`, `xray`, `workspace.view` | The selected sample, Token X-Ray settings, and whether Lanes or Token X-Ray was showing                                                                                                                                                                                                     |
| `workspace.layout`                    | `folded` lanes, whether Findings are open (`findingsOpen`), and the footage's share of the stage and timeline (`stageShare`, 0.3–0.72). Optional: a file without it opens with every lane open, Findings open and an even split                                                             |
| `pictureChange`                       | `null`, or the scan: `status`, `rate`, every comparison in `rows` (`from`, `to`, `score`), `reachedSec`, `endedAt`, timing and limit, plus the derived `unscanned` and `coarse` spans. A scan still running is saved as `cancelled`. Intervals and the threshold are recomputed from `rows` |

Reopening checks the fingerprint. A match restores everything, including the Picture change
lane, without rescanning. A different file is named with what differs (size, duration, picture
size or contents) and nothing is applied unless you choose **Use settings only**: lanes,
settings, custom text and events that fit the new clip, without moved samples or Picture change
measurements. Files that are not JSON, are not projects (a report, say), come from a newer
version, or lack the video identity, sampling section or a valid budget are refused with that
reason. Optional parts that are missing or invalid fall back to defaults and are listed in the
dialog. Unknown fields are ignored.

## Exported frames

All decoded in the browser at the video's own resolution, as PNG, by seeking again on the
sample decoder; thumbnails are never enlarged.

- **Save frame as PNG** in the Inspector saves the selected sample:
  `<video>_sample-<lane>-<n>_t<sec>.png`.
- **Save sampled/context frame** in Between saves the frame at the playhead. Context frames are
  named `<video>_context_t<sec>.png`.
- **Save and export → \<Lane\> frames (ZIP)** saves the active lane's sampled frames as
  `frames/<n>_<lane>_t<sec>.png` plus `manifest.json` (`frameblind-frames`, version 1): the
  video identity, the lane and its settings, and per frame `order`, `sampleNumber`, `file`,
  `requestedSec`, `algorithmSec`, `manual`, `reportedSec`, `mediaTimeSec` and
  `presentedFrameSec` (only where the browser's presented times were verified, as in the
  report). Frames that fail to decode keep their row with `file: null` and the `error`.
- **Save and export → \<Lane\> contact sheet** saves one PNG of those frames, each captioned
  with its sample number and requested timestamp, under a header with the video, lane and
  settings.

Like thumbnails, exported frames are what the browser drew after seeking; they carry the same
caveats as every other extraction (see [Limitations](limitations.md)).

## Report

**Save and export → Report (JSON)** downloads `<video name>.frameblind-report.json` with schema
`frameblind.report/v1`: `video`, `sampling.lanes` (the lanes on the timeline, in
order), `sampling.strategies.<lane>` (config, `requestedTimestampsSec`, per-sample
extraction records, spacing; for fixed rate the grid size, cap and cap mode; for
a custom list the input text verbatim, its source and every excluded entry with
its reason),
`events`, `temporalSamplingCoverage`, `pictureChange`, `tokenXRay` and `notes.limitations`.
`pictureChange` is `null` unless the Picture change lane was added. Otherwise it holds the
scan method, `playbackRate`, `framesObserved`, `temporalResolutionSec`, the `threshold` and its
rule, the `unscanned` spans, the `coarse` spans (comparisons that stepped over frames the
browser never presented to the scan, so they cannot place a change) and each detected interval with the lanes that have a timestamp
inside it.
Each extraction record keeps the browser's raw `mediaTimeSec`; `presentedFrameSec`
repeats it only when `video.presentedFrameTime.check` is `"frame"`, and is `null`
otherwise. `video.presentedFrameTime.meaning` states which case applies. Event
intervals are half-open, `[startSec, endSec)`, and
`temporalSamplingCoverage.definition` says so. Each event entry also carries `acrossBudgets` (`null` for a custom list): the
algorithm's `timestampsInside` at every budget from 2 to 32. An event with no duration is
still listed in `events`, but its per-strategy coverage list is empty. Events
are listed in time order with their name, whether they were `active`, and
`overlapsWith`, the indices of the events that share time with them. The
video itself is never embedded. See `src/lib/report.ts`.
