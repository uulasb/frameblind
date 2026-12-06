# Methodology

Frameblind measures three things, and each has a boundary it does not cross:

| It measures                                         | It does not measure                                        |
| --------------------------------------------------- | ---------------------------------------------------------- |
| Where a sampling strategy places its timestamps     | What a model recognised, understood or was shown           |
| How a generic square patch grid divides a frame     | How any particular model tokenises, tiles, pools or merges |
| How much the picture changes between decoded frames | What changed, or whether it matters to a model             |

Every number in the interface, the report and the project file is one of the first column.

## Sampling strategies

A strategy is a pure function from clip duration, frame budget and its own settings to a sorted
list of timestamps (`src/lib/sampling`). Timestamps are seconds rounded to 6 decimal places. The
frame budget runs from 2 to 32.

**Uniform sampling.** For duration `D` and budget `N`:

- `midpoint` (default): `t_i = (i + 0.5) * D / N`. The clip is split into `N`
  equal segments and the centre of each is sampled. Neither `0` nor `D` is
  sampled.
- `inclusive`: `t_i = i * D / (N - 1)`. The first sample is `0`, the last is `D`.

**Seeded random sampling.** `N` independent draws from a continuous uniform
distribution on `[0, D)` using mulberry32, then sorted. Draws are independent,
so samples can cluster. A decimal integer seed in `[0, 2^32)` is used as-is, and
leading zeros do not change it (`007` is seed 7);
any other input is hashed with 32-bit FNV-1a. The same duration, budget and seed
always give the same timestamps.

**Fixed-rate sampling.** For rate `r` frames per second (0.01 to 60), the grid is
`t_i = i / r` for every `i >= 0` with `t_i < D`, like `np.arange(0, D, 1/r)`. It
has `G = ceil(D * r)` points. The frame budget `N` caps it:

- `G <= N`: all `G` points are used, and the lane says how many.
- `G > N`, `spread` (default): `N` grid points are kept, at grid indices
  `round(k * (G - 1) / (N - 1))` for `k = 0 .. N - 1`, so they reach from 0 to
  the last grid point. They stay on the rate grid, so spacing can differ by one
  grid step.
- `G > N`, `first frames`: the first `N` grid points are kept, and the clip after
  them is not sampled. The lane says so.

**Custom timestamps.** Paste a list (one per line, or separated by spaces,
commas or semicolons; `m:ss.mmm` and `h:mm:ss` also work) or import a file:
CSV with a column named `time`, `timestamp`, `seconds`, `pts_time` or similar (or
a single column with any header), or JSON as an array of numbers or of objects
with a time key, optionally wrapped as `{ "timestamps": [...] }`. Values are read
as seconds or milliseconds. Each entry is checked against the clip and kept
with its line (or item) number:

- not a number, before 0, or after the end: left out and listed, never clamped.
  A value equal to the duration is kept as requested. Nothing plays after the
  clip's end, so the browser shows the last frame it can present; the seek
  position and frame time it reports can be earlier. Measurements says so, and
  the report marks the sample `atClipEnd`.
- equal to an earlier one after rounding to 1 µs: a duplicate, left out and
  listed with the line it repeats.
- beyond the first 64 used: left out and listed.

CSV is read one row per line, with quoted cells (`"a, b"`, `""` for a quote).
A quoted cell that continues on the next line is not supported: the import is
rejected with the line number, rather than guessing where the row ends.

Used values are sorted, and the dialog says so when the order changed. The text
is kept exactly as given, and exported verbatim. A custom list does
not depend on the frame budget, so it has no row in coverage across budgets, and
samples moved by hand stay when the budget changes.

## Manual replacement

Any sample can be moved by hand: dragged along its lane, nudged with `Alt` + arrow keys, or moved
to the playhead with `R`. A moved sample is stored as an override of one position in the
algorithm's output, so the algorithm's own timestamp is never lost, and Findings, the report and
frame exports name it as moved. Changing the budget, the seed, the uniform endpoint mode or the
fixed-rate settings discards the overrides of the strategies it affects. A custom list keeps its
moved samples when the budget changes, because the list does not depend on it.

## Temporal sampling coverage

A strategy covers an annotated interval when at least one requested timestamp `t` satisfies
`start <= t < end`. Events are half-open, `[start, end)`, like the frames themselves: a frame with
presentation time `p` is on screen for `[p, p + 1/fps)`, so the frame shown from `end` on is the
first one after the event, and a timestamp exactly at `end` is outside it. An event whose end equals
its start has no duration; no coverage is stated for it, and Findings ask for an end after the
start. This is a statement about timestamps. It does not say that a model recognised, understood or
was even shown anything meaningful.

## Coverage across budgets

For the active event, Frameblind samples every budget from 2 to 32 with the current settings of each
algorithmic strategy and counts the timestamps inside the event, with the same `[start, end)` rule.
It uses the algorithm's output only, so samples moved by hand are not included, and it decodes
nothing. A larger budget places its own timestamps, so uniform sampling can cover an event at one
budget and miss it at a larger one. Seeded random sampling adds draws to the same sequence, so once
it covers an event it keeps covering it. This is about where timestamps fall, not how well a model
performs.

### Example: the sample clip

The bundled clip is 12 s at 30 fps. Frames 219 to 230 are red, so the flash is on screen for
`[7.300, 7.700)`, which the preset event marks exactly. Uniform segment midpoints are
`t_i = (i + 0.5) * 12 / N`.

- `N = 4`: 1.500, 4.500, 7.500 and 10.500 s. The third is inside the event.
- `N = 8`: 0.750, 2.250, 3.750, 5.250, 6.750, 8.250, 9.750 and 11.250 s. None is inside; 6.750 and
  8.250 are each 0.550 s outside it.
- `N = 7`: the fifth timestamp, 7.714 s, is 0.014 s after the event ends, on frame 231, the first
  frame after the flash.

Across budgets from 2 to 32, uniform midpoints put a timestamp inside the event at 4, 9, 12, 15,
17–18, 20, 22–23 and 25–32 frames: 17 of the 31 budgets. These are facts about timestamps on this
clip, not about any model.

## Between: context frames

Between shows the stretch between two neighbouring samples of one strategy, or the stretch around
the active event (from the last sample before it to the first at or after its end). Inside it,
Frameblind decodes a few _context_ frames (5, or 16 with **More**) at least one estimated frame
period apart. Context frames are for looking only: no strategy chose them, they never count
towards coverage, and they are always labelled as context. The stretch is measured in time; no
frame count is given, because one frame rate for the whole clip cannot say how many frames a
stretch of variable-frame-rate video holds.

## Picture change

The optional Picture change lane is an image measurement, independent of any strategy. When it is
added, Frameblind plays the clip muted on a private `<video>` element (at 4×, or 1× to see every
frame the browser presents) and uses `requestVideoFrameCallback` to read each presented frame. Each
frame is reduced to 96 × 54 Rec. 601 luma and compared with the previous one:

- **Score.** Mean absolute luma difference, from 0 (identical) to 1 (black to white everywhere).
- **Threshold.** Taken from the clip's own scores, so it adapts to how much the footage moves:
  `max(0.02, median + 6 · 1.4826 · MAD)`, where MAD is the median absolute deviation.
- **Intervals.** Consecutive comparisons at or above the threshold merge into one interval. Each
  interval lists the lanes that have a timestamp inside it, can be opened in Between, and can be
  marked as an event.
- **Coarse comparisons.** A comparison spanning more than 4 median frame gaps, and at least
  0.25 s, stepped over frames the browser never presented to the scan. It says the picture changed
  somewhere in that stretch, not where, so it is drawn apart and kept out of intervals.
- **Unscanned.** Parts of the clip the scan has not reached are marked as unscanned, which is not
  the same as low change.

The scan pauses while sample frames are being extracted and while its tab is in the background,
ends after 8 s of playback without a new frame, and never plays longer than 20 minutes. A high
score says pixels changed. It does not say what changed or whether any model would respond to it.

## Patch geometry

`cols = floor(W / p)`, `rows = floor(H / p)`,
`patches = cols * rows` for target size `W x H` and patch size `p`. For example
224 x 224 with 16 px patches is a 14 x 14 grid of 196 patches.

Token X-Ray draws this arithmetic on a sampled frame: the source frame, the patch grid cut from the
resized frame (stretch, crop to fill or pad to fit), and the patches as one sequence in reading
order. Positions are those of a generic square grid read row by row. They are not the tokens of
any particular model, which may tile, crop, pool or merge patches, so their order and count can
differ. Model-specific preprocessing is not implemented; `src/lib/xray/adapters.ts` is the
extension point where it would go, each adapter tied to a published reference.

## Frame rate

Browsers do not expose a container's frame rate, so Frameblind measures it. A private `<video>`
element plays the clip muted for up to 1.5 s, and `requestVideoFrameCallback` reports the
timestamp (`mediaTime`) of each frame presented, up to 24. The browser's count of presented
frames comes with each report.

Each step between two reports spans a whole number of the clip's frames. Its length comes from
the clip's own timestamps, so a report that arrives late changes nothing. The count is only a
lower bound on the frames a step spans: a busy browser drops frames and does not count them.
A step divided by its count is therefore never shorter than the frame period, and often longer.

- The candidate period is the shortest such per-frame spacing, taken only when at least two steps
  agree on it within 1.5 ms or 5% (timestamps rounded to milliseconds make a 30 fps frame 33 or
  34 ms).
- Each step close to a whole number _n_ of candidate periods (within a quarter period, and never
  fewer frames than counted) is read as _n_ frames. The period is the total length of those
  steps over their total frame count: steps of up to four frames first, then all, with the
  refined period.
- The estimate is kept only when those steps make up most of the media time played. Otherwise
  the frames seen do not show a single period. The playback is measured again once frame
  extraction goes quiet, or after 4 s at most (three attempts in all), and if none determines a
  period there is no estimate.

The estimate is `1 / period`. The period sets the one-frame steps of the playhead and of sample
nudges, how close Between places context frames to samples and to the video's end, the
timeline's deepest zoom, and the frame-period bound in Measurements and the report. It never
changes a sampled timestamp or a coverage result. It is reported as estimated, separately from
whether this browser's presented frame times were verified (see [Limitations](limitations.md)).

## Frame extraction

Sampled frames are captured by seeking a private `<video>` element and drawing it to a canvas.
Every capture keeps three values apart: the _requested_ timestamp, the browser's _seek position_
(`currentTime`), and the _presented frame time_ (`mediaTime` from `requestVideoFrameCallback`)
where the browser reports it and Frameblind has verified that it reports the frame's own
timestamp. See [Limitations](limitations.md) for what this means in each browser.

The browser presents the frame a seek lands on at its next page render, which a busy page can
put off for hundreds of milliseconds. A capture therefore waits for its frame for up to four page
renders after the seek settles, however long those take. A frame reported meanwhile that is
nearer the position before the seek than the one seeked to belongs to an earlier seek and is not
taken. When no frame of its own is reported, the capture records its presented frame time as not
reported; it is never filled in from the requested time or the seek position.
